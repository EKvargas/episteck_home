"""Trips in the chat: marking costs, undoing them and reading the total (synthetic data only)."""
from __future__ import annotations

from dataclasses import replace
from datetime import date

import pytest

from app.config import Settings
from app.dashboard.convert import rate_book
from app.deps import build_receivables_service
from app.movements.load import load_movements
from app.movements.service import MovementsService
from app.movements.trips import trip_views
from app.receivables.commands import Ctx
from app.receivables.corrections import correct_exchange, reverse
from app.receivables.funding import ask_link_funding
from app.receivables.household_model import DebtDirection, OtherDebt
from app.receivables.ledger import LineInput
from app.receivables.model import OWNER
from app.receivables.other_debts import record_debt
from app.receivables.pots import keep_exchange
from app.receivables.service import ReceivablesService
from app.service import AccessDenied
from app.store.household_repo import HouseholdRepository
from tests.support import FakeAuthorizer, SpyRepo, count_rows, make_account
from tests.test_dashboard_spending import FAMILY_IBAN, NOVEMBER, TODAY, Env
from tests.test_receivables_service import DELEG, D14, D15, NOW, PARTNER_IBAN, WS, no_ids
from tests.test_trips import D16, PENDING, exchange, fund, row, spend

FLIGHT = {"date": "2026-11-14", "amount": "200", "word": "Vuelos"}
HOTEL = {"date": "2026-11-15", "amount": "90.50", "word": "Hotel"}


@pytest.fixture
def env(tmp_path):
    return Env(tmp_path)


def ask(env, trip="Viaje A", new_trip=False, payments=None, exchanges=None, svc=None):
    return (svc or env.svc).propose_trip_costs(DELEG, trip, new_trip, payments, exchanges)


def new(env, *payments, trip="Viaje A", exchanges=None):
    """A new trip with these costs, asked and confirmed."""
    done = env.yes(ask(env, trip, True, list(payments), exchanges))
    assert done["ok"], done
    return done


def refusal(out):
    assert (out["ok"], out.get("error")) == (False, "validation_error"), out
    return out["field"], out["detail"]


def rows(env):
    return count_rows(env.base, "trip"), count_rows(env.base, "trip_cost")


def undo(env, ref):
    return env.svc.propose_reverse(DELEG, ref, "error")


def read(env, trip=None):
    out = env.movements.trips(DELEG, trip)
    assert out["ok"], out
    return out["trips"]


# --- mark ---------------------------------------------------------------------------------
def test_a_trip_is_shown_first_and_written_at_yes(env):
    spend(env)
    exchange(env)
    out = ask(env, " Viaje A ", True, [{**FLIGHT, "account": "Banco Uno", "text": "card"}],
              ["c1"])
    assert (out["status"], out["high_value"], out["options"]) == (
        "confirmation_required", False, ["yes", "correct", "cancel"])
    assert out["echo"] == {
        "type": "trip_costs", "trip": "Viaje A", "trip_ref": None, "new_trip": True, "costs": [
            {"word": "Vuelos", "date": "2026-11-14", "account": "Banco Uno EUR", "who": "TIENDA",
             "text": "card", "amount": "200.00", "currency": "EUR"},
            {"word": "Bolívares", "exchange_ref": "C1", "delivered_on": "2026-11-13",
             "amount": "120.00", "currency": "USD", "paid": False}]}
    assert no_ids(out) and rows(env) == (0, 0)
    done = env.yes(out)
    assert done == {
        "ok": True, "status": "recorded", "ref": "T1", "trip": "Viaje A",
        "costs": ["T1-1", "T1-2"], "total_eur": "200.00", "missing": [
            {"ref": "T1-2", "word": "Bolívares", "reason": "unpaid", "amount": "120.00",
             "currency": "USD", "exchange_ref": "C1"}]}
    assert rows(env) == (1, 2)
    assert env.yes(out) == done and rows(env) == (1, 2)  # a second "yes" writes nothing


@pytest.mark.parametrize("trip", ["viaje  á", " t1 "])
def test_costs_are_added_to_a_trip_by_name_or_ref(env, trip):
    spend(env)
    spend(env, "m2", 9050, D15)
    new(env, FLIGHT, trip="Viaje Á")
    out = ask(env, trip, payments=[HOTEL])
    assert [out["echo"][k] for k in ("trip", "trip_ref", "new_trip")] == ["Viaje Á", "T1", False]
    done = env.yes(out)
    assert (done["ref"], done["costs"], done["total_eur"], done["missing"]) == (
        "T1", ["T1-2"], "290.50", [])
    assert rows(env) == (1, 2)


def test_the_trip_is_known_or_new(env):
    spend(env)
    assert refusal(ask(env, payments=[FLIGHT])) == ("trip", {"reason": "unknown", "trips": []})
    new(env, FLIGHT)
    for said in ("Viaje", "T2", "T1-1"):
        assert refusal(ask(env, said, payments=[HOTEL])) == (
            "trip", {"reason": "unknown", "trips": ["Viaje A"]})
    assert refusal(ask(env, "VIAJE á", True, [HOTEL])) == ("trip", {"reason": "exists"})
    for said in ("T1", " t07 "):
        assert refusal(ask(env, said, True, [HOTEL])) == ("trip", {"reason": "reserved"})
    for said in (None, " ", "¡!", 7):
        assert refusal(ask(env, said, True, [HOTEL])) == ("trip", {})
    assert refusal(ask(env, "Viaje B", "yes", [HOTEL]))[0] == "new_trip"


def test_names_and_words_have_a_length(env):
    """Counted once trimmed. A trip of the full length is found again by its name."""
    spend(env)
    spend(env, "m2", 9050, D15)
    name, word = "V" * 60, "P" * 40
    long = {"reason": "too_long"}
    assert refusal(ask(env, name + "V", True, [FLIGHT])) == ("trip", long)
    assert refusal(ask(env, name, True, [FLIGHT, {**HOTEL, "word": word + "P"}])) == (
        "payments[1].word", long)
    assert rows(env) == (0, 0) and count_rows(env.base, "pending_item") == 0
    assert new(env, {**FLIGHT, "word": f" {word} "}, trip=f" {name} ")["trip"] == name
    assert env.yes(ask(env, name, payments=[HOTEL]))["costs"] == ["T1-2"]
    assert read(env, "T1")[0]["costs"][0]["word"] == word


def test_one_call_takes_one_to_twenty_costs(env):
    for n in range(20):
        spend(env, f"m{n}", 100 + n)
    exchange(env)
    bounds = ("costs", {"min": "1", "max": "20"})
    payments = [{"date": "2026-11-14", "amount": f"1.{n:02}", "word": "Comida"}
                for n in range(20)]
    assert refusal(ask(env, "Viaje A", True)) == bounds
    assert refusal(ask(env, "Viaje A", True, [], [])) == bounds
    assert refusal(ask(env, "Viaje A", True, payments, ["C1"])) == bounds
    assert len(new(env, *payments)["costs"]) == 20


@pytest.mark.parametrize("payments, exchanges, field, detail", [
    ({}, None, "payments", {}),
    (["x"], None, "payments[0]", {}),
    ([{**FLIGHT, "dat": "x"}], None, "payments[0].dat", {"reason": "unknown_key"}),
    ([FLIGHT, {"date": "2026-11-15", "amount": "1"}], None, "payments[1].word", {}),
    ([{**FLIGHT, "word": " "}], None, "payments[0].word", {}),
    ([{"word": "Vuelos", "amount": "200"}], None, "payments[0].date",
     {"expected": "YYYY-MM-DD"}),
    ([FLIGHT, {**FLIGHT, "amount": "7"}], None, "payments[1]", {"reason": "not_found"}),
    (None, "C1", "exchanges", {}),
    (None, [{"exchange": "C1", "word": "Comida"}], "exchanges[0]", {}),  # its word is fixed
    (None, ["C1", " c1"], "exchanges[1]", {"reason": "repeated"}),
    (None, ["C1", "C99"], "exchanges[1]", {"reason": "not_found"}),
    (None, ["bolívares"], "exchanges[0]", {"reason": "not_found"}),
])
def test_what_is_wrong_is_named(env, payments, exchanges, field, detail):
    spend(env)
    exchange(env)
    assert refusal(ask(env, "Viaje A", True, payments, exchanges)) == (field, detail)
    assert count_rows(env.base, "pending_item") == 0


def test_payments_that_read_the_same_are_different_costs(env):
    for mid in ("m1", "m2", "m3"):
        spend(env, mid)
    spend(env, "m4", day=D15)  # the same amount the day after: never taken for one of them
    new(env, FLIGHT, FLIGHT)
    assert env.yes(ask(env, payments=[FLIGHT]))["costs"] == ["T1-3"]
    assert refusal(ask(env, payments=[FLIGHT])) == (
        "payments[0]", {"reason": "in_trip", "ref": "T1-1"})
    assert read(env)[0]["total_eur"] == "600.00"


@pytest.mark.parametrize("again", [
    {}, {"word": "Avión"}, {"account": "Banco Uno"}, {"text": "card"}, {"date": "2026-11-13"}])
def test_the_same_payment_named_twice_is_refused(env, again):
    """However it is named again, and never taken for the equal one of the day after."""
    spend(env)
    repeated = ("payments[1]", {"reason": "repeated"})
    payments = [FLIGHT, {**FLIGHT, **again}]
    assert refusal(ask(env, "Viaje A", True, payments)) == repeated
    spend(env, "m2", day=D15)
    if "date" not in again:  # between two other days it is a question, not a repeat
        assert refusal(ask(env, "Viaje A", True, payments)) == repeated
    both = new(env, FLIGHT, {**FLIGHT, "date": "2026-11-15"})  # each by its own day
    assert (both["costs"], both["total_eur"]) == (["T1-1", "T1-2"], "400.00")


def test_equal_payments_named_more_often_than_there_are(env):
    spend(env)
    spend(env, "m2")
    assert refusal(ask(env, "Viaje A", True, [FLIGHT] * 3)) == (
        "payments[2]", {"reason": "repeated"})
    new(env, FLIGHT)
    assert refusal(ask(env, payments=[FLIGHT] * 2)) == ("payments[1]", {"reason": "repeated"})
    assert env.yes(ask(env, payments=[FLIGHT]))["costs"] == ["T1-2"]


def test_several_payments_that_fit_are_asked_about(env):
    env.base.add_account(make_account(aid="acc-eur-2", currency="EUR"))
    spend(env)
    spend(env, "m2", acc="acc-eur-2")
    out = ask(env, "Viaje A", True, [FLIGHT])
    assert (out["error"], out["field"]) == ("clarification_needed", "payments[0]")
    assert out["candidates"] == ["2026-11-14 · Banco Uno EUR · 200.00",
                                 "2026-11-14 · Bank EUR · 200.00"]
    assert ask(env, "Viaje A", True, [{**FLIGHT, "account": "Bank"}])["ok"]


def test_a_payment_not_posted_yet_is_refused(env):
    spend(env, status=PENDING)
    assert refusal(ask(env, "Viaje A", True, [FLIGHT])) == ("payments[0]", {"reason": "pending"})


# --- equal payments that post beside their PENDING rows (``ingest_movements``) ---------------
WAITS = {"reason": "pending"}
HOLDS = [("a1", "a2"), ("b1", "b2"), ("a1", "b2")]  # before, after and between the posted ids


def sync(env, *rows):
    env.base.ingest_movements(WS, "acc-eur", list(rows))


def holds(env, *mids):
    sync(env, *(row(mid, -20000, status=PENDING) for mid in mids))


def marked_rows(env):
    with env.repo.read() as c:
        return [cost.target_id for cost in HouseholdRepository(env.repo).trip_costs(
            c, HouseholdRepository(env.repo).trip_by_ref(c, WS, "T1").id)]


@pytest.mark.parametrize("days", [(D14, D14), (D14, D15), (D15, D16)])
@pytest.mark.parametrize("held", HOLDS)
def test_equal_payments_can_be_marked_once_they_post(env, held, days):
    """Two that wait at a time are linked to no posted row: both stay current for good."""
    holds(env, *held)
    assert refusal(ask(env, "Viaje A", True, [FLIGHT])) == ("payments[0]", WAITS)
    sync(env, *(row(mid, -20000, day) for mid, day in zip(("a3", "a4"), days)))
    assert len(env.base.current_movements(WS, "acc-eur")) == 4
    flights = [{**FLIGHT, "date": day.isoformat()} for day in days]
    done = new(env, *flights)
    assert (done["total_eur"], done["missing"]) == ("400.00", [])
    assert sorted(marked_rows(env)) == ["a3", "a4"]
    assert refusal(ask(env, payments=flights[:1])) == (
        "payments[0]", {"reason": "in_trip", "ref": "T1-1"})


@pytest.mark.parametrize("held", HOLDS)
def test_equal_payments_that_posted_on_other_days_are_asked_about(env, held):
    """The day of the purchase is that of the PENDING rows, which hide nothing."""
    holds(env, *held)
    sync(env, row("a3", -20000, D15), row("a4", -20000, D16))
    out = ask(env, "Viaje A", True, [FLIGHT])
    assert (out["error"], out["field"]) == ("clarification_needed", "payments[0]")
    assert [line[:10] for line in out["candidates"]] == ["2026-11-15", "2026-11-16"]


@pytest.mark.parametrize("held", HOLDS)
def test_of_two_equal_payments_the_posted_one_is_marked(env, held):
    """The second one still waits: named with the first one, it is that and not a repeat."""
    holds(env, *held)
    sync(env, row("a3", -20000))
    assert refusal(ask(env, "Viaje A", True, [FLIGHT, FLIGHT])) == ("payments[1]", WAITS)
    assert new(env, FLIGHT)["total_eur"] == "200.00" and marked_rows(env) == ["a3"]
    sync(env, row("a4", -20000, D15))
    assert refusal(ask(env, "Viaje B", True, [{**FLIGHT, "date": "2026-11-15"}] * 2)) == (
        "payments[1]", {"reason": "repeated"})  # both posted, whatever their old rows say


def test_a_payment_that_waits_beside_one_that_posted_over_its_own_row(env):
    holds(env, "a1")
    sync(env, row("a2", -20000))
    assert len(env.base.current_movements(WS, "acc-eur")) == 1
    assert refusal(ask(env, "Viaje A", True, [FLIGHT] * 2)) == (
        "payments[1]", {"reason": "repeated"})
    holds(env, "a0")
    assert refusal(ask(env, "Viaje A", True, [FLIGHT] * 2)) == ("payments[1]", WAITS)
    assert new(env, FLIGHT)["total_eur"] == "200.00" and marked_rows(env) == ["a1"]


# --- the payment of the named day waits, and one like it posted on another day ---------------
FLIGHT_15 = {**FLIGHT, "date": "2026-11-15"}


@pytest.mark.parametrize("held", ["a1", "z1"])  # before and after the posted ids
def test_a_payment_that_waits_is_never_taken_for_one_of_another_day(env, held):
    sync(env, row("n1", -20000, D14))
    sync(env, row(held, -20000, D15, status=PENDING))
    assert refusal(ask(env, "Viaje A", True, [FLIGHT_15])) == ("payments[0]", WAITS)
    assert refusal(ask(env, "Viaje A", True, [FLIGHT, FLIGHT_15])) == ("payments[1]", WAITS)


@pytest.mark.parametrize("held", ["a1", "z1"])
def test_a_payment_that_waits_is_not_in_the_trip_of_another_one(env, held):
    sync(env, row("n1", -20000, D14))
    new(env, FLIGHT)
    sync(env, row(held, -20000, D15, status=PENDING))
    assert refusal(ask(env, payments=[FLIGHT_15])) == ("payments[0]", WAITS)


@pytest.mark.parametrize("held", ["a1", "z1"])
def test_a_payment_that_waits_between_two_that_posted(env, held):
    """It is no question between the other two; once it posts, over its own row, it is found."""
    sync(env, row("n1", -20000, D14), row("n2", -20000, D16))
    sync(env, row(held, -20000, D15, status=PENDING))
    assert refusal(ask(env, "Viaje A", True, [FLIGHT_15])) == ("payments[0]", WAITS)
    sync(env, row("n3", -20000, D15))
    assert len(env.base.current_movements(WS, "acc-eur")) == 3
    new(env, FLIGHT_15)
    assert marked_rows(env) == [held]


def test_a_posted_payment_answers_for_the_one_that_waited_nearest_to_its_day(env):
    """Two that wait on different days: the one that has not posted is still told apart."""
    sync(env, row("a1", -20000, D14, status=PENDING), row("a2", -20000, D15, status=PENDING))
    sync(env, row("a3", -20000, D15))
    assert refusal(ask(env, "Viaje A", True, [FLIGHT])) == ("payments[0]", WAITS)
    new(env, FLIGHT_15)
    assert marked_rows(env) == ["a3"]


def test_a_payment_that_waits_with_another_text_hides_nothing(env):
    sync(env, row("n1", -20000, D14))
    sync(env, replace(row("h1", -20000, D15, status=PENDING), remittance="hotel"))
    for said in ({}, {"text": "hotel"}):
        assert refusal(ask(env, "Viaje A", True, [{**FLIGHT_15, **said}])) == ("payments[0]", WAITS)
    new(env, {**FLIGHT_15, "text": "card"})
    assert marked_rows(env) == ["n1"]


def test_a_payment_that_waits_in_another_account_hides_nothing(env):
    env.base.add_account(make_account(aid="acc-eur-2", currency="EUR"))
    sync(env, row("h1", -20000, D15, status=PENDING))
    env.base.ingest_movements(WS, "acc-eur-2", [row("n1", -20000, D14, acc="acc-eur-2")])
    for said in ({}, {"account": "Banco Uno"}):
        assert refusal(ask(env, "Viaje A", True, [{**FLIGHT_15, **said}])) == ("payments[0]", WAITS)
    new(env, {**FLIGHT_15, "account": "Bank"})
    assert marked_rows(env) == ["n1"]


@pytest.mark.parametrize("day", ["2026-11-13", "2026-11-15"])
def test_a_payment_that_posted_beside_the_named_day_is_still_found(env, day):
    """Nothing waits on the day the owner names: the days around it count, as before."""
    sync(env, row("n1", -20000, D14))
    new(env, {**FLIGHT, "date": day})
    assert marked_rows(env) == ["n1"]


def test_a_payment_that_is_something_else_is_refused_with_what_it_is(env):
    """Each one reads as the owner's spending figures read it."""
    env.base.add_account(make_account(aid="acc-two", currency="EUR"))
    spend(env, "transfer", 1000)
    env.base.insert_movement(row("in", 1000, D15, acc="acc-two"))
    with env.repo.tx() as c:
        env.move(c, "partner", -2000, iban=PARTNER_IBAN)
        env.move(c, "asked", -3000, iban=PARTNER_IBAN)
        question = ask_link_funding(env.repo, c, WS, "asked", env.q).code
        env.repo.insert_payer_rule(c, WS, env.repo.hash_key(FAMILY_IBAN), "a")
        env.add(c, 5000, D15, acc="acc-usd", name="", text="ZELLE FROM FAMILIAR A",
                iban=FAMILY_IBAN)
        env.add(c, -4000, D14, acc="acc-usd", name="", text="ZELLE PAYMENT TO FAMILIAR A")

    def said(amount):
        return refusal(ask(env, "Viaje A", True, [{**FLIGHT, "amount": amount}]))

    assert said("10") == ("payments[0]", {"reason": "not_own", "is": "own_transfer"})
    assert said("20") == ("payments[0]", {"reason": "not_own", "is": "exchange"})
    assert said("30") == ("payments[0]", {"reason": "not_own", "is": "unclear", "ref": question})
    assert said("40") == ("payments[0]", {"reason": "not_own", "is": "family_help"})  # no name


def test_a_payment_recorded_as_something_else_is_refused_with_its_ref(env):
    fund(env, "f1", 27600, exchange(env))
    spend(env)
    lend(env, "m1")
    for amount, ref in (("276", "F1"), ("200", "D1")):
        assert refusal(ask(env, "Viaje A", True, [{**FLIGHT, "amount": amount}])) == (
            "payments[0]", {"reason": "already_used", "ref": ref})


def lend(env, mid):
    debt = OtherDebt("d1", WS, 0, DebtDirection.OWED_TO_ME, "Familiar B", "b", "EUR", 20000, D14,
                     None, None, "", NOW)
    with env.repo.tx() as c:
        record_debt(env.repo, c, WS, debt, [mid], env.q)


def test_an_exchange_needs_a_part_of_the_owner(env):
    exchange(env, [LineInput("a", 10000)])  # C1
    exchange(env, [LineInput(OWNER, 10000, beneficiary_note="Familiar B")])  # C2
    exchange(env)  # C3, undone
    exchange(env)  # C4
    with env.repo.tx() as c:
        reverse(env.repo, c, WS, "C3", "error", env.q, env.now)
    for ref, reason in (("C1", "no_own_part"), ("C2", "no_own_part"), ("C3", "not_found")):
        assert refusal(ask(env, "Viaje A", True, None, ["C4", ref])) == (
            "exchanges[1]", {"reason": reason}), ref
    helped = ReceivablesService(env.base, env.authz, WS, clock=lambda: NOW,
                                default_help="Familiar B")
    assert refusal(ask(env, "Viaje A", True, None, ["C4"], svc=helped)) == (
        "exchanges[0]", {"reason": "no_own_part"})  # lines without a note are help there


def test_the_echo_says_whether_the_exchange_counts_already(env):
    """Only the owner's own line, in USD; "paid" once the payment posts, or kept in a pot."""
    lines = [LineInput(OWNER, 12000), LineInput("a", 15000),
             LineInput(OWNER, 3000, beneficiary_note="Familiar B")]
    exchange(env, lines)
    fund(env, "f2", 27600, exchange(env, lines), status=PENDING)
    fund(env, "f3", 27600, exchange(env, lines))
    kept = exchange(env)
    with env.repo.tx() as c:
        keep_exchange(env.repo, c, WS, kept.id, "f", D16, env.q, env.now)
    out = ask(env, "Viaje A", True, None, ["C1", "C2", "C3", "C4"])
    assert [(k["exchange_ref"], k["amount"], k["paid"]) for k in out["echo"]["costs"]] == [
        ("C1", "120.00", False), ("C2", "120.00", False), ("C3", "120.00", True),
        ("C4", "120.00", True)]
    assert [k["exchange_ref"] for k in env.yes(out)["missing"]] == ["C1", "C2"]


def test_a_cost_is_in_one_trip_at_most(env):
    spend(env)
    exchange(env)
    new(env, FLIGHT, exchanges=["C1"])
    for trip, is_new in (("Viaje A", False), ("Viaje B", True)):
        assert refusal(ask(env, trip, is_new, [FLIGHT])) == (
            "payments[0]", {"reason": "in_trip", "ref": "T1-1"})
        assert refusal(ask(env, trip, is_new, None, ["C1"])) == (
            "exchanges[0]", {"reason": "in_trip", "ref": "T1-2"})


# --- "yes" checks again -------------------------------------------------------------------
CHANGED = ("target", {"reason": "changed"})


def test_the_name_must_still_be_free_at_yes(env):
    spend(env)
    spend(env, "m2", 9050, D15)
    first, second = ask(env, "Viaje A", True, [FLIGHT]), ask(env, "viaje a", True, [HOTEL])
    env.yes(first)
    assert refusal(env.yes(second)) == ("trip", {"reason": "exists"})
    assert rows(env) == (1, 1)


def test_the_trip_must_still_be_there_at_yes(env):
    spend(env)
    spend(env, "m2", 9050, D15)
    new(env, FLIGHT)
    out = ask(env, payments=[HOTEL])
    env.yes(undo(env, "T1"))
    assert refusal(env.yes(out)) == CHANGED
    assert rows(env) == (1, 1)


def test_a_cost_marked_since_is_refused_at_yes(env):
    spend(env)
    first, second = ask(env, "Viaje A", True, [FLIGHT]), ask(env, "Viaje B", True, [FLIGHT])
    env.yes(first)
    assert refusal(env.yes(second)) == ("costs", {"reason": "in_trip", "ref": "T1-1"})
    assert rows(env) == (1, 1)


def test_a_payment_must_still_be_what_was_shown_at_yes(env):
    spend(env)
    spend(env, "m2", 9050, D15)
    amount, tied = ask(env, "Viaje A", True, [FLIGHT]), ask(env, "Viaje B", True, [HOTEL])
    env.base.insert_movement(row("m3", -20100, D15, supersedes="m1"))
    assert refusal(env.yes(amount)) == CHANGED
    lend(env, "m2")
    assert refusal(env.yes(tied)) == (
        "payment", {"reason": "not_own", "is": "other_debt", "ref": "D1"})
    spend(env, "m4", 700)
    posted = ask(env, "Viaje C", True, [{**FLIGHT, "amount": "7"}])
    env.base.insert_movement(row("m5", -700, supersedes="m4", status=PENDING))
    assert refusal(env.yes(posted)) == ("payment", {"reason": "pending"})
    assert rows(env) == (0, 0)


def test_the_owners_part_must_be_what_was_shown_at_yes(env):
    ex, _undone = exchange(env), exchange(env)
    first, second = (ask(env, f"Viaje {ref}", True, None, [ref]) for ref in ("C1", "C2"))
    with env.repo.tx() as c:
        correct_exchange(env.repo, c, WS, ex.id, [LineInput(OWNER, 9000), LineInput("a", 21000)],
                         None, "x", env.now, queue=env.q)
        reverse(env.repo, c, WS, "C2", "error", env.q, env.now)
    assert refusal(env.yes(first)) == refusal(env.yes(second)) == CHANGED
    assert rows(env) == (0, 0)


# --- undo -----------------------------------------------------------------------------------
def test_undoing_a_trip_says_how_many_costs_it_frees(env):
    spend(env)
    exchange(env)
    new(env, FLIGHT, exchanges=["C1"])
    out = undo(env, " t1 ")
    assert (out["echo"], out["high_value"]) == ({
        "type": "reverse", "ref": "T1", "reason": "error", "what": "trip", "trip": "Viaje A",
        "frees_costs": 2}, False)
    assert count_rows(env.base, "revocation") == 0
    assert env.yes(out) == {"ok": True, "status": "reversed", "ref": "T1"}
    assert read(env) == [] and refusal(undo(env, "T1")) == ("trip", {})
    # told again the same day it is a new mark, never a repeat of the undone one
    again = ask(env, "Viaje A", True, [FLIGHT], ["C1"])
    assert again["status"] == "confirmation_required"
    assert env.yes(again)["ref"] == "T2" and len(read(env)) == 1


def test_a_trip_that_changed_since_the_echo_is_not_undone(env):
    spend(env)
    spend(env, "m2", 9050, D15)
    new(env, FLIGHT)
    grown, gone = undo(env, "T1"), undo(env, "t1-1")
    env.yes(ask(env, payments=[HOTEL]))
    assert refusal(env.yes(grown)) == CHANGED
    env.yes(undo(env, "T1"))
    assert refusal(env.yes(gone)) == ("trip_cost", {})
    assert refusal(undo(env, "T1-1")) == ("trip_cost", {})


def test_a_trip_without_costs_stays_and_can_be_filled(env):
    spend(env)
    new(env, FLIGHT)
    out = undo(env, "t1-1")
    assert out["echo"] == {"type": "reverse", "ref": "T1-1", "reason": "error",
                           "what": "trip_cost", "trip": "Viaje A", "word": "Vuelos"}
    assert env.yes(out) == {"ok": True, "status": "reversed", "ref": "T1-1"}
    empty = {"ref": "T1", "name": "Viaje A", "total_eur": "0.00", "cost_count": 0, "missing": []}
    assert read(env) == [empty] and read(env, "T1") == [{**empty, "costs": []}]
    out = ask(env, payments=[FLIGHT])
    assert out["status"] == "confirmation_required" and env.yes(out)["costs"] == ["T1-2"]


# --- read ----------------------------------------------------------------------------------
def test_trips_are_read_with_their_totals_and_costs(env):
    spend(env)
    exchange(env)
    fund(env, "f1", 27600, exchange(env), day=D15)
    new(env, FLIGHT, exchanges=["C1", "C2"])
    spend(env, "m2", 9050, D16)
    new(env, {**HOTEL, "date": "2026-11-16"}, trip="Viaje B")
    missing = [{"ref": "T1-2", "word": "Bolívares", "reason": "unpaid", "amount": "120.00",
                "currency": "USD", "exchange_ref": "C1"}]
    older = {"ref": "T1", "name": "Viaje A", "total_eur": "310.40", "cost_count": 3,
             "missing": missing}
    out = read(env)
    assert no_ids(out) and out == [
        {"ref": "T2", "name": "Viaje B", "total_eur": "90.50", "cost_count": 1, "missing": []},
        older]
    costs = [
        {"ref": "T1-1", "word": "Vuelos", "date": "2026-11-14", "amount": "200.00",
         "currency": "EUR", "eur": "200.00", "counts": True, "missing": None,
         "exchange_ref": None},
        {"ref": "T1-2", "word": "Bolívares", "date": "2026-11-13", "amount": "120.00",
         "currency": "USD", "eur": None, "counts": False, "missing": "unpaid",
         "exchange_ref": "C1"},
        {"ref": "T1-3", "word": "Bolívares", "date": "2026-11-15", "amount": "110.40",
         "currency": "EUR", "eur": "110.40", "counts": True, "missing": None,
         "exchange_ref": "C2"}]
    for said in ("viaje á", " t1 "):
        assert read(env, said) == [{**older, "costs": costs}]


def test_an_exchange_with_a_payment_on_its_way_reads_paid_and_does_not_count(env):
    """A payment is linked before the bank posts it, so ``unpaid`` is no debt of the owner."""
    def said():
        [ex], [trip] = env.svc.exchanges(DELEG)["exchanges"], read(env)
        return ex["exchange_ref"], ex["status"], trip["total_eur"], [
            k["reason"] for k in trip["missing"]]

    fund(env, "f1", 27600, exchange(env), status=PENDING)
    new(env, exchanges=["C1"])
    assert said() == ("C1", "PAID", "0.00", ["unpaid"])
    env.base.insert_movement(row("f2", -27600, D16, supersedes="f1"))
    assert said() == ("C1", "PAID", "110.40", [])


def test_a_gone_cost_has_no_figures(env):
    exchange(env)
    new(env, exchanges=["C1"])
    with env.repo.tx() as c:
        reverse(env.repo, c, WS, "C1", "error", env.q, env.now)
    [trip] = read(env, "T1")
    assert trip["missing"] == [{"ref": "T1-1", "word": "Bolívares", "reason": "gone",
                                "amount": None, "currency": None, "exchange_ref": "C1"}]
    assert [trip["costs"][0][k] for k in ("date", "amount", "currency", "eur", "missing")] == [
        None, None, None, None, "gone"]


def test_a_cost_without_a_rate_is_told(env):
    env.base.add_account(make_account(aid="acc-ves", currency="VES", institution="Banco Uno"))
    spend(env)
    spend(env, "v1", 500000, acc="acc-ves", cur="VES")
    new(env, FLIGHT, {**FLIGHT, "amount": "5000", "word": "Comida"})
    [trip] = read(env, "T1")
    assert (trip["total_eur"], trip["cost_count"], trip["missing"]) == ("200.00", 2, [
        {"ref": "T1-2", "word": "Comida", "reason": "no_rate", "amount": "5000.00",
         "currency": "VES", "exchange_ref": None}])
    assert trip["costs"][1] == {
        "ref": "T1-2", "word": "Comida", "date": "2026-11-14", "amount": "5000.00",
        "currency": "VES", "eur": None, "counts": False, "missing": "no_rate",
        "exchange_ref": None}


def test_a_cost_that_is_something_else_now_is_told(env):
    spend(env)
    spend(env, "m2", 9050, D15)
    new(env, FLIGHT, HOTEL)
    lend(env, "m1")
    [trip] = read(env, "T1")
    assert (trip["total_eur"], trip["cost_count"], trip["missing"]) == ("90.50", 2, [
        {"ref": "T1-1", "word": "Vuelos", "reason": "not_own", "amount": "200.00",
         "currency": "EUR", "exchange_ref": None}])
    assert trip["costs"][0] == {
        "ref": "T1-1", "word": "Vuelos", "date": "2026-11-14", "amount": "200.00",
        "currency": "EUR", "eur": None, "counts": False, "missing": "not_own",
        "exchange_ref": None}


def test_an_unknown_trip_names_those_there_are(env):
    spend(env)
    new(env, FLIGHT)
    for said in ("Viaje B", "T9", "", 7):
        assert env.movements.trips(DELEG, said) == {
            "ok": False, "error": "unknown_trip", "trips": ["Viaje A"]}


def test_the_chat_and_the_page_give_the_same_total(env):
    """In another currency and another month, with the months that the page has loaded."""
    spend(env, amount=10870, acc="acc-usd", cur="USD")
    spend(env, "m2", 4000, date(2026, 10, 5))
    fund(env, "f1", 27600, exchange(env))
    done = new(env, {**FLIGHT, "amount": "108.70"},
               {"date": "2026-10-05", "amount": "40", "word": "Hotel"}, exchanges=["C1"])
    visible = env.base.list_accounts(WS)
    with env.repo.read() as c:
        loads = {NOVEMBER: load_movements(env.repo, c, WS, visible, NOVEMBER.start, NOVEMBER.end,
                                          TODAY, description_rules=False, default_help=None)}
        [page] = trip_views(env.repo, c, WS, visible, TODAY, rate_book(env.base.fx_rates),
                            description_rules=False, default_help=None, loads=loads)
    assert page.total_eur_minor == 25040  # 100.00 + 40.00 + 110.40
    assert read(env)[0]["total_eur"] == read(env, "T1")[0]["total_eur"] == "250.40"
    assert done["total_eur"] == "250.40"


# --- who may ------------------------------------------------------------------------------
def test_only_the_owner_marks_and_reads(env):
    spend(env)
    new(env, FLIGHT)
    env.base.add_member(WS, "PSN-2", "MEMBER")
    for authorizer in (FakeAuthorizer(actor="PSN-2"), FakeAuthorizer(allow={"SELF": False})):
        spy = SpyRepo(env.base)
        marks = ReceivablesService(spy, authorizer, WS, clock=lambda: NOW)
        reads = MovementsService(spy, authorizer, WS, clock=lambda: NOW)
        with pytest.raises(AccessDenied):
            marks.propose_trip_costs(DELEG, "Viaje A", False, [FLIGHT])
        with pytest.raises(AccessDenied):
            reads.trips(DELEG)
        # the role read needs a connection; no account, rate or movement is read
        assert set(spy.calls) <= {"connection", "workspace_scope", "is_member"}


def test_what_another_person_has_is_not_read(env):
    """A command has no grant for the accounts of others, so they decide nothing."""
    env.base.add_account(make_account(aid="acc-h", currency="EUR", owner_person_ids=("PSN-2",)))
    spend(env)
    env.base.insert_movement(row("in", 20000, D15, acc="acc-h"))  # reads as its other side
    assert new(env, FLIGHT)["total_eur"] == read(env)[0]["total_eur"] == "200.00"


def test_the_commands_take_the_default_help_of_the_reads(tmp_path):
    settings = Settings(db_path=str(tmp_path / "f.sqlite"), workspace_id=WS, pepper=b"p" * 16,
                        default_help_person="Familiar B")
    assert build_receivables_service(settings)._ctx("PSN-1").default_help == "Familiar B"


def test_a_command_always_says_who_acts(env):
    """Without the actor no account would be their own: a path that forgets it must fail."""
    with pytest.raises(TypeError, match="actor"):
        Ctx(env.repo, WS, env.q, NOW)
    with pytest.raises(TypeError, match="actor"):
        env.svc._ctx()
