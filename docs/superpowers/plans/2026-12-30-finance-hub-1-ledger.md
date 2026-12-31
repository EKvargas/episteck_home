# Finance Hub 1: Pots, Other Debts and Family Help Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the owner, by chat, keep an exchange in a pot, take money out of a pot, record debts outside the exchanges in both directions, and have nameless exchange lines count as help for a default person.

**Architecture:**
- Four new append-only tables (`pot_move`, `other_debt`, `other_debt_entry`, `movement_link`) with their own repository class. A pot stays what it is today: a `FUND` counterparty whose balance is the ledger. Other debts never touch that ledger.
- Effects live in three small modules (`pots.py`, `other_debts.py`, `links.py`); proposals in `household_proposals.py`. They plug into the existing propose → confirm → `commands.EFFECTS` flow.
- Every place that asks "is this exchange paid?" learns a third answer: "kept in a pot".

**Tech Stack:** Python 3.11, FastAPI, FastMCP 4.0.3 (pinned), SQLite (WAL), pytest.

**Spec:** `docs/superpowers/specs/2026-12-30-finance-hub-design.md`, sections "Other debts", "Pots" and "Family help default".

Plans 2 (`…-2-dashboard.md`) and 3 (`…-3-page.md`) build on this one. This plan is deployable alone.

## Global Constraints

- Public repo: synthetic data only in code, tests, docs and commit messages. Labels: `Familiar A`, `Familiar B`, `Fondo F`, `Pote P`, `Socio`, `Banco Uno`. No real name, amount, rate, IBAN or relationship.
- Python 3.11 with the pins of `services/finance/requirements.lock`. No `typing.TypedDict` in MCP argument types.
- New tables only add. Never alter an existing table, and add no value to a stored enum (`EntryKind`, `MovementRoleKind`, `PendingKind`): the previous image must still open the database.
- Facts are append-only with the same immutability triggers as `FACT_TABLES`. Undo is a `revocation` row or a `REVERSAL` entry.
- Every write is proposed, echoed and confirmed. Results and echoes hold refs, labels, dates and formatted amounts: never an id, an IBAN or a hash.
- Money enters as a decimal string through `proposals.money/positive` and is stored in minor units. Currencies are never added together. VES is never converted.
- Logs carry kinds and counts only.
- Commits: `git -c user.name=EKvargas -c user.email=125833890+EKvargas@users.noreply.github.com commit`, ending with `Claude-Session: https://claude.ai/code/session_01W2joCwECQjrbbCgn77WApz`.
- Test command, from `services/finance`: `T() { "$PY311" -m pytest -q -p no:cacheprovider "$@"; }` where `$PY311` is a Python 3.11 venv with the lock file, `pytest` and `pytest-xdist`. Baseline on `f1f54df`: 781 passed, 2 skipped. SQLite on Windows is slow, so run single files while working and the whole suite as three independent parts at the same time (348 + 121 + 312 passed, 2 skipped, in 2.5 minutes):
  ```bash
  R=$(ls tests/test_receivables_*.py); M=$(ls tests/test_{movement,household,pots,other,dashboard}*.py 2>/dev/null)
  O=$(ls tests/test_*.py | grep -vxF -e "$R" -e "$M")
  T -n 6 $R > r.log 2>&1 & T -n 4 $M > m.log 2>&1 & T -n 4 $O > o.log 2>&1 & wait; tail -n 3 r.log m.log o.log
  ```
  The three counts must add up to the whole suite. Write the logs outside the repo.

## Review Focus

1. A bank payment arrives later whose amount matches an exchange already kept in a pot: it must not be linked to it, and no question may offer it. Test in Task 2.
2. The owner corrects or undoes an exchange that is kept in a pot: refused, naming the `W<n>` to undo first, never leaving the pot with money that no exchange explains. Test in Task 2.
3. A payment larger than what is left of a debt: refused with what is left, never a negative debt. Test in Task 4.
4. The same bank movement is named twice (two debts, or a pot and a receipt): the second is refused and names the first. Test in Task 3.
5. A PENDING bank payment is linked and then posts under a new id: the link must follow it. Test in Task 3.

## File Structure

| File | Responsibility |
|---|---|
| `app/store/household_schema.py` (new) | The four tables, indexes, triggers |
| `app/store/household_repo.py` (new) | `HouseholdRepository`: insert and read them |
| `app/receivables/household_model.py` (new) | Dataclasses and enums |
| `app/receivables/pots.py`, `other_debts.py`, `links.py` (new) | Effects and their rules |
| `app/receivables/household_proposals.py` (new) | Chat input → payload and echo |
| `app/receivables/{commands,corrections,funding,matcher,proposals,service,views,ledger}.py` | Wiring and the "kept in a pot" state |
| `app/movements/{help,interpret,model}.py` | Linked movements and family help |
| `app/api_receivables.py`, `app/mcp/receivables_tools.py`, `app/config.py`, `app/deps.py` | Surfaces and the setting |

---

### Task 1: Tables and repository

**Files:**
- Create: `app/store/household_schema.py`, `app/store/household_repo.py`, `app/receivables/household_model.py`
- Modify: `app/store/db.py` (`init_schema`), `app/store/receivables_repo.py` (`REVOCABLE_TABLES`)
- Test: `tests/test_household_store.py`

**Interfaces:**
- Consumes: `ReceivablesRepository.next_number`, `.is_live`, `.revoke`, `.movement_root`; `_ref_number`.
- Produces, in `household_model.py` (frozen dataclasses; `id: str`, `workspace_id: str` first in each):
  - `PotMoveKind(KEEP, PAYOUT)`, `DebtDirection(OWED_TO_ME, I_OWE)`, `DebtEntryKind(PAYMENT, INCREASE, CORRECTION)` — all `(str, Enum)`
  - `PotMove(id, workspace_id, number: int, kind, pot_id: str, currency: str, amount_minor: int, moved_on: date, exchange_id: str | None, description: str)`
  - `OtherDebt(id, workspace_id, number: int, direction, label: str, counterparty_id: str | None, currency: str, amount_minor: int, started_on: date, monthly_minor: int | None, ends_on: date | None, note: str, created_at: datetime)`
  - `OtherDebtEntry(id, workspace_id, debt_id: str, number: int, kind, amount_minor: int, effective_on: date, note: str)` — `amount_minor` is the signed change in what is left
- Produces, `HouseholdRepository(rx: ReceivablesRepository)`:
  - `insert_pot_move(conn, m: PotMove) -> None`; `pot_move_by_ref(conn, ws, ref, *, include_revoked=False) -> PotMove | None`; `live_pot_moves(conn, ws) -> list[PotMove]`
  - `insert_debt(conn, d: OtherDebt) -> None`; `debt_by_ref(conn, ws, ref, *, include_revoked=False) -> OtherDebt | None`; `live_debts(conn, ws) -> list[OtherDebt]`
  - `insert_debt_entry(conn, e: OtherDebtEntry) -> None`; `debt_entry_by_ref(conn, ws, ref) -> tuple[OtherDebt, OtherDebtEntry] | None` for `"D3-2"`; `debt_entries(conn, debt_id) -> list[OtherDebtEntry]` (live only, by number); `next_entry_number(conn, debt_id) -> int` (counts revoked ones)
  - `debt_left(conn, debt: OtherDebt) -> int`
  - `link_movement(conn, ws, root_id: str, ref: str) -> None`; `link_ids(conn, ws, ref: str) -> list[str]` (the live links of a ref)
- Produces, on `ReceivablesRepository` (it cannot import the household class): `exchange_pot_ref(conn, exchange_id: str) -> str | None` (`"W<n>"` of the live KEEP) and `movement_link(conn, movement_id: str) -> str | None` (resolves the root first).

- [ ] **Step 1: Write the failing tests**

```python
def test_schema_is_additive_and_facts_are_immutable(tmp_path):
    base = make_repo(tmp_path)
    assert set(HOUSEHOLD_TABLES) == {"pot_move", "other_debt", "other_debt_entry", "movement_link"}
    assert set(HOUSEHOLD_TABLES) <= set(table_names(base))
    make_repo(tmp_path)  # opening an existing database again is a no-op

@pytest.mark.parametrize("table", HOUSEHOLD_TABLES)
def test_rows_cannot_be_updated_or_deleted(tmp_path, table): ...   # as test_receivables_store does for FACT_TABLES

def test_debt_left_is_start_plus_live_entries(hh):
    # 500.00, payment -120.00, increase +20.00, a revoked payment -50.00
    assert hh.debt_left(c, debt) == 40000

def test_entry_numbers_are_never_reused_after_a_revocation(hh):
    assert hh.next_entry_number(c, debt.id) == 3          # D1-1 live, D1-2 revoked

def test_refs_resolve_and_reject_garbage(hh):
    assert hh.debt_by_ref(c, WS, " d1 ").number == 1
    assert hh.debt_entry_by_ref(c, WS, "D1-1")[1].number == 1
    assert [hh.debt_entry_by_ref(c, WS, r) for r in ("D1", "D1-", "D1-x", "D9-1")] == [None] * 4

def test_movement_link_follows_the_booked_successor(hh):
    # "m1" PENDING linked to W1; "m2" BOOKED supersedes it
    assert rx.movement_link(c, "m2") == "W1"
```

- [ ] **Step 2: Run** `T tests/test_household_store.py` — expected: import error.
- [ ] **Step 3: Implement** the schema (columns exactly as the dataclass fields; enums and dates as `TEXT`; `UNIQUE(workspace_id, number)` on `pot_move` and `other_debt`, `UNIQUE(debt_id, number)` on `other_debt_entry`; `movement_link(id, workspace_id, movement_id, ref, created_at)`; indexes on `pot_move(exchange_id)`, `other_debt_entry(debt_id)`, `movement_link(movement_id)`; triggers written like `receivables_schema.py:128`) and both repositories. `init_schema` runs it after `upgrade_i2`. `pot_move`, `other_debt`, `other_debt_entry` and `movement_link` join `REVOCABLE_TABLES`.
- [ ] **Step 4: Run** `T tests/test_household_store.py tests/test_receivables_store.py tests/test_store.py` — expected: all pass.
- [ ] **Step 5: Commit** `feat(finance): add pot, other-debt and movement-link tables`

### Task 2: Keep an exchange in a pot

**Files:**
- Create: `app/receivables/pots.py`, `app/receivables/household_proposals.py`
- Modify: `receivables_repo.py` (`open_exchanges`), `commands.py` (`EFFECTS`, `_correction` near :164), `corrections.py` (:37, :101, :328, :428), `funding.py` (:204, :369), `matcher.py` (:203), `proposals.py` (`_FACT`, :275, :468), `service.py` (:564), `views.py` (`_REF`, `exchange_row`, `exchanges`, `_exchange`)
- Test: `tests/test_pots.py`

**Interfaces:**
- Consumes: Task 1.
- Produces, `pots.py`:
  - `check_keep(repo, conn, ws, ex: Exchange) -> int` — the USD minor units it would move, or `ValidationError("exchange_ref", {"reason": r, …})` with `r` one of `paid` (+`ref` `F<n>`), `kept` (+`ref` `W<n>`), `eur_debt`
  - `keep_exchange(repo, conn, ws, exchange_id: str, pot_id: str, moved_on: date, queue: PendingQueue, now: datetime) -> PotMove`
  - `undo_pot_move(repo, conn, ws, ref: str, reason: str, now: datetime) -> dict`
- Produces, `household_proposals.py`: `keep_in_pot(ctx, conn, exchange_ref, pot, new_pot=False, place=None, kept_on=None) -> Proposal` with command `"keep_in_pot"`, payload `{exchange_id, pot_id | None, new_label | None, settles_to | None, moved_on, usd_minor}`.
- `EFFECTS["keep_in_pot"]` returns `{"ok": True, "ref": "W<n>", "exchange_ref", "pot", "amount", "currency": "USD", "pot_balance"}`. `corrections.reverse` accepts `W<n>`.
- Exchange status in `views.exchange_row` gains `"POT"` with `"pot_ref": "W<n>"` and `"pot": label`; `exchanges(status=…)` allows `OPEN, PAID, POT`.

Rules the tests pin:
- The ledger entry on the pot is `PAYMENT`, amount `-usd`, `source_ref=<pot_move.id>`, `effective_on=moved_on`. A fund's stored balance is negative when it holds money.
- A new pot is created in the same transaction: kind `FUND`, `opening=CONFIRMED`, no `OPENING` entry. Its `settles_to` comes from `place` through the existing `_settles_to`; without `place` it stays unset.
- `_settles_to` must be able to tell apart two accounts of the same bank and currency. Today both read `Banco Uno USD`, the question lists the same text twice and no answer resolves it. When institution and currency are shared, the shown name adds the type (`Banco Uno USD CURRENT`, `Banco Uno USD SAVINGS`) and that name, or institution plus type, resolves it.
- `pot` naming no fund and `new_pot` false → `Clarify("pot", [labels of active funds])`. `new_pot` true with a taken name → `ValidationError("pot", {"reason": "exists"})`.
- `eur_debt`: any current line whose payer is a PERSON and whose `debt_currency` is `EUR`.
- `moved_on` defaults to today, listed in `Proposal.defaults`; not before `delivered_on`, not in the future.
- `pot_balance` is what the pot holds after the move, and `null` while its opening is `UNKNOWN`.
- At "yes", the effect compares the exchange's current USD total with `usd_minor` and raises `changed()` if it moved.
- After the effect, `close_settled_questions` runs, and treats an exchange with a live KEEP as settled for `PREVIOUS_UNPAID`.

- [ ] **Step 1: Write the failing tests** (reuse `Env` from `tests/test_receivables_service.py`; its exchange has a line of `Familiar B`, who pays EUR, so build USD-only lines). `propose_keep(env, ref, pot, **kw)` wraps `env.svc.propose_keep_in_pot(DELEG, …)`; `balance(env, cp_id)` is the stored USD balance.

```python
USD_LINES = [LineInput("a", 30000), LineInput(OWNER, 12000)]

def test_keep_closes_the_exchange_into_the_pot(env):
    out = env.yes(propose_keep(env, "C1", "Fondo F"))
    assert (out["ref"], out["amount"], out["currency"]) == ("W1", "420.00", "USD")
    view = env.svc.receivables(DELEG)
    assert view["owed_to_partner"]["amount"] == "0.00"
    assert balance(env, "f") == -42000
    row = env.svc.exchanges(DELEG)["exchanges"][0]
    assert (row["status"], row["pot_ref"], row["pot"], row["funding_ref"]) == ("POT", "W1", "Fondo F", None)
    assert balance(env, "a") == 30000                     # Familiar A still owes their part

def test_new_pot_starts_known_and_at_zero(env):
    env.yes(propose_keep(env, "C1", "Pote P", new_pot=True, place="Banco Uno"))
    held = [r for r in env.svc.receivables(DELEG)["held_for_others"] if r["counterparty"] == "Pote P"]
    assert [(r["amount"], r["opening"], r["account"]) for r in held] == [("420.00", "CONFIRMED", "Banco Uno")]

def test_two_accounts_of_one_bank_are_told_apart(env):
    # add acc-sav: "Bank Two", USD, SAVINGS, beside the existing "Bank Two" USD CURRENT
    out = propose_keep(env, "C1", "Pote P", new_pot=True, place="Bank Two")
    assert (out["error"], out["candidates"]) == ("clarification_needed",
        ["Banco Uno EUR", "Bank Two USD CURRENT", "Bank Two USD SAVINGS", "CASH_ABROAD"])
    assert propose_keep(env, "C1", "Pote P", new_pot=True, place="Bank Two USD SAVINGS")["ok"]

def test_unknown_pot_asks_and_never_creates_silently(env):
    out = propose_keep(env, "C1", "Fonda")
    assert out["error"] == "clarification_needed" and out["field"] == "pot"
    assert count_rows(env.base, "counterparty") == 4

@pytest.mark.parametrize("state,reason", [("funded", "paid"), ("kept", "kept"), ("eur_line", "eur_debt")])
def test_refused(env, state, reason): ...                 # detail["reason"] == reason and no fact written

def test_a_later_matching_payment_is_not_linked_to_a_kept_exchange(tmp_path):   # Review Focus 1
    # matcher Env: C1 kept; then an EUR payment to the partner of exactly C1's amount, matcher.run()
    assert count_rows(env.repo.base, "funding") == 0
    link = env.item(c, "LINK_FUNDING:m1")
    assert link is None or not any("C1" in str(v) for v in link.payload.values())

def test_an_open_question_about_the_exchange_closes(tmp_path): ...  # PREVIOUS_UNPAID for C1 gets resolved_at

def test_an_old_payment_question_answered_with_a_kept_exchange(tmp_path):
    # LINK_FUNDING asked first with C1 as an option, C1 kept, then the owner picks C1
    assert out["error"] == "exchange_already_paid"

@pytest.mark.parametrize("call", ["correction", "reverse_C1"])     # Review Focus 2
def test_changing_a_kept_exchange_names_what_to_undo_first(env, call):
    assert out["error"] == "validation_error" and out["detail"] == {"reason": "kept", "ref": "W1"}

def test_undo_returns_the_exchange_to_owed(env):
    env.yes(env.svc.propose_reverse(DELEG, "W1", "x"))
    assert env.svc.receivables(DELEG)["owed_to_partner"]["amount"] == "420.00"
    assert balance(env, "f") == 0

def test_yes_after_the_exchange_changed_writes_nothing(env): ...    # correct C1 between proposal and "yes" -> detail reason "changed"
```

- [ ] **Step 2: Run** `T tests/test_pots.py` — expected: fails on `propose_keep_in_pot`.
- [ ] **Step 3: Implement.** `open_exchanges` adds "and no live KEEP" to its SQL; the nine call sites in Files that test `live_funding_for_exchange` also test `exchange_pot_ref`. Where the answer today is `paid`, the new one is `kept` with the `W<n>`; in `funding.py:369` it stays `exchange_already_paid`. Add `ReceivablesService.propose_keep_in_pot(delegation, exchange_ref, pot, new_pot=False, place=None, kept_on=None, *, client_key=None)` on the `_propose` pattern.
- [ ] **Step 4: Run** `T -n 10 tests/test_pots.py tests/test_receivables_*.py` — expected: all pass, none edited.
- [ ] **Step 5: Commit** `feat(finance): keep an exchange in a pot instead of paying it`

### Task 3: Take money out of a pot, set its place, name the bank payment

**Files:**
- Create: `app/receivables/links.py`
- Modify: `pots.py`, `household_proposals.py`, `commands.py`, `service.py`, `matcher.py` (`close_settled_questions`, `_movement`), `funding.py` (`try_link`), `receivables_repo.py` (`interpretation_facts`, new `set_settles_to(conn, ws, cp_id, value: str) -> None`), `app/movements/model.py`, `app/movements/interpret.py`
- Test: `tests/test_pots.py`, `tests/test_movement_links.py`

**Interfaces:**
- Produces, `links.py`:
  - `find_payment(ctx, conn, actor: str, payment: dict, sign: int) -> str` — the root movement id
  - `link(repo, conn, ws, root_id: str, ref: str, queue: PendingQueue) -> None` — refuses a used movement, inserts, closes its open question
  - `unlink_ref(repo, conn, ws, ref: str, reason: str, now: datetime) -> int`
- Produces, `pots.py`: `pay_out(repo, conn, ws, pot_id, currency, amount_minor, moved_on, description, root_id: str | None, queue, now) -> PotMove`.
- Produces proposals `pay_from_pot(ctx, conn, actor, pot, amount, currency, description, paid_on=None, payment=None)` (command `pay_from_pot`) and `pot_place(ctx, conn, pot, place)` (command `pot_place`), and service methods `propose_pay_from_pot`, `propose_pot_place`.
- `InterpretationFacts` gains `links: Mapping[str, str]` (root → ref). `Kind` gains `OTHER_DEBT = "OTHER_DEBT"` (computed at read time, never stored); `EXCLUDED_GROUPS[Kind.OTHER_DEBT] = "other_debt"`.

`payment` is `{"date": "YYYY-MM-DD", "amount": "250.00", "account": "Banco Uno"?, "text": "…"?}`. Matching: current movements in accounts owned only by `actor`; the exact absolute amount in the account's currency, the given sign; day within 3 days of `date`; `account` and `text` narrow it (`text` with `movements.text.matches`). One match → used, and the echo shows its real date, account and text. None → `ValidationError("payment", {"reason": "not_found"})`. Several → `Clarify("payment", ["2026-11-14 · Banco Uno EUR · 250.00", …])`.

- [ ] **Step 1: Write the failing tests**

```python
def test_payout_lowers_the_pot_and_is_not_the_owners_spending(env):
    # Pote P holds 420.00 USD; m1 = -100.00 USD on acc-usd, D14
    out = env.yes(env.svc.propose_pay_from_pot(DELEG, "Pote P", "100", "USD", "Regalo",
                                               payment={"date": "2026-11-15", "amount": "100"}))
    assert (out["ref"], out["pot_balance"]) == ("W2", "320.00")
    line = interpretation(env, "m1")
    assert (line.kind, line.ref, line.about) == (Kind.FUND, "W2", "Pote P")

def test_a_pot_may_go_below_zero_and_the_echo_says_so(env):
    out = env.svc.propose_pay_from_pot(DELEG, "Pote P", "500", "USD", "Adelanto")
    assert out["echo"]["pot_balance_after"] == "-80.00" and out["echo"]["advanced"] == "80.00"

@pytest.mark.parametrize("used_by,ref", [("funding", "F1"), ("receipt", "R1"), ("link", "W1")])  # Review Focus 4
def test_a_movement_already_used_is_refused(env, used_by, ref):
    assert out["detail"] == {"reason": "already_used", "ref": ref}

def test_the_link_follows_a_pending_payment_that_posts(env): ...           # Review Focus 5: kind still FUND for the BOOKED row
def test_two_equal_payments_ask_which(env): ...                            # clarification lists both lines, no id
def test_a_payment_of_another_persons_account_is_not_found(env): ...       # account owned by PSN-2 -> not_found
def test_the_matcher_leaves_linked_movements_alone(tmp_path): ...          # linked incoming on a watched account: counts() all zero, and an open EXPLAIN_INCOMING for it is resolved
def test_undo_payout_returns_the_money_and_frees_the_movement(env): ...    # reverse W2 -> balance 420.00, interpretation(env, "m1").kind is Kind.OWN
def test_pot_place_sets_the_account_of_an_existing_fund(env):
    env.yes(env.svc.propose_pot_place(DELEG, "Fondo F", "Bank Two"))
    assert held_row(env, "Fondo F")["account"] == "Bank Two"
```

- [ ] **Step 2: Run** `T tests/test_pots.py tests/test_movement_links.py` — expected: new tests fail.
- [ ] **Step 3: Implement.** The interpretation rule goes first in `_rules_1_to_8`: `W<n>` → `Kind.FUND` with the pot's label, `D<n>` and `D<n>-<k>` → `Kind.OTHER_DEBT` with the debt's label (the facts loader joins the label in, still a fixed number of queries). The payout entry is `CHARGE`, `+amount`, `source_ref=<pot_move.id>`.
- [ ] **Step 4: Run** `T -n 10 tests/test_pots.py tests/test_movement_links.py tests/test_movements_*.py tests/test_receivables_matcher.py tests/test_receivables_funding.py` — expected: all pass. One existing assertion changes: `test_movements_summary.py:138` pins the exact set of excluded groups, so add `"other_debt"` to it.
- [ ] **Step 5: Commit** `feat(finance): pay from a pot and tie bank payments to it`

### Task 4: Other debts

**Files:**
- Create: `app/receivables/other_debts.py`
- Modify: `household_proposals.py`, `commands.py`, `corrections.py` (`reverse` accepts `D<n>` and `D<n>-<k>`), `proposals.py` (`_FACT`), `service.py`, `views.py`
- Test: `tests/test_other_debts.py`

**Interfaces:**
- Produces, `other_debts.py`: `record_debt(repo, conn, ws, debt: OtherDebt, roots: Sequence[str], queue) -> OtherDebt`; `add_entry(repo, conn, ws, debt_id, kind, change_minor: int, on: date, note, root_id: str | None, queue, now) -> OtherDebtEntry`; `undo_debt(…, ref, reason, now) -> dict`; `other_debts_view(repo, conn, ws) -> list[dict]`.
- `other_debts_view` rows, live debts with something left, `OWED_TO_ME` first then `started_on`:
  `{"ref": "D1", "direction", "counterparty": label, "known_person": bool, "currency", "left": "380.00", "left_minor": 38000, "started_amount", "started_on", "monthly": str | None, "ends_on": str | None, "note": str | None, "last_entry_on": str | None}`.
- Produces proposals and service methods `record_debt(ctx, conn, actor, who, direction, amount, currency, started_on=None, monthly_amount=None, ends_on=None, note=None, payments=None)` and `debt_entry(ctx, conn, actor, debt_ref, kind, amount, on=None, note=None, payment=None)`; commands `other_debt` and `other_debt_entry`.
- `ReceivablesService.receivables(...)` gains `"other_debts": [...]` (narrowed by `counterparty` when given).

Rules the tests pin:
- `who` matching exactly one counterparty alias stores its id and shows its label; otherwise the text is kept as written (a bank) and the echo says `known_person: false`.
- `kind` is `payment`, `increase` or `correction`. For `correction`, `amount` is what is left now; the stored change is the difference, and "yes" is refused as `changed` if what is left moved in between.
- A payment above what is left → `ValidationError("amount", {"max": "<left>"})`.
- `payments` (up to 10) are the bank movements that created the debt: outgoing for `OWED_TO_ME`, incoming for `I_OWE`. `payment` on an entry has the opposite sign. Their sum is not checked: a debt agreed in USD may have been handed over in another currency. The echo shows both.
- `started_on` and `on` default to today and are never in the future; `ends_on` is after `started_on`.
- The movements that created a debt are linked with ref `D<n>`; the movement of an entry with `D<n>-<k>`. Undoing an entry frees its own; undoing `D<n>` frees all of them.

- [ ] **Step 1: Write the failing tests**

```python
def test_both_directions_and_never_in_the_exchange_ledger(env):
    env.yes(env.svc.propose_debt(DELEG, "Familiar A", "owed_to_me", "500", "USD", "2026-11-01"))
    env.yes(env.svc.propose_debt(DELEG, "Banco Dos", "i_owe", "2400", "EUR", "2026-05-01",
                                 monthly_amount="200", ends_on="2027-12-01"))
    rows = env.svc.receivables(DELEG)["other_debts"]
    assert [(r["ref"], r["direction"], r["counterparty"], r["known_person"], r["left"]) for r in rows] == [
        ("D1", "OWED_TO_ME", "Familiar A", True, "500.00"), ("D2", "I_OWE", "Banco Dos", False, "2400.00")]
    assert count_rows(env.base, "ledger_entry") == 0

def test_payment_correction_and_close(env):
    # 500.00: payment 120 -> 380.00; correction "300" -> 300.00 (stored change -80.00); payment 300 -> gone from the view
def test_payment_above_what_is_left_is_refused(env):                        # Review Focus 3
    assert out["detail"] == {"max": "500.00"}
def test_correction_confirmed_after_another_payment_is_refused_as_changed(env): ...
def test_money_lent_by_bank_stops_being_spending(env): ...                  # two linked -2600.00 rows: Kind.OTHER_DEBT, excluded group "other_debt"
def test_a_bank_repayment_is_not_income(env): ...                           # entry payment linked to +250.00: Kind.OTHER_DEBT
def test_undo_entry_and_undo_debt(env): ...                                 # D1-1 back to 500.00; D1 gone and its movements Kind.OWN again
def test_receivables_for_one_person_shows_only_their_debts(env): ...
def test_a_note_keeps_the_ves_handed_over_and_nothing_is_converted(env): ... # note stored as written; left in USD
```

- [ ] **Step 2: Run** `T tests/test_other_debts.py` — expected: fail.
- [ ] **Step 3: Implement** the module, proposals, effects, `propose_debt` / `propose_debt_entry`, the view, and `explain` for `W<n>` and `D<n>` (`views._REF` and `explain` handlers: the move or the debt with its live entries, each with its `D<n>-<k>` ref).
- [ ] **Step 4: Run** `T -n 10 tests/test_other_debts.py tests/test_receivables_service.py tests/test_receivables_corrections.py` — expected: all pass.
- [ ] **Step 5: Commit** `feat(finance): record debts outside the exchanges`

### Task 5: Family help: the default person and pots

**Files:**
- Modify: `app/movements/help.py`, `app/movements/service.py`, `app/movements/model.py` (`HelpItem.funding_ref` keeps its name; it now also carries `W<n>`), `app/config.py`, `app/deps.py`
- Test: `tests/test_movements_summary.py`, `tests/test_config.py`

**Interfaces:**
- Produces: `help_items(rx, conn, ws, facts, default_help: str | None = None) -> list[HelpItem]`; `MovementsService(..., default_help: str | None = None)`; `Settings.default_help_person: str | None` from `FINANCE_DEFAULT_HELP_PERSON` (blank → `None`).

Rules the tests pin:
- Note rules for an `OWNER` line, in this order: one of `proposals.OWNER_WORDS` (normalised) → `exchange_own`; blank → `exchange_help` about the default person when set, else `exchange_own`; a known person → their label; anything else → the note as written.
- The default is a label or alias. If it matches no PERSON, blank notes stay `exchange_own` and one warning without the value is logged.
- An exchange kept in a pot gives the same items in **USD**, each line's own USD amount, on the `KEEP` day, `funding_ref="W<n>"`.

- [ ] **Step 1: Write the failing tests**

```python
def test_blank_note_is_help_for_the_default_person(tmp_path):
    env, _ = _funded(tmp_path)
    assert [(i.source, i.about) for i in _items(env, default_help="familiar b")[1]] == [
        ("exchange_help", "Familiar B"), ("exchange_help", "Familiar B")]

@pytest.mark.parametrize("note", ["yo", "Mío", " owner "])
def test_owner_words_stay_own_spending(tmp_path, note): ...
def test_default_that_names_nobody_changes_nothing(tmp_path, caplog): ...   # sources unchanged; the value is not in caplog.text
def test_an_exchange_kept_in_a_pot_counts_in_usd_on_that_day(tmp_path):
    assert [(i.currency, i.amount_minor, i.day, i.funding_ref) for i in items] == [("USD", 12000, D15, "W1")]
def test_an_undone_keep_gives_no_items(tmp_path): ...
```

- [ ] **Step 2: Run** `T tests/test_movements_summary.py tests/test_config.py` — expected: new tests fail, old ones pass.
- [ ] **Step 3: Implement.** Pass the setting through `build_movements_service`.
- [ ] **Step 4: Run** `T tests/test_movements_summary.py tests/test_movements_service.py tests/test_config.py tests/test_deps_wiring.py` — expected: all pass.
- [ ] **Step 5: Commit** `feat(finance): count nameless exchange lines as help for the default person`

### Task 6: REST routes and chat tools

**Files:**
- Modify: `app/api_receivables.py` (`_COMMANDS`), `app/mcp/receivables_tools.py`
- Test: `tests/test_receivables_transport.py`

**Interfaces:**
- REST `POST /receivables/commands/{type}` gains `keep_in_pot`, `pay_from_pot`, `pot_place`, `other_debt`, `other_debt_entry`, each mapped to its `propose_*` method with the argument names below.
- MCP tools and their exact arguments:

```python
"finance_keep_in_pot": {"exchange_ref", "pot", "new_pot", "place", "kept_on"},
"finance_pay_from_pot": {"pot", "amount", "currency", "description", "paid_on", "payment"},
"finance_set_pot_place": {"pot", "place"},
"finance_record_debt": {"who", "direction", "amount", "currency", "started_on",
                        "monthly_amount", "ends_on", "note", "payments"},
"finance_debt_entry": {"debt_ref", "kind", "amount", "on", "note", "payment"},
```

`payment` is a `typing_extensions.TypedDict(total=False)` named `Payment` with `date, amount, account, text` and `_KEEP_EXTRAS`.

- [ ] **Step 1: Write the failing tests:** add the five entries to `TOOLS`; one round trip per tool over MCP (propose, then `finance_resolve_pending` "yes", `ok` true); `test_unknown_payment_key_is_refused_by_name` (`{"dat": …}` → `field == "payment"`, `detail == {"reason": "unknown_key", "key": "dat"}`); the REST map test for the five new types.
- [ ] **Step 2: Run** `T tests/test_receivables_transport.py` — expected: tool list mismatch.
- [ ] **Step 3: Implement** the adapters. Docstrings are the model's manual, without example figures. Each must say when **not** to use the tool: `finance_keep_in_pot` is for "I keep the money for them" (paying the partner is recorded by the bank match); `finance_record_debt` is never for an exchange; `finance_pay_from_pot` is not for a pot that pays an exchange line.
- [ ] **Step 4: Run** `T tests/test_receivables_transport.py tests/test_mcp_transport.py tests/test_api.py` — expected: all pass.
- [ ] **Step 5: Commit** `feat(finance): expose pots and other debts by chat and REST`

### Task 7: Olin skill and runbook

**Files:**
- Modify: `deploy/hermes/home-agent/skills/olin-finance/SKILL.md` (version 2.1.0 → 2.2.0, `requires_tools`), `deploy/hermes/tests/test_olin_finance_skill.py`, `docs/runbooks/finance-movements.md`, `docs/architecture/STATUS.md`
- Create: `docs/runbooks/finance-household.md`
- Test: `deploy/hermes/tests`

**Interfaces:** Consumes the tool names of Task 6.

- [ ] **Step 1: Write the failing tests** in `test_olin_finance_skill.py`: version is `2.2.0`; the five new tools are named in the body and in `requires_tools`; the skill holds the phrases `"guárdalo en el pote de <alias>"`, `"saca … del pote de <alias>"`, `"<alias> me debe … aparte de los cambios"`, `"pagué … del préstamo"`; it says a new pot is created only after the owner says so; no digit sequence of three or more in the new section.
- [ ] **Step 2: Run**, from the repo root, `"$PY311" -m pytest -q deploy/hermes/tests` — expected: fail.
- [ ] **Step 3: Write** the skill section (Spanish triggers, English rules, the style of the file): which tool for which sentence; ask for the date and the account of a bank payment instead of guessing; `new_pot` only after an explicit yes; explain `other_debts` apart from the exchange debts and never add the two across currencies; a pot below zero is "le estás adelantando".
- [ ] **Step 4: Write** `finance-household.md` with: back up the database first (reference the existing step); `FINANCE_DEFAULT_HELP_PERSON` goes in the private `finance.env` only; build and switch the image together with the pending movements release; smoke checks through the chat; **rollback:** the previous image ignores the new tables but shows a kept exchange as owed again, so tell the owner first; no real data in the runbook. Update STATUS.
- [ ] **Step 5: Run** the skill tests, then the whole Finance suite in its three parts — expected: 781 earlier tests still pass plus the new ones, 2 skipped.
- [ ] **Step 6: Scan and commit.** `git diff origin/main | grep -nE '^\+' | grep -iEf <private word list>` must print nothing; the list of real names and amounts lives outside the repo. Commit `docs(finance): teach Olin pots and other debts`.

## Not in this plan

- `/dashboard`, the parallel rate and the ECB backfill (plan 2); the page and its path (plan 3).
- Automatic matching of repayments of other debts. The owner names the payment.
- Interest, instalment schedules and reminders.
