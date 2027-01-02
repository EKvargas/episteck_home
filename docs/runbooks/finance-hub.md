# Runbook: the Hub's Finance page on Nuremberg

**Status:** prepared, not run. **Node:** `episteck-node1` (Nuremberg). **Date written:** 2026-12-31.
**Prerequisite:** Finance's read `GET /dashboard` is live ([finance-household.md](finance-household.md), step 7). `SHA` is a `main` commit that contains the page.
**Design:** `docs/superpowers/specs/2026-12-30-finance-hub-design.md`. Decision: [ADR-0019](../architecture/adr/0019-finance-dashboard-read-path.md).

One-sentence summary: lock port 9941 to the Hub, put nginx's one-route listener behind that lock, switch the Hub image, and only then name on the node who has a Finance page.

**A later release that changes both Finance and the page:** Finance goes first and the Hub last, because the page reads what Finance answers. Trips are released like that: [finance-trips.md](finance-trips.md).

> **Every stage that changes the node needs the owner's OK at that moment.** An OK covers one stage. The approval of the plan, of the merge or of the stage before is not an OK. A check that does not give the expected output stops the rollout there: run that stage's rollback and send the output to the developer.

## What changes

| Stage | On the node | Who notices |
| --- | --- | --- |
| 1 | A backup runs | Nobody |
| 2 | nft: only `svc-home-hub` may connect to `127.0.0.1:9941` | Nobody |
| 3 | nginx: a new listener on `127.0.0.1:9941`, `GET /dashboard` only | Nobody |
| 4 | A new Hub image is built and tested, not used | Nobody |
| 5 | The Hub runs that image and can reach 9941 | The Hub restarts. No menu entry; `/app/finance` says `Sin acceso` to everybody |
| 7 | A setting on the node names who has the page | The Hub restarts. The owner sees `Finanzas` |

The order matters. The rule goes before the listener, or every local user could reach 9941 for a moment. The owner's list goes last, so everything else is proved while nobody can see the page. Finance itself does not change.

## Who runs what

Markers are those of [finance-household.md](finance-household.md): `[! OK]` changes the node, `[CLAUDE]` only reads, `[OWN TERMINAL]` is typed by the owner and never goes through the chat, `[TELEGRAM]` is the owner's own chat with Olin. `deploy/ops/README.md` leaves `apply` and `rollback` to the owner: the owner runs that line, or says at that moment that the agent may.

Run everything from the root of a local checkout of `SHA`, in Git Bash. Paste this block once per window:

```bash
SSH="ssh -F $HOME/.ssh/config episteck-node1"
SHA=<40-character lowercase merge commit>
ROLL() { $SSH "sudo -n bash -s -- $*" < deploy/ops/image-rollout.sh; }   # ROLL home-hub <step> [arg]
NODE() { $SSH "sudo -n bash -s -- $*"; }                                 # a script on stdin, run on the node as root
HUB()  { $SSH "cd /; U=\$(id -u svc-home-hub); sudo -n -u svc-home-hub env XDG_RUNTIME_DIR=/run/user/\$U DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/\$U/bus $*"; }
# What the Hub's container can reach. Argument: how to start a command in it.
PROBE() { HUB "$1 node --input-type=module -" <<'JS'
import { createConnection } from "node:net";
const get = (port, path, method = "GET") =>
  fetch(`http://127.0.0.1:${port}${path}`, { method, redirect: "manual", signal: AbortSignal.timeout(5000) })
    .then((answer) => answer.status, () => "no answer");
const connect = (port) => new Promise((done) => {
  const socket = createConnection({ host: "127.0.0.1", port, timeout: 1500 });
  const end = (word) => { socket.destroy(); done(word); };
  socket.once("connect", () => end("OPEN")).once("error", () => end("closed")).once("timeout", () => end("closed"));
});
let bad = 0;
const check = (label, got, want) => { if (got !== want) bad++; console.log(got === want ? "ok  " : "FAIL", label, got); };
check("9933 GET /health", await get(9933, "/health"), 200);
check("9930 GET /health", await get(9930, "/health"), 200);
check("9941 GET /dashboard", await get(9941, "/dashboard"), 401);
check("9941 GET /overview", await get(9941, "/overview"), 404);
check("9941 POST /dashboard", await get(9941, "/dashboard", "POST"), 404);
for (const port of [9931, 9932, 9934, 9935]) check(`${port}`, await connect(port), "closed");
console.log(bad ? `probe: FAIL (${bad})` : "probe: PASS");
process.exitCode = bad ? 1 : 0;
JS
}
```

No command here prints an amount, a name, a person id or a token. Never add one that does.

## Local checks, before the merge

Nothing here touches the node. The order counts: `test:server-boundary` removes `.next/standalone`, and `test:startup-config` needs it, so the build goes between them. The build refuses to run without the four settings; the values here are placeholders, nothing is called. The end-to-end suite needs ports 3322, 3323, 9930 and 9941 free on the laptop.

```bash
cd apps/home-hub && npm ci
npm test && npm run lint && npx tsc --noEmit
npm run test:server-boundary
HOME_HUB_DATA_MODE=LIVE HOME_HUB_BFF_BASE_URL=http://127.0.0.1:9933 \
  HOME_HUB_NUTRITION_BASE_URL=http://127.0.0.1:9930 HOME_HUB_PUBLIC_ORIGIN=http://127.0.0.1:3322 npm run build
npm run test:startup-config
npm run test:e2e
cd ../.. && python -m pytest -q --ignore=deploy/gateway/tests/test_fastmcp_protocol.py \
  deploy/gateway/tests deploy/home-hub/tests deploy/home-bff/tests deploy/ops/tests
```

The ignored file needs FastMCP's server part and does not touch this path. The tests that start a real nginx are skipped where there is none; `deploy/gateway/README.md` has the Linux command.

## 0. Read the starting state `[CLAUDE]`

```bash
git rev-parse HEAD      # exactly $SHA
git status --short      # nothing
ROLL home-hub baseline  # note the image, NRestarts and the sha256 of the Quadlet
```

The image tag is the commit the Hub runs now. Read what else would go live with this one:

```bash
LIVE=<commit in the image tag>
git log --oneline "$LIVE..$SHA" -- apps/home-hub deploy/home-hub
```

**Verify:** only commits of the Finance page. Anything else goes live in the same image: stop until the owner knows, and until that change's own runbook is satisfied.

Then the node:

```bash
NODE <<'SH'
echo "9941 listeners: $(ss -ltnH 'sport = :9941' | wc -l)"
for f in /etc/nginx/conf.d/episteck-finance-dashboard.conf \
         /home/svc-home-hub/.config/containers/systemd/svc-home-hub.container.d; do
  if [ -e "$f" ]; then echo "EXISTS $f"; else echo "absent $f"; fi
done
nginx -t 2>&1 | tail -n 1
echo "proxy_cache lines: $(nginx -T 2>/dev/null | grep -cE '^[[:space:]]*proxy_cache[[:space:]]')"
echo "nft rules: $(nft list table inet episteck_gateway | grep -c 'tcp dport')"
echo "boot file: $(sha256sum < /etc/episteck/nft/episteck-gateway.nft)"
for u in svc-home-hub svc-home-gateway home-agent-ana home-agent www-data; do echo "$u uid $(id -u "$u")"; done
for s in nginx episteck-gateway-nft episteck-mcp-gateway; do echo "$s $(systemctl is-active "$s.service")"; done
podman --version
echo "finance /dashboard: $(runuser -u www-data -- curl -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:9935/dashboard)"
SH
```

**Verify:**

| Line | Expected | Otherwise |
| --- | --- | --- |
| `9941 listeners` | `0` | Something uses the port. Stop |
| two paths | both `absent` | An earlier run left something. Stop and find out |
| `nginx -t` | `… test is successful` | nginx is already broken; not this rollout's to fix. Stop |
| `proxy_cache lines` | `0` | A `proxy_cache` in the `http` block would also hold the finances. Read where it is; continue only if it sits inside a `server` or `location` of its own |
| `nft rules` | `8` | The table on the node is not the one of `main`. Stop and compare |
| uids | a number each, `home-agent` is `1003` | `render-nft.sh` fails or refuses. Stop |
| units | `active` | Stop |
| `podman` | 5.0 or newer | Quadlet reads no drop-ins before 5.0, and stage 7 needs one. The repo last recorded 5.7.0 (`deploy/home-hub/README.md`) |
| `finance /dashboard` | `401` | `404`: the running Finance image has no such route. Do step 7 of [finance-household.md](finance-household.md) first |

Note the rule count and the sha256 of the boot file.

## 1. Back up `[! OK]`

Nothing here writes to Finance's database, but a fresh backup is cheap:

```bash
$SSH "sudo -n systemctl start episteck-backup.service"
$SSH "systemctl show -p Result --value episteck-backup.service"
```

**Verify:** `success`. Anything else: stop.
**Rollback:** nothing to undo.

## 2. The nft rule `[! OK]`

What it does: reloads the table `inet episteck_gateway` with one more pair of rules, for 9941. nft loads the file whole or not at all, so the other rules never stop applying.

**2a.** Copy the files, render the policy and compare it with the live one. This changes nothing live:

```bash
git archive "$SHA" deploy/gateway \
  | $SSH "cd /; sudo -n install -d -m 755 /var/lib/episteck/finance-path/$SHA && sudo -n tar -x -C /var/lib/episteck/finance-path/$SHA"
NODE "$SHA" <<'SH'
set -euo pipefail
cd "/var/lib/episteck/finance-path/$1"
sh deploy/gateway/render-nft.sh deploy/gateway/episteck-gateway.nft rendered.nft
{ echo "table inet episteck_gateway"; echo "delete table inet episteck_gateway"; cat rendered.nft; } > boot.nft
nft --check -f boot.nft || { echo "STOP: nft refuses the file"; exit 1; }
echo "nft check OK"
rules() { grep -vE '^[[:space:]]*(#|$)' "$1"; }
diff <(rules /etc/episteck/nft/episteck-gateway.nft) <(rules boot.nft) || true
SH
```

**Verify:** one line with the rendered uids, `nft check OK`, and a diff with exactly three added lines (`>`) and no removed one (`<`). diff also prints the positions (`6a7`, `17a19,20`):

```text
> define HOME_HUB_UID = <uid of svc-home-hub>
>         ip daddr 127.0.0.1 tcp dport 9941 meta skuid $HOME_HUB_UID accept
>         ip daddr 127.0.0.1 tcp dport 9941 drop
```

Another `>` or any `<`: stop. The live policy is not the one this change was written on.

**2b.** Load it:

```bash
NODE "$SHA" <<'SH'
set -euo pipefail
BOOT=/etc/episteck/nft/episteck-gateway.nft
BK=/var/backups/episteck/finance-path-${1:0:7}-$(date -u +%Y%m%dT%H%M%SZ)
install -d -m 700 "$BK"
cp -p "$BOOT" "$BK/episteck-gateway.nft"
cmp "$BOOT" "$BK/episteck-gateway.nft" || { echo "STOP: backup differs"; exit 1; }
echo "backup OK: $BK"
install -m 0644 "/var/lib/episteck/finance-path/$1/boot.nft" "$BOOT"
systemctl restart episteck-gateway-nft.service
echo "nft rules: $(nft list table inet episteck_gateway | grep -c 'tcp dport')"
nft list table inet episteck_gateway | grep 'dport 9941'
echo "finance as www-data: $(runuser -u www-data -- curl -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:9935/dashboard)"
echo "agent gateway: $(systemctl is-active episteck-mcp-gateway.service)"
SH
```

**Verify:** `backup OK: <dir>` (note it: it is the rollback target), `nft rules: 10`, one `accept` with the uid of `svc-home-hub` followed by one `drop`, `401`, `active`.
**Rollback:** 9d. If the unit failed to start, the old rules are still loaded, but the new file is what the next boot would load: 9d all the same.

## 3. The nginx listener `[! OK]`

What it does: adds one file to the node's system nginx and reloads it. If nginx refuses the file, the command removes it and reloads nothing.

```bash
NODE "$SHA" <<'SH'
set -euo pipefail
CONF=/etc/nginx/conf.d/episteck-finance-dashboard.conf
[ "$(nft list table inet episteck_gateway | grep -c 'dport 9941')" = 2 ] || { echo "STOP: the nft rule of stage 2 is not loaded"; exit 1; }
[ -z "$(ss -ltnH 'sport = :9941')" ] || { echo "STOP: 9941 is in use"; exit 1; }
install -m 0644 "/var/lib/episteck/finance-path/$1/deploy/gateway/nginx-finance-dashboard.conf" "$CONF"
nginx -t || { rm -f "$CONF"; echo "STOP: nginx refused the file; removed, nothing reloaded"; exit 1; }
systemctl reload nginx
sleep 1
ss -ltnH 'sport = :9941' | awk '{print $4}'
SH
```

**Verify:** `test is successful` and one line, `127.0.0.1:9941`.

Then ask as each user `[CLAUDE]`:

```bash
NODE <<'SH'
ask() {  # ask <user> <expected> <curl arguments>
  local who=$1 want=$2 code rc=0; shift 2
  code=$(sudo -n -u "$who" curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$@" </dev/null) || rc=$?
  [ "$code/$rc" = "$want" ] && echo "ok   $who $* $code/$rc" || echo "FAIL $who $* $code/$rc, expected $want"
}
ask svc-home-hub 401/0  http://127.0.0.1:9941/dashboard
ask svc-home-hub 404/0  http://127.0.0.1:9941/overview
ask svc-home-hub 404/0  -X POST http://127.0.0.1:9941/dashboard
ask svc-home-hub 000/28 http://127.0.0.1:9935/health
ask home-agent   000/28 http://127.0.0.1:9941/dashboard
ask www-data     000/28 http://127.0.0.1:9941/dashboard
ask root         000/28 http://127.0.0.1:9941/dashboard
SH
```

**Verify:** seven `ok`. `28` is curl's timeout: nft drops the packet and does not answer. For the last three:

- `000/7` (refused): nothing is listening.
- An HTTP code: that user got through the lock. Roll back at once.

From the laptop, the port must not answer on the node's public address (`HOST_PUBLIC_IP`, as in `deploy/home-hub/README.md`):

```bash
curl -s --connect-timeout 5 -o /dev/null http://HOST_PUBLIC_IP:9941/dashboard; echo "exit $?"   # 28 or 7
```

**Rollback:** 9c. The nft rule stays: without the listener it lets nobody in, and this stage needs it on the next try. 9d follows only if the rollout is abandoned.

## 4. Build the Hub image and test it, not live `[! OK]`

**4a.** Build. The running Hub is not touched:

```bash
git archive "$SHA" apps/home-hub deploy/home-hub \
  | $SSH "cd /; sudo -n -u svc-home-hub bash -c 'mkdir -p /home/svc-home-hub/build/$SHA && tar -x -C /home/svc-home-hub/build/$SHA'"
ROLL home-hub build "$SHA"      # the last line is the image ID: note it
ROLL home-hub preview "$SHA"    # read-only
```

**Verify:** the preview shows exactly these changes:

```diff
-Image=localhost/episteck-home-hub:<LIVE>
+Image=localhost/episteck-home-hub:<SHA>
-Network=pasta:-T,9933,-T,9930
+Network=pasta:-T,9933,-T,9930,-T,9941
+Environment=HOME_HUB_FINANCE_BASE_URL=http://127.0.0.1:9941
```

Another line means that the node's Quadlet has something the repo does not know, and `apply` would drop it. Stop.

**4b.** What a container of this image can reach, in a throw-away one `[CLAUDE]`:

```bash
PROBE "podman run --rm -i --network pasta:-T,9933,-T,9930,-T,9941 localhost/episteck-home-hub:$SHA"
```

**Verify:** nine `ok` and `probe: PASS`. The `401` on 9941 is the proof that matters: nft lets only the uid of `svc-home-hub` in, so the container's connections carry it. If a line fails, stop and return the output. Do not try another network setting (`deploy/home-hub/README.md`).

**4c.** Does the page accept the real answer of Finance? `[CLAUDE]` A field that breaks the contract would leave the owner with "Tus finanzas no responden ahora", so ask the page's parser first.

How it works: the running Finance image writes the answer from a copy of the database, with an allow-all stub in place of Home, as in step 4 of [finance-movements.md](finance-movements.md). A pipe takes it to the parser in a container of the new Hub image. Both containers have no network. The built image holds the parser only inside Next's bundles, so its source file is mounted from the build directory of 4a, the same file the image was built from. Its answer is one line, never a value.

`--log-driver none` is not optional: without it podman writes the answer, with every figure, to the node's journal.

```bash
NODE "$SHA" <<'SH'
set -u -o pipefail
cd /
as() { local u=$1; shift; sudo -n -u "$u" env "XDG_RUNTIME_DIR=/run/user/$(id -u "$u")" "$@"; }
FIN=$(as svc-finance podman inspect finance-api --format '{{.ImageName}}' </dev/null)
CONTRACT=/home/svc-home-hub/build/$1/apps/home-hub/src/integration/finance/finance-contract.ts
WORK=$(as svc-finance mktemp -d /tmp/finance-parse.XXXXXX </dev/null)   # mode 0700, owned by svc-finance
trap 'rm -rf "$WORK"' EXIT                                              # the copy holds real data: always removed
as svc-finance python3 -I - /srv/episteck/services/finance/data/finance.sqlite "$WORK/copy.sqlite" <<'PY'
import sqlite3, sys
src = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
dst = sqlite3.connect(sys.argv[2])
src.backup(dst)
dst.close()
src.close()
PY
as svc-finance tee "$WORK/payload.py" >/dev/null <<'PY'
import json, sys, time

sys.path.insert(0, "/srv/services/finance")  # python -I drops the working directory from the path
try:
    from app.authz import ANSWERED, BatchDecision, Decision
    from app.config import Settings
    from app.dashboard.service import DashboardService
    from app.store.repo import FinanceRepository

    class AllowAll:
        def __init__(self, actor):
            self.actor = actor

        def authorize(self, delegation, requirements):
            return BatchDecision(ANSWERED, self.actor, tuple(
                Decision(r.subject, r.domain, r.action, True, "stub") for r in requirements))

    settings = Settings.from_env()
    repo = FinanceRepository(settings.db_path, pepper=settings.pepper)
    with repo.connection() as conn:
        row = conn.execute("SELECT person_id FROM workspace_member WHERE workspace_id=? AND role='OWNER'",
                           (settings.workspace_id,)).fetchone()
    service = DashboardService(repo, AllowAll(row["person_id"]), settings.workspace_id,
                               description_rules=settings.description_rules,
                               default_help=settings.default_help_person)
    start = time.perf_counter()
    answer = service.dashboard("stub")
    print(f"dashboard elapsed={time.perf_counter() - start:.3f}", file=sys.stderr)  # the pipe takes only stdout
    sys.stdout.write(json.dumps(answer))
except Exception as error:  # the type only: a message can hold a value
    sys.exit(f"payload failed: {type(error).__name__}")
PY
as svc-finance podman run --rm --network none --log-driver none \
  -v "$WORK":/work:z -v /srv/episteck/services/finance/secrets:/secrets:ro,z \
  --env-file /srv/episteck/services/finance/config/finance.env \
  -e FINANCE_DB=/work/copy.sqlite -e FINANCE_SECRETS_DIR=/secrets -e FINANCE_PEPPER_FILE=/secrets/pepper \
  "$FIN" python -I /work/payload.py </dev/null \
| as svc-home-hub podman run --rm -i --network none --log-driver none --user 0 \
  -v "$CONTRACT":/parse/finance-contract.ts:ro "localhost/episteck-home-hub:$1" \
  node --experimental-strip-types --disable-warning=ExperimentalWarning --input-type=module -e '
import { parseFinanceDashboard } from "/parse/finance-contract.ts";
let text = "", field = "no-payload", ok = false;
for await (const part of process.stdin.setEncoding("utf8")) text += part;
if (text) field = "not-json";
try { ok = parseFinanceDashboard(JSON.parse(text), (path) => { field = path; }) !== null; } catch {}
console.log(ok ? "accepted" : `refused ${field}`);
process.exitCode = ok ? 0 : 1;
'
SH
```

(`--user 0` is `svc-home-hub` itself outside the container, so it can read its own file whatever the file's mode.)

**Verify:** two lines, `dashboard elapsed=<seconds>` (the read on its own, without the network) and `accepted`.

- `refused <path>`: the field of the contract that does not match, with `N` for a position in a list. Send the path to the developer and stop: nothing is live.
- `payload failed: <type>` and `refused no-payload`: Finance could not write the answer. Stop.

Then check that nothing stayed behind:

```bash
$SSH "sudo -n find /tmp -maxdepth 1 -name 'finance-parse.*' | wc -l"   # 0
```

Above `0` (the connection dropped in the middle): remove those directories, they hold a copy of the real database `[! OK]`:

```bash
NODE <<'SH'
set -eu
for dir in /tmp/finance-parse.??????; do
  id=${dir#/tmp/finance-parse.}
  [ -n "$id" ] && [ -d "$dir" ] || continue
  rm -rf -- "/tmp/finance-parse.$id"
done
echo "left: $(find /tmp -maxdepth 1 -name 'finance-parse.*' | wc -l)"   # 0
SH
```

**Rollback:** nothing runs on the image. Remove it and its build directory:

```bash
HUB "podman rmi localhost/episteck-home-hub:$SHA"
NODE "$SHA" <<'SH'
set -eu
[[ "${1:-}" =~ ^[0-9a-f]{40}$ ]] || { echo "STOP: no commit given, nothing removed"; exit 1; }
rm -rf -- "/home/svc-home-hub/build/$1"
[ ! -e "/home/svc-home-hub/build/$1" ] && echo "removed"
SH
```

## 5. Switch the Hub `[! OK]`

What it does: installs the Quadlet of 4a and restarts the Hub, so it is away for some seconds. Nobody has a Finance page yet.

```bash
ROLL home-hub apply "$SHA"      # prints the backup directory: note it, it is the rollback target
ROLL home-hub verify
```

`verify` does not look at 9941 or 9935. Do it by hand, now in the running container `[CLAUDE]`:

```bash
PROBE "podman exec -i svc-home-hub"
$SSH "curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9940/app/finance"   # 307, to the login
```

**Verify:** `verify: PASS`, nine `ok` and `probe: PASS`, `307`, `NRestarts=0`. On a phone, the Hub looks as before, without `Finanzas`.
**Rollback:** 9b.

## 6. The data is right `[TELEGRAM]`

The page shows what Finance knows, so the owner goes through this first (spec, "Step 0"). It changes nothing on the node.

Before the first question, count the watched accounts `[CLAUDE]`:

```bash
$SSH "cd /; sudo -n -u svc-finance python3 -I - /srv/episteck/services/finance/data/finance.sqlite" <<'PY'
import sqlite3, sys
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
print("watched accounts:", db.execute("SELECT COUNT(*) FROM account_watch").fetchone()[0])
PY
```

| Question to the owner | Where to see it | If not |
| --- | --- | --- |
| How many of your accounts receive family payments? | The same number as `watched accounts`, and Olin asks about, or matches, each payment that arrives there | [finance-i2-exchanges.md](finance-i2-exchanges.md), step 7, item 5 `[! OK]` |
| Does Olin know how much each pot holds, and in which account? | "¿cuánto guardo en cada pote y dónde está?" | Answer his open question about the pot; tell him where it is |
| Are all the debts apart from the exchanges there, in both directions? | "¿cuánto me deben y cuánto debo?" | "<alias> me debe <importe> aparte de los cambios" |
| Is the unpaid exchange that is kept for the family in its pot? | Olin does not show it as owed | "guárdalo en el pote de <alias>" |
| Does every bank answer? | "¿cuánto tengo?" shows no account as `desactualizado` or with an expired permission | Reconnect the bank |

**Verify:** the owner compares the debts per person with what they know and says that they are right. **Without that yes, stop here.** The Hub can stay as it is: nobody sees the page.

## 7. Name who has the page `[! OK]`

What it does: a drop-in beside the Hub's Quadlet names the person ids that get the menu entry and the page. It decides only that. Finance still refuses anybody who is not the owner of these finances. The ids stay on the node: never in the repo, a commit or the chat.

**7a.** Create the setting, empty (empty means nobody):

```bash
$SSH "cd /; sudo -n -u svc-home-hub bash -s" <<'SH'
set -eu
umask 077
D=/home/svc-home-hub/.config/containers/systemd/svc-home-hub.container.d
mkdir -p "$D"
[ -e "$D/finance.conf" ] || printf '[Container]\nEnvironment=HOME_HUB_FINANCE_PERSON_IDS=\n' > "$D/finance.conf"
ls -l "$D"
SH
```

**7b.** `[OWN TERMINAL]` The owner writes their person id after the `=`. With themselves selected in the Hub, it is what follows `?person=` in the address of any page. More than one: commas, no spaces, no quotes.

```bash
$SSH -t "cd /; sudo -n -u svc-home-hub nano /home/svc-home-hub/.config/containers/systemd/svc-home-hub.container.d/finance.conf"
```

**7c.** Check the shape before the restart `[CLAUDE]`. **A value that is not a list of ids stops the whole Hub from starting**, not only this page:

```bash
$SSH "sudo -n grep -cE '^Environment=HOME_HUB_FINANCE_PERSON_IDS=[A-Za-z0-9-]{1,64}(,[A-Za-z0-9-]{1,64})*$' /home/svc-home-hub/.config/containers/systemd/svc-home-hub.container.d/finance.conf"   # 1
```

**Verify:** `1`. `0`: back to 7b.

**7d.** Reload and look at the generated unit before restarting:

```bash
HUB "systemctl --user daemon-reload"
HUB "systemctl --user show svc-home-hub.service -p LoadState --value"                            # loaded
HUB "systemctl --user cat svc-home-hub.service | grep -c -- '--env HOME_HUB_FINANCE_PERSON_IDS='"  # 1
```

**Verify:** `loaded` and `1`. Otherwise do not restart: the Hub that is running goes on as it is. Do 9a without its restart.

```bash
HUB "systemctl --user restart svc-home-hub.service"
sleep 5   # the Hub needs some seconds to answer
ROLL home-hub verify
```

**Verify:** `verify: PASS`, `NRestarts=0`.
**Rollback:** 9a.

`ROLL home-hub` never reads, backs up or changes this drop-in. It stays through later rollouts and rollbacks of the Hub.

## 8. The owner's check, on their phone

**8a.** The page opens: `Finanzas` is between Inicio and Memoria, the six labels of the menu fit, `Resumen` shows its three cards and the first line of "Por resolver con Olin" without scrolling (a bank that sends no data comes before the questions), and each tab opens.

**8b.** Five figures, page against chat. The owner answers yes or no. **No figure goes into this repo, a commit or a chat with the agent.**

| # | On the page | Ask Olin | Question to the owner |
| --- | --- | --- | --- |
| 1 | `Cuentas`, the total | "¿cuánto tengo en total, en euros?" | Is Olin's figure the one after "En tus cuentas hay", and is the total what is left without the money that the same sentence names (the pots, and what people paid you ahead)? Without that sentence: are both the same? |
| 2 | `Deudas`, "Te deben" | "¿quién me debe y cuánto?" | Are they the same people, with the same amounts in the same currencies? |
| 3 | `Deudas`, "Tú debes" | "¿cuánto debo?" | Is it the same, per currency? |
| 4 | `Gastos`, `Este mes` | "¿cuánto gasté este mes?" | Olin answers per currency, the page in euros. If everything was in euros, are both the same? If not, is the page Olin's euros plus the rest at a believable rate? |
| 5 | `Cuentas`, one account of your choice | "¿cuánto hay en <cuenta>?" | Is it the same amount, in the account's own currency? The page writes the type of an account in Spanish ("ahorro"), Olin may write it as `SAVINGS`. |

The page rounds to whole euros where it writes `≈`. Ask both within some minutes and not around 06:20 or 18:20 UTC, when the banks are read.

**8c.** Somebody else: with another household member's login, the menu has no `Finanzas` and `/app/finance` says `Sin acceso`.

**8d.** The logs `[CLAUDE]`. They start again at each restart of the Hub:

```bash
HUB "podman logs svc-home-hub 2>&1 | grep -o 'finance[.]dashboard .*' | sort | uniq -c"
HUB "podman logs svc-home-hub 2>&1 | grep 'finance[.]' | grep -vcE 'finance[.]dashboard (outcome=[A-Z_]+|refused field=[A-Za-z_.]+)$'"   # 0
```

**Verify:** `outcome=READY` for the owner's visits, `outcome=DENIED` for 8c, no `refused` line, and `0`. A `refused field=<path>` is a contract error, as in 4c.

**The page is finished only when the owner says yes.** A no on any figure: 9a hides the page the same minute, and the developer gets the row number and the tab, not the figures.

## 9. Rollback `[! OK]`

In this order, as far as needed. The Hub goes first, so that it never calls a listener that is gone. The listener goes before the rule, or 9941 would be open to every local user.

**9a. Hide the page.** Enough when the page is wrong and the Hub is fine:

```bash
HUB "rm -f /home/svc-home-hub/.config/containers/systemd/svc-home-hub.container.d/finance.conf"
HUB "rmdir /home/svc-home-hub/.config/containers/systemd/svc-home-hub.container.d"   # refuses if another file is there: leave it
HUB "systemctl --user daemon-reload"
HUB "systemctl --user restart svc-home-hub.service"
HUB "systemctl --user cat svc-home-hub.service | grep -c HOME_HUB_FINANCE_PERSON_IDS"   # 0
sleep 5   # the Hub needs some seconds to answer
ROLL home-hub verify
```

**Verify:** `0`, `verify: PASS`, and the menu has no `Finanzas`. A page that is already open on a phone keeps what it shows until it is loaded again.

**9b. The previous Hub:**

```bash
ROLL home-hub rollback <backup directory of stage 5>
ROLL home-hub verify
```

**Verify:** the two sha256 lines are equal, `verify: PASS`, and the image is the one of stage 0.

**9c. The listener:**

```bash
NODE <<'SH'
set -euo pipefail
rm -f /etc/nginx/conf.d/episteck-finance-dashboard.conf
nginx -t
systemctl reload nginx
sleep 1
echo "9941 listeners: $(ss -ltnH 'sport = :9941' | wc -l)"
SH
```

**Verify:** `test is successful` and `0`.

**9d. The nft rule,** only after 9c. The backup goes back only if nobody changed the boot file since stage 2:

```bash
NODE "$SHA" "<backup directory of stage 2>" <<'SH'
set -euo pipefail
BOOT=/etc/episteck/nft/episteck-gateway.nft
[ -z "$(ss -ltnH 'sport = :9941')" ] || { echo "STOP: the listener is still there, do 9c first"; exit 1; }
cmp "$BOOT" "/var/lib/episteck/finance-path/$1/boot.nft" || { echo "STOP: the boot file changed after stage 2"; exit 1; }
install -m 0644 "$2/episteck-gateway.nft" "$BOOT"
systemctl restart episteck-gateway-nft.service
echo "nft rules: $(nft list table inet episteck_gateway | grep -c 'tcp dport')"
sha256sum "$BOOT"
SH
```

**Verify:** the rule count and the sha256 of stage 0. Never delete the table or flush the ruleset (`deploy/gateway/README.md`).

**Finance** stays as it is: without the listener nobody but nginx reaches its read. To take the read itself back, see the rollback of step 7 in [finance-household.md](finance-household.md).

## 10. Record

In a docs branch, after the owner's yes (or after a rollback). Dates, commits, image ids and checks only: no figures, names, person ids or addresses.

1. `docs/architecture/STATUS.md`, section "Olin Finance I2": the rows "The Hub's Finance page" and "Rollout record of the Finance page", and in the row "`GET /dashboard`" the words "reachable only by nginx until the page's path exists".
2. `docs/architecture/ROADMAP.md`: the heading and first line of "The Hub's Finance page".
3. The status line of this file.
4. What says "not deployed" or "not probed" today: the status of ADR-0019, "Finance dashboard path" in `deploy/gateway/README.md`, and the Finance entry and the VERIFY LIVE gate in `deploy/home-hub/README.md`.
