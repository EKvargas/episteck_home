# Finance Hub 2: One Read for the Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `GET /dashboard` returns, under one authorization, everything the Finance page shows, with figures identical to the chat's; and the sync stores a daily parallel dollar rate and past ECB rates.

**Architecture:**
- A new package `app/dashboard/` composes existing functions (`compute_overview`, `receivables_view`, `other_debts_view`, `views.exchanges`, movement interpretation, `help_items`) and adds only what they lack: the total without other people's money, the trend, EUR conversion per day, the rate comparison.
- `DashboardService` opens one read connection, authorizes like `MovementsService` (owner only) and writes nothing.
- Two public feeds are read by `finance-sync`, never by a request.

**Tech Stack:** Python 3.11, FastAPI, httpx, SQLite (WAL), pytest.

**Spec:** `docs/superpowers/specs/2026-12-30-finance-hub-design.md`, sections "One read", "Money rules", "Parallel rate", "Page and chat".

Requires plan 1 (`…-1-ledger.md`). Plan 3 consumes the JSON below.

## Global Constraints

- All Global Constraints of plan 1 apply: public repo and synthetic data, Python 3.11 with the lock file, additive schema, no ids/IBANs/hashes in results, logs with kinds and counts only, commit identity and trailer, and its test command.
- Read only: no `write_tx`, no `bind_shown`, no `command_log`, no connector call in a request.
- Original amounts are never added across currencies. EUR figures are approximate and named `eur_minor`. VES is never valued. The parallel rate never values money.
- A foreign amount becomes EUR per item, `ROUND_HALF_EVEN` to the cent, and everything else adds integers; the one exception is the accounts total, which must be `overview._valuation`'s own figure.
- No new dependency.

## Review Focus

1. A bank with no balance yet, or a new account opened last week: the total still shows, and the trend starts where every account has data instead of jumping. Test in Task 3.
2. Money held in a pot whose place is unknown or is cash abroad: it stays in the total and the row says why. Never subtracted silently. Test in Task 3.
3. 1 January: "this month", the two months before (last year) and "this year" all come out right from one load. Test in Task 2.
4. The parallel feed returns an empty list, HTML, or a value 10 times too large: nothing stored, the bank sync still succeeds. Test in Task 1.
5. Opening the page between a chat question and its answer: the answer still refers to the same options. Test in Task 5.

## The JSON

`M` is `{"amount_minor": int, "amount": "123.45"}`. Dates are `YYYY-MM-DD`. Every list is ordered as described.

```jsonc
{
  "ok": true, "as_of": "<iso datetime>", "today": "2026-11-20", "last_sync_at": "<iso>|null",
  "have": {
    "total_eur_minor": "0|null", "in_accounts_eur_minor": "0|null", "rate_date": "…|null", "stale_rates": false,
    "unvalued": ["VES"],
    "accounts": [{"name", "currency", "type", "amount_minor|null", "amount|null", "eur_minor|null",
                  "as_of|null", "status", "stale"}],
    "held": [{"label", "kind": "POT|PREPAYMENT", "currency", "amount_minor|null", "amount|null",
              "eur_minor|null", "place|null", "subtracted": true,
              "reason": "null|unknown_balance|unknown_place|cash_abroad|advanced|no_rate"}]
  },
  "history": [{"day", "eur_minor", "complete": true}],
  "debts": {
    "owed_to_me": [{"label", "currency", "total_minor", "total", "eur_minor|null",
                    "exchanges": {"amount_minor", "amount", "count", "oldest_on|null"},
                    "other": [{"ref", "left_minor", "left", "started_on", "monthly|null", "ends_on|null", "note|null"}]}],
    "i_owe": [ /* same shape */ ],
    "totals": {"owed_to_me": [{"currency", "total_minor", "total", "exchanges_minor", "other_minor"}], "i_owe": []},
    "to_fix": [{"exchange_ref", "counterparty"}]
  },
  "pots": [{"label", "currency", "balance_minor|null", "balance|null", "place|null", "advanced": false,
            "moves": [{"on", "kind": "IN|OUT|START", "amount_minor", "amount", "what": "…|null", "ref"}]}],
  "rates": {"source": "dolarapi:paralelo", "month": "2026-11", "average_diff_pct": "1.8|null",
            "exchanges": [{"ref", "on", "own": "1100.00", "market": "1115.64|null", "market_on|null", "diff_pct": "-1.4|null"}]},
  "spending": [{"month": "2026-11", "from", "to", "own_eur_minor", "help_eur_minor", "total_eur_minor",
                "income_eur_minor", "net_eur_minor", "unvalued": [],
                "by_currency": [{"currency", "own": M, "help": M, "income": M}],
                "daily": [{"day", "total_eur_minor"}], "incomplete_reasons": []}],
  "help_year": {"year": 2026, "from": "2026-08-01", "total_eur_minor": 0,
                "people": [{"label", "eur_minor", "by_currency": [{"currency", "amount_minor", "amount"}]}]},
  "open_items": [{"code": "P7|null", "kind", "facts": {}}]
}
```

- `have.total_eur_minor` and `have.in_accounts_eur_minor` are `null` when no account can be valued.
- `accounts[].status`: `FRESH`, `STALE`, `REAUTH_DUE`, `REAUTH_REQUIRED` or `NO_DATA`.
- `held` and `pots` can have two rows for one pot, one per currency; an active fund always has a USD row. `held[].amount_minor`, `held[].eur_minor` and `pots[].balance_minor` are negative for an advanced pot. A zero amount has `subtracted: true` and no `reason`, and may have no `place`; its `eur_minor` is `null` in a currency without a rate.
- `place` is an account name as in `accounts[].name`, the literal `CASH_ABROAD`, or `null`.
- A pot move of kind `START` keeps its sign and may be negative or zero; every other kind is positive.
- `exchanges.oldest_on` is `null` when nothing of the row comes from the ledger. An opening balance gives an amount with `count: 0`, and `oldest_on` is the day it was stated.
- `monthly` and the amounts in `facts` are text only, in the currency named beside them (`monthly`: the row's `currency`; `facts.usd`: USD). `LINK_FUNDING.amount` is in EUR and has no currency field.
- `CONNECTION` `facts.status`: `REAUTH_REQUIRED`, `FAILING`, `REAUTH_DUE` or `STALE`. `last_success_on` is `null` for a bank that never answered. Any other fact can be `null` too.
- `incomplete_reasons`: `in_progress`, `history_starts_late`, `account_stale`, `hidden_accounts`, `exchanges_without_split`.

## File Structure

| File | Responsibility |
|---|---|
| `app/connectors/dolarapi.py` (new) | Read and validate the parallel history |
| `app/connectors/ecb.py`, `app/sync.py`, `app/store/{db,repo}.py` | 90-day backfill, `market_rate`, rate reads |
| `app/movements/load.py` (new) | The loader that `MovementsService` uses today, shared |
| `app/dashboard/convert.py` | `RateBook`: which ECB rate applies on a day |
| `app/dashboard/{have,debts,spending,rates}.py` | One block each, pure functions over loaded data |
| `app/dashboard/service.py` | Authorize, load once, compose |
| `app/api_dashboard.py`, `app/deps.py`, `app/main.py`, `app/api.py` | The route |

---

### Task 1: Parallel rate and past ECB rates

**Files:**
- Create: `app/connectors/dolarapi.py`; Test: `tests/test_dolarapi.py`
- Modify: `app/connectors/ecb.py`, `app/sync.py`, `app/store/db.py` (table beside `fx_rate`), `app/store/repo.py`; Test: `tests/test_ecb.py`, `tests/test_sync.py`

**Interfaces:**
- Produces:
  - table `market_rate(date TEXT, currency TEXT, source TEXT, rate TEXT, PRIMARY KEY(date, currency, source))`
  - `DOLARAPI_URL = "https://ve.dolarapi.com/v1/historicos/dolares/paralelo"`, `SOURCE = "dolarapi:paralelo"`
  - `class DolarApiRates: __init__(self, *, transport: httpx.BaseTransport | None = None)`, `fetch() -> list[tuple[date, Decimal]]`
  - `refresh_market_rates(repo: FinanceRepository, fetcher: DolarApiRates) -> int` — rows added, never raises
  - `FinanceRepository.store_market_rates(currency: str, source: str, rows: Sequence[tuple[date, Decimal]]) -> int`; `.market_rates(currency: str, source: str) -> list[tuple[date, Decimal]]`; `.fx_rates(currency: str) -> list[tuple[date, Decimal]]` — both oldest first; `.oldest_fx_date() -> date | None`
  - `ECB_HISTORY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml"`, `parse_history_xml(data: bytes) -> list[tuple[date, dict[str, Decimal]]]`, `backfill_rates(repo, fetcher: EcbRates, today: date) -> int`
  - `SyncEngine(..., market: DolarApiRates | None = None)`

Rules: a feed row is `{"fuente": "paralelo", "promedio": 1115.63, "fecha": "2026-12-30"}`, parsed with `parse_float=Decimal`; other `fuente` values are ignored. A stored day is never changed; a different value for it is ignored. Refuse a value that is not positive, dated after today, or more than 30 % away from the previous accepted day, unless that day is more than 7 days older. The ECB backfill runs when the oldest stored rate is later than `today - 85 days`, and skips days already stored. The request sends the default `httpx` headers and no query.

- [ ] **Step 1: Write the failing tests**

```python
def test_fetch_reads_paralelo_rows_as_exact_decimals():
    assert _api(ROWS).fetch() == [(date(2026, 11, 13), Decimal("100.50")), (date(2026, 11, 14), Decimal("101"))]

@pytest.mark.parametrize("body", [b"[]", b"<html>", b'{"a":1}', b'[{"fuente":"paralelo","fecha":"x","promedio":1}]'])
def test_a_bad_body_stores_nothing_and_never_raises(repo, body):            # Review Focus 4
    assert refresh_market_rates(repo, _api_raw(body)) == 0

def test_jumps_over_30_percent_and_non_positive_are_refused(repo):
    # 100, 131 (refused), 0 (refused), 129 -> stored days 1 and 4
def test_a_jump_after_a_gap_of_more_than_7_days_is_accepted(repo): ...
def test_a_stored_day_never_changes(repo): ...
def test_ecb_backfill_runs_once_and_keeps_existing_days(repo): ...          # second call returns 0 and makes no request
def test_sync_succeeds_when_both_feeds_fail(repo): ...                      # report.any_failed is False
def test_the_request_carries_nothing_about_the_owner(): ...                 # url equals DOLARAPI_URL, empty query, no cookie or authorization header
```

- [ ] **Step 2: Run** `T tests/test_dolarapi.py tests/test_ecb.py tests/test_sync.py` — expected: new tests fail.
- [ ] **Step 3: Implement.** `run` calls the ECB refresh; `refresh_history` calls the backfill, then the market refresh, and `main` calls it after the matcher, as the last step; `main` passes the real fetchers.
- [ ] **Step 4: Run** the same command — expected: all pass.
- [ ] **Step 5: Commit** `feat(finance): store the parallel dollar rate and past ECB rates`

### Task 2: Spending by month and help this year

**Files:**
- Create: `app/movements/load.py`, `app/dashboard/__init__.py`, `app/dashboard/convert.py`, `app/dashboard/spending.py`
- Modify: `app/movements/service.py` (use the loader; behaviour unchanged)
- Test: `tests/test_dashboard_spending.py`

**Interfaces:**
- Consumes: `repo.fx_rates`; plan 1's `help_items(..., default_help)`.
- Produces:
  - `load_movements(repo, rx, conn, ws, visible, lo: date, hi: date, today: date, *, description_rules: bool, default_help: str | None)` — returns today's `_load` tuple `(interp, rows, helps, history)`
  - `incomplete_reasons(span: Period, today: date, listed: Sequence[dict], unsynced_empty: bool, hidden: int, without_split: bool) -> list[str]`, moved from `summary`
  - `class RateBook: __init__(self, rates: Mapping[str, Sequence[tuple[date, Decimal]]])`; `per_eur(currency, day) -> Decimal | None`; `to_eur(minor: int, currency: str, day: date) -> int | None`. EUR is itself; VES and unknown currencies are `None`; the last rate on or before the day, else the earliest one.
  - `@dataclass(frozen=True) SpendItem(day: date, currency: str, amount_minor: int, group: str, about: str | None, known: bool)`; `group` is `own`, `help` or `income`; `about` is the label or note of a help item, `known` whether it is a counterparty
  - `spend_items(rows, interp, helps, person_labels: Collection[str]) -> list[SpendItem]`
  - `month_block(items, span: Period, today: date, book: RateBook, reasons: list[str]) -> dict`; `help_year_block(items, year: int, start: date, book: RateBook) -> dict`

Rules: `own` is own bank spending plus `exchange_own`; `help` is Zelle help, `exchange_help` and `forgiven`; only BOOKED rows. `total = own + help`, `net = income − total`. `daily` has one cumulative point per day from the 1st to the last day, or to today; its last value equals the total. An amount that cannot be valued is left out of the EUR figures and its currency is listed in `unvalued`. People are ordered by EUR, highest first; notes that name no known person are summed in one last row labelled `Otros`; zero totals are dropped. `from` is the later of 1 January and the first day of history.

- [ ] **Step 1: Write the failing tests**

```python
def test_month_figures_equal_the_chat_summary_per_currency(env):
    chat = {c["currency"]: c for c in env.movements.summary(DELEG, "2026-11")["currencies"]}
    for row in month["by_currency"]:
        block = chat[row["currency"]]
        assert row["income"]["amount_minor"] == block["income"]["amount_minor"]
        assert row["help"]["amount_minor"] == block["family_help"]["amount_minor"]
        assert row["own"]["amount_minor"] + row["help"]["amount_minor"] == block["spending"]["amount_minor"]

def test_daily_is_cumulative_and_ends_at_the_total(env): ...
def test_each_movement_uses_the_rate_of_its_day(env):
    # USD 10.87 on D13 (1.0870) = 10.00 EUR; the same on D16 (1.1000) = 9.88 EUR
def test_days_before_the_first_rate_use_the_earliest_one(): ...
def test_ves_is_listed_as_unvalued_and_never_converted(env): ...
def test_first_of_january(env):                                             # Review Focus 3
    # today 2027-01-01: months are 2027-01, 2026-12, 2026-11; help_year.year == 2027 and counts nothing from December
def test_unknown_notes_are_grouped_under_otros(env): ...
```

- [ ] **Step 2: Run** `T tests/test_dashboard_spending.py` — expected: import error.
- [ ] **Step 3: Implement**; one load covers `min(1 January, first day of the month two before)` to today.
- [ ] **Step 4: Run** `T tests/test_dashboard_spending.py tests/test_movements_service.py tests/test_movements_summary.py` — expected: all pass, the last two unedited.
- [ ] **Step 5: Commit** `feat(finance): spending per month and family help per person in EUR`

### Task 3: What the owner has, and the trend

**Files:**
- Create: `app/dashboard/have.py`; Test: `tests/test_dashboard_have.py`
- Modify: `app/store/repo.py`, `app/store/receivables_repo.py`

**Interfaces:**
- Consumes: `RateBook`, `compute_overview(..., valuation_currency="EUR")`, the `held_for_others` rows of `receivables_view`.
- Produces:
  - `FinanceRepository.balance_days(ws, account_id, kind) -> list[tuple[date, int, datetime]]` — the last observation of each UTC `as_of` day, oldest first
  - `ReceivablesRepository.flows_after(conn, ws, cp_id, currency, day: date) -> int` — signed sum of effective entries later than `day`, without `OPENING` and `REVERSAL`
  - `@dataclass(frozen=True) Held(cp_id, label, kind, currency, amount_minor: int | None, place: str | None, place_account_id: str | None, opening: str)`; `held_rows(rx, conn, ws) -> list[Held]`
  - `have_block(overview: dict, held: Sequence[Held], visible_ids: Collection[str], book: RateBook, today: date) -> dict`
  - `history_block(accounts, balances: Mapping[str, list], held, flows_after: Callable[[Held, date], int], book: RateBook, today: date) -> list[dict]`

Rules:
- `reason`, first that applies: `unknown_balance`; `advanced` (amount below zero); `cash_abroad`; `unknown_place` (no place, or an account the owner does not see); `no_rate`; else `null` and `subtracted` is true.
- `total = in_accounts − Σ eur_minor of the subtracted rows`. With no valued account both are `null`.
- History: one point per day from the first day on which every visible account that has any balance has one, to today, at most 400 days. An account with no balance at all is ignored. Each day adds the last known balances exactly and rounds once, like `_valuation`, with that day's rates (today: the latest). It then subtracts, for each row subtracted today, `today's amount − flows_after(day)`, never below zero.
- `complete` is false when a carried balance is older than its account's `freshness_sla_hours` at the end of that day.

- [ ] **Step 1: Write the failing tests**

```python
def test_accounts_total_is_the_chat_valuation(env):
    assert have["in_accounts_eur_minor"] == env.finance.overview(DELEG, "EUR")["valuation"]["amount_minor"]

def test_a_known_pot_in_a_connected_account_is_subtracted(env):
    # accounts 1000.00 EUR + 1087.00 USD at 1.0870 = 2000.00; Pote P 434.80 USD in "Bank Two" = 400.00
    assert (have["total_eur_minor"], held["subtracted"], held["reason"]) == (160000, True, None)

@pytest.mark.parametrize("setup,reason", [("no_opening", "unknown_balance"), ("no_place", "unknown_place"),
    ("cash_abroad", "cash_abroad"), ("negative", "advanced"), ("hidden_account", "unknown_place")])
def test_otherwise_it_stays_in_the_total_and_says_why(env, setup, reason): ...   # Review Focus 2

def test_a_credit_balance_of_a_person_is_held_money(env): ...                # kind PREPAYMENT, subtracted
def test_debts_never_change_what_you_have(env): ...                          # total equal before and after recording D1 and D2
def test_last_history_point_equals_the_total(env): ...
def test_history_starts_when_every_account_has_a_balance(env): ...           # Review Focus 1
def test_an_account_without_any_balance_does_not_hide_the_trend(env): ...    # Review Focus 1
def test_stating_a_pot_balance_today_does_not_look_like_a_loss(env):
    # opening entered today: yesterday's point already subtracts it
def test_money_put_in_a_pot_yesterday_is_not_subtracted_the_day_before(env): ...
def test_a_stale_account_marks_its_days_incomplete(env): ...
```

- [ ] **Step 2: Run** `T tests/test_dashboard_have.py` — expected: import error.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `T tests/test_dashboard_have.py tests/test_overview.py` — expected: all pass.
- [ ] **Step 5: Commit** `feat(finance): total without other people's money and its trend`

### Task 4: Debts, pots, rates and open items

**Files:**
- Create: `app/dashboard/debts.py`, `app/dashboard/rates.py`; Test: `tests/test_dashboard_debts.py`

**Interfaces:**
- Consumes: `receivables_view`, `other_debts_view`, `held_rows`, `repo.market_rates`.
- Produces: `debts_block(view: dict, other: list[dict], partner_rows: Sequence[tuple[str, dict]], book, today) -> dict`; `pots_block(rx, hh, conn, ws, held) -> list[dict]`; `rates_block(rx, conn, ws, market: Sequence[tuple[date, Decimal]], today) -> dict`; `open_items_block(rx, conn, ws, connections, accounts, now) -> list[dict]`.

Rules:
- One debt row per label, currency and direction: a person with an exchange debt and a debt outside it is one row whose `total` is the sum and whose parts stay visible. A debt in each direction gives two rows, never netted. Rows are ordered by EUR value, highest first. What is owed to the partner comes from the open exchanges, grouped by their partner.
- A pot never appears in `debts`, and an exchange kept in a pot is not in `i_owe`.
- Pot moves are the last 10 effective ledger entries of the fund, newest first: `IN` for `PAYMENT`, `OUT` for `CHARGE`, `START` for `OPENING`; amounts positive, except that `START` keeps its sign. `ref` is `W<n>` for a pot move, `C<n>` for a line of an exchange, else `E<n>`; `what` is the move's description, or the line's note.
- `own` is VES ÷ USD from the exchange's VES amount and the sum of its current lines, 2 decimals; exchanges without a VES amount are left out; last 12, oldest first. `market` is the quote of the delivery day or up to 3 days before. `diff_pct = (own − market) / market × 100`, 1 decimal, signed. `average_diff_pct` is the mean over this calendar month's exchanges that have a quote.
- Open items are those with `requires_answer`, oldest first, with these facts and nothing else (never options, labels or movement ids), then one item per connection that needs attention.

| `kind` | `facts` |
|---|---|
| `EXPLAIN_INCOMING` | `on, currency, amount, sender` |
| `LINK_FUNDING` | `on, amount` |
| `PREVIOUS_UNPAID` | `exchange_ref, on, usd` |
| `REVIEW_OPENING` | `counterparty, is_pot` |
| `CONFIRM` | `command` |
| `CONNECTION` (`code: null`) | `name, status, last_success_on` |

- [ ] **Step 1: Write the failing tests**

```python
def test_one_row_per_person_adds_both_debts_and_keeps_the_split(env):
    row = by_label(debts["owed_to_me"], "Familiar A")
    assert (row["total"], row["exchanges"]["amount"], row["exchanges"]["count"], [o["left"] for o in row["other"]]) == (
        "620.00", "120.00", 1, ["500.00"])

def test_both_directions_are_never_netted(env): ...
def test_figures_equal_the_chat(env): ...              # exchange parts == receivables()["owed_to_you"], "owed_to_partner"; other == ["other_debts"]; pot balances and prepayments == ["held_for_others"]
def test_a_kept_exchange_is_in_the_pot_and_nowhere_else(env): ...
def test_pot_moves_newest_first_with_public_refs(env):
    assert [(m["kind"], m["amount"], m["ref"]) for m in moves] == [("OUT", "100.00", "W2"), ("IN", "420.00", "W1")]
def test_rate_uses_a_quote_up_to_three_days_before(env): ...   # 3 days: market set, market_on earlier; 4 days: null
def test_difference_sign_and_month_average(env):
    # own 98.00 vs 100.00 -> "-2.0"; own 103.00 vs 100.00 -> "3.0"; average "0.5"
def test_open_items_have_facts_but_no_options_or_ids(env): ...
def test_a_failing_connection_is_an_open_item(env): ...
```

- [ ] **Step 2: Run** `T tests/test_dashboard_debts.py` — expected: import error.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command — expected: all pass.
- [ ] **Step 5: Commit** `feat(finance): debts per person, pots, rate comparison and open items`

### Task 5: `GET /dashboard`

**Files:**
- Create: `app/dashboard/service.py`, `app/api_dashboard.py`; Test: `tests/test_dashboard_service.py`, `tests/fixtures/dashboard.json`
- Modify: `app/api.py` (`create_app(..., dashboard: DashboardService | None = None)`), `app/deps.py` (`build_dashboard_service`), `app/main.py`, `tests/test_deps_wiring.py`, `deploy/hermes/home-agent/skills/olin-finance/SKILL.md` and its test, `docs/runbooks/finance-household.md`, `docs/architecture/STATUS.md`

**Interfaces:**
- Consumes: every block above.
- Produces: `DashboardService(repo, authorizer, workspace_id, *, description_rules=False, default_help=None, clock=…)` with `dashboard(delegation: str | None) -> dict`; route `GET /dashboard`, header `X-Episteck-Delegation`, response `Cache-Control: no-store`; `tests/fixtures/dashboard.json`, the synthetic payload that plan 3's contract test copies.

- [ ] **Step 1: Write the failing tests**

```python
def test_one_authorization_and_no_write(env):
    before = env.facts()
    env.dash.dashboard(DELEG)
    assert len(env.authz.calls) == 1 and env.facts() == before

def test_opening_the_page_does_not_bind_pending_items(env):                  # Review Focus 5
    shown = env.item("P1").shown_digest
    env.dash.dashboard(DELEG)
    assert env.item("P1").shown_digest == shown and env.item("P1").delivered_at == delivered_before

@pytest.mark.parametrize("authz", [FakeAuthorizer(actor="PSN-2"), FakeAuthorizer(allow={"SELF": False})])
def test_anyone_but_the_owner_is_refused(env, authz): ...                    # AccessDenied, also over HTTP: 403

def test_no_ids_ibans_or_hashes(env): ...                                    # the HEX and IBAN patterns of the other service tests, over the whole JSON
def test_the_payload_matches_the_fixture(env): ...                           # builds the synthetic household; UPDATE_FIXTURE=1 rewrites the file
def test_an_empty_workspace_answers(env): ...                                # ok true, null totals, empty lists
def test_response_is_not_cached(client): ...                                 # Cache-Control: no-store
def test_a_failure_is_500_without_detail(client, caplog): ...
```

- [ ] **Step 2: Run** `T tests/test_dashboard_service.py` — expected: import error.
- [ ] **Step 3: Implement.** One `rx.read()` connection for all blocks; `last_sync_at` is the newest `last_success_at` of the visible connections.
- [ ] **Step 4: Measure** once on a synthetic year (1500 movements, 60 exchanges): one call under 1 second on this laptop. If it is slower, fix the repeated query it shows. Do not add a cache.
- [ ] **Step 5: Teach Olin the two page figures** in the skill (version 2.3.0, test first): the approximate EUR total without other people's money and approximate EUR spending come from the page, are marked `≈`, and Olin still never adds currencies. Update the runbook and STATUS.
- [ ] **Step 6: Run** the whole Finance suite in parts at the same time (plan 1's command) and `deploy/hermes/tests` — expected: everything passes, 2 skipped.
- [ ] **Step 7: Scan for private words** as in plan 1, Task 7. **Commit** `feat(finance): one owner-only read for the Hub page`

## Not in this plan

- The nginx path, nft rule and page (plan 3).
- Any endpoint with a period parameter: the payload already holds the three months.
