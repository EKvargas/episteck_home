"""Trips: what the owner marks, and what each one cost (synthetic data only)."""
from __future__ import annotations

import sqlite3
from datetime import date

import pytest

from app import domain
from app.dashboard.convert import RateBook
from app.dashboard.spending import month_block
from app.movements import trips as trips_module
from app.movements.load import load_movements
from app.movements.model import Kind, Period
from app.movements.trips import payment_meaning, trip_views
from app.receivables.corrections import correct_exchange, reverse
from app.receivables.funding import create_funding
from app.receivables.household_model import (
    EXCHANGE_WORD, DebtDirection, OtherDebt, TripCostKind,
)
from app.receivables.ledger import LineInput, ValidationError
from app.receivables.model import OWNER
from app.receivables.other_debts import record_debt
from app.receivables.pots import keep_exchange
from app.receivables.trips import add_costs, undo_trip
from app.store.household_repo import HouseholdRepository
from tests.support import count_rows, make_account, raw_execute
from tests.test_dashboard_spending import BOOK, NOVEMBER, TODAY, Env
from tests.test_receivables_service import D13, D14, D15, NOW, WS

D16 = date(2026, 11, 16)
OCTOBER = Period(date(2026, 10, 1), date(2026, 10, 31), "2026-10")
PAYMENT, EXCHANGE = TripCostKind.PAYMENT, TripCostKind.EXCHANGE
PENDING, BOOKED = domain.MovementStatus.PENDING, domain.MovementStatus.BOOKED
SHARED = [LineInput(OWNER, 12000), LineInput("a", 18000)]  # 300.00 USD, 40 % the owner's


@pytest.fixture
def env(tmp_path):
    return Env(tmp_path)


def row(mid, amount, day=D14, acc="acc-eur", cur="EUR", status=BOOKED, supersedes=None):
    return domain.Movement(mid, WS, acc, f"tx-{mid}", f"fp-{mid}", status, day, day, amount, cur,
                           "Tienda", None, "card", supersedes)


def spend(env, mid="m1", amount=20000, day=D14, **kw):
    env.base.insert_movement(row(mid, -amount, day, **kw))
    return (PAYMENT, mid, "Vuelos")


def exchange(env, lines=SHARED, day=D13):
    with env.repo.tx() as c:
        return env.exchange(c, list(lines), day)


def fund(env, mid, eur, *exchanges, day=D14, status=BOOKED):
    """The payment ``mid`` of these exchanges to the partner."""
    env.base.insert_movement(row(mid, -eur, day, status=status))
    with env.repo.tx() as c:
        return create_funding(env.repo, c, WS, [mid], [ex.id for ex in exchanges], env.q, env.now)


def bolivares(ex):
    return (EXCHANGE, ex.id, "")


def mark(env, *costs, trip_id=None, name="Viaje A"):
    with env.repo.tx() as c:
        return add_costs(env.repo, c, WS, trip_id, None if trip_id else name, costs, env.now)


def undo(env, ref):
    with env.repo.tx() as c:
        return undo_trip(env.repo, c, WS, ref, "mistake", env.q, env.now)


def views(env, book=BOOK, accounts=None, default_help=None, loads=None):
    visible = env.base.list_accounts(WS) if accounts is None else accounts
    with env.repo.read() as c:
        return trip_views(env.repo, c, WS, visible, TODAY, book, description_rules=False,
                          default_help=default_help, loads=loads)


def only(env, **kw):
    """The one trip, and its one cost."""
    [trip] = views(env, **kw)
    [cost] = trip.costs
    return trip, cost


def november(env):
    return month_block(env.items(), NOVEMBER, TODAY, BOOK, [])


def refused(call):
    with pytest.raises(ValidationError) as caught:
        call()
    return caught.value.field, caught.value.detail


# --- what a trip cost ---------------------------------------------------------------------
def test_a_payment_and_an_exchange_make_one_total(env):
    flight, ex = spend(env), exchange(env)
    fund(env, "f1", 27600, ex, day=D15)
    trip, costs = mark(env, flight, bolivares(ex))
    [view] = views(env)
    assert view.trip == trip and [v.cost for v in view.costs] == costs
    assert [(v.ref, v.cost.word, v.day, v.currency, v.amount_minor, v.eur_minor, v.counts,
             v.missing, v.exchange_ref) for v in view.costs] == [
        ("T1-1", "Vuelos", D14, "EUR", 20000, 20000, True, None, None),
        ("T1-2", "Bolívares", D15, "EUR", 11040, 11040, True, None, "C1")]
    assert (view.total_eur_minor, view.unvalued) == (31040, ())


def test_the_months_do_not_change(env):
    flight, ex = spend(env), exchange(env)
    fund(env, "f1", 27600, ex)
    before = november(env)
    assert before["own_eur_minor"] == 31040
    mark(env, flight, bolivares(ex))
    assert november(env) == before
    assert views(env)[0].total_eur_minor == before["own_eur_minor"]


def test_only_the_owners_lines_without_a_note_count(env):
    ex = exchange(env, [LineInput(OWNER, 10000), LineInput("a", 15000),
                        LineInput(OWNER, 5000, beneficiary_note="Familiar B")])
    fund(env, "f1", 27600, ex)
    mark(env, bolivares(ex))
    view, cost = only(env)
    assert (cost.amount_minor, view.total_eur_minor) == (9200, 9200)


def test_the_default_help_person_takes_the_lines_without_a_note(env):
    """As in the spending figures, where such a line is then family help."""
    ex = exchange(env, [LineInput(OWNER, 10000), LineInput(OWNER, 5000, beneficiary_note="mío"),
                        LineInput("a", 15000)])
    mark(env, bolivares(ex))
    assert only(env)[1].amount_minor == 15000
    assert only(env, default_help="Familiar B")[1].amount_minor == 5000
    fund(env, "f1", 27600, ex)
    assert only(env)[0].total_eur_minor == 13800
    assert only(env, default_help="Familiar B")[0].total_eur_minor == 4600


def test_one_payment_for_two_exchanges_counts_the_marked_one(env):
    first = exchange(env, [LineInput(OWNER, 10000), LineInput("a", 5000)])
    second = exchange(env, [LineInput(OWNER, 5000), LineInput("a", 7500),
                            LineInput(OWNER, 2500, beneficiary_note="Familiar B")])
    fund(env, "f1", 27601, first, second)
    mark(env, bolivares(first))
    assert only(env)[0].total_eur_minor == 9201
    mark(env, bolivares(second), name="Viaje B")
    parts = [view.total_eur_minor for view in views(env)]
    assert parts == [4600, 9201]
    assert sum(parts) == november(env)["own_eur_minor"]  # the exchange_own of both


def test_an_exchange_kept_in_a_pot_counts_in_usd_at_its_rate(env):
    ex = exchange(env, [LineInput(OWNER, 1005), LineInput(OWNER, 1006), LineInput("a", 5000)])
    with env.repo.tx() as c:
        keep_exchange(env.repo, c, WS, ex.id, "f", D16, env.q, env.now)
    mark(env, bolivares(ex))
    view, cost = only(env)
    assert (cost.day, cost.currency, cost.amount_minor, cost.counts) == (D16, "USD", 2011, True)
    # 9.14 + 9.15 at 1.1000: each line rounds on its own, as in the month (20.11 is 18.28)
    assert view.total_eur_minor == cost.eur_minor == 1829 == november(env)["own_eur_minor"]


def test_an_unpaid_exchange_is_missing_until_its_payment_posts(env):
    ex = exchange(env, [LineInput(OWNER, 12000), LineInput("a", 15000),
                        LineInput(OWNER, 3000, beneficiary_note="Familiar B")])
    mark(env, bolivares(ex))
    unpaid = (False, "unpaid", D13, "USD", 12000, None, "C1")

    def shown():
        view, cost = only(env)
        return view.total_eur_minor, (cost.counts, cost.missing, cost.day, cost.currency,
                                      cost.amount_minor, cost.eur_minor, cost.exchange_ref)

    assert shown() == (0, unpaid)
    fund(env, "f1", 27600, ex, status=PENDING)
    assert shown() == (0, unpaid)  # the bank has not posted it
    env.base.insert_movement(row("f2", -27600, D16, supersedes="f1"))
    assert shown() == (11040, (True, None, D16, "EUR", 11040, 11040, "C1"))


# --- a mark that stops counting -------------------------------------------------------------
def test_a_payment_tied_later_stops_counting(env):
    mark(env, spend(env))
    assert only(env)[0].total_eur_minor == 20000
    debt = OtherDebt("d1", WS, 0, DebtDirection.OWED_TO_ME, "Familiar B", "b", "EUR", 20000, D14,
                     None, None, "", NOW)
    with env.repo.tx() as c:
        record_debt(env.repo, c, WS, debt, ["m1"], env.q)
    view, cost = only(env)
    assert (cost.counts, cost.missing, cost.eur_minor) == (False, "not_own", None)
    assert (cost.day, cost.currency, cost.amount_minor) == (D14, "EUR", 20000)
    assert view.total_eur_minor == 0 == november(env)["own_eur_minor"]


def test_a_payment_recognised_as_a_transfer_stops_counting(env):
    env.base.add_account(make_account(aid="acc-two", currency="EUR"))
    mark(env, spend(env))
    env.base.insert_movement(row("m2", 20000, D15, acc="acc-two"))
    view, cost = only(env)
    assert (cost.missing, view.total_eur_minor) == ("not_own", 0)


def test_a_payment_that_funds_a_marked_exchange_counts_once(env):
    ex = exchange(env)
    mark(env, spend(env, amount=27600), bolivares(ex))
    with env.repo.tx() as c:
        create_funding(env.repo, c, WS, ["m1"], [ex.id], env.q, env.now)
    [view] = views(env)
    assert [cost.missing for cost in view.costs] == ["not_own", None]
    assert view.total_eur_minor == 11040 == november(env)["own_eur_minor"]


def test_an_undone_exchange_is_gone(env):
    ex = exchange(env)
    mark(env, bolivares(ex), spend(env))
    with env.repo.tx() as c:
        reverse(env.repo, c, WS, "C1", "mistake", env.q, env.now)
    [view] = views(env)
    gone = view.costs[0]
    assert (gone.missing, gone.counts, gone.exchange_ref) == ("gone", False, "C1")
    assert (gone.day, gone.currency, gone.amount_minor, gone.eur_minor) == (None,) * 4
    assert view.total_eur_minor == 20000


def test_a_corrected_exchange_follows_the_correction(env):
    ex = exchange(env)
    fund(env, "f1", 27600, ex)
    mark(env, bolivares(ex))

    def correct(*lines):
        with env.repo.tx() as c:
            correct_exchange(env.repo, c, WS, ex.id, lines, None, "x", env.now, queue=env.q)
        return only(env)

    view, _cost = correct(LineInput(OWNER, 9000), LineInput("a", 21000))
    assert view.total_eur_minor == 8280
    view, cost = correct(LineInput("a", 30000))  # nothing of it is the owner's any more
    assert (cost.missing, cost.counts, view.total_eur_minor) == ("not_own", False, 0)


def test_a_payment_of_a_hidden_account_is_gone(env):
    mark(env, spend(env))
    hidden = [a for a in env.base.list_accounts(WS) if a.id != "acc-eur"]
    view, cost = only(env, accounts=hidden)
    assert (cost.missing, cost.day, cost.amount_minor, view.total_eur_minor) == (
        "gone", None, None, 0)


def test_a_currency_without_a_rate_is_not_valued(env):
    env.base.add_account(make_account(aid="acc-ves", currency="VES", institution="Banco Uno"))
    ex = exchange(env)
    with env.repo.tx() as c:
        keep_exchange(env.repo, c, WS, ex.id, "f", D16, env.q, env.now)
    mark(env, spend(env), spend(env, "v1", 500000, acc="acc-ves", cur="VES"), bolivares(ex))
    [view] = views(env, book=RateBook({}))
    assert [(v.currency, v.amount_minor, v.eur_minor, v.counts, v.missing)
            for v in view.costs] == [("EUR", 20000, 20000, True, None),
                                     ("VES", 500000, None, False, "no_rate"),
                                     ("USD", 12000, None, False, "no_rate")]
    assert (view.total_eur_minor, view.unvalued) == (20000, ("USD", "VES"))


# --- marks ------------------------------------------------------------------------------------
def test_a_cost_is_in_one_trip_only(env):
    flight, ex = spend(env), exchange(env)
    trip, _costs = mark(env, flight)
    hotel = spend(env, "m2")
    in_trip = ("costs", {"reason": "in_trip", "ref": "T1-1"})
    assert refused(lambda: mark(env, hotel, flight, name="Viaje B")) == in_trip
    assert refused(lambda: mark(env, flight, trip_id=trip.id)) == in_trip
    for twice in (hotel, bolivares(ex)):
        assert refused(lambda: mark(env, twice, twice, name="Viaje B")) == (
            "costs", {"reason": "repeated"})
    mark(env, bolivares(ex), trip_id=trip.id)
    assert refused(lambda: mark(env, bolivares(ex), name="Viaje B")) == (
        "costs", {"reason": "in_trip", "ref": "T1-2"})
    assert (count_rows(env.base, "trip"), count_rows(env.base, "trip_cost")) == (1, 2)


def test_a_payment_is_marked_by_its_root(env):
    env.base.insert_movement(row("m1", -20000, status=PENDING))
    env.base.insert_movement(row("m2", -20500, D15, supersedes="m1"))
    both = [(PAYMENT, mid, "Vuelos") for mid in ("m1", "m2")]
    assert refused(lambda: mark(env, *both)) == ("costs", {"reason": "repeated"})
    _trip, [cost] = mark(env, both[1])
    assert cost.target_id == "m1"
    household = HouseholdRepository(env.repo)
    with env.repo.read() as c:
        assert {household.trip_cost_ref(c, WS, PAYMENT, mid) for mid in ("m1", "m2")} == {"T1-1"}
        assert household.trip_cost_ref(c, WS, EXCHANGE, "m1") is None
        assert household.trip_cost_ref(c, "ws-2", PAYMENT, "m1") is None
    assert only(env)[0].total_eur_minor == 20500


def test_a_payment_counts_once_the_bank_posts_it(env):
    mark(env, spend(env, status=PENDING))
    view, cost = only(env)
    assert (cost.counts, cost.missing, view.total_eur_minor) == (False, "not_own", 0)
    assert november(env)["own_eur_minor"] == 0
    env.base.insert_movement(row("m2", -20500, D15, supersedes="m1"))
    view, cost = only(env)
    assert (cost.day, view.total_eur_minor) == (D15, 20500)


def test_what_a_mark_needs(env):
    flight, ex = spend(env), exchange(env)
    assert refused(lambda: mark(env, flight, name=" "))[0] == "name"
    assert refused(lambda: mark(env, flight, trip_id="nope"))[0] == "trip"
    assert refused(lambda: mark(env))[0] == "costs"
    assert refused(lambda: mark(env, (PAYMENT, "m1", " ")))[0] == "word"
    assert refused(lambda: mark(env, (PAYMENT, "nope", "Vuelos"))) == (
        "payment", {"reason": "not_found"})
    assert refused(lambda: mark(env, (EXCHANGE, "nope", "")))[0] == "exchange"
    assert count_rows(env.base, "trip") == 0
    trip, [cost] = mark(env, (EXCHANGE, ex.id, "Comida"), name=" Viaje A ")
    assert (trip.number, trip.name, cost.word) == (1, "Viaje A", EXCHANGE_WORD)


def test_trips_are_found_by_ref_and_by_name(env):
    trip, [cost] = mark(env, spend(env), name="Viaje Á")
    household = HouseholdRepository(env.repo)
    with env.repo.read() as c:
        assert household.trip_by_ref(c, WS, " t1 ") == household.trip_by_id(c, WS, trip.id) == trip
        assert household.trip_by_name(c, WS, "viaje  a") == trip
        assert household.trip_by_name(c, WS, "Viaje") is None
        assert household.trip_cost_by_ref(c, WS, " t1-1 ") == (trip, cost)
        for bad in ("T1", "T1-", "T1-x", "T1-2", "T9-1", "D1-1", "T1-1-1", ""):
            assert household.trip_cost_by_ref(c, WS, bad) is None
        assert household.trip_by_ref(c, "ws-2", "T1") is None
        assert household.live_trips(c, "ws-2") == []


def test_undoing_a_cost_frees_it(env):
    flight = spend(env)
    trip, _costs = mark(env, flight, spend(env, "m2", 3000))
    assert undo(env, "t1-1") == {"ok": True, "status": "reversed", "ref": "T1-1"}
    assert [(v.ref, v.eur_minor) for v in views(env)[0].costs] == [("T1-2", 3000)]
    assert refused(lambda: undo(env, "T1-1"))[0] == "trip_cost"
    undo(env, "T1-2")
    _trip, [again] = mark(env, flight, trip_id=trip.id)
    assert again.number == 3  # never reused


def test_undoing_a_trip_frees_its_costs(env):
    flight, ex = spend(env), exchange(env)
    mark(env, flight, bolivares(ex))
    assert undo(env, "T1") == {"ok": True, "status": "reversed", "ref": "T1"}
    household = HouseholdRepository(env.repo)
    with env.repo.read() as c:
        assert household.live_trips(c, WS) == []
        assert household.trip_by_name(c, WS, "Viaje A") is None
        assert household.trip_cost_by_ref(c, WS, "T1-1") is None
        assert household.trip_cost_ref(c, WS, EXCHANGE, ex.id) is None
    assert views(env) == [] and count_rows(env.base, "revocation") == 3
    assert refused(lambda: undo(env, "T1"))[0] == "trip"
    trip, costs = mark(env, flight, bolivares(ex))
    assert (trip.number, [c.number for c in costs]) == (2, [1, 2])


def test_trip_facts_are_immutable(env):
    mark(env, spend(env))
    for sql in ("UPDATE trip SET name='x'", "DELETE FROM trip",
                "UPDATE trip_cost SET word='x'", "DELETE FROM trip_cost"):
        with pytest.raises(sqlite3.IntegrityError, match="facts are immutable"):
            raw_execute(env.base, sql)


# --- reading ------------------------------------------------------------------------------------
def test_trips_come_newest_first(env):
    mark(env, spend(env, "m1", day=D16), spend(env, "m2", day=D13))
    mark(env, spend(env, "m3", day=D14))
    mark(env, bolivares(exchange(env)))  # nothing counts yet: the day of its delivery (D13)
    mark(env, spend(env, "m4", day=D14))
    assert [view.trip.number for view in views(env)] == [1, 4, 2, 3]
    mark(env, bolivares(exchange(env, day=D15)))
    assert [view.trip.number for view in views(env)] == [1, 5, 4, 2, 3]
    undo(env, "T3-1")  # no day at all: the one it was created (D20)
    assert [view.trip.number for view in views(env)] == [3, 1, 5, 4, 2]


def test_a_cost_that_does_not_count_never_dates_a_trip_that_has_one(env):
    mark(env, spend(env, "m1", day=D13), bolivares(exchange(env, day=D16)))
    mark(env, spend(env, "m2", day=D14))
    assert [view.trip.number for view in views(env)] == [2, 1]


def test_the_meaning_of_a_payment_is_that_of_its_month(env):
    visible = env.base.list_accounts(WS)
    spend(env, "old", day=date(2023, 2, 28))  # older than the months the chat can ask for

    def meaning(root, accounts=visible):
        with env.repo.read() as c:
            return payment_meaning(env.repo, c, WS, accounts, root, TODAY,
                                   description_rules=False, default_help=None)

    mv, interp = meaning("old")
    assert (mv.id, interp.kind) == ("old", Kind.OWN)
    assert meaning("nope") is None and meaning("old", []) is None


def test_the_months_the_caller_has_are_not_read_again(env, monkeypatch):
    visible = env.base.list_accounts(WS)
    mark(env, spend(env), spend(env, "m2"), spend(env, "m3", day=date(2026, 10, 5)),
         spend(env, "m4", day=date(2026, 10, 6)))
    with env.repo.read() as c:
        loads = {NOVEMBER: load_movements(env.repo, c, WS, visible, NOVEMBER.start, NOVEMBER.end,
                                          TODAY, description_rules=False, default_help=None)}
    read = []

    def spy(rx, conn, ws, accounts, lo, hi, today, **kw):
        read.append((lo, hi))
        return load_movements(rx, conn, ws, accounts, lo, hi, today, **kw)

    monkeypatch.setattr(trips_module, "load_movements", spy)
    assert views(env, loads=loads)[0].total_eur_minor == 80000
    assert read == [(OCTOBER.start, OCTOBER.end)]  # once, for both payments of October
    assert list(loads) == [NOVEMBER]
