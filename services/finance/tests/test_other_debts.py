"""Debts outside the exchanges, in both directions (synthetic data only)."""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from app import domain
from app.authz import Requirement
from app.movements.model import Interpretation, Kind
from app.movements.service import MovementsService
from app.receivables.explain import ask_explain_incoming
from app.receivables.funding import ask_link_funding
from app.receivables.household_model import DebtDirection, DebtEntryKind, OtherDebt
from app.receivables.ledger import ValidationError
from app.receivables.matcher import close_settled_questions
from app.receivables.model import MovementRoleKind
from app.receivables.other_debts import add_entry, record_debt, undo_debt
from app.store.household_repo import HouseholdRepository
from tests.support import count_rows, raw_execute
from tests.test_movement_links import interpretation, linked, marked, row, tie
from tests.test_pots import matcher_env, refused, service, written
from tests.test_receivables_service import DELEG, NOW, WS, Env, no_ids

D13, D14, D15 = (date(2026, 11, d) for d in (13, 14, 15))
PLAIN = {"expected": "a plain decimal such as 1250.50"}


@pytest.fixture
def env(tmp_path):
    return Env(tmp_path)


def lent(env, amount="500", who="Familiar A", cur="USD", on="2026-11-01", **kw):
    return env.svc.propose_debt(DELEG, who, "owed_to_me", amount, cur, on, **kw)


def owe(env, amount="2400", who="Banco Dos", cur="EUR", on="2026-05-01", **kw):
    return env.svc.propose_debt(DELEG, who, "i_owe", amount, cur, on, **kw)


def entry(env, amount, kind="payment", ref="D1", **kw):
    return env.svc.propose_debt_entry(DELEG, ref, kind, amount, **kw)


def rows(env, *who):
    return env.svc.receivables(DELEG, *who)["other_debts"]


def left(env, ref="D1"):
    return next((r["left"] for r in rows(env) if r["ref"] == ref), None)


def paid(day="2026-11-14", amount="120", **kw):
    return {"date": day, "amount": amount, **kw}


def bank(env, mid, amount, day=D14, cur="USD", **kw):
    env.base.insert_movement(row(mid, amount, day, cur=cur, **{
        "acc": "acc-usd" if cur == "USD" else "acc-eur", **kw}))


def picks(env, out):
    """The root movements a debt proposal would tie."""
    return [root for root, _ in env.item(out["code"]).payload["payload"]["payments"]]


# --- record a debt --------------------------------------------------------------------------
def test_both_directions_and_never_in_the_exchange_ledger(env):
    env.yes(env.svc.propose_debt(DELEG, "Familiar A", "owed_to_me", "500", "USD", "2026-11-01"))
    env.yes(env.svc.propose_debt(DELEG, "Banco Dos", "i_owe", "2400", "EUR", "2026-05-01",
                                 monthly_amount="200", ends_on="2027-12-01"))
    rows = env.svc.receivables(DELEG)["other_debts"]
    assert [(r["ref"], r["direction"], r["counterparty"], r["known_person"], r["left"])
            for r in rows] == [
        ("D1", "OWED_TO_ME", "Familiar A", True, "500.00"),
        ("D2", "I_OWE", "Banco Dos", False, "2400.00")]
    assert count_rows(env.base, "ledger_entry") == 0


def test_the_view_row_says_everything_about_the_debt(env):
    env.yes(owe(env, monthly_amount="200", ends_on="2027-12-01", note="Cuota fija"))
    [before] = rows(env)
    assert before == {
        "ref": "D1", "direction": "I_OWE", "counterparty": "Banco Dos", "known_person": False,
        "currency": "EUR", "left": "2400.00", "left_minor": 240000,
        "started_amount": "2400.00", "started_on": "2026-05-01", "monthly": "200.00",
        "ends_on": "2027-12-01", "note": "Cuota fija", "last_entry_on": None}
    env.yes(entry(env, "200", on="2026-11-10"))
    env.yes(entry(env, "150", on="2026-10-01"))  # told later, paid earlier
    assert rows(env) == [{**before, "left": "2050.00", "left_minor": 205000,
                          "last_entry_on": "2026-11-10"}]
    env.yes(lent(env))
    assert (rows(env)[0]["monthly"], rows(env)[0]["ends_on"], rows(env)[0]["note"]) == (
        None, None, None)


def test_owed_to_me_goes_first_then_the_oldest(env):
    for out in (owe(env, on="2026-01-01"), lent(env, on="2026-09-01"),
                owe(env, "10", on="2025-01-01"), lent(env, "20", on="2026-03-01")):
        env.yes(out)
    assert [r["ref"] for r in rows(env)] == ["D4", "D2", "D3", "D1"]


def test_the_echo_of_a_debt_says_what_yes_will_do_and_writes_nothing(env):
    before = written(env)
    out = owe(env, monthly_amount="200", ends_on="2027-12-01", note="Cuota fija")
    assert (out["status"], out["high_value"]) == ("confirmation_required", True)
    assert no_ids(out) and out["echo"] == {
        "type": "other_debt", "counterparty": "Banco Dos", "known_person": False,
        "direction": "I_OWE", "amount": "2400.00", "currency": "EUR",
        "started_on": "2026-05-01", "monthly": "200.00", "ends_on": "2027-12-01",
        "note": "Cuota fija", "payments": []}
    assert written(env) == before
    assert env.authz.calls == [(DELEG, (Requirement("SELF", "CREATE"),))]
    assert env.yes(out) == {
        "ok": True, "status": "recorded", "ref": "D1", "counterparty": "Banco Dos",
        "direction": "I_OWE", "amount": "2400.00", "currency": "EUR"}


@pytest.mark.parametrize("who,label,known", [
    ("  familiar á ", "Familiar A", True), ("Familiar", "Familiar", False),
    ("Banco  Dos S.A.", "Banco  Dos S.A.", False)])
def test_who_is_a_known_person_or_kept_as_written(env, who, label, known):
    out = lent(env, "50", who)
    assert (out["echo"]["counterparty"], out["echo"]["known_person"]) == (label, known)
    env.yes(out)
    [r] = rows(env)
    assert (r["counterparty"], r["known_person"]) == (label, known)
    assert raw_execute(env.base, "SELECT counterparty_id FROM other_debt") == [
        ("a" if known else None,)]


def test_a_note_keeps_the_ves_handed_over_and_nothing_is_converted(env):
    note = "Entregado 54321.00 VES a 181.07"
    out = env.yes(lent(env, "300", note=note))
    assert (out["amount"], out["currency"]) == ("300.00", "USD")
    [r] = rows(env)
    assert (r["note"], r["left"], r["currency"]) == (note, "300.00", "USD")
    assert refused(lent(env, "54321", cur="VES")) == ("currency", {"allowed": "USD, EUR"})


def test_the_days_default_to_today_and_a_retry_next_day_is_the_same_question(env):
    first = lent(env, on=None)
    env.now = NOW + timedelta(days=1)
    assert lent(env, on=None)["code"] == first["code"]
    env.yes(first)
    second = entry(env, "20")
    assert second["echo"]["on"] == "2026-11-21"
    env.now = NOW + timedelta(days=2)
    assert entry(env, "20")["code"] == second["code"]
    env.yes(second)
    assert (rows(env)[0]["started_on"], rows(env)[0]["last_entry_on"]) == (
        "2026-11-20", "2026-11-21")


@pytest.mark.parametrize("kw,field,detail", [
    ({"who": "  "}, "who", {}), ({"who": "..."}, "who", {}), ({"who": 3}, "who", {}),
    ({"direction": "mine"}, "direction", {"allowed": "OWED_TO_ME, I_OWE"}),
    ({"direction": None}, "direction", {"allowed": "OWED_TO_ME, I_OWE"}),
    ({"amount": "0"}, "amount", PLAIN), ({"amount": "-5"}, "amount", PLAIN),
    ({"amount": 500}, "amount", PLAIN), ({"amount": "1.250,50"}, "amount", PLAIN),
    ({"started_on": "2026-11-22"}, "started_on", {"reason": "future"}),
    ({"started_on": "01/11"}, "started_on", {"expected": "YYYY-MM-DD"}),
    ({"started_on": "0001-01-01"}, "started_on", {"min": "2000-01-01"}),
    ({"started_on": "1999-12-31"}, "started_on", {"min": "2000-01-01"}),
    ({"monthly_amount": "0"}, "monthly_amount", PLAIN),
    ({"ends_on": "2026-11-01"}, "ends_on",
     {"reason": "before_start", "started_on": "2026-11-01"}),
    ({"ends_on": "pronto"}, "ends_on", {"expected": "YYYY-MM-DD"}),
    ({"note": 7}, "note", {}),
    ({"payments": {"date": "2026-11-14", "amount": "1"}}, "payments", {}),
    ({"payments": [paid()] * 11}, "payments", {"max": "10"}),
    ({"payments": ["ayer"]}, "payments[0]", {}),
    ({"payments": [{"amount": "100"}]}, "payments[0].date", {"expected": "YYYY-MM-DD"}),
    ({"payments": [paid(bank="x")]}, "payments[0].bank", {"reason": "unknown_key"})])
def test_a_debt_that_cannot_be_is_refused(env, kw, field, detail):
    before = written(env)
    args = {"who": "Familiar A", "direction": "OWED_TO_ME", "amount": "500", "currency": "USD",
            "started_on": "2026-11-01", **kw}
    assert refused(env.svc.propose_debt(DELEG, **args)) == (field, detail)
    assert written(env) == before and count_rows(env.base, "pending_item") == 0


# --- payments, increases, corrections --------------------------------------------------------
def test_payment_correction_and_close(env):
    env.yes(lent(env))
    assert env.yes(entry(env, "120")) == {
        "ok": True, "status": "recorded", "ref": "D1-1", "debt_ref": "D1",
        "counterparty": "Familiar A", "currency": "USD", "left": "380.00"}
    assert left(env) == "380.00"
    assert env.yes(entry(env, "300", "correction"))["left"] == left(env) == "300.00"
    assert raw_execute(env.base, "SELECT number, kind, amount_minor FROM other_debt_entry") == [
        (1, "PAYMENT", -12000), (2, "CORRECTION", -8000)]
    assert env.yes(entry(env, "300"))["left"] == "0.00"
    assert rows(env) == []
    assert env.yes(entry(env, "40", "increase"))["left"] == left(env) == "40.00"


@pytest.mark.parametrize("kind,amount,change,after", [
    ("payment", "120", "-120.00", "380.00"), ("Increase", "50", "50.00", "550.00"),
    ("correction", "300", "-200.00", "300.00"), ("correction", "620", "120.00", "620.00")])
def test_the_echo_of_an_entry_shows_what_is_left_before_and_after(env, kind, amount, change,
                                                                  after):
    env.yes(lent(env))
    before = written(env)
    out = entry(env, amount, kind, ref="d1", on="2026-11-15", note="Efectivo")
    assert out["status"] == "confirmation_required" and no_ids(out)
    assert out["echo"] == {
        "type": "other_debt_entry", "debt_ref": "D1", "counterparty": "Familiar A",
        "direction": "OWED_TO_ME", "kind": kind.upper(), "amount": f"{amount}.00",
        "currency": "USD", "change": change, "left": "500.00", "left_after": after,
        "on": "2026-11-15", "note": "Efectivo", "payment": None}
    assert written(env) == before
    assert env.yes(out)["left"] == after


def test_payment_above_what_is_left_is_refused(env):
    env.yes(lent(env))
    before = written(env)
    out = entry(env, "500.01")
    assert out["field"] == "amount" and out["detail"] == {"max": "500.00"}
    assert written(env) == before


def test_a_payment_above_what_is_left_at_yes_is_refused(env):
    env.yes(lent(env))
    late = entry(env, "400")
    env.yes(entry(env, "150"))
    before = written(env)
    assert refused(env.yes(late)) == ("amount", {"max": "350.00"})
    assert written(env) == before and env.item(late["code"]).resolved_at is None


def test_correction_confirmed_after_another_payment_is_refused_as_changed(env):
    env.yes(lent(env))
    fix = entry(env, "300", "correction")
    env.yes(entry(env, "120"))
    before = written(env)
    assert refused(env.yes(fix)) == ("target", {"reason": "changed"})
    assert written(env) == before and left(env) == "380.00"


def test_a_debt_may_be_corrected_to_zero_but_not_to_what_it_is(env):
    env.yes(lent(env))
    before = written(env)
    assert refused(entry(env, "500", "correction")) == ("amount", {"reason": "same"})
    assert refused(entry(env, "-1", "correction")) == ("amount", PLAIN)
    assert written(env) == before
    first, second = entry(env, "0", "correction"), entry(env, "0", "correction", note="otra")
    assert first["echo"]["left_after"] == "0.00"
    assert env.yes(first)["left"] == "0.00" and rows(env) == []
    assert refused(env.yes(second)) == ("target", {"reason": "changed"})  # never an empty entry
    assert refused(entry(env, "0", "correction")) == ("amount", {"reason": "same"})
    assert refused(entry(env, "1")) == ("amount", {"max": "0.00"})
    assert count_rows(env.base, "other_debt_entry") == 1


@pytest.mark.parametrize("kw,field,detail", [
    ({"debt_ref": "D9"}, "debt_ref", {}), ({"debt_ref": "D1-1"}, "debt_ref", {}),
    ({"debt_ref": None}, "debt_ref", {}), ({"debt_ref": "C1"}, "debt_ref", {}),
    ({"kind": "gift"}, "kind", {"allowed": "PAYMENT, INCREASE, CORRECTION"}),
    ({"amount": "0"}, "amount", PLAIN), ({"amount": 5}, "amount", PLAIN),
    ({"on": "2026-11-22"}, "on", {"reason": "future"}), ({"note": 7}, "note", {}),
    ({"on": "0001-01-01"}, "on", {"min": "2000-01-01"}),
    ({"on": "1999-12-31"}, "on", {"min": "2000-01-01"}),
    ({"on": "2000-01-01"}, "on", {"min": "2026-11-01"}),
    ({"on": "2026-10-31"}, "on", {"min": "2026-11-01"}),
    ({"on": "2026-10-31", "kind": "increase"}, "on", {"min": "2026-11-01"}),
    ({"on": "2026-10-31", "kind": "correction"}, "on", {"min": "2026-11-01"}),
    ({"kind": "correction", "payment": paid()}, "payment", {"reason": "correction"})])
def test_an_entry_that_cannot_be_is_refused(env, kw, field, detail):
    env.yes(lent(env))
    before, asked = written(env), count_rows(env.base, "pending_item")
    args = {"debt_ref": "D1", "kind": "payment", "amount": "50", **kw}
    assert refused(env.svc.propose_debt_entry(DELEG, **args)) == (field, detail)
    assert written(env) == before and count_rows(env.base, "pending_item") == asked


def test_an_entry_of_a_debt_undone_since_is_refused_as_changed(env):
    env.yes(lent(env))
    late = [entry(env, "50"), entry(env, "300", "correction")]
    env.yes(env.svc.propose_reverse(DELEG, "D1", "x"))
    before = written(env)
    for out in late:
        assert refused(env.yes(out)) == ("target", {"reason": "changed"})
    assert written(env) == before


def debt_row(**kw):
    base = {"id": "x", "workspace_id": WS, "number": 0, "direction": DebtDirection.OWED_TO_ME,
            "label": "Banco Dos", "counterparty_id": None, "currency": "USD",
            "amount_minor": 100, "started_on": D14, "monthly_minor": None, "ends_on": None,
            "note": "", "created_at": NOW}
    return OtherDebt(**{**base, **kw})


def test_the_effects_check_for_themselves_before_their_first_write(env):
    bank(env, "m1", -12000)
    bank(env, "m2", -12000)
    env.yes(lent(env))
    tie(env, "m1", "D1")
    with env.repo.read() as c:
        debt_id = HouseholdRepository(env.repo).debt_by_ref(c, WS, "D1").id

    def debt(roots=(), **kw):
        return lambda c: record_debt(env.repo, c, WS, debt_row(**kw), roots, env.q)

    def change(kind, minor, root=None, of=debt_id, on=D14):
        return lambda c: add_entry(env.repo, c, WS, of, kind, minor, on, "", root, env.q, NOW)

    before, early = written(env), date(2026, 10, 31)  # the debt starts on 1 November
    pay, more, fix = DebtEntryKind.PAYMENT, DebtEntryKind.INCREASE, DebtEntryKind.CORRECTION
    for write, field in (
            (debt(amount_minor=0), "amount"), (debt(currency="VES"), "currency"),
            (debt(label=" "), "who"), (debt(counterparty_id="nobody"), "who"),
            (debt(monthly_minor=0), "monthly_amount"), (debt(ends_on=D14), "ends_on"),
            (debt(["m2", "m1"]), "payment"), (debt(["m2", "m2"]), "payments"),
            (debt(["nope"]), "payment"), (change(pay, -100, of="nope"), "debt"),
            (change(pay, 100), "amount"), (change(pay, -50001), "amount"),
            (change(more, -100), "amount"), (change(fix, 0), "amount"),
            (change(fix, -50001), "amount"), (change(pay, -100, "m1"), "payment"),
            (change(pay, -100, on=early), "on"), (change(more, 100, on=early), "on"),
            (change(fix, -100, on=early), "on")):
        with env.repo.tx() as c, pytest.raises(ValidationError) as exc:
            write(c)  # the transaction commits: a write before the check would stay
        assert exc.value.field == field
    assert written(env) == before
    with env.repo.tx() as c:
        assert record_debt(env.repo, c, WS, debt_row(), [], env.q).number == 2  # none was skipped


# --- the bank payments -----------------------------------------------------------------------
def test_money_lent_by_bank_stops_being_spending(env):
    for mid in ("m1", "m2"):
        bank(env, mid, -260000, cur="EUR", name="Familiar A")
    out = lent(env, "5600", payments=[paid(amount="2600"), paid(amount="2600.00")])
    shown = {"date": "2026-11-14", "account": "Banco Uno EUR", "amount": "2600.00",
             "currency": "EUR", "who": "FAMILIAR A", "text": "transfer"}
    assert out["echo"]["payments"] == [shown, shown] and no_ids(out)
    assert (out["echo"]["amount"], out["echo"]["currency"]) == ("5600.00", "USD")  # not summed
    assert picks(env, out) == ["m1", "m2"]
    assert interpretation(env, "m1").kind is Kind.OWN
    env.yes(out)
    for mid in ("m1", "m2"):
        assert interpretation(env, mid) == Interpretation(
            Kind.OTHER_DEBT, about="Familiar A", ref="D1")
    summary = MovementsService(env.base, env.authz, WS, clock=lambda: NOW).summary(
        DELEG, "2026-11")
    [block] = [b for b in summary["currencies"] if b["currency"] == "EUR"]
    assert block["spending"]["amount"] == "0.00"
    assert block["excluded"]["other_debt"]["out"]["amount"] == "5200.00"


def test_a_bank_repayment_is_not_income(env):
    env.yes(lent(env))
    bank(env, "in1", 25000, name="Familiar A")
    out = entry(env, "250", payment=paid(amount="250"))
    assert out["echo"]["payment"] == {
        "date": "2026-11-14", "account": "Bank Two USD", "amount": "250.00", "currency": "USD",
        "who": "FAMILIAR A", "text": "transfer"}
    assert out["echo"]["on"] == "2026-11-14"  # the day of the bank, not today
    assert env.yes(out)["left"] == "250.00"
    assert interpretation(env, "in1") == Interpretation(
        Kind.OTHER_DEBT, about="Familiar A", ref="D1-1")
    summary = MovementsService(env.base, env.authz, WS, clock=lambda: NOW).summary(
        DELEG, "2026-11")
    [block] = [b for b in summary["currencies"] if b["currency"] == "USD"]
    assert block["income"]["amount"] == "0.00"
    assert block["excluded"]["other_debt"]["in"]["amount"] == "250.00"


def test_a_debt_starts_on_the_earliest_day_of_its_payments_unless_a_day_is_stated(env):
    for mid, day in (("m1", D15), ("m2", D13), ("m3", D14)):
        bank(env, mid, -10000 * int(mid[1]), day)
    named = [paid("2026-11-15", "100"), paid("2026-11-13", "200"), paid(amount="300")]
    out = lent(env, "600", on=None, payments=named)
    assert out["echo"]["started_on"] == "2026-11-13"
    assert lent(env, "600", on="2026-11-10", payments=named)["echo"]["started_on"] == "2026-11-10"
    assert lent(env, "600", on=None)["echo"]["started_on"] == "2026-11-20"
    assert refused(lent(env, "600", on=None, payments=named, ends_on="2026-11-13")) == (
        "ends_on", {"reason": "before_start", "started_on": "2026-11-13"})
    env.now = NOW + timedelta(days=5)  # the day is the bank's: it does not go stale
    assert lent(env, "600", on=None, payments=named)["code"] == out["code"]
    env.yes(out)
    assert rows(env)[0]["started_on"] == "2026-11-13"


def test_an_entry_takes_the_day_of_its_payment_but_never_before_the_debt_starts(env):
    env.yes(lent(env, on="2026-11-14"))
    for mid, amount, day in (("in1", 1000, D13), ("in2", 2000, D14), ("in3", 3000, D15)):
        bank(env, mid, amount, day)

    def day_of(amount, **kw):
        return entry(env, amount, payment=paid(amount=amount), **kw)["echo"]["on"]
    assert [day_of(a) for a in ("10", "20", "30")] == ["2026-11-14", "2026-11-14", "2026-11-15"]
    assert day_of("30", on="2026-11-18") == "2026-11-18"
    out = entry(env, "30", payment=paid(amount="30"))
    env.now = NOW + timedelta(days=5)  # the day is the bank's: it does not go stale
    assert entry(env, "30", payment=paid(amount="30"))["code"] == out["code"]
    assert env.yes(out)["ok"] and rows(env)[0]["last_entry_on"] == "2026-11-15"


def test_an_entry_of_a_debt_that_starts_tomorrow_is_not_dated_before_it(env):
    env.yes(lent(env, on="2026-11-21"))  # the owner's today, not yet the one of UTC
    assert refused(entry(env, "20", on="2026-11-20")) == ("on", {"min": "2026-11-21"})
    out = entry(env, "20")
    assert out["echo"]["on"] == "2026-11-21" and env.yes(out)["ref"] == "D1-1"


def test_each_request_takes_a_different_movement_or_is_not_found(env):
    for mid in ("m1", "m2"):
        bank(env, mid, -130000)
    same = paid(amount="1300")
    before = written(env)
    assert refused(lent(env, "3900", payments=[same] * 3)) == (
        "payments[2]", {"reason": "not_found"})
    assert written(env) == before
    out = lent(env, "2600", payments=[same, same])
    assert picks(env, out) == ["m1", "m2"]
    env.yes(out)
    assert (linked(env, "m1"), linked(env, "m2")) == ("D1", "D1")
    assert refused(lent(env, "2600", who="Banco Dos", payments=[same])) == (
        "payments[0]", {"reason": "already_used", "ref": "D1"})


def test_a_question_about_one_of_the_payments_names_it(env):
    bank(env, "m1", -10000)
    for mid, day in (("m2", D13), ("m3", D15)):
        bank(env, mid, -20000, day)
    out = lent(env, "300", payments=[paid(amount="100"), paid(amount="200")])
    assert (out["error"], out["field"], out["candidates"]) == (
        "clarification_needed", "payments[1]",
        ["2026-11-13 · Bank Two USD · 200.00", "2026-11-15 · Bank Two USD · 200.00"])


@pytest.mark.parametrize("direction,kind,sign", [
    ("owed_to_me", None, -1), ("i_owe", None, 1),
    ("owed_to_me", "payment", 1), ("i_owe", "payment", -1),
    ("owed_to_me", "increase", -1), ("i_owe", "increase", 1)])
def test_the_direction_of_the_debt_decides_the_way_the_money_went(env, direction, kind, sign):
    env.yes(env.svc.propose_debt(DELEG, "Familiar B", direction, "900", "USD", "2026-10-01"))

    def propose():
        if kind is None:
            return env.svc.propose_debt(DELEG, "Familiar A", direction, "100", "USD",
                                        "2026-11-14", payments=[paid(amount="100")])
        return entry(env, "100", kind, payment=paid(amount="100"))
    bank(env, "wrong", -sign * 10000)
    field, detail = refused(propose())
    assert field in ("payments[0]", "payment") and detail == {"reason": "not_found"}
    bank(env, "right", sign * 10000)
    ref = env.yes(propose())["ref"]
    assert (linked(env, "right"), linked(env, "wrong")) == (ref, None)


@pytest.mark.parametrize("kind", ["payment", "increase"])
def test_an_entry_refuses_a_larger_payment_in_its_currency_only(env, kind):
    sign = 1 if kind == "payment" else -1
    env.yes(lent(env))
    bank(env, "big", sign * 25001)
    bank(env, "small", sign * 24000)
    bank(env, "eur", sign * 26000, cur="EUR")
    before = written(env)
    assert refused(entry(env, "250", kind, payment=paid(amount="250.01"))) == (
        "payment", {"reason": "larger", "max": "250.00"})
    assert written(env) == before
    for amount, cur in (("240.00", "USD"), ("260.00", "EUR")):
        echo = entry(env, "250", kind, payment=paid(amount=amount))["echo"]
        assert (echo["amount"], echo["payment"]["amount"], echo["payment"]["currency"]) == (
            "250.00", amount, cur)


def test_the_payments_that_created_a_debt_may_be_larger_than_it(env):
    bank(env, "m1", -80000)
    out = lent(env, "500", payments=[paid(amount="800")])
    assert (out["echo"]["amount"], out["echo"]["payments"][0]["amount"]) == ("500.00", "800.00")
    assert env.yes(out)["ref"] == linked(env, "m1") == "D1"


def test_a_payment_that_changed_or_was_used_before_yes_writes_nothing(env):
    env.yes(lent(env))
    pending = domain.MovementStatus.PENDING
    bank(env, "p1", -8000, tx="tx-p", status=pending)
    bank(env, "p2", -9000, tx="tx-q", status=pending)
    bank(env, "m1", -7000)
    bank(env, "in1", 6000)
    debt = lent(env, "80", "Banco Dos", payments=[paid(amount="80")])
    more = entry(env, "90", "increase", payment=paid(amount="90"))
    two = lent(env, "70", "Banco Dos", payments=[paid(amount="70")])
    back = entry(env, "60", payment=paid(amount="60"))
    env.base.ingest_movements(WS, "acc-usd", [row("b1", -8150, tx="tx-p"),
                                              row("b2", -9100, tx="tx-q")])
    tie(env, "m1", "W1")
    tie(env, "in1", "W2")
    before = written(env)
    for out in (debt, more):  # they posted with another amount
        assert refused(env.yes(out)) == ("target", {"reason": "changed"})
    for out, ref in ((two, "W1"), (back, "W2")):
        assert refused(env.yes(out)) == ("payment", {"reason": "already_used", "ref": ref})
    assert written(env) == before and linked(env, "p1") is None and linked(env, "p2") is None


# --- told twice ------------------------------------------------------------------------------
@pytest.mark.parametrize("first,near", [
    ("2026-11-10", False), ("2026-11-11", True), ("2026-11-17", True), ("2026-11-18", False)])
@pytest.mark.parametrize("what", ["debt", "payment", "increase"])
def test_the_same_again_within_three_days_asks_if_it_is_another_one(env, what, first, near):
    env.yes(lent(env, who="Familiar B", on="2026-10-01"))

    def propose(on, note=None):
        return lent(env, "70", on=on, note=note) if what == "debt" else \
            entry(env, "70", what, on=on, note=note)
    ref, other = ("D2", "D3") if what == "debt" else ("D1-1", "D1-2")
    assert env.yes(propose(first))["ref"] == ref
    out = propose("2026-11-14", "Otra cosa")
    assert marked(out) == (("possible_duplicate", ref) if near
                           else ("confirmation_required", None))
    assert propose("2026-11-14", "Otra cosa") == out  # the same open question, not a new one
    assert env.yes(out, "other" if near else "yes")["ref"] == other


def test_naming_the_bank_payment_or_not_makes_no_difference(env):
    bank(env, "m1", -50000)
    bank(env, "in1", 12000)
    env.yes(lent(env, on="2026-11-14"))
    again = lent(env, on="2026-11-14", payments=[paid(amount="500")])
    assert picks(env, again) == ["m1"] and marked(again) == ("possible_duplicate", "D1")
    env.yes(entry(env, "120", on="2026-11-14", payment=paid()))
    assert marked(entry(env, "120", on="2026-11-15")) == ("possible_duplicate", "D1-1")


def test_a_fact_dated_by_its_bank_payment_is_known_when_it_is_told_again_with_the_day(env):
    bank(env, "m1", -50000)
    bank(env, "in1", 12000)
    env.yes(lent(env, on=None, payments=[paid(amount="500")]))  # told on the 20th
    assert marked(lent(env, on="2026-11-14")) == ("possible_duplicate", "D1")
    env.yes(entry(env, "120", payment=paid()))
    assert marked(entry(env, "120", on="2026-11-14")) == ("possible_duplicate", "D1-1")
    assert env.yes(entry(env, "30", on="2026-11-17"))["ref"] == "D1-2"  # after the 14th


@pytest.mark.parametrize("kw", [
    {"who": "Familiar B"}, {"amount": "499"}, {"cur": "EUR"}, {"direction": "i_owe"}])
def test_only_a_live_debt_with_the_same_person_direction_currency_and_amount_counts(env, kw):
    env.yes(lent(env))
    args = {"who": "Familiar A", "direction": "owed_to_me", "amount": "500", "cur": "USD", **kw}
    out = env.svc.propose_debt(DELEG, args["who"], args["direction"], args["amount"],
                               args["cur"], "2026-11-01", note="Otra")
    assert marked(out) == ("confirmation_required", None)


def test_a_name_that_is_no_person_counts_as_the_same_whatever_its_case(env):
    env.yes(lent(env, who="Banco Dos"))
    assert marked(lent(env, who="banco dós", note="x")) == ("possible_duplicate", "D1")
    env.yes(env.svc.propose_reverse(DELEG, "D1", "x"))
    assert marked(lent(env, who="banco dós", note="y")) == ("confirmation_required", None)


def test_only_a_live_entry_of_the_same_debt_kind_and_amount_counts(env):
    env.yes(lent(env))
    env.yes(lent(env, who="Familiar B"))
    env.yes(entry(env, "70"))  # D1-1
    env.yes(entry(env, "30"))  # D1-2
    env.yes(env.svc.propose_reverse(DELEG, "D1-2", "x"))
    for args in (("70", "payment", "D2"), ("70", "increase"), ("71",), ("30",)):
        assert marked(entry(env, *args, note="Otra")) == ("confirmation_required", None)


def test_a_correction_is_never_a_repeated_one(env):
    env.yes(lent(env))
    first = entry(env, "400", "correction")  # 500.00 -> 400.00
    assert entry(env, "400", "correction")["code"] == first["code"]  # still the open question
    done = env.yes(first)
    env.yes(entry(env, "100", "increase"))
    second = entry(env, "400", "correction")  # 500.00 -> 400.00 again, the same day
    assert marked(second) == ("confirmation_required", None)
    again = env.yes(second)
    assert (again["ref"], again["left"]) == ("D1-3", "400.00")
    env.yes(env.svc.propose_reverse(DELEG, "D1-3", "x"))
    third = entry(env, "400", "correction")  # the one just undone
    assert marked(third) == ("confirmation_required", None)
    before = written(env)
    assert (env.yes(first), env.yes(second)) == (done, again)  # a retry records nothing
    assert written(env) == before and env.yes(third)["ref"] == "D1-4"


@pytest.mark.parametrize("what", ["debt", "entry"])
def test_of_two_open_proposals_of_one_fact_the_second_yes_is_refused(env, what):
    env.yes(lent(env, who="Familiar B"))
    bank(env, "m1", -7000)
    bank(env, "in1", 7000)

    def propose(named):
        pay = paid(amount="70") if named else None
        return lent(env, "70", on="2026-11-14", payments=[pay] if pay else None) \
            if what == "debt" else entry(env, "70", on="2026-11-14", payment=pay)
    ref, other = ("D2", "D3") if what == "debt" else ("D1-1", "D1-2")
    one, two = propose(False), propose(True)
    assert marked(one) == marked(two) == ("confirmation_required", None)
    done = env.yes(one)
    before = written(env)
    assert done["ref"] == ref
    for _ in range(2):
        assert env.yes(two) == {"ok": False, "error": "possible_duplicate", "duplicate_of": ref}
    assert written(env) == before and env.item(two["code"]).resolved_at is None
    again = propose(True)
    assert marked(again) == ("possible_duplicate", ref) and again["code"] != two["code"]
    assert env.item(two["code"]).resolution == "superseded"
    assert env.yes(again, "other")["ref"] == other and env.yes(one) == done


@pytest.mark.parametrize("what", ["payout", "debt", "entry"])
def test_a_refused_yes_is_not_asked_again_unmarked_the_next_day(env, what):
    """The day of the open question was filled in: the next day it is still judged by it."""
    if what == "entry":
        env.yes(lent(env, who="Familiar B"))

    def propose(on=None):
        if what == "payout":
            return env.svc.propose_pay_from_pot(DELEG, "Fondo F", "70", "USD", "Regalo",
                                                paid_on=on)
        return lent(env, "70", on=on) if what == "debt" else entry(env, "70", on=on)
    asked = propose()  # today, the 20th
    first = env.yes(propose("2026-11-17"))["ref"]
    env.now = NOW + timedelta(days=1)
    refusal = {"ok": False, "error": "possible_duplicate", "duplicate_of": first}
    assert env.yes(asked) == refusal
    fresh = propose()  # the 21st: four days after the 17th, so another one
    assert fresh["code"] != asked["code"] and marked(fresh) == ("confirmation_required", None)
    assert env.item(asked["code"]).resolution == "superseded"
    assert env.yes(fresh)["ok"] is True


# --- undo ------------------------------------------------------------------------------------
def test_undo_entry_and_undo_debt(env):
    bank(env, "m1", -50000)
    bank(env, "in1", 12000)
    bank(env, "in2", 3000)
    env.yes(lent(env, payments=[paid(amount="500")]))
    env.yes(entry(env, "120", payment=paid()))
    ask = env.svc.propose_reverse(DELEG, "d1-1", "x")
    assert ask["high_value"] is True and no_ids(ask)
    assert ask["echo"] == {
        "type": "reverse", "ref": "D1-1", "reason": "x", "what": "other_debt_entry",
        "counterparty": "Familiar A", "direction": "OWED_TO_ME", "currency": "USD",
        "left": "380.00", "left_after": "500.00", "entry_kind": "PAYMENT",
        "change": "-120.00", "on": "2026-11-14", "frees_payments": 1}
    assert env.yes(ask) == {"ok": True, "status": "reversed", "ref": "D1-1", "currency": "USD",
                            "left": "500.00"}
    assert left(env) == "500.00" and rows(env)[0]["last_entry_on"] is None
    assert interpretation(env, "in1").kind is Kind.OWN and linked(env, "m1") == "D1"

    assert env.yes(entry(env, "30", payment=paid(amount="30")))["ref"] == "D1-2"
    ask = env.svc.propose_reverse(DELEG, "D1", "x")
    assert ask["high_value"] is True and no_ids(ask)
    assert ask["echo"] == {
        "type": "reverse", "ref": "D1", "reason": "x", "what": "other_debt",
        "counterparty": "Familiar A", "direction": "OWED_TO_ME", "currency": "USD",
        "left": "470.00", "amount": "500.00", "started_on": "2026-11-01", "entries": ["D1-2"],
        "frees_payments": 2}
    assert env.yes(ask) == {"ok": True, "status": "reversed", "ref": "D1"}
    assert rows(env) == []
    for mid in ("m1", "in1", "in2"):
        assert interpretation(env, mid).kind is Kind.OWN
    assert env.yes(lent(env, payments=[paid(amount="500")]), "other")["ref"] == "D2"


@pytest.mark.parametrize("ref,field", [
    ("D9", "debt"), ("D2", "debt"), ("D1-9", "debt_entry"), ("D1-1", "debt_entry"),
    ("D2-1", "debt_entry"), ("D1-", "ref"), ("C1-1", "ref"), ("D1-1-1", "ref")])
def test_only_a_live_debt_or_entry_is_undone(env, ref, field):
    env.yes(lent(env))
    env.yes(entry(env, "50"))
    env.yes(env.svc.propose_reverse(DELEG, "D1-1", "x"))
    env.yes(owe(env))
    env.yes(entry(env, "50", ref="D2"))
    env.yes(env.svc.propose_reverse(DELEG, "D2", "x"))
    before = written(env)
    assert refused(env.svc.propose_reverse(DELEG, ref, "x")) == (field, {})
    if field != "ref":
        with env.repo.tx() as c, pytest.raises(ValidationError) as exc:
            undo_debt(env.repo, c, WS, ref, "x", env.q, NOW)
        assert exc.value.field == field
    assert written(env) == before


def test_undoing_an_increase_already_paid_is_refused(env):
    env.yes(lent(env))
    env.yes(entry(env, "200", "increase"))
    early = env.svc.propose_reverse(DELEG, "D1-1", "x")
    env.yes(entry(env, "650"))
    before = written(env)
    refusal = ("ref", {"reason": "below_zero", "left_after": "-150.00"})
    assert refused(env.svc.propose_reverse(DELEG, "D1-1", "x")) == refusal
    with env.repo.tx() as c, pytest.raises(ValidationError) as exc:
        undo_debt(env.repo, c, WS, "D1-1", "x", env.q, NOW)
    assert (exc.value.field, exc.value.detail) == refusal
    assert refused(env.yes(early)) == ("target", {"reason": "changed"})
    assert written(env) == before and left(env) == "50.00"


@pytest.mark.parametrize("ref", ["D1", "D1-1"])
def test_an_undo_confirmed_after_the_debt_moved_is_refused_as_changed(env, ref):
    env.yes(lent(env))
    env.yes(entry(env, "120"))
    ask = env.svc.propose_reverse(DELEG, ref, "x")
    env.yes(entry(env, "80"))  # the echo did not show it
    before = written(env)
    assert refused(env.yes(ask)) == ("target", {"reason": "changed"})
    assert written(env) == before and left(env) == "300.00"


# --- undo asks again -------------------------------------------------------------------------
def ask_who(env, mid):
    with env.repo.tx() as c:
        mv = env.repo.movement_current(c, WS, mid)
        return (ask_explain_incoming(env.repo, c, WS, mv, env.q) if mv.amount_minor > 0
                else ask_link_funding(env.repo, c, WS, mid, env.q)).code


def undo(env, ref):
    return env.yes(env.svc.propose_reverse(DELEG, ref, "x"))


def open_questions(env):
    return raw_execute(env.base, "SELECT code, dedupe_key FROM pending_item WHERE resolved_at "
                       "IS NULL AND kind<>'CONFIRM' ORDER BY rowid")


def test_undoing_a_debt_asks_again_about_every_payment_it_had_answered(env):
    bank(env, "in1", 50000)  # it created the debt
    bank(env, "in2", 7000)
    bank(env, "e1", -10000, cur="EUR")  # it paid it back
    old = [ask_who(env, mid) for mid in ("in1", "e1")]  # nobody asked about in2
    env.yes(owe(env, "570", "Banco Dos", "USD", "2026-11-14",
                payments=[paid(amount="500"), paid(amount="70")]))
    env.yes(entry(env, "110", payment=paid(amount="100")))
    assert [env.item(code).resolution for code in old] == ["auto:settled"] * 2
    assert open_questions(env) == []
    out = undo(env, "D1")
    asked = open_questions(env)
    assert [key for _, key in asked] == ["EXPLAIN_INCOMING:in1", "LINK_FUNDING:e1"]
    assert out == {"ok": True, "status": "reversed", "ref": "D1",
                   "questions": [code for code, _ in asked]}
    assert env.svc.resolve(DELEG, out["questions"][0], "NOT_EXCHANGE")["ok"]


def test_undoing_an_entry_asks_again_about_its_payment(env):
    env.yes(lent(env))
    bank(env, "in1", 12000)
    old = ask_who(env, "in1")
    env.yes(entry(env, "120", payment=paid()))
    out = undo(env, "D1-1")
    [(code, key)] = open_questions(env)
    assert key == "EXPLAIN_INCOMING:in1" and code != old
    assert out == {"ok": True, "status": "reversed", "ref": "D1-1", "currency": "USD",
                   "left": "500.00", "questions": [code]}
    assert interpretation(env, "in1") == Interpretation(Kind.UNCLEAR, ref=code)
    env.yes(entry(env, "120", payment=paid()), "other")  # tied and freed a second time
    assert open_questions(env) == []
    assert len(undo(env, "D1-2")["questions"]) == 1


def test_undoing_a_payout_asks_again_which_exchange_it_paid(tmp_path):
    env = matcher_env(tmp_path)
    svc = service(env)
    with env.repo.tx() as c:
        env.move(c, "m1", -9999, D15)
        old = ask_link_funding(env.repo, c, WS, "m1", env.q)
    out = svc.propose_pay_from_pot(DELEG, "Fondo F", "100", "USD", "Regalo",
                                   payment={"date": "2026-11-15", "amount": "99.99"})
    svc.resolve(DELEG, out["code"], "yes")
    done = svc.resolve(DELEG, svc.propose_reverse(DELEG, "W1", "x")["code"], "yes")
    with env.repo.read() as c:
        [asked] = env.questions(c)
    assert (asked.dedupe_key, asked.options) == ("LINK_FUNDING:m1", old.options)
    assert asked.code != old.code and done == {
        "ok": True, "status": "reversed", "ref": "W1", "exchange_ref": None,
        "questions": [asked.code]}
    assert svc.resolve(DELEG, asked.code, "C1")["funding_ref"] == "F1"


def test_what_the_owner_answered_is_not_asked_again(env):
    env.yes(lent(env))
    bank(env, "in1", 12000)
    assert env.svc.resolve(DELEG, ask_who(env, "in1"), "NOT_EXCHANGE")["ok"]
    env.yes(entry(env, "120", payment=paid()))
    assert "questions" not in undo(env, "D1-1") and open_questions(env) == []


def test_a_payment_the_owner_said_to_register_is_not_asked_again(env):
    env.yes(owe(env))
    bank(env, "e1", -10000, cur="EUR")
    assert env.svc.resolve(DELEG, ask_who(env, "e1"), "REGISTER")["ok"]  # it leaves no role
    env.yes(entry(env, "100", payment=paid(amount="100")))
    assert "questions" not in undo(env, "D1-1") and open_questions(env) == []


def test_a_payment_hidden_by_a_rule_since_it_was_asked_is_not_asked_again(env):
    env.yes(lent(env))
    bank(env, "in1", 12000)
    ask_who(env, "in1")
    with env.repo.tx() as c:  # as the matcher does once a rule says who sent it
        env.repo.insert_movement_role(c, WS, "in1", MovementRoleKind.NOT_EXCHANGE)
        assert close_settled_questions(env.repo, c, WS, env.q) == 1
    env.yes(entry(env, "120", payment=paid()))
    assert "questions" not in undo(env, "D1-1") and open_questions(env) == []


# --- reads -----------------------------------------------------------------------------------
def test_receivables_for_one_person_shows_only_their_debts(env):
    env.yes(lent(env))
    env.yes(lent(env, "80", "Familiar B"))
    env.yes(owe(env, "30", "Familiar A"))
    env.yes(owe(env))
    assert [r["ref"] for r in rows(env, "familiar a")] == ["D1", "D3"]
    assert [r["ref"] for r in rows(env, "Familiar B")] == ["D2"]
    assert rows(env, "Fondo F") == []
    assert [r["ref"] for r in rows(env)] == ["D1", "D2", "D3", "D4"]


def test_explain_shows_a_debt_with_its_live_entries(env):
    env.yes(owe(env, monthly_amount="200", ends_on="2027-12-01", note="Cuota fija"))
    env.yes(entry(env, "200", on="2026-06-01", note="Junio"))
    env.yes(entry(env, "90", on="2026-07-01"))
    env.yes(entry(env, "2300", "correction", on="2026-08-01"))
    env.yes(env.svc.propose_reverse(DELEG, "D1-2", "x"))
    shown = {
        "ok": True, "ref": "D1", "kind": "other_debt", "direction": "I_OWE",
        "counterparty": "Banco Dos", "known_person": False, "currency": "EUR",
        "left": "2390.00", "left_minor": 239000, "started_amount": "2400.00",
        "started_on": "2026-05-01", "monthly": "200.00", "ends_on": "2027-12-01",
        "note": "Cuota fija", "last_entry_on": "2026-08-01", "live": True, "entries": [
            {"ref": "D1-1", "entry_kind": "PAYMENT", "change": "-200.00", "on": "2026-06-01",
             "note": "Junio"},
            {"ref": "D1-3", "entry_kind": "CORRECTION", "change": "190.00", "on": "2026-08-01",
             "note": None}]}
    out = env.svc.explain(DELEG, "d1")
    assert out == shown and no_ids(out)
    env.yes(env.svc.propose_reverse(DELEG, "D1", "x"))
    assert env.svc.explain(DELEG, "D1") == {**shown, "live": False}
    assert refused(env.svc.explain(DELEG, "D9")) == ("ref", {})


def test_the_logs_never_say_who_nor_how_much(env, caplog):
    caplog.set_level("DEBUG", logger="finance")
    env.yes(lent(env, "777", note="Entregado"))
    env.yes(entry(env, "55"))
    entry(env, "9999")
    env.yes(env.svc.propose_reverse(DELEG, "D1", "x"))
    text = " ".join(r.getMessage() for r in caplog.records)
    assert "other_debt_entry" in text
    for secret in ("Familiar", "777", "55", "9999", "722", "Entregado"):
        assert secret not in text


# --- explain an entry ref ----------------------------------------------------------------
@pytest.mark.parametrize("ref", ["D1-1", "d1-1", " D1-1 "])
def test_explain_of_an_entry_answers_with_its_debt(env, ref):
    env.yes(lent(env))
    env.yes(entry(env, "120"))
    out = env.svc.explain(DELEG, ref)
    assert out == env.svc.explain(DELEG, "D1") and out["ref"] == "D1" and no_ids(out)
    assert [e["ref"] for e in out["entries"]] == ["D1-1"]


def test_explain_of_an_undone_entry_still_answers_with_its_debt(env):
    env.yes(lent(env))
    env.yes(entry(env, "120"))
    env.yes(env.svc.propose_reverse(DELEG, "D1-1", "x"))
    out = env.svc.explain(DELEG, "D1-1")
    assert (out["ref"], out["live"], out["entries"]) == ("D1", True, [])
    env.yes(env.svc.propose_reverse(DELEG, "D1", "x"))
    out = env.svc.explain(DELEG, "D1-1")
    assert (out["ref"], out["live"]) == ("D1", False)


@pytest.mark.parametrize("ref", ["D1-2", "D1-0", "D9-1", "D1-999999999"])
def test_explain_of_an_unknown_entry_ref_never_lists_people(env, ref):
    env.yes(lent(env))
    env.yes(entry(env, "120"))
    out = env.svc.explain(DELEG, ref)
    assert out == env.svc.explain(DELEG, "D9") == {
        "ok": False, "error": "validation_error", "field": "ref", "detail": {}}
