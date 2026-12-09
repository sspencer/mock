---
name: smoke
description: End-to-end smoke test of the real mock binary. Builds it, exercises CLI subcommands, serves the examples on ephemeral ports, and checks mock routes, admin endpoints, --ui-token, @scenario, mock run --strict, multi-port routing, and hot reload with curl. Use after changes to serving, matching, ports, reload, CLI commands, or the admin API, or before a release, when unit tests alone aren't enough.
---

# Smoke test

Run the script from the repo root (or via `make smoke`):

```sh
make smoke
```

What it does:

- Builds to a temp dir with `-X main.version=smoke` and checks `-version`.
- Exercises offline CLI subcommands: `validate`, `init`, `validate -strict`, `fmt -check`, `routes -json`, `match`, and `client`.
- Serves `examples/user.http` and `examples/static.http` on ephemeral ports (`-p 0 -a 0 --ready-file`) and waits with `mock wait -file`. Checks:
  - an external file body, HTML, query matcher, 201/409/400 JSON matchers, regex path params, and 404 unmatched
  - `mock send` against the live server
  - the admin page (`id="mock-config"`), `/state`, `/routes`, CSRF rejection on `/clear`, and a 204 from `/clear`
- Serves a `@scenario` file with `--ui-token`. Checks:
  - 401 without token, 200 with Bearer token and `/?token=`
  - `@scenario` progression and `POST /reset`
  - `SIGHUP` reload
- Runs `mock run --strict --strict-report` (both passing with JUnit XML output and failing on an unmatched request).
- Serves a copy of `examples/services.http` on dynamically allocated ports. Checks:
  - per-port routing, including `@port`
  - that a route is not served on other ports
  - that a file-watch hot reload adds a route
  - that a reload needing an unopened port is rejected while the old routes keep serving

It prints `ok`/`FAIL` per check. On the first failure it dumps the server logs and exits 1. Servers and temp files are cleaned up on exit.

## Rules

- A failure is a real finding. Investigate the server log, then fix the code or report the failure. Never weaken a check to make it pass.
- When behavior changes on purpose (status codes, admin responses, example files), update the matching check in `smoke.sh` in the same change, and say so.
- When you add a user-visible feature to serving, CLI, or admin, consider adding a check for it.
- Report the pass count, or the failing check plus the relevant log lines.
