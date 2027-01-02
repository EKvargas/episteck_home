# Trips in Finance: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the owner marks the costs of a trip in the chat and sees one total per trip in the chat and on the page.

**Architecture:** two new immutable fact tables (`trip`, `trip_cost`) beside the household ledger, undone by `revocation`. A mark never ties or reclassifies anything: the value of a cost is computed at read time from the same interpretation and the same ECB rates as the spending figures. One module computes the trips, for the chat and for `GET /dashboard`.

**Tech stack:** Python 3.11, SQLite, FastAPI, FastMCP (`services/finance`); Next 16 / React 19 / TypeScript (`apps/home-hub`); Hermes skill and installer (`deploy/hermes`).

**Spec:** `docs/superpowers/specs/2027-01-01-finance-trips-design.md`

## Global constraints

- This repository is public: every name, amount, rate and date in code, tests, fixtures, screenshots and docs is synthetic. Use the names the tests already use ("Familiar B", "Viaje A").
- "A cost belongs to one trip at most."
- "Of an exchange, only the owner's lines without a note count (`exchange_own`). Lines with a note for someone stay family help. Other people's parts never count."
- "An exchange not paid yet can be marked. Its amount counts once the payment is posted; until then the trip says what is missing."
- "A cost has the same EUR value as in the spending figures. The months do not change."
- "Payments that are already something else (partner payment, transfer, pot, debt, family) are refused, and the answer says why."
- "Everything is proposed and confirmed like the other commands, and undone with `finance_reverse`. Facts are never edited."
- "exchanges are always "Bolívares"": the word of an exchange is never asked nor accepted.
- "The Hub accepts an answer without it, so Finance goes first."
- Money is `int` minor units plus a currency. Logs and refusals never carry labels, amounts or ids.
- Text the owner sees is Spanish, plain and short. Code, tests and docs are English.
- Nothing is pushed, merged or installed in this plan.

## Review focus

1. A marked payment that later becomes something else (tied to a debt, recognised as a transfer): it stops counting, and the trip says so. Never counted twice, never an error.
2. A marked exchange that is corrected or undone later: its value follows the correction; an undone one counts nothing and the trip says so.
3. One bank payment that paid several exchanges, of which only one is marked: only that exchange's own lines count, and the parts of all of them add up to the spending figure.
4. The same payment or exchange named twice in one request, or already in another trip: refused with the `T<n>-<k>` that holds it.
5. A payment or an exchange whose currency has no rate: the trip shows the amount as not valued instead of dropping it silently.

---

### Task 1: Trip facts and their value

**Files:**
- Modify: `services/finance/app/store/household_schema.py`, `app/store/household_repo.py`, `app/store/receivables_repo.py` (`REVOCABLE_TABLES`), `app/receivables/household_model.py`, `app/movements/model.py` (`HelpItem`), `app/movements/help.py`
- Create: `services/finance/app/receivables/trips.py` (writes and undo), `services/finance/app/movements/trips.py` (read-time value)
- Test: `services/finance/tests/test_trips.py`

**Interfaces produced:**
- Tables `trip(id, workspace_id, number, name, created_at)`, unique `(workspace_id, number)`; `trip_cost(id, workspace_id, trip_id, number, kind, target_id, word, created_at)`, unique `(trip_id, number)`, index on `target_id`. Both in `HOUSEHOLD_TABLES`, so they get the immutability triggers. `target_id` is the ROOT movement id or the exchange id.
- `household_model`: `TripCostKind` (`PAYMENT`, `EXCHANGE`); frozen `Trip(id, workspace_id, number, name, created_at)`; frozen `TripCost(id, workspace_id, trip_id, number, kind, target_id, word, created_at)`; `EXCHANGE_WORD = "Bolívares"`.
- `HouseholdRepository`: `insert_trip`, `insert_trip_cost`, `trip_by_ref(conn, ws, "T<n>")`, `trip_by_id`, `trip_by_name(conn, ws, name)` (by `normalize_alias`), `live_trips(conn, ws)` (by number), `trip_costs(conn, trip_id)` (live ones, by number), `trip_cost_by_ref(conn, ws, "T<n>-<k>") -> tuple[Trip, TripCost] | None`, `next_trip_cost_number(conn, trip_id)` (counts undone ones), `trip_cost_ref(conn, ws, kind, target_id) -> str | None` (the live cost of a live trip that holds it).
- `receivables/trips.py`: `add_costs(repo, conn, ws, trip_id: str | None, name: str | None, costs: Sequence[tuple[TripCostKind, str, str]], now) -> tuple[Trip, list[TripCost]]` creates the trip when `trip_id` is `None`; `undo_trip(repo, conn, ws, ref, reason, queue, now) -> dict` with the signature of the other handlers of `corrections.reverse`, for `T<n>` (revokes the trip and its live costs) and `T<n>-<k>`.
- `HelpItem.exchange_id: str | None = None` (new last field), set for every item that comes from an exchange line, funded or kept in a pot.
- `movements/trips.py`:
  - `payment_meaning(rx, conn, ws, visible, root, today, *, description_rules, default_help) -> tuple[Movement, Interpretation] | None`: loads the calendar month of the payment's day, as the spending figures do.
  - `trip_views(rx, conn, ws, visible, today, book, *, description_rules, default_help, loads=None) -> list[TripView]`; `loads` is a mapping `Period -> load_movements(...)` the caller already has, so the page does not load a month twice.
  - Frozen `TripView(trip, costs, total_eur_minor, unvalued)` and `CostView(cost, ref, day, currency, amount_minor, eur_minor, counts, missing, exchange_ref)`; `missing` is `None`, `"unpaid"` (exchange without a posted payment), `"not_own"` (the payment means something else now, or the exchange has no own line left), `"gone"` (undone, or not visible) or `"no_rate"`.
  - Order of trips: the newest day of its counted costs; without one, the newest day of any of its costs; without a day at all, `created_at`. The newest first, then the highest number.

- [ ] **Step 1: Write the failing tests** in `tests/test_trips.py`, with the `env` helpers of `tests/support.py` as `test_movement_links.py` and `test_dashboard_spending.py` use them. One test per line:
  - `test_a_payment_and_an_exchange_make_one_total`: an own EUR payment of 20000 and the owner's unnoted EUR part of a paid exchange add up in `total_eur_minor`.
  - `test_the_months_do_not_change`: `month_block(spend_items(...))` of the month is equal before and after marking.
  - `test_only_the_owners_lines_without_a_note_count`: an exchange with an owner line, an owner line noted for "Familiar B" and a line of another payer counts only the first.
  - `test_one_payment_for_two_exchanges_counts_the_marked_one`: and the parts of both equal the `exchange_own` sum.
  - `test_an_exchange_kept_in_a_pot_counts_in_usd_at_its_rate`.
  - `test_an_unpaid_exchange_is_missing_until_its_payment_posts`: `counts` false and `missing == "unpaid"` with the owner's USD; after the funding posts, it counts.
  - `test_a_payment_tied_later_stops_counting`: `missing == "not_own"`.
  - `test_an_undone_exchange_is_gone`, and `test_a_corrected_exchange_follows_the_correction`.
  - `test_a_currency_without_a_rate_is_not_valued`: `missing == "no_rate"`, currency listed in `unvalued`, total without it.
  - `test_a_cost_is_in_one_trip_only`: `add_costs` raises `ValidationError` with `{"reason": "in_trip", "ref": "T1-1"}`, also for the same target twice in one call (`{"reason": "repeated"}`).
  - `test_undoing_a_cost_frees_it` and `test_undoing_a_trip_frees_its_costs`; numbers are never reused.
  - `test_trip_facts_are_immutable`: UPDATE and DELETE raise, as in `test_household_store.py`.
  - `test_trips_come_newest_first`.
- [ ] **Step 2: Run them** (`python -m pytest tests/test_trips.py -q` in `services/finance`). Expected: they fail because the modules do not exist.
- [ ] **Step 3: Implement** the interfaces above. EUR values come from `RateBook.to_eur(amount, currency, day)` per spend item, so a cost equals its part of the month.
- [ ] **Step 4: Run** `test_trips.py`, `test_household_store.py`, `test_movements_summary.py`, `test_dashboard_spending.py`, `test_movements_service.py`, then the whole suite split over parallel processes. Expected: all pass.
- [ ] **Step 5: Commit** `feat(finance): add trips and what each one cost`.

### Task 2: Mark and read trips in the chat

**Files:**
- Create: `services/finance/app/receivables/trip_proposals.py`
- Modify: `app/receivables/commands.py` (`EFFECTS["trip_costs"]`, `Ctx.default_help: str | None = None`), `app/receivables/service.py` (`propose_trip_costs`, constructor gains `default_help`), `app/receivables/corrections.py` (`_FACT_REF`, handler `T`), `app/receivables/proposals.py` (`_fact`, branch `T`), `app/movements/service.py` (`trips`), `app/deps.py` (wiring), `app/api_receivables.py` and `app/api_movements.py` (routes, as for the other commands and reads), `app/mcp/receivables_tools.py`, the MCP module of `finance_movements`
- Test: `tests/test_trip_commands.py`, `tests/test_receivables_transport.py`, `tests/test_movements_transport.py`

**Interfaces:**
- Consumes Task 1.
- `finance_mark_trip(trip: str, new_trip: bool = False, payments: list[TripPayment] | None = None, exchanges: list[str] | None = None) -> dict`. `TripPayment` has the keys of `Payment` plus `word` (required). `trip` is a name or `T<n>`.
- `finance_trips(trip: str | None = None) -> dict`: without `trip`, one line per trip (`ref`, `name`, `total_eur`, number of costs, what is missing); with it, also every cost (`ref`, `word`, `date`, `amount`, `currency`, `eur`, `counts`, `missing`, `exchange_ref`). Amounts are formatted strings, like the other reads.
- The tool list grows from 22 to 24.

Rules the proposal follows:
- At least one cost, at most 20 in one call; unknown keys are refused as in `Payment`.
- An unknown trip without `new_trip` is refused with `{"reason": "unknown", "trips": [names]}`; `new_trip` with a name in use, with `{"reason": "exists"}`.
- A payment is found with `links.find_payment(ctx, conn, actor, payment, -1, taken, posted=True)`. Not posted yet, and no equal one of the named day that is: `{"reason": "pending"}`, whatever posted on other days. Its `payment_meaning` must be `Kind.OWN`; otherwise `{"reason": "not_own", "is": <the kind in lower case>}` plus its `ref` when there is one.
- An exchange must be live and have at least one owner line that counts as own; otherwise `{"reason": "no_own_part"}`.
- Already in a trip: `{"reason": "in_trip", "ref": "T<n>-<k>"}`.
- The payload holds ids and the shown amounts; "yes" checks them again and refuses with `changed()` when a payment posted with another amount, or when the owner's part of an exchange is another one.
- The echo: `{"type": "trip_costs", "trip", "trip_ref", "new_trip", "costs": [{"word", "date", "account", "who", "text", "amount", "currency"} | {"word", "exchange_ref", "delivered_on", "amount", "currency": "USD", "paid"}]}`.
- The result of "yes": `{"ok": true, "status": "recorded", "ref": "T<n>", "trip", "costs": ["T<n>-<k>"], "total_eur", "missing"}`.
- The undo echo of `T<n>` names the trip and how many costs it frees; of `T<n>-<k>`, the trip and the word.

- [ ] **Step 1: Write the failing tests**: one per rule above, one that nothing is written before "yes", one that a second "yes" does not write twice, one that `finance_trips` and the page's module give the same total, one that a caller who is not the owner is refused before anything is read, and the two tools in the contract tables of the transport tests (arguments, docstring rules, length limit).
- [ ] **Step 2: Run them.** Expected: they fail for the missing tools and command.
- [ ] **Step 3: Implement.** Tool docstrings follow the style of their neighbours: what it is for, what it is not for, and "Show the echo; then finance_resolve_pending with the owner's answer."
- [ ] **Step 4: Run** the new files, every `test_receivables_*` and `test_movements_*` file, then the whole suite in parallel. Expected: all pass.
- [ ] **Step 5: Commit** `feat(finance): mark and read trips in the chat`.

### Task 3: The card "Viajes"

**Files:**
- Modify: `services/finance/app/dashboard/service.py`, `apps/home-hub/src/integration/finance/finance-contract.ts`, `apps/home-hub/src/components/features/finance/{SpendingTab.tsx,FinanceTabs.tsx,finance-view.ts,finance.module.css}`, the page's synthetic fixture
- Create: `services/finance/app/dashboard/trips.py`, `apps/home-hub/src/components/features/finance/Trips.tsx`
- Test: `services/finance/tests/test_dashboard_trips.py`, `tests/test_dashboard_service.py`, `finance-contract.test.ts`, `finance-view.test.ts`, `apps/home-hub/e2e/finance.spec.ts`

**Interfaces:**
- `GET /dashboard` gains, in the order of `trip_views`:

```json
"trips": [{"ref": "T1", "name": "Viaje A", "total_eur_minor": 62000,
  "groups": [{"word": "Vuelos", "eur_minor": 40000, "count": 1, "exchange": false, "day": "2026-11-10"},
             {"word": "Bolívares", "eur_minor": 22000, "count": 3, "exchange": true, "day": null}],
  "missing": [{"word": "Bolívares", "reason": "unpaid", "exchange_ref": "C9", "currency": "USD", "amount_minor": 15000}],
  "unvalued": []}]
```

- `groups`: counted costs by word (case and accents ignored, first spelling shown), largest first; `day` only when the group is one payment. `missing` leaves out `"gone"` costs of undone exchanges.
- Contract type `Trip { ref; name; totalEurMinor; groups: TripGroup[]; missing: TripMissing[]; unvalued: string[] }`, `FinanceDashboard.trips: Trip[]`. No `trips` key reads as `[]`; a malformed one refuses the payload like any other field; an unknown `reason` reads as `'other'`.
- `<Trips trips={Trip[]} />`, drawn in `SpendingTab` right under the card "Lo que gastaste"; nothing when the list is empty.

What the card shows (the owner approved this mock-up):
- Title "Viajes"; the first trip's name with its total at the right (`approx`).
- One row per group: the word, its EUR at the right, a small line ("10 nov" for one payment, "3 pagos" for several, "Tu parte de 3 cambios" for exchanges) and a bar in proportion to the largest.
- One muted line per missing cost: for `unpaid`, "El cambio C9 (150 $) se suma cuando el pago salga de tu cuenta."; for the others, "«Hotel» ya no cuenta: ahora es otra cosa." or "«Hotel» no se puede pasar a euros."
- Older trips: one line each, name and total. No scrolling inside, no buttons.

- [ ] **Step 1: Write the failing tests**: Finance block (grouping, order, missing, a month loaded once, an empty list without trips); contract (absent key, each malformed field, unknown reason); view helpers (small lines, singular and plural, bar shares, missing sentences); one e2e test for the card at phone width without horizontal scroll and one without trips where no card is drawn.
- [ ] **Step 2: Run them.** Expected: they fail for the missing block and component.
- [ ] **Step 3: Implement** with the existing card, rows and bar styles.
- [ ] **Step 4: Verify.** Finance suite in parallel; in `apps/home-hub` unit tests, lint, `tsc`, server-boundary, build, startup-config and the finance e2e specs as `apps/home-hub/package.json` defines them (`tsc` and server-boundary one after the other; startup-config after the build). Look at a phone-width screenshot of the card.
- [ ] **Step 5: Commit** `feat(finance): show what each trip cost on the page`.

### Task 4: Olin's skill, the installer and the runbook

**Files:**
- Modify: `deploy/hermes/home-agent/skills/olin-finance/SKILL.md` (version 2.4.0), `deploy/hermes/install-olin-finance.sh` (`expect 24`), `deploy/hermes/tests/test_olin_finance_skill.py`, the "expect 22" lines of `docs/runbooks/finance-household.md` and `finance-movements.md`, `docs/architecture/DATA_OWNERSHIP.md` (one line), `docs/runbooks/finance-hub.md` (Hub release order)
- Create: `docs/runbooks/finance-trips.md`

What the skill says:
- "cuánto me costó el viaje", "los gastos de …": `finance_trips`. Every figure comes from its result; what is missing is said in plain words.
- "esto es del viaje a …": `finance_mark_trip`, several costs in one call. A new trip only when the owner wants one. Dates and amounts come from the owner or from `finance_movements`, never guessed. The word is the owner's own; for exchanges it is never asked.
- The echo lists every cost with its amount; then the three buttons as for the other commands.
- One Spanish answer per refusal: `unknown`, `exists`, `pending`, `not_own`, `no_own_part`, `in_trip`.
- The months do not change, and the skill says so when asked.

The runbook: backup, Finance image, skill and tool count, Hub image, in that order; the check of each step and its way back. Commands are those of `finance-movements.md` and `finance-hub.md`, referenced instead of copied. No figures, names or addresses.

- [ ] **Step 1: Write the failing tests** in `test_olin_finance_skill.py`, in the style of its neighbours: both tools in the tool list, arguments equal to the tool's signature, each refusal reason mentioned, the installer's count equal to the number of listed tools.
- [ ] **Step 2: Run them.** Expected: they fail.
- [ ] **Step 3: Write** the skill, the installer line and the docs.
- [ ] **Step 4: Run** `python -m pytest deploy/hermes/tests -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(finance): teach Olin about trips`.
