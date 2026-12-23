// Runs a scene against a real mock binary and headless Chrome: requests to the
// mock, screenshots of the admin UI, and checks a screenshot can't show.
//
//   node .claude/skills/verify/drive.mjs SCENE.mjs            # the working tree
//   node .claude/skills/verify/drive.mjs SCENE.mjs --ref HEAD # another commit, to compare
//
// SKILL.md documents what a scene exports. Screenshots go to build/verify/<ref>/.
// Exits 1 when the scene throws, the page logs an error, a visible element runs
// off the side of the viewport, or mock panics.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Browser, findChrome } from '../../../internal/ui/browser/cdp.mjs';

const { values: { ref }, positionals: [sceneFile] } = parseArgs({ allowPositionals: true, options: { ref: { type: 'string' } } });
if (!sceneFile) {
    console.error('usage: drive.mjs SCENE.mjs [--ref COMMIT]');
    process.exit(2);
}

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const out = join(repo, 'build/verify', ref ? ref.replace(/[^\w.-]+/g, '_') : 'work');
const workdir = mkdtempSync(join(tmpdir(), 'mock-verify-'));
const problems = [];
let mock, browser, mockLog = '';

function run(command, args, options = {}) {
    const result = spawnSync(command, args, { encoding: 'utf8', ...options });
    if (result.status !== 0) throw new Error(command + ' ' + args.join(' ') + ' failed:\n' + (result.stderr || result.error));
}

function cleanup() {
    mock?.kill();
    browser?.child.kill();
    rmSync(workdir, { recursive: true, force: true });
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { cleanup(); process.exit(130); });

// offscreen lists visible elements past the left or right edge of the viewport,
// outermost first, leaving out content a scrolling or clipping parent contains.
const offscreen = () => {
    const found = [];
    for (const element of document.body.querySelectorAll('*')) {
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height || (box.right <= innerWidth + 1 && box.left >= -1)) continue;
        if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
        let contained = false;
        for (let node = element; node !== document.body && !contained; node = node.parentElement) {
            if (getComputedStyle(node).position === 'fixed') break;
            contained = node.parentElement !== document.body && getComputedStyle(node.parentElement).overflowX !== 'visible';
        }
        if (contained || found.some(outer => outer.element.contains(element))) continue;
        found.push({ element, text: (element.id ? '#' + element.id : element.tagName.toLowerCase() + '.' + element.classList) + ' spans x=' + Math.round(box.left) + '..' + Math.round(box.right) + ' of ' + innerWidth });
    }
    return found.map(item => item.text);
};

try {
    let tree = repo;
    if (ref) {
        tree = join(workdir, 'tree');
        mkdirSync(tree);
        run('git', ['archive', '-o', join(workdir, 'tree.tar'), ref], { cwd: repo });
        run('tar', ['-xf', join(workdir, 'tree.tar'), '-C', tree]);
    }
    const binary = join(workdir, 'mock');
    run('go', ['build', '-o', binary, '.'], { cwd: tree });

    const scene = await import(pathToFileURL(resolve(sceneFile)));
    const args = [...(scene.args ?? [])];
    for (const [name, text] of Object.entries(scene.files ?? {})) writeFileSync(join(workdir, name), text);
    if (scene.routes) {
        writeFileSync(join(workdir, 'api.http'), scene.routes);
        args.push(join(workdir, 'api.http'));
    }

    const readyFile = join(workdir, 'ready.json');
    mock = spawn(binary, ['serve', '-p', '0', '-a', '0', '--ready-file', readyFile, ...args], { cwd: tree, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [mock.stdout, mock.stderr]) stream.on('data', chunk => { mockLog += chunk; });
    for (let tries = 0; !existsSync(readyFile); tries++) {
        if (mock.exitCode !== null || tries > 150) throw new Error('mock did not start');
        await new Promise(done => setTimeout(done, 100));
    }
    const { url, adminUrl } = JSON.parse(readFileSync(readyFile, 'utf8'));

    // send makes one request, prints the outcome, and returns it. A path goes to
    // the mock port; pass a full URL for the admin API.
    async function send(method, target, body, headers = {}) {
        const json = body !== undefined && typeof body !== 'string';
        const result = { status: 0, headers: null, text: '' };
        try {
            const response = await fetch(new URL(target, url), {
                method, redirect: 'manual', body: json ? JSON.stringify(body) : body,
                headers: json ? { 'Content-Type': 'application/json', ...headers } : headers,
            });
            Object.assign(result, { status: response.status, headers: response.headers });
            result.text = await response.text();
        } catch (error) {
            result.error = error.cause?.message ?? error.message;
        }
        console.log(method + ' ' + target + ' -> ' + (result.error ? 'ERROR ' + result.error : result.status) + ' ' + JSON.stringify(result.text.slice(0, 300)));
        return result;
    }

    // shoot runs setup on a fresh admin page in each view and saves name-view.png.
    const views = {
        'light': { width: 1280, height: 800 },
        'dark': { width: 1280, height: 800, colorScheme: 'dark' },
        'phone': { width: 390, height: 844, mobile: true },
        'phone-small': { width: 320, height: 640, mobile: true, colorScheme: 'dark' },
    };
    async function shoot(name, setup, { path = '/', only = Object.keys(views) } = {}) {
        const chrome = findChrome();
        if (!chrome) throw new Error('Chrome or Chromium not found; set CHROME_BIN');
        mkdirSync(out, { recursive: true });
        browser ??= await Browser.launch(chrome);
        for (const view of only) {
            const page = await browser.newPage(views[view]);
            const file = join(out, name + '-' + view + '.png');
            const click = page.click.bind(page);
            page.click = async (selector, count) => { // rows arrive over the event stream, after load
                await page.waitFor(selector => document.querySelector(selector), { message: 'no element matches ' + selector }, selector);
                await click(selector, count);
            };
            try {
                await page.goto(adminUrl + path);
                await page.waitFor(() => document.getElementById('streamStatus').textContent !== 'Connecting', { message: 'event stream connects' });
                await setup?.(page, view);
            } catch (error) {
                problems.push(name + ' (' + view + '): ' + error.message);
            }
            await new Promise(done => setTimeout(done, 300)); // let transitions finish
            writeFileSync(file, await page.screenshot());
            console.log(file);
            for (const text of [...page.errors, ...await page.evaluate(offscreen)]) problems.push(name + ' (' + view + '): ' + text);
            await page.close();
        }
    }

    await scene.default({ url, adminUrl, send, shoot, dir: workdir });
    await browser?.close();
} catch (error) {
    problems.push(error.stack);
} finally {
    cleanup();
}

problems.push(...mockLog.split('\n').filter(line => /panic serving|^panic:|^fatal error:/.test(line)));
if (problems.length > 0) {
    console.error('\nPROBLEMS\n' + problems.join('\n') + '\n\nmock log (last 4000 characters):\n' + mockLog.slice(-4000));
    process.exit(1);
}
console.log('\nno page errors, off-screen elements or panics');
