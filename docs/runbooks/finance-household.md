# Runbook: pots and other debts on Nuremberg

**Status:** run on 2026-12-31 (image `408ecc8`, skill 2.2.0, together with the movements release). `FINANCE_DEFAULT_HELP_PERSON` is not set (optional, step 2); the chat checks of step 4 were not run by the agent. Step 7 (the Finance page's read) also run on 2026-12-31: image `9b5e9a8`, skill 2.3.0. Its rate count is closed: the 18:23 UTC sync of that day ended with exit 0, `integrity: ok`, 63 ECB rate days and 303 market rate days, and every other count was unchanged except the new movements. The sync had been failing since 28 December because of one bank connection, which answered again in this run. **Node:** `episteck-node1` (Nuremberg). **Date written:** 2026-12-31.
**Prerequisite:** I2 is live ([finance-i2-exchanges.md](finance-i2-exchanges.md), every step). `SHA` is a `main` commit that contains the movements PRs, the household ledger and Olin skill 2.2.0.

One-sentence summary: released in one image with the movements release ([finance-movements.md](finance-movements.md)): back up, set one private setting, run that runbook's steps with this `SHA`, then check the new things.

## What changes

- **Four new tables:** `pot_move`, `other_debt`, `other_debt_entry`, `movement_link`. The API and MCP create them at start. No existing table is altered.
- **Five new chat tools**, each a proposal the owner confirms: `finance_keep_in_pot`, `finance_pay_from_pot`, `finance_set_pot_place`, `finance_record_debt`, `finance_debt_entry`. With the movements tools the MCP server lists 22; with trips, released later ([finance-trips.md](finance-trips.md)), 24.
- **Reads:** an exchange kept in a pot has status `POT`; the debts view adds `other_debts`; bank payments tied to a pot or a debt are no longer the owner's own income or spending.
- **Help:** the owner's share of a kept exchange counts in USD, and `FINANCE_DEFAULT_HELP_PERSON` names whom a line without a note was for.
- **Olin skill 2.2.0.**

## Who runs what

Markers and helpers (`SSH`, `STEP`, `HSTEP`, `SHA`, `PREV_SHA`, `PYRO`) are those of [finance-movements.md](finance-movements.md), "Who runs what". `[OWN TERMINAL]`: a personal identifier is typed, never through the chat.

Every step that changes the server needs the owner's permission, asked before that step: the backup and build (1), the private setting (2), the install and skill (3) and any rollback (6). The `[CLAUDE]` checks only read.

## 1. Back up and build `[! OK]`

Step 1 of [finance-movements.md](finance-movements.md): it starts the backup, then builds by `SHA`. Then check that the backup succeeded:

```bash
$SSH "systemctl show -p Result --value episteck-backup.service"   # success
```

**Verify:** `success`. Anything else: stop; do not release without a backup of the database.

## 2. The default help person `[OWN TERMINAL]` (optional)

What it does: "Optional setting: the default help person" in [finance-movements.md](finance-movements.md). The name is private: it goes in the server's `finance.env` only, never in the repo, a commit or a chat with Claude. Set it before the install, which starts the containers that read it:

```bash
$SSH -t "sudo -n -u svc-finance nano /srv/episteck/services/finance/config/finance.env"
# add one line, without quotes:  FINANCE_DEFAULT_HELP_PERSON=<alias>
```

**Verify (`[CLAUDE]`, prints a count only):**

```bash
$SSH "sudo -n grep -c '^FINANCE_DEFAULT_HELP_PERSON=.' /srv/episteck/services/finance/config/finance.env"   # 1
```

**Rollback:** delete the line and restart the API and MCP (`STEP install` of the image they run).

## 3. Install, skill and timing `[! OK]`

Steps 2, 3 and 4 of [finance-movements.md](finance-movements.md): install the image, reinstall the skill (note the backup path it prints), time the movements tools on a copy.

**Verify:** as written there; `HSTEP verify` prints `finance tools listed: 24 (expect 24)` (22 both times for a commit without trips), and the job `olin-finance-pending` is still listed.

Then check the tables, read-only `[CLAUDE]`:

```bash
PYRO <<'PY'
import sqlite3, sys
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
new = ('pot_move', 'other_debt', 'other_debt_entry', 'movement_link', 'trip', 'trip_cost')
found = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
print("new tables:", len(found & set(new)), "of", len(new))
print("integrity:", db.execute("PRAGMA integrity_check").fetchone()[0])
PY
```

**Verify:** `new tables: 6 of 6` and `integrity: ok` (`trip` and `trip_cost` come with trips: `4 of 6` for a commit without them). Otherwise go to step 6.

## 4. Checks through the chat `[TELEGRAM]`

First step 5 of [finance-movements.md](finance-movements.md). Then, in your private chat with Olin. Answer each echo with "Cancelar" unless it is something real you want recorded.

1. "¿cuánto me deben en total?". Exchange debts per currency; other debts apart (none yet); no single total.
2. "<alias> me debe <importe> aparte de los cambios". Olin asks what is missing (currency, how it was paid), then echoes a debt apart.
3. With an open exchange: "guárdalo en el pote de <alias>". For an unknown pot Olin asks before creating one. The echo says the partner is not paid and nobody's debt changes.
4. "saca <importe> del pote de <alias>" once a real pot exists. Olin asks how it was paid and, by bank, the date and the account.
5. "¿cuánto ayudé a <alias> este año?". With step 2 set, lines without a note count for that person.

**Verify:** nothing is written before your yes; figures come with their currency and are never summed across currencies.

## 5. Census `[CLAUDE]`

Step 6 of [finance-movements.md](finance-movements.md).

## 6. Rollback `[! OK]`

**Tell the owner first:** the previous image ignores the new tables. Nothing is deleted, and all of it shows again after rolling forward, but until then:

- An exchange kept in a pot shows as owed again: open, and owed to the partner, while its money still sits in the pot's balance. The bank match may link a partner payment to it. Do not pay, correct or reverse it on the previous image.
- Debts apart from the exchanges do not show.
- If the previous image has the movements tools, bank payments tied to a pot or a debt count again as the owner's own.
- What was taken from a pot stays taken from its balance.
- The previous image may ask whether a kept exchange was paid ("¿Ya lo pagaste?"). The owner answers "Aún no", never with a payment.

Close the open confirmations first, while the new image still runs: ask Olin what is pending, and answer or cancel each one. On the previous image a "yes" to a pot or debt command answers `internal_error` and nothing is written.

Count the live kept exchanges first:

```bash
PYRO <<'PY'
import sqlite3, sys
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
print("live kept exchanges:", db.execute(
    "SELECT COUNT(*) FROM pot_move m WHERE m.kind='KEEP' AND NOT EXISTS "
    "(SELECT 1 FROM revocation v WHERE v.table_name='pot_move' AND v.target_id=m.id)").fetchone()[0])
PY
```

Above `0`, the owner chooses: leave them and keep the warning above, or undo them in the chat while the new image still runs ("deshaz W<n>") and keep them again later.

Then step 7 of [finance-movements.md](finance-movements.md): its `PARTNER_SIDE` check, then Hermes first, then the image. The data is not restored from the backup: that would lose everything recorded since.

**After rolling forward again:** ask Olin for the exchanges. A kept one that was paid in the meantime shows as `PAID` and still names its pot: undo its `W<n>`, or its `F<n>` if that payment was not for it. Until one of them is undone, the owner's part counts twice in the summary, in EUR and in USD.

## 7. Later release: the Finance page's read `[! OK]`

`GET /dashboard`, the one owner-only read for the Hub's Finance page, with Olin skill 2.3.0. The page itself is released later. `SHA` is a `main` commit that contains the read; `PREV_SHA` is the image the units run now (`408ecc8` after the release above). One new table, `market_rate` (additive; no existing table is altered). No new setting and no new chat tool.

1. Step 1 (backup and build) with the new `SHA`, and check that the backup succeeded.
2. Step 3 (install, skill and timing), without step 2: nothing changes in `finance.env`. `HSTEP verify` prints the count of step 3.
3. Smoke check, without a session:

```bash
$SSH "sudo -n runuser -u www-data -- curl -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:9935/dashboard"   # 401
```

4. After the next sync (06:20 or 18:20 UTC) has finished, count the rates `[CLAUDE]`. The sync stores today's ECB rates first, then reads the banks and matches, and as its last steps stores 90 days of ECB rates and the parallel rate. A failing feed is a warning in the unit's log and does not fail the sync.

```bash
PYRO <<'PY'
import sqlite3, sys
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
print("market rate days:", db.execute("SELECT COUNT(*) FROM market_rate").fetchone()[0])
print("ECB rate days:", db.execute("SELECT COUNT(DISTINCT date) FROM fx_rate").fetchone()[0])
print("integrity:", db.execute("PRAGMA integrity_check").fetchone()[0])
PY
```

**Verify:** `401`; then `market rate days` above 0, `ECB rate days` 60 or more and `integrity: ok`.

**Rollback:** the previous image and its skill, Hermes first, as in step 7 of [finance-movements.md](finance-movements.md) with `PREV_SHA` (its `PARTNER_SIDE` count is not needed here: both images know that role). The previous image ignores the new table; no data is restored.
