#!/usr/bin/env bash
# End-to-end smoke test: build mock, exercise CLI subcommands, serve the
# examples on ephemeral ports, hit mock and admin endpoints, test --ui-token,
# @scenario + /reset, mock run --strict, multi-port routing, and hot reload.
# Exits non-zero on the first failure.
set -euo pipefail

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
work=$(mktemp -d "${TMPDIR:-/tmp}/mock-smoke.XXXXXX")
pids=()
cleanup() {
    for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done
    wait 2>/dev/null || true
    rm -rf "$work"
}
trap cleanup EXIT

pass=0
ok()   { pass=$((pass + 1)); printf 'ok   %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1" >&2; for f in "$work"/*.log; do [[ -f $f ]] || continue; echo "--- $f" >&2; cat "$f" >&2; done; exit 1; }

# check NAME WANT_STATUS WANT_SUBSTRING CURL_ARGS...
check() {
    local name=$1 want=$2 body=$3; shift 3
    local out code
    out=$(curl -sS -m 5 -w '\n%{http_code}' "$@") || fail "$name (curl error)"
    code=${out##*$'\n'}
    out=${out%$'\n'*}
    [[ $code == "$want" ]] || fail "$name: status $code, want $want"
    [[ -z $body || $out == *"$body"* ]] || fail "$name: body missing '$body'"
    ok "$name"
}

ready_field() {
    local file=$1 key=$2
    sed -n "s/^[[:space:]]*\"${key}\":[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$file" | head -n 1
}

free_ports() {
    node -e '
const net = require("net");
const n = Number(process.argv[1]);
const servers = [];
Promise.all(Array.from({ length: n }, () => new Promise((res, rej) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => { servers.push(s); res(s.address().port); }).on("error", rej);
}))).then(ports => {
    Promise.all(servers.map(s => new Promise(r => s.close(r)))).then(() => console.log(ports.join(" ")));
});
' "$1"
}

cd "$root"
go build -trimpath -ldflags "-X main.version=smoke" -o "$work/mock" . || fail "build"
ok "build"
[[ $("$work/mock" -version) == *smoke* ]] || fail "-version"
ok "-version"

# --- offline CLI subcommands ---------------------------------------------
"$work/mock" validate examples/*.http examples/matching/*.http > "$work/validate.log" 2>&1 || fail "validate examples"
ok "validate examples"

"$work/mock" init "$work/starter" > "$work/init.log" 2>&1 || fail "init starter"
"$work/mock" validate -strict "$work/starter/api.http" >> "$work/init.log" 2>&1 || fail "validate -strict starter"
"$work/mock" fmt -check "$work/starter/api.http" >> "$work/init.log" 2>&1 || fail "fmt -check starter"
ok "init + validate -strict + fmt -check"

routes_json=$("$work/mock" routes -json examples/user.http) || fail "routes -json"
[[ $routes_json == *"/users"* ]] || fail "routes -json missing /users"
ok "routes -json"

match_out=$("$work/mock" match examples/user.http GET '/users/7') || fail "match"
[[ $match_out == *"/users/:id"* ]] || fail "match output unexpected: $match_out"
ok "match"

client_out=$("$work/mock" client examples/user.http) || fail "client"
[[ $client_out == *"###"* && $client_out == *"/users"* ]] || fail "client output unexpected"
ok "client"

# --- single port (ephemeral): examples/user.http + static.http -----------
"$work/mock" serve -p 0 -a 0 --ready-file "$work/user.ready.json" examples/user.http examples/static.http > "$work/user.log" 2>&1 &
pids+=($!)
"$work/mock" wait -q -file "$work/user.ready.json" || fail "wait for user server"
user_url=$(ready_field "$work/user.ready.json" url)
user_admin=$(ready_field "$work/user.ready.json" adminUrl)
user_port=${user_url##*:}
ok "serve -p 0 -a 0 + --ready-file + wait"

check "GET /users (external file)"   200 '"Pasta Dough"' "$user_url/users"
check "GET / (html)"                  200 '<'             "$user_url/"
check "GET /users?role=admin (query)"  200 '"role": "admin"' "$user_url/users?role=admin"
check "POST /users echoes JSON"       201 '"name": "Ann"'  -X POST -d '{"name":"Ann","email":"a@b.test"}' "$user_url/users"
check "POST /users taken email"       409 '"success": false' -X POST -d '{"name":"x","email":"pasta@dough.com"}' "$user_url/users"
check "POST /users without email"     400 '"success": false' -X POST -d '{"name":"x"}' "$user_url/users"
check "GET /users/:id"                200 '"id": 7'       "$user_url/users/7"
check "GET /users/:id non-numeric"    400 ''              "$user_url/users/me"
check "unmatched route"               404 ''              "$user_url/nope"

"$work/mock" send -url "$user_url" examples/user.http > "$work/send.log" 2>&1 || fail "mock send"
ok "mock send"

check "admin UI page"                 200 'id="mock-config"' "$user_admin/"
check "admin /state"                  200 '"revision":1'  "$user_admin/state"
check "admin /routes"                 200 "\"port\":$user_port" "$user_admin/routes"
check "admin /clear rejects bare POST" 403 ''             -X POST "$user_admin/clear"
check "admin /clear"                  204 ''              -X POST -H 'X-Requested-With: smoke' "$user_admin/clear"

# --- --ui-token + @scenario + /reset + SIGHUP reload ---------------------
cat > "$work/scenario.http" <<'EOF'
### Order pending
@scenario = order
@state = started
@next-state = paid
GET /order

pending

### Order paid
@scenario = order
@state = paid
GET /order

paid
EOF

"$work/mock" serve -p 0 -a 0 --ui-token smoke-secret --ready-file "$work/scen.ready.json" "$work/scenario.http" > "$work/scenario.log" 2>&1 &
scen_pid=$!
pids+=("$scen_pid")
"$work/mock" wait -q -file "$work/scen.ready.json" -token smoke-secret || fail "wait for scenario server"
scen_url=$(ready_field "$work/scen.ready.json" url)
scen_admin=$(ready_field "$work/scen.ready.json" adminUrl)

check "ui-token rejects unauthenticated /state" 401 '' "$scen_admin/state"
check "ui-token accepts Bearer /state"          200 '"revision":1' -H 'Authorization: Bearer smoke-secret' "$scen_admin/state"
check "ui-token accepts ?token= cookie flow"    200 'id="mock-config"' -L -c "$work/cookies.txt" "$scen_admin/?token=smoke-secret"

check "@scenario initial state"                 200 'pending' "$scen_url/order"
check "@scenario advanced state"                200 'paid'    "$scen_url/order"
check "POST /reset resets scenario"             200 '' -X POST -H 'Authorization: Bearer smoke-secret' -H 'X-Requested-With: smoke' "$scen_admin/reset"
check "@scenario back to initial after reset"   200 'pending' "$scen_url/order"

kill -HUP "$scen_pid"
for _ in $(seq 50); do
    curl -s -m 1 -H 'Authorization: Bearer smoke-secret' "$scen_admin/state" | grep -q '"revision":2' && break
    sleep 0.1
done
check "SIGHUP triggers reload"                  200 '"revision":2' -H 'Authorization: Bearer smoke-secret' "$scen_admin/state"

# --- mock run --strict + --strict-report ---------------------------------
"$work/mock" run --strict --strict-report "$work/junit.xml" "$work/starter/api.http" -- sh -c 'curl -sf "$MOCK_URL/users" > /dev/null' > "$work/run-ok.log" 2>&1 || fail "mock run --strict (pass)"
[[ -s "$work/junit.xml" ]] && grep -q '<testsuite' "$work/junit.xml" || fail "mock run --strict-report missing JUnit XML"
ok "mock run --strict + --strict-report"

if "$work/mock" run --strict "$work/starter/api.http" -- sh -c 'curl -s "$MOCK_URL/does-not-exist" > /dev/null' > "$work/run-fail.log" 2>&1; then
    fail "mock run --strict should fail on unmatched request"
fi
ok "mock run --strict fails on unmatched request"

# --- multi-port + file-watch hot reload: services.http -------------------
read -r p_users p_auth p_metrics p_admin p_extra <<< "$(free_ports 5)"
sed -e "s/:8080/:$p_users/; s/:9090/:$p_auth/; s/@port = 9100/@port = $p_metrics/" examples/services.http > "$work/services.http"
"$work/mock" serve -a "$p_admin" --ready-file "$work/services.ready.json" "$work/services.http" > "$work/services.log" 2>&1 &
pids+=($!)
"$work/mock" wait -q -file "$work/services.ready.json" || fail "wait for services server"

check "users port /users"            200 'Rusty'      "http://127.0.0.1:$p_users/users"
check "auth port /token"             200 '"token"'    -X POST "http://127.0.0.1:$p_auth/token"
check "@port /metrics"               200 'requests_total' "http://127.0.0.1:$p_metrics/metrics"
check "route only on its own port"   404 ''           "http://127.0.0.1:$p_auth/users"
check "health per port"              200 'auth ok'    "http://127.0.0.1:$p_auth/health"

printf '\n### Reloaded\nGET http://localhost:%s/reloaded\n\nfresh\n' "$p_users" >> "$work/services.http"
for _ in $(seq 50); do curl -s -m 1 "http://127.0.0.1:$p_admin/state" | grep -q '"revision":2' && break; sleep 0.1; done
check "hot reload adds route"        200 'fresh'      "http://127.0.0.1:$p_users/reloaded"

printf '\n### New port\nGET http://localhost:%s/x\n\nx\n' "$p_extra" >> "$work/services.http"
for _ in $(seq 50); do curl -s -m 1 "http://127.0.0.1:$p_admin/state" | grep -q '"error"' && break; sleep 0.1; done
check "reload on unopened port rejected" 200 "$p_extra" "http://127.0.0.1:$p_admin/state"
check "old routes kept after bad reload" 200 'fresh'  "http://127.0.0.1:$p_users/reloaded"

printf '\nsmoke: %d checks passed\n' "$pass"
