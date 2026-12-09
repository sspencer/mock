// Captures visual snapshots of the admin UI in headless Chrome against a real
// mock server, using the zero-dependency CDP client in cdp.mjs.
//
// Run with `make ui-snap` (or `node internal/ui/browser/snap.mjs`).
// Env vars:
//   SNAP_DIR    output directory (default: build/ui-snap)
//   MOCK_BIN    prebuilt mock binary (otherwise built with `go build`)
//   CHROME_BIN  Chrome/Chromium executable path
//   SNAP_THEME  optional theme palette id (e.g. indigo-hour, persimmon-haze)

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser, findChrome } from './cdp.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const outDir = resolve(repo, process.env.SNAP_DIR || 'build/ui-snap');
const chrome = findChrome();
if (!chrome) {
    console.error('Chrome or Chromium not found; set CHROME_BIN');
    process.exit(1);
}

const routes = `### List users
@tag = read
GET /users
Content-Type: application/json

[{"id": 1, "name": "Ada"}, {"id": 2, "name": "Grace"}]

### Find user
@tag = read
GET /users/:id
Content-Type: application/json

{"id": "{{$id}}", "name": "User {{$id}}"}

### [201] Create user
@tag = write
@json.name = *
POST /users
Content-Type: application/json

{"created": "{{$json.name}}"}

### Team
@tag = read
@fixture = team.json
GET /team
Content-Type: application/json

{"lead": "{{$fixture.lead}}", "size": {{$fixture.size}}}

### Order status
@scenario = order
@next-state = paid
GET /order
Content-Type: application/json

{"status": "pending"}
`;

async function waitForReady(file, mockLogRef) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
        if (existsSync(file)) {
            const ready = JSON.parse(readFileSync(file, 'utf8'));
            try {
                if ((await fetch(ready.adminUrl + '/state')).ok) return ready;
            } catch { /* not listening yet */ }
        }
        await new Promise(r => setTimeout(r, 100));
    }
    throw new Error(`mock did not start:\n${mockLogRef()}`);
}

const workdir = mkdtempSync(join(tmpdir(), 'mock-snap-'));
let mock, browser, mockLog = '';

try {
    let binary = process.env.MOCK_BIN;
    if (!binary) {
        binary = join(workdir, process.platform === 'win32' ? 'mock.exe' : 'mock');
        const built = spawnSync('go', ['build', '-o', binary, '.'], { cwd: repo, encoding: 'utf8' });
        if (built.status !== 0) throw new Error(`go build failed:\n${built.stderr}`);
    }

    writeFileSync(join(workdir, 'api.http'), routes);
    writeFileSync(join(workdir, 'team.json'), '{\n  "lead": "Ada",\n  "size": 3\n}\n');
    const readyFile = join(workdir, 'ready.json');

    mock = spawn(binary, ['serve', '-p', '0', '-a', '0', '--ready-file', readyFile, join(workdir, 'api.http')], {
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [mock.stdout, mock.stderr]) {
        stream.on('data', chunk => { mockLog = (mockLog + chunk).slice(-8000); });
    }

    const ready = await waitForReady(readyFile, () => mockLog);
    const mockURL = ready.url;
    const adminURL = ready.adminUrl + '/';

    // Seed representative traffic: matched GET/POST, scenario hit, and an unmatched near-miss.
    const calls = [
        ['GET', '/users'],
        ['GET', '/users/42'],
        ['POST', '/users', { name: 'Ada' }],
        ['GET', '/order'],
        ['POST', '/users', { title: 'missing-name' }],
    ];
    for (const [method, path, body] of calls) {
        const res = await fetch(mockURL + path, body
            ? { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }
            : { method });
        await res.arrayBuffer();
    }

    mkdirSync(outDir, { recursive: true });
    browser = await Browser.launch(chrome);

    async function capture(name, options, setup) {
        const page = await browser.newPage(options);
        try {
            await page.goto(adminURL);
            await page.waitFor(() => document.getElementById('streamStatus').textContent !== 'Connecting', { message: 'event stream connects' });
            await page.waitFor((n) => document.querySelectorAll('#requestTableBody tr[data-id]').length === n, { message: 'all traffic rows rendered' }, calls.length);
            if (process.env.SNAP_THEME) {
                await page.evaluate((id) => {
                    const select = document.getElementById('themeSelect');
                    select.value = id;
                    select.dispatchEvent(new Event('change'));
                }, process.env.SNAP_THEME);
            }
            if (setup) await setup(page);
            if (page.errors.length > 0) {
                throw new Error(`${name}: page logged errors:\n${page.errors.join('\n')}`);
            }
            const file = join(outDir, `${name}.png`);
            writeFileSync(file, await page.screenshot());
            console.log(file);
        } finally {
            await page.close();
        }
    }

    await capture('desktop-light', { width: 1280, height: 800, colorScheme: 'light' }, async (page) => {
        // Select the matched POST /users (3rd row from top: newest is unmatched POST, then GET /order, then POST /users).
        await page.click('#requestTableBody tr[data-id]:nth-child(3)');
        await page.waitFor(() => document.getElementById('responseDetails').textContent.includes('Ada'));
    });

    await capture('desktop-dark', { width: 1280, height: 800, colorScheme: 'dark' }, async (page) => {
        // Top row is the unmatched POST /users near-miss.
        await page.click('#requestTableBody tr[data-id]:first-child');
        await page.waitFor(() => document.querySelector('#mismatchDetails .near-miss'));
    });

    await capture('desktop-route', { width: 1280, height: 800, colorScheme: 'light' }, async (page) => {
        await page.waitFor(() => [...document.querySelectorAll('#routesList button')].some(b => /\/team/.test(b.textContent)));
        await page.evaluate(() => {
            [...document.querySelectorAll('#routesList button')].find(b => /\/team/.test(b.textContent)).id ||= 'snapTeamRoute';
        });
        await page.click('#snapTeamRoute');
        await page.click('#editFixtureButton');
        await page.waitFor(() => document.querySelector('#fixtureTree input[aria-label="Value of lead"]'));
    });

    await capture('mobile-list', { width: 390, height: 844, mobile: true, colorScheme: 'light' });

    await capture('mobile-inspector', { width: 390, height: 844, mobile: true, colorScheme: 'light' }, async (page) => {
        await page.click('#requestTableBody tr[data-id]:first-child');
        await page.waitFor(() => !document.getElementById('mismatchPanel').hidden);
    });
} finally {
    await browser?.close();
    mock?.kill();
    rmSync(workdir, { recursive: true, force: true });
}
