---
name: verify
description: Use after any change to this repo, before calling it done, committing, or opening a PR, and when asked to verify, test, debug, screenshot, or visually check mock or its admin UI. Covers Go code, .http parsing and matching, the CLI, the admin API and UI, docs, examples, and packaging.
---

# Verify a change

Passing tests show that the old behavior still works. This skill also checks the new behavior: run the gates for what changed, use the change in the real binary, look at it, then report. `make verify` is only the first gate.

If you wrote the change, have a fresh subagent do this. Give it the diff range and this file, but not your conclusions.

## 1. Scope

Read `git diff HEAD` and `git status --short` (or `git diff master...HEAD` for a branch). List each behavior the change adds, alters, or could break, including callers of changed functions. Those are what you verify.

## 2. Gates

Always run `make verify` (format, vet, Go tests, UI unit tests; about 10 s). Then add the rows that match:

| Changed | Also run |
|---|---|
| Any Go code | `make test-race`, and `golangci-lint run --new-from-rev=HEAD ./...` (use the base commit for a branch) |
| Serving, matching, ports, reload, CLI, admin API | `make smoke` |
| `internal/ui/` | `make test-browser`, and `make ui-snap` (images in `build/ui-snap/`) |
| `restclient/` parser, path matching | `make fuzz` (20 s) |
| Matching or rendering hot paths | `make bench` on both versions, as in CONTRIBUTING.md |
| `docs/`, `mkdocs.yml`, `docs-site/` | `make docs` |
| `examples/`, `internal/cli/starter/`, `skills/mock/` | `go run . validate -strict FILE` on the changed request files |
| `go.mod`, Go version | `make vulncheck` |
| Dockerfile, `.goreleaser.yaml`, completions, man page | `make release-files`; `make docker` when Docker is running |
| Anything a user can see | the `docs-sync-reviewer` agent |

- `make lint` reports about 59 old issues, so use the `--new-from-rev` form.
- `make test-browser` skips, and still exits 0, when Chrome is missing. Check the `skipped` count.
- `make docs` failing with `bad interpreter` means the virtualenv is stale. Delete `build/docs-venv` and rerun.
- `make` with no target installs `mock` into `GOBIN`. Use `make build`.

## 3. Use the change

Write a scene in a temp directory and run it. The driver builds the tree, serves the routes on free ports, sends the requests, and takes each screenshot in four views: `light` and `dark` at 1280 px, `phone` at 390 px, and `phone-small` (dark) at 320 px.

```sh
node .claude/skills/verify/drive.mjs SCENE.mjs             # build/verify/work/*.png
node .claude/skills/verify/drive.mjs SCENE.mjs --ref HEAD  # build/verify/HEAD/*.png, to compare
```

```js
export const routes = `### Greet
GET /greet

Hello {{$query.name | default you}}

### [201] Create user
@json.name = *
POST /users
Content-Type: application/json

{"created": "{{$json.name}}"}
`;

export default async ({ send, shoot }) => {
    await send('GET', '/greet?name=h%C3%A9llo');
    await send('GET', '/greet?name=');
    await send('POST', '/users', { title: 'no name' }); // near miss: 404

    await shoot('copy-menu', async page => {
        await page.click('#requestTableBody tr[data-id]');
        await page.click('#copyMenuButton');
        await page.waitFor(() => document.getElementById('copyMenu').matches(':popover-open'));
    });
};
```

- `files` (optional export): `{'team.json': '...'}`, written beside the routes for `@fixture` and `< path` bodies.
- `args` (optional export): extra `mock serve` arguments, such as `['--delay', '200ms']` or `['examples/user.http']`.
- The default function also gets `adminUrl` (`send('GET', adminUrl + '/state')`), `url`, and `dir` (the served files, to edit for hot reload).
- `shoot(name, setup, { path, only })`: `path` is the admin page to open, `only` picks views. `page` has `click`, `press`, `type`, `drag`, `waitFor` and `evaluate` (`internal/ui/browser/cdp.mjs`).

The driver exits 1 on a page error, an element off the side of the viewport, or a panic. It doesn't judge responses: read the printed statuses and bodies.

For CLI changes, run the built command and check stdout, stderr and the exit code (0 ok, 1 errors, 2 usage).

For each behavior from step 1, try the normal case and the inputs its author may have missed: empty, zero, negative, very large, non-ASCII, malformed, repeated or concurrent, a `$reference` in place of a literal, and after a hot reload.

## 4. Look

Open every PNG for the changed UI with the Read tool, next to its `--ref HEAD` version. Check for clipped or overlapping text, low contrast, misalignment, missing icons, and wrong empty, loading, error or disabled states. Use long paths and long bodies in the scene: short sample data hides overflow. For color changes, also try other palettes (`SNAP_THEME=<id> make ui-snap`; ids are in `internal/ui/static/themes.mjs`).

## 5. Debug a failure

1. Reproduce it with the smallest scene or test, then run the same scene with `--ref HEAD` to see whether the change caused it.
2. Narrow it down:
   - One test: `go test ./mockhttp -run TestName -v`, `node --test internal/ui/tests/app.test.mjs`
   - Flaky: `go test ./mockhttp -run TestName -race -count=20`
   - Wrong route: `go run . match FILE GET '/path'` explains the match
   - Server state: admin `/state` (reload errors), `/routes`, `/requests`
   - Failed browser test: its error names a screenshot
3. Fix the cause, not the check. Never weaken a test, a smoke check or a golden file to get a pass.
4. Rerun the failed step, then every gate from step 2, since the fix is a new change.

When asked only to verify, report defects instead of fixing them.

## 6. Leave a check behind

Each new behavior and each fixed bug needs a test that fails without the change: a Go test, `internal/ui/tests/` for UI logic, `internal/ui/browser/admin.test.mjs` for layout and input, or `smoke.sh` for the whole binary. A missing one is a finding.

## Report

- **Verdict:** ready, or not ready and why.
- **Gates:** each command and its result, with pass and skip counts.
- **Used:** the requests or commands run, and what came back.
- **Looked at:** the screenshots opened, and what they showed.
- **Defects:** `file:line`, exact reproduction, expected and actual, and whether HEAD has it too.
- **Not checked:** anything skipped, and why.
