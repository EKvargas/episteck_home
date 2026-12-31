"""Pots: keep an exchange for the family instead of paying the partner (synthetic data only)."""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from app import domain
from app.authz import Requirement
from app.receivables.corrections import correct_exchange, record_opening
from app.receivables.funding import ask_link_funding, create_funding, link_choice
from app.receivables.ledger import LineInput, ValidationError
from app.receivables.model import OWNER, CounterpartyKind, EntryKind, Opening, PendingKind
from app.receivables.pots import keep_exchange, pay_out
from app.receivables.service import ReceivablesService
from app.store.household_schema import HOUSEHOLD_TABLES
from tests.support import FakeAuthorizer, count_rows, make_account, raw_execute
from tests.test_receivables_matcher import counts
from tests.test_receivables_matcher import make as make_matcher
from tests.test_receivables_service import DELEG, NOW, WS, Env, no_ids

D13, D14, D15, D20 = (date(2026, 11, d) for d in (13, 14, 15, 20))
USD_LINES = [LineInput("a", 30000), LineInput(OWNER, 12000)]
MATCHED = [LineInput("a", 18000), LineInput(OWNER, 12000)]  # 300 USD: 276.00 EUR at the ECB rate
NEW_LINES = [{"payer": "Familiar A", "usd": "200"}, {"payer": "owner", "usd": "120"}]


@pytest.fixture
def env(tmp_path):
    env = Env(tmp_path)
    with env.repo.tx() as c:
        env.exchange(c, USD_LINES)  # C1, 420.00 USD, delivered on D13
    return env


def propose_keep(env, ref, pot, **kw):
    return env.svc.propose_keep_in_pot(DELEG, ref, pot, **kw)


def balance(env, cp_id):
    with env.repo.read() as c:
        return env.repo.balance(c, WS, cp_id, "USD")


def written(env):
    """Row counts of everything a refused command must leave alone."""
    return {**env.facts(),
            **{t: count_rows(env.base, t) for t in (*HOUSEHOLD_TABLES, "counterparty")}}


def keep(env, ref="C1", pot="f", on=D15):
    """The effect alone, without the command around it (either ``Env``)."""
    with env.repo.tx() as c:
        ex = env.repo.exchange_by_ref(c, WS, ref)
        return keep_exchange(env.repo, c, WS, ex.id, pot, on, env.q, env.now)


def refused(out):
    assert (out["ok"], out["error"]) == (False, "validation_error"), out
    return out["field"], out["detail"]


# --- keep ---------------------------------------------------------------------------------
def test_keep_closes_the_exchange_into_the_pot(env):
    out = env.yes(propose_keep(env, "C1", "Fondo F"))
    assert out == {"ok": True, "ref": "W1", "exchange_ref": "C1", "pot": "Fondo F",
                   "amount": "420.00", "currency": "USD", "pot_balance": None}  # opening UNKNOWN
    view = env.svc.receivables(DELEG)
    assert view["owed_to_partner"] == {"currency": "USD", "amount": "0.00", "exchanges": []}
    assert balance(env, "f") == -42000
    row = env.svc.exchanges(DELEG)["exchanges"][0]
    assert (row["status"], row["pot_ref"], row["pot"], row["funding_ref"]) == (
        "POT", "W1", "Fondo F", None)
    assert balance(env, "a") == 30000  # Familiar A still owes their part
    [owed] = view["owed_to_you"]
    assert (owed["counterparty"], owed["amount"], owed["lines"][0]["exchange_ref"]) == (
        "Familiar A", "300.00", "C1")


def test_the_ledger_entry_is_a_payment_sourced_to_the_move(env):
    env.yes(propose_keep(env, "C1", "Fondo F", kept_on="2026-11-15"))
    [(move_id, amount, moved_on)] = raw_execute(
        env.base, "SELECT id, amount_minor, moved_on FROM pot_move")
    assert (amount, moved_on) == (42000, "2026-11-15")
    with env.repo.read() as c:
        [entry] = env.repo.entries(c, WS, "f")
    assert (entry.kind, entry.currency, entry.amount_minor, entry.source_ref,
            entry.effective_on) == (EntryKind.PAYMENT, "USD", -42000, move_id, D15)


def test_the_echo_says_what_yes_will_do_and_writes_nothing(env):
    before = written(env)
    out = propose_keep(env, "c1", "fondo f")
    assert out["status"] == "confirmation_required" and out["high_value"] is False
    assert out["echo"] == {
        "type": "keep_in_pot", "exchange_ref": "C1", "delivered_on": "2026-11-13",
        "partner": "Socio", "pot": "Fondo F", "new_pot": False, "amount": "420.00",
        "currency": "USD", "kept_on": "2026-11-20", "pot_balance_after": None}
    assert no_ids(out) and written(env) == before
    assert env.authz.calls == [(DELEG, (Requirement("SELF", "CREATE"),))]


def test_the_day_defaults_to_today_and_a_retry_next_day_is_the_same_question(env):
    first = propose_keep(env, "C1", "Fondo F")
    env.now = NOW + timedelta(days=1)
    assert propose_keep(env, "C1", "Fondo F")["code"] == first["code"]
    env.yes(first)
    assert raw_execute(env.base, "SELECT moved_on FROM pot_move") == [("2026-11-20",)]


@pytest.mark.parametrize("kept_on,detail", [
    ("2026-11-12", {"reason": "before_delivery", "delivered_on": "2026-11-13"}),
    ("2026-11-22", {"reason": "future"}),
    ("15/11", {"expected": "YYYY-MM-DD"})])
def test_a_day_that_cannot_be_is_refused(env, kept_on, detail):
    before = written(env)
    assert refused(propose_keep(env, "C1", "Fondo F", kept_on=kept_on)) == ("kept_on", detail)
    with pytest.raises(ValidationError) as early:
        keep(env, on=date(2026, 11, 12))
    assert early.value.detail["reason"] == "before_delivery"
    assert written(env) == before and count_rows(env.base, "pending_item") == 0


def test_an_exchange_delivered_tomorrow_in_utc_is_kept_that_day(env):
    with env.repo.tx() as c:
        env.exchange(c, USD_LINES, day=date(2026, 11, 21))  # the owner's today, past UTC (R48)
    assert propose_keep(env, "C2", "Fondo F")["echo"]["kept_on"] == "2026-11-21"


def test_a_known_pot_reports_what_it_holds_after(env):
    with env.repo.tx() as c:
        record_opening(env.repo, c, WS, "f", "USD", 10000, Opening.CONFIRMED, "n", NOW)
    out = propose_keep(env, "C1", "Fondo F")
    assert out["echo"]["pot_balance_after"] == "520.00"
    assert env.yes(out)["pot_balance"] == "520.00"


def test_a_large_exchange_is_flagged(env):
    with env.repo.tx() as c:
        env.exchange(c, [LineInput("a", 50000)])
    assert propose_keep(env, "C2", "Fondo F")["high_value"] is True


# --- which pot ----------------------------------------------------------------------------
def test_new_pot_starts_known_and_at_zero(env):
    out = propose_keep(env, "C1", "Pote P", new_pot=True, place="Banco Uno")
    assert (out["echo"]["new_pot"], out["echo"]["place"], out["echo"]["pot_balance_after"]) == (
        True, "Banco Uno EUR", "420.00")
    assert count_rows(env.base, "counterparty") == 4  # nothing until "yes"
    assert env.yes(out)["pot_balance"] == "420.00"
    held = [r for r in env.svc.receivables(DELEG)["held_for_others"]
            if r["counterparty"] == "Pote P"]
    assert [(r["kind"], r["amount"], r["opening"], r["account"]) for r in held] == [
        ("FUND", "420.00", "CONFIRMED", "Banco Uno")]
    with env.repo.read() as c:
        [pot] = env.repo.find_by_alias(c, WS, "pote p")
        assert [e.kind for e in env.repo.entries(c, WS, pot.id)] == [EntryKind.PAYMENT]


def test_new_pot_without_a_place_leaves_it_unset(env):
    out = propose_keep(env, "C1", "Pote P", new_pot=True)
    assert out["echo"]["place"] is None
    env.yes(out)
    with env.repo.read() as c:
        [pot] = env.repo.find_by_alias(c, WS, "Pote P")
    assert (pot.kind, pot.status, pot.settles_to) == (CounterpartyKind.FUND, "ACTIVE", None)


def test_two_accounts_of_one_bank_are_told_apart(env):
    env.base.add_account(make_account(aid="acc-sav", currency="USD", institution="Bank Two",
                                      type=domain.AccountType.SAVINGS))
    out = propose_keep(env, "C1", "Pote P", new_pot=True, place="Bank Two")
    assert (out["error"], out["field"], out["candidates"]) == ("clarification_needed", "place", [
        "Banco Uno EUR", "Bank Two USD CURRENT", "Bank Two USD SAVINGS", "CASH_ABROAD"])
    assert propose_keep(env, "C1", "Pote P", new_pot=True, place="Bank Two USD")["error"] == \
        "clarification_needed"
    for place, shown in (("Bank Two USD SAVINGS", "Bank Two USD SAVINGS"),
                         ("bank two savings", "Bank Two USD SAVINGS"),
                         ("Bank Two current", "Bank Two USD CURRENT"),
                         ("EUR", "Banco Uno EUR")):
        assert propose_keep(env, "C1", "Pote P", new_pot=True, place=place)["echo"][
            "place"] == shown
    env.yes(propose_keep(env, "C1", "Pote P", new_pot=True, place="Bank Two USD SAVINGS"))
    with env.repo.read() as c:
        assert env.repo.find_by_alias(c, WS, "Pote P")[0].settles_to == "acc-sav"


def test_institution_plus_type_asks_when_another_currency_shares_them(env):
    for aid, cur in (("acc-sav", "USD"), ("acc-sav-eur", "EUR")):
        env.base.add_account(make_account(aid=aid, currency=cur, institution="Bank Two",
                                          type=domain.AccountType.SAVINGS))
    out = propose_keep(env, "C1", "Pote P", new_pot=True, place="Bank Two SAVINGS")
    assert out["candidates"] == ["Banco Uno EUR", "Bank Two EUR", "Bank Two USD CURRENT",
                                 "Bank Two USD SAVINGS", "CASH_ABROAD"]
    assert propose_keep(env, "C1", "Pote P", new_pot=True, place="Bank Two EUR")["ok"]


def test_unknown_pot_asks_and_never_creates_silently(env):
    out = propose_keep(env, "C1", "Fonda")
    assert out == {"ok": False, "error": "clarification_needed", "field": "pot",
                   "candidates": ["Fondo F"]}
    assert propose_keep(env, "C1", "Familiar A")["candidates"] == ["Fondo F"]  # not a pot
    assert count_rows(env.base, "counterparty") == 4
    assert count_rows(env.base, "pending_item") == 0


@pytest.mark.parametrize("kw,field,detail", [
    ({"pot": "fondo f", "new_pot": True}, "pot", {"reason": "exists"}),
    ({"pot": "Familiar A", "new_pot": True}, "pot", {"reason": "exists"}),
    ({"pot": "  ", "new_pot": True}, "pot", {}),
    ({"pot": "...", "new_pot": True}, "pot", {}),
    ({"pot": "Pote P", "new_pot": "yes"}, "new_pot", {"expected": "true or false"}),
    ({"pot": "Fondo F", "place": "Banco Uno"}, "place", {"reason": "existing_pot"})])
def test_a_pot_that_cannot_be_is_refused(env, kw, field, detail):
    before = written(env)
    assert refused(propose_keep(env, "C1", **kw)) == (field, detail)
    assert written(env) == before and count_rows(env.base, "pending_item") == 0


def test_yes_to_a_new_pot_whose_name_was_taken_meanwhile_writes_nothing(env):
    out = propose_keep(env, "C1", "Pote P", new_pot=True)
    env.yes(env.svc.propose_counterparty(DELEG, "Pote P", "FUND"))
    before = written(env)
    assert refused(env.yes(out)) == ("pot", {"reason": "exists"})
    assert written(env) == before


# --- refusals -----------------------------------------------------------------------------
@pytest.mark.parametrize("state,detail", [
    ("funded", {"reason": "paid", "ref": "F1"}), ("kept", {"reason": "kept", "ref": "W1"}),
    ("eur_line", {"reason": "eur_debt"})])
def test_refused(env, state, detail):
    ref = "C1"
    if state == "funded":
        with env.repo.tx() as c:
            env.move(c, "m1", -41400)
            create_funding(env.repo, c, WS, ["m1"],
                           [env.repo.exchange_by_ref(c, WS, "C1").id], env.q, NOW)
    elif state == "kept":
        env.yes(propose_keep(env, "C1", "Fondo F"))
    else:
        ref = "C2"
        with env.repo.tx() as c:
            env.exchange(c, [LineInput("a", 5000), LineInput("b", 8000)])
    before, asked = written(env), count_rows(env.base, "pending_item")
    assert refused(propose_keep(env, ref, "Fondo F")) == ("exchange_ref", detail)
    with pytest.raises(ValidationError) as again:  # the effect checks for itself
        keep(env, ref)
    assert again.value.detail == detail
    assert written(env) == before and count_rows(env.base, "pending_item") == asked


@pytest.mark.parametrize("ref", ["C9", "F1", "", None])
def test_an_unknown_exchange_is_refused(env, ref):
    assert refused(propose_keep(env, ref, "Fondo F")) == ("exchange_ref", {})


@pytest.mark.parametrize("pot", ["a", "p", "nobody"])
def test_the_effect_only_moves_money_into_a_pot(env, pot):
    before = written(env)
    with pytest.raises(ValidationError) as exc:
        keep(env, pot=pot)
    assert exc.value.field == "pot" and written(env) == before


def test_yes_after_the_exchange_changed_writes_nothing(env):
    out = propose_keep(env, "C1", "Pote P", new_pot=True)
    env.yes(env.svc.propose_correction(DELEG, "C1", NEW_LINES, None, "eran 320"))
    before = written(env)
    assert refused(env.yes(out)) == ("target", {"reason": "changed"})
    assert written(env) == before and env.item(out["code"]).resolved_at is None


def test_yes_after_the_exchange_was_reversed_writes_nothing(env):
    out = propose_keep(env, "C1", "Fondo F")
    env.yes(env.svc.propose_reverse(DELEG, "C1", "x"))
    before = written(env)
    assert refused(env.yes(out)) == ("target", {"reason": "changed"})
    assert written(env) == before


def test_an_exchange_is_kept_only_once(env):
    first, second = (propose_keep(env, "C1", "Fondo F"),
                     propose_keep(env, "C1", "Pote P", new_pot=True))
    env.yes(first)
    before = written(env)
    assert refused(env.yes(second)) == ("exchange_ref", {"reason": "kept", "ref": "W1"})
    assert written(env) == before and balance(env, "f") == -42000


# --- a kept exchange and the partner payments -----------------------------------------------
def matcher_env(tmp_path, lines=MATCHED):
    env = make_matcher(tmp_path)
    with env.repo.tx() as c:
        env.add(c, "f", "Fondo F", CounterpartyKind.FUND, opening=Opening.CONFIRMED)
        env.exchange(c, lines=lines)  # C1
    return env


def service(env):
    return ReceivablesService(env.repo.base, FakeAuthorizer(), WS, clock=lambda: env.now)


def test_a_later_matching_payment_is_not_linked_to_a_kept_exchange(tmp_path):
    env = matcher_env(tmp_path)
    keep(env)
    with env.repo.tx() as c:
        env.move(c, "m1", -27600, D15)  # exactly C1 at the ECB rate
    assert env.run() == counts(waiting=1)
    assert env.run() == counts(asked=1)
    assert count_rows(env.repo.base, "funding") == 0
    with env.repo.read() as c:
        link = env.item(c, "LINK_FUNDING:m1")
        assert link.options == ("REGISTER", "NOT_EXCHANGE")
        assert not any("C1" in str(v) for v in link.payload.values())


def test_two_payments_that_add_up_are_not_linked_to_a_kept_exchange(tmp_path):
    env = matcher_env(tmp_path)
    keep(env)
    with env.repo.tx() as c:
        env.move(c, "m1", -15000, D14)
        env.move(c, "m2", -12600, D15)
    assert env.run() == counts(waiting=2)
    assert count_rows(env.repo.base, "funding") == 0


def test_an_open_question_about_the_exchange_closes(tmp_path):
    env = matcher_env(tmp_path)
    svc = service(env)
    with env.repo.tx() as c:
        c1 = env.repo.exchange_by_ref(c, WS, "C1")
        env.exchange(c, day=D14, lines=MATCHED)  # C2: C1 is now an older open exchange
    env.now += timedelta(hours=1)
    assert env.run() == counts(asked=1)
    with env.repo.read() as c:
        assert env.item(c, f"PREVIOUS_UNPAID:{c1.id}").resolved_at is None
    out = svc.propose_keep_in_pot(DELEG, "C1", "Fondo F")
    assert svc.resolve(DELEG, out["code"], "yes")["ref"] == "W1"
    with env.repo.read() as c:
        item = env.item(c, f"PREVIOUS_UNPAID:{c1.id}")
        assert item.resolved_at is not None and item.resolution == "auto:settled"
    with env.repo.tx() as c:
        env.exchange(c, day=D15, lines=MATCHED)  # C3: asks again about what is still open
    env.now += timedelta(hours=1)
    assert env.run() == counts(asked=1)
    with env.repo.read() as c:
        assert [q.payload["exchange_ref"] for q in env.questions(c)] == ["C2"]


def test_an_old_payment_question_answered_with_a_kept_exchange(tmp_path):
    env = matcher_env(tmp_path)
    with env.repo.tx() as c:
        env.move(c, "m1", -27600, D15)
        question = ask_link_funding(env.repo, c, WS, "m1", env.q)
        assert "C1" in question.options
    keep(env)
    with env.repo.tx() as c:
        assert link_choice(env.repo, c, WS, "m1", "C1", env.q, env.now) == {
            "ok": False, "error": "exchange_already_paid"}
        assert link_choice(env.repo, c, WS, "m1", "ADD_TO:C1", env.q, env.now) == {
            "ok": False, "error": "exchange_not_paid"}
        assert link_choice(env.repo, c, WS, "m1", "ALL", env.q, env.now) == {
            "ok": False, "error": "no_open_exchange"}
    out = service(env).resolve(DELEG, question.code, "C1")  # the chat: asked again without C1
    assert out["status"] == "asked_again"
    with env.repo.read() as c:
        assert env.repo.pending_by_code(c, WS, out["code"]).options == (
            "REGISTER", "NOT_EXCHANGE")
    assert count_rows(env.repo.base, "funding") == 0


def test_a_payment_picked_for_a_kept_exchange_is_asked_about_not_the_exchange(tmp_path):
    env = matcher_env(tmp_path)
    with env.repo.tx() as c:
        env.exchange(c, day=D14, lines=MATCHED)  # C2
        env.move(c, "x1", -5000, D15, iban=None, name="Tienda")
    env.now += timedelta(hours=1)
    env.run()
    with env.repo.read() as c:
        [question] = env.questions(c)
    assert (question.kind, question.options) == (PendingKind.PREVIOUS_UNPAID, ("M:x1", "NOT_YET"))
    keep(env)
    out = service(env).resolve(DELEG, question.code, "M:x1")
    assert out["status"] == "asked_again"
    with env.repo.read() as c:
        [left] = env.questions(c)
    assert (left.code, left.kind, left.options) == (
        out["code"], PendingKind.LINK_FUNDING, ("C2", "REGISTER", "NOT_EXCHANGE"))


def test_a_funding_over_a_kept_exchange_is_refused(env):
    env.yes(propose_keep(env, "C1", "Fondo F"))
    before = written(env)
    with pytest.raises(ValidationError) as exc, env.repo.tx() as c:
        env.move(c, "m1", -41400)
        create_funding(env.repo, c, WS, ["m1"], [env.repo.exchange_by_ref(c, WS, "C1").id],
                       env.q, NOW)
    assert exc.value.detail == {"reason": "kept", "ref": "W1"}
    assert written(env) == before


# --- change or undo -------------------------------------------------------------------------
@pytest.mark.parametrize("call", ["correction", "reverse_C1"])
def test_changing_a_kept_exchange_names_what_to_undo_first(env, call):
    env.yes(propose_keep(env, "C1", "Fondo F"))
    before, asked = written(env), count_rows(env.base, "pending_item")
    if call == "correction":
        out = env.svc.propose_correction(DELEG, "C1", NEW_LINES, None, "x")
    else:
        out = env.svc.propose_reverse(DELEG, "C1", "x")
    assert refused(out) == ("exchange_ref", {"reason": "kept", "ref": "W1"})
    assert written(env) == before and count_rows(env.base, "pending_item") == asked


def test_changes_confirmed_after_the_exchange_was_kept_write_nothing(env):
    fix = env.svc.propose_correction(DELEG, "C1", NEW_LINES, None, "x")
    undo = env.svc.propose_reverse(DELEG, "C1", "x")
    env.yes(propose_keep(env, "C1", "Fondo F"))
    before = written(env)
    assert refused(env.yes(fix)) == ("target", {"reason": "changed"})
    assert refused(env.yes(undo)) == ("exchange_ref", {"reason": "kept", "ref": "W1"})
    with pytest.raises(ValidationError) as exc, env.repo.tx() as c:
        correct_exchange(env.repo, c, WS, env.repo.exchange_by_ref(c, WS, "C1").id,
                         [LineInput("a", 100)], None, "x", NOW, queue=env.q)
    assert exc.value.detail == {"reason": "kept", "ref": "W1"}
    assert written(env) == before


def test_undo_returns_the_exchange_to_owed(env):
    env.yes(propose_keep(env, "C1", "Fondo F", kept_on="2026-11-15"))
    ask = env.svc.propose_reverse(DELEG, "w1", "x")
    assert ask["high_value"] is True and no_ids(ask)
    assert ask["echo"] == {
        "type": "reverse", "ref": "W1", "reason": "x", "what": "pot_move", "move_kind": "KEEP",
        "pot": "Fondo F", "amount": "420.00", "currency": "USD", "moved_on": "2026-11-15",
        "exchange_ref": "C1"}
    assert env.yes(ask) == {"ok": True, "status": "reversed", "ref": "W1", "exchange_ref": "C1"}
    assert env.svc.receivables(DELEG)["owed_to_partner"]["amount"] == "420.00"
    assert balance(env, "f") == 0 and balance(env, "a") == 30000
    row = env.svc.exchanges(DELEG)["exchanges"][0]
    assert (row["status"], row["pot_ref"], row["pot"]) == ("OPEN", None, None)
    for ref in ("W1", "W9"):  # already undone, never existed
        assert refused(env.svc.propose_reverse(DELEG, ref, "x")) == ("pot_move", {})
    fixed = env.yes(env.svc.propose_correction(DELEG, "C1", NEW_LINES, None, "eran 320"))
    assert fixed["usd"] == "320.00"  # free to change again


def test_kept_again_after_an_undo_is_a_possible_duplicate_of_the_move(env):
    env.yes(propose_keep(env, "C1", "Fondo F"))
    env.yes(env.svc.propose_reverse(DELEG, "W1", "x"))
    again = propose_keep(env, "C1", "Fondo F")
    assert (again["status"], again["echo"]["duplicate_of"]) == ("possible_duplicate", "W1")
    assert env.yes(again, "other")["ref"] == "W2"
    assert balance(env, "f") == -42000


# --- pay out --------------------------------------------------------------------------------
@pytest.fixture
def pote(env):
    """Pote P holds 420.00 USD (W1)."""
    env.yes(propose_keep(env, "C1", "Pote P", new_pot=True))
    return env


def propose_pay(env, amount="100", pot="Pote P", currency="USD", description="Regalo", **kw):
    return env.svc.propose_pay_from_pot(DELEG, pot, amount, currency, description, **kw)


def held_row(env, label, currency="USD"):
    [row] = [r for r in env.svc.receivables(DELEG)["held_for_others"]
             if (r["counterparty"], r["currency"]) == (label, currency)]
    return row


def test_a_pot_may_go_below_zero_and_the_echo_says_so(pote):
    before = written(pote)
    out = propose_pay(pote, "500", description="Adelanto")
    assert out["echo"]["pot_balance_after"] == "-80.00" and out["echo"]["advanced"] == "80.00"
    assert out["high_value"] is True and written(pote) == before  # 500 USD or more
    assert pote.yes(out)["pot_balance"] == "-80.00"
    assert held_row(pote, "Pote P")["amount"] == "-80.00"


def test_the_echo_of_a_payout_says_what_the_pot_holds_in_other_currencies(pote):
    euros = propose_pay(pote, "30", currency="EUR")
    assert (euros["echo"]["pot_balance_after"], euros["echo"]["advanced"]) == ("-30.00", "30.00")
    assert euros["echo"]["other_balances"] == [{"currency": "USD", "amount": "420.00"}]
    assert propose_pay(pote)["echo"]["other_balances"] == []
    pote.yes(euros)
    assert propose_pay(pote, "70")["echo"]["other_balances"] == [
        {"currency": "EUR", "amount": "-30.00"}]
    unknown = propose_pay(pote, pot="Fondo F")["echo"]  # its opening is unknown: nothing to say
    assert (unknown["pot_balance_after"], unknown["other_balances"]) == (None, [])


def test_a_payout_without_a_bank_payment(pote):
    out = propose_pay(pote, "120.50", description="  Efectivo  ")
    assert pote.authz.calls[-1] == (DELEG, (Requirement("SELF", "CREATE"),))
    assert out["status"] == "confirmation_required" and out["high_value"] is False
    assert no_ids(out) and out["echo"] == {
        "type": "pay_from_pot", "pot": "Pote P", "amount": "120.50", "currency": "USD",
        "description": "Efectivo", "paid_on": "2026-11-20", "pot_balance_after": "299.50",
        "advanced": None, "other_balances": [], "payment": None}
    pote.now = NOW + timedelta(days=1)
    assert propose_pay(pote, "120.50", description="Efectivo")["code"] == out["code"]
    assert pote.yes(out) == {"ok": True, "ref": "W2", "pot": "Pote P", "amount": "120.50",
                             "currency": "USD", "paid_on": "2026-11-20", "pot_balance": "299.50"}
    [move] = raw_execute(pote.base, "SELECT id, kind, currency, amount_minor, moved_on, "
                         "exchange_id, description FROM pot_move WHERE number=2")
    assert move[1:] == ("PAYOUT", "USD", 12050, "2026-11-20", None, "Efectivo")
    [(kind, cur, amount, day)] = raw_execute(
        pote.base, "SELECT kind, currency, amount_minor, effective_on FROM ledger_entry "
        "WHERE source_ref=?", (move[0],))
    assert (kind, cur, amount, day) == ("CHARGE", "USD", 12050, "2026-11-20")
    assert count_rows(pote.base, "movement_link") == 0
    row = pote.svc.explain(DELEG, "W2")
    assert (row["move_kind"], row["description"], row["exchange_ref"]) == (
        "PAYOUT", "Efectivo", None)


def test_the_same_payout_twice_in_a_day_asks_if_it_is_another_one(pote):
    pote.yes(propose_pay(pote))
    again = propose_pay(pote)
    assert (again["status"], again["echo"]["duplicate_of"]) == ("possible_duplicate", "W2")
    assert pote.yes(again, "other")["pot_balance"] == "220.00"


@pytest.mark.parametrize("first,near", [
    ("2026-11-10", False), ("2026-11-11", True), ("2026-11-17", True), ("2026-11-18", False)])
def test_a_payout_of_the_same_amount_within_three_days_may_be_the_same_one(pote, first, near):
    pote.yes(propose_pay(pote, paid_on=first))
    out = propose_pay(pote, description="Otra cosa", paid_on="2026-11-14")
    if near:
        assert (out["status"], out["echo"]["duplicate_of"]) == ("possible_duplicate", "W2")
        done = pote.yes(out, "other")
    else:
        assert out["status"] == "confirmation_required" and "duplicate_of" not in out["echo"]
        done = pote.yes(out)
    assert (done["ref"], done["pot_balance"]) == ("W3", "220.00")


def test_only_a_live_payout_of_the_same_pot_currency_and_amount_counts(pote):
    pote.yes(propose_pay(pote))  # W2
    pote.yes(propose_pay(pote, "70"))  # W3
    pote.yes(pote.svc.propose_reverse(DELEG, "W3", "x"))
    for args in ({"amount": "99"}, {"amount": "70"}, {"currency": "EUR"}, {"pot": "Fondo F"},
                 {"amount": "420"}):  # W1 is a keep of 420.00 on this day
        out = propose_pay(pote, **{"description": "Otra cosa", **args})
        assert out["status"] == "confirmation_required" and "duplicate_of" not in out["echo"]


@pytest.mark.parametrize("args,undo", [
    ({"paid_on": "2026-11-16"}, False), ({"amount": "99"}, False), ({}, True)])
def test_the_second_yes_records_a_payout_that_is_not_the_same(pote, args, undo):
    one = propose_pay(pote)  # paid on the 20th
    two = propose_pay(pote, **{"description": "Otra cosa", **args})
    assert pote.yes(one)["ref"] == "W2"
    if undo:
        pote.yes(pote.svc.propose_reverse(DELEG, "W2", "x"))
    assert pote.yes(two)["ref"] == "W3"


def test_the_mark_names_the_nearest_payout_then_the_one_with_the_same_words(pote):
    for ref, day, what in (("W2", "2026-11-13", "Cena"), ("W3", "2026-11-14", "Cine"),
                           ("W4", "2026-11-14", "Regalo")):
        out = propose_pay(pote, description=what, paid_on=day)
        assert pote.yes(out, "yes" if ref == "W2" else "other")["ref"] == ref
    for what, ref in (("Regalo", "W4"), ("Cine", "W3"), ("Otra cosa", "W3")):
        out = propose_pay(pote, description=what, paid_on="2026-11-14")
        assert (out["status"], out["echo"]["duplicate_of"]) == ("possible_duplicate", ref)


def test_each_currency_of_a_pot_is_counted_apart(pote):
    out = propose_pay(pote, "10", currency="EUR")
    assert (out["echo"]["pot_balance_after"], out["echo"]["advanced"]) == ("-10.00", "10.00")
    assert pote.yes(out)["pot_balance"] == "-10.00"
    assert held_row(pote, "Pote P")["amount"] == "420.00"
    assert held_row(pote, "Pote P", "EUR")["amount"] == "-10.00"


def test_a_payout_of_a_pot_nobody_counted_yet_has_no_balance(env):
    out = propose_pay(env, pot="Fondo F")  # opening UNKNOWN
    assert (out["echo"]["pot_balance_after"], out["echo"]["advanced"]) == (None, None)
    assert env.yes(out)["pot_balance"] is None and balance(env, "f") == 10000


@pytest.mark.parametrize("kw,field,detail", [
    ({"amount": "0"}, "amount", {"expected": "a plain decimal such as 1250.50"}),
    ({"amount": "-5"}, "amount", {"expected": "a plain decimal such as 1250.50"}),
    ({"amount": 5}, "amount", {"expected": "a plain decimal such as 1250.50"}),
    ({"currency": "VES"}, "currency", {"allowed": "USD, EUR"}),
    ({"description": " "}, "description", {}),
    ({"paid_on": "2026-11-22"}, "paid_on", {"reason": "future"}),
    ({"paid_on": "14/11"}, "paid_on", {"expected": "YYYY-MM-DD"}),
    ({"paid_on": "0001-01-01"}, "paid_on", {"min": "2000-01-01"}),
    ({"paid_on": "1999-12-31"}, "paid_on", {"min": "2000-01-01"})])
def test_a_payout_that_cannot_be_is_refused(pote, kw, field, detail):
    before, asked = written(pote), count_rows(pote.base, "pending_item")
    assert refused(propose_pay(pote, **kw)) == (field, detail)
    assert written(pote) == before and count_rows(pote.base, "pending_item") == asked


def test_only_a_pot_pays_out(pote):
    out = propose_pay(pote, pot="Familiar A")
    assert (out["error"], out["field"], out["candidates"]) == (
        "clarification_needed", "pot", ["Fondo F", "Pote P"])
    before = written(pote)
    for bad in ({"pot": "a"}, {"pot": "nobody"}, {"amount": 0}, {"cur": "VES"}, {"what": " "}):
        args = {"pot": "f", "cur": "USD", "amount": 100, "what": "x", **bad}
        with pytest.raises(ValidationError), pote.repo.tx() as c:
            pay_out(pote.repo, c, WS, args["pot"], args["cur"], args["amount"], D15,
                    args["what"], None, pote.q, NOW)
    assert written(pote) == before


def test_undoing_a_move_says_what_the_pot_will_hold(pote):
    pote.yes(propose_pay(pote))
    keep_back = pote.svc.propose_reverse(DELEG, "W1", "x")["echo"]
    assert (keep_back["pot_balance_after"], keep_back["advanced"]) == ("-100.00", "100.00")
    payout = pote.svc.propose_reverse(DELEG, "W2", "x")
    assert payout["echo"]["pot_balance_after"] == "420.00"
    assert payout["echo"]["frees_payments"] == 0
    pote.yes(payout)
    assert held_row(pote, "Pote P")["amount"] == "420.00"
    assert refused(pote.svc.propose_reverse(DELEG, "W2", "x")) == ("pot_move", {})


# --- where a pot is -------------------------------------------------------------------------
def test_pot_place_sets_the_account_of_an_existing_fund(env):
    before = written(env)
    out = env.svc.propose_pot_place(DELEG, "Fondo F", "Bank Two")
    assert out["echo"] == {"type": "pot_place", "pot": "Fondo F", "place": "Bank Two USD",
                           "place_before": None}
    assert no_ids(out) and written(env) == before
    assert held_row(env, "Fondo F")["account"] is None
    assert env.yes(out) == {"ok": True, "status": "updated", "pot": "Fondo F",
                            "place": "Bank Two USD"}
    assert held_row(env, "Fondo F")["account"] == "Bank Two"
    abroad = env.svc.propose_pot_place(DELEG, "Fondo F", "cash abroad")
    assert (abroad["echo"]["place"], abroad["echo"]["place_before"]) == (
        "CASH_ABROAD", "Bank Two USD")
    env.yes(abroad)
    assert held_row(env, "Fondo F")["account"] == "CASH_ABROAD"
    back = env.svc.propose_pot_place(DELEG, "Fondo F", "EUR")
    assert back["echo"]["place_before"] == "CASH_ABROAD"


def test_the_reads_tell_two_accounts_of_one_bank_and_currency_apart(env):
    def shown(place):
        env.yes(env.svc.propose_pot_place(DELEG, "Fondo F", place))
        return held_row(env, "Fondo F")["account"]
    assert (shown("Bank Two"), shown("Banco Uno")) == ("Bank Two", "Banco Uno")
    for aid, cur in (("acc-sav", "USD"), ("acc-sav-eur", "EUR")):
        env.base.add_account(make_account(aid=aid, currency=cur, institution="Bank Two",
                                          type=domain.AccountType.SAVINGS))
    assert shown("Bank Two USD SAVINGS") == "Bank Two USD SAVINGS"
    assert shown("Bank Two USD CURRENT") == "Bank Two USD CURRENT"
    assert (shown("Bank Two EUR"), shown("Banco Uno")) == ("Bank Two", "Banco Uno")
    env.yes(env.svc.propose_counterparty(DELEG, "Familiar Z", "PERSON", [], pay_currency="USD",
                                         settles_to="Bank Two USD SAVINGS"))
    env.yes(env.svc.propose_opening(DELEG, "Familiar Z", "10", "USD", "APPROXIMATE", "n"))
    [owed] = [r for r in env.svc.receivables(DELEG)["owed_to_you"]
              if r["counterparty"] == "Familiar Z"]
    assert owed["where"] == "Bank Two USD SAVINGS"


def test_a_pot_may_go_back_and_forth_in_one_day(env):
    """A place is a state: saying it again is never the same fact told twice."""
    told = []
    for place in ("Bank Two", "Banco Uno", "Bank Two", "Banco Uno"):
        out = env.svc.propose_pot_place(DELEG, "Fondo F", place)
        assert out["status"] == "confirmation_required" and "duplicate_of" not in out["echo"]
        assert out["options"] == ["yes", "correct", "cancel"]
        assert env.svc.propose_pot_place(DELEG, "Fondo F", place)["code"] == out["code"]
        told.append((out, env.yes(out)))
        assert held_row(env, "Fondo F")["account"] == place
    before = written(env)
    assert [env.yes(out) for out, _ in told] == [done for _, done in told]  # each "yes" again
    assert held_row(env, "Fondo F")["account"] == "Banco Uno" and written(env) == before


def test_an_unknown_place_or_pot_asks(env):
    out = env.svc.propose_pot_place(DELEG, "Fondo F", "Banco Dos")
    assert (out["error"], out["field"], out["candidates"]) == (
        "clarification_needed", "place", ["Banco Uno EUR", "Bank Two USD", "CASH_ABROAD"])
    out = env.svc.propose_pot_place(DELEG, "Familiar A", "Bank Two")
    assert (out["error"], out["field"], out["candidates"]) == (
        "clarification_needed", "pot", ["Fondo F"])
    assert count_rows(env.base, "pending_item") == 0


def test_a_place_that_changed_since_the_echo_is_not_overwritten(env):
    first = env.svc.propose_pot_place(DELEG, "Fondo F", "Bank Two")
    env.yes(env.svc.propose_pot_place(DELEG, "Fondo F", "Banco Uno"))
    assert refused(env.yes(first)) == ("target", {"reason": "changed"})
    assert held_row(env, "Fondo F")["account"] == "Banco Uno"


# --- reads --------------------------------------------------------------------------------
def test_exchanges_and_explain_name_the_pot(env):
    with env.repo.tx() as c:
        env.exchange(c, [LineInput("a", 5000)], day=D14)  # C2, open
    env.yes(propose_keep(env, "C1", "Fondo F"))

    def refs(status):
        return [e["exchange_ref"] for e in env.svc.exchanges(DELEG, status)["exchanges"]]
    assert (refs("pot"), refs("OPEN"), refs("PAID"), refs(None)) == (
        ["C1"], ["C2"], [], ["C1", "C2"])
    assert refused(env.svc.exchanges(DELEG, "closed")) == (
        "status", {"allowed": "OPEN, PAID, POT"})
    c1 = env.svc.explain(DELEG, "C1")
    assert (c1["status"], c1["pot_ref"], c1["pot"], c1["fundings"]) == (
        "POT", "W1", "Fondo F", [])
    move = {"ok": True, "ref": "W1", "kind": "pot_move", "move_kind": "KEEP", "pot": "Fondo F",
            "currency": "USD", "amount": "420.00", "moved_on": D20.isoformat(),
            "exchange_ref": "C1", "description": "C1", "live": True}
    assert env.svc.explain(DELEG, "w1") == move
    env.yes(env.svc.propose_reverse(DELEG, "W1", "x"))
    assert env.svc.explain(DELEG, "W1") == {**move, "live": False}
    c1 = env.svc.explain(DELEG, "C1")
    assert (c1["status"], c1["pot_ref"], c1["pot"]) == ("OPEN", None, None)
    assert refused(env.svc.explain(DELEG, "W9")) == ("ref", {})
