# Runbook: trips in Finance and on its page

**Status:** prepared, not run. **Node:** `episteck-node1` (Nuremberg). **Date written:** 2027-01-01.
**Prerequisite:** the Finance page is live ([finance-hub.md](finance-hub.md), every stage). `SHA` is a `main` commit that contains trips and Olin skill 2.4.0.
**Design:** `docs/superpowers/specs/2027-01-01-finance-trips-design.md`.

One-sentence summary: back up, then release the Finance image, Olin's skill and the Hub image, in that order, with the steps of the runbooks that already describe each one.

## What changes

- **Two new tables:** `trip` and `trip_cost`. The API and MCP create them at start. No existing table is altered.
- **Two new chat tools:** `finance_mark_trip`, a proposal the owner confirms, and `finance_trips`, read-only. The MCP server lists 24.
- **`GET /dashboard`** adds `trips`. The page shows them in the tab Gastos, which now shows one card at a time: "Meses", "Viajes" or "Familia".
- **Olin skill 2.4.0.**
- No new setting, port, nginx or nft change. No month, debt or balance changes.

**Why this order.** The skill needs the new tools, and the new page needs the new answer. The page that runs today ignores `trips`, and the new page accepts an answer without them, so no step in between breaks the page.

## Who runs what

Markers: `[! OK]` changes the node, `[CLAUDE]` only reads, `[TELEGRAM]` is the owner's own chat with Olin. Each `[! OK]` step needs the owner's permission, asked before that step. A check that does not give the expected output stops the release: run that step's rollback.

Steps 1 to 3 use the helpers of [finance-movements.md](finance-movements.md), "Who runs what" (`SSH`, `STEP`, `HSTEP`, `SHA`, `PREV_SHA`, `PYRO`). Step 4 uses those of [finance-hub.md](finance-hub.md), "Who runs what" (`ROLL`, `HUB`, `PROBE`), in a window of its own. `PREV_SHA` is the Finance image that the units run now. Note the Hub's live image too: the two can differ.

## 1. Back up and build `[! OK]`

Step 1 of [finance-household.md](finance-household.md): the backup, the build by `SHA`, and the check that the backup succeeded.

Before going on, note how long the page takes to open today (step 5, "How long the page takes").

**Verify:** as written there. Without a backup that says `success`, do not release.
**Rollback:** nothing to undo: nothing runs on the new image yet.

## 2. The Finance image `[! OK]`

Step 2 of [finance-movements.md](finance-movements.md). Then, read-only `[CLAUDE]`: the table check in step 3 of [finance-household.md](finance-household.md), and the smoke check of its step 7.

**Verify:** both containers run on `SHA`; `new tables: 6 of 6` and `integrity: ok`; `401`. The Finanzas page still opens, as before.
**Rollback:** `STEP install "$PREV_SHA"`, then `STEP verify`. Alone it is enough only before step 3.

## 3. The skill and the tool count `[! OK]`

Steps 3 and 4 of [finance-movements.md](finance-movements.md): reinstall the skill, noting the backup path it prints, and time the tools on a copy.

**Verify:** the skill matches the commit, `finance tools listed: 24 (expect 24)`, `olin-finance-pending` is still listed, and the timing lines are as written there.
**Rollback:** item 1 of step 7 of [finance-movements.md](finance-movements.md): the skill of `PREV_SHA` comes back. Never `HSTEP rollback`.

## 4. The Hub image `[! OK]`

Stages 0, 4 and 5 of [finance-hub.md](finance-hub.md): read the starting state, build and test the image, switch. Stages 2, 3 and 7 are not repeated: the lock, the listener and the setting stay as they are.

Four checks read differently this time:

- 0: only its first two blocks, the image and what else would go live. The table of the node describes the first install, before the listener and the rule.
- 4a: the preview shows only the `Image=` line.
- 4c: the answer comes from the Finance image of step 2, so `accepted` also covers `trips`.
- 5: on the owner's phone, `Finanzas` is still in the menu.

**Verify:** as written there, and the tab Gastos opens on "Meses". "Viajes" shows once a trip has a cost.
**Rollback:** 9b of [finance-hub.md](finance-hub.md), with the backup directory that this stage printed.

## 5. Checks with the owner `[TELEGRAM]`

Answer each echo with "Cancelar" unless it is a real cost of a real trip.

1. "¿cuánto me costó el viaje?", with no trip yet. Olin says that there is none, and gives no figure.
2. "los vuelos del <fecha> son del viaje a <lugar>, y mis bolívares de <mes> también". Olin asks what is unclear in one message, and whether to create the trip. One echo lists every cost with its amount.
3. After a real yes: "¿cuánto me costó el viaje?". The total is the one under "Viajes" on the page, which rounds to whole euros. What is not counted yet is said in plain words.
4. "¿cuánto gasté en <mes>?", for the month of one of those costs. The same figures as before the yes.
5. "quita <palabra> del viaje". The echo names that cost and says that no payment changes.

**How long the page takes.** Every opening of the page is one `GET /dashboard`. Since this release it also loads the older months that have a marked payment, so it can take longer. No runbook times that read on the server, and nothing logs its duration. Look at two things, before step 2 and again after the first real trip, best one with an old payment `[CLAUDE]`:

- the seconds from the tap on `Finanzas` until the page shows, on the owner's phone, twice;
- the first command of 8d of [finance-hub.md](finance-hub.md). The Hub waits 4 seconds for Finance. Longer shows as `outcome=SERVICE_UNAVAILABLE`, and the page says that the finances do not answer.

**Verify:** each answer as described; the page opens about as fast as before, with `outcome=READY` only. Clearly slower: tell the developer, with the number of trips and how old the oldest marked payment is, never the figures.
**Rollback:** a wrong mark is undone in the chat ("borra ese viaje"). Anything else: step 6.

## 6. Rollback `[! OK]`

**Tell the owner first:** the trips disappear from the chat and the page. Nothing is deleted: they show again after rolling forward. No other figure changes.

Close the open confirmations of trips first, while the new image still runs: ask Olin what is pending, and answer or cancel each one. On the previous image a "yes" to one of them answers `internal_error` and nothing is written.

Then the reverse order, as far as needed:

1. The Hub: the rollback of step 4. Enough when only the page is wrong.
2. The skill, before the image: it lists the new tools, so the image alone would hide Olin's skill. The rollback of step 3.
3. The Finance image: the rollback of step 2. The data is not restored from the backup: that would lose everything recorded since. The previous image ignores the two tables.

**Verify:** the verify lines of each step with the previous commits. The count is the one the previous skill's `HSTEP verify` expects.
**Rollback:** forward again from step 2.

## 7. Record

In a docs branch, after the owner's yes or after a rollback: the status line of this file, and trips in `docs/architecture/STATUS.md`. Dates, commits, image ids and checks only: no figures, names, person ids or addresses.
