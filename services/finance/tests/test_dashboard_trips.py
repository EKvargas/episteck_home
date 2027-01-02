"""The page's block of trips, from what ``trip_views`` says (synthetic data only)."""
from __future__ import annotations

from datetime import date

from app.dashboard.trips import trips_block
from app.movements.trips import CostView, TripView
from app.receivables.household_model import EXCHANGE_WORD, Trip, TripCost, TripCostKind
from tests.test_receivables_service import NOW, WS

NOV_10, NOV_12 = date(2026, 11, 10), date(2026, 11, 12)


def payment(word, eur=None, *, day=NOV_10, missing=None, currency="EUR", amount=None):
    return _cost(TripCostKind.PAYMENT, word, eur, day, missing, currency, amount, None)


def exchange(eur=None, *, ref="C1", day=NOV_12, missing=None, currency="EUR", amount=None):
    return _cost(TripCostKind.EXCHANGE, EXCHANGE_WORD, eur, day, missing, currency, amount, ref)


def _cost(kind, word, eur, day, missing, currency, amount, exchange_ref):
    mark = TripCost("k", WS, "t", 1, kind, "target", word, NOW)
    return CostView(mark, "T1-1", day, currency, eur if amount is None else amount, eur,
                    missing is None, missing, exchange_ref)


def trip(*costs, number=1, name="Viaje A"):
    return TripView(
        Trip(f"t{number}", WS, number, name, NOW), costs,
        sum(c.eur_minor for c in costs if c.counts),
        tuple(sorted({c.currency for c in costs if c.missing == "no_rate"})))


def group(word, eur, count=1, exchange=False, day=None):
    return {"word": word, "eur_minor": eur, "count": count, "exchange": exchange, "day": day}


def missing(word, reason, exchange_ref=None, currency=None, amount=None):
    return {"word": word, "reason": reason, "exchange_ref": exchange_ref, "currency": currency,
            "amount_minor": amount}


def only(*costs):
    [block] = trips_block([trip(*costs)])
    return block


def test_a_trip_as_the_page_reads_it():
    view = trip(payment("Vuelos", 40000), exchange(10000), exchange(7000, ref="C2"),
                exchange(5000, ref="C3"),
                exchange(ref="C9", missing="unpaid", currency="USD", amount=15000))
    assert trips_block([view]) == [{
        "ref": "T1", "name": "Viaje A", "total_eur_minor": 62000,
        "groups": [{"word": "Vuelos", "eur_minor": 40000, "count": 1, "exchange": False,
                    "day": "2026-11-10"},
                   {"word": "Bolívares", "eur_minor": 22000, "count": 3, "exchange": True,
                    "day": None}],
        "missing": [{"word": "Bolívares", "reason": "unpaid", "exchange_ref": "C9",
                     "currency": "USD", "amount_minor": 15000}],
        "unvalued": []}]


def test_a_word_is_one_group_whatever_its_case_and_accents():
    block = only(payment("Café", 300), payment("  CAFE ", 200), payment("cafés", 100))
    assert block["groups"] == [group("Café", 500, count=2), group("cafés", 100, day="2026-11-10")]


def test_the_largest_group_goes_first():
    block = only(payment("Taxi", 900), payment("Comida", 600), payment("Hotel", 1000),
                 payment("Comida", 700))
    assert [(g["word"], g["eur_minor"]) for g in block["groups"]] == [
        ("Comida", 1300), ("Hotel", 1000), ("Taxi", 900)]
    assert sum(g["eur_minor"] for g in block["groups"]) == block["total_eur_minor"]


def test_an_exchange_never_shows_a_day():
    assert only(exchange(1000))["groups"] == [group("Bolívares", 1000, exchange=True)]


def test_a_payment_with_the_word_of_the_exchanges_is_a_group_of_its_own():
    block = only(exchange(1000), payment("bolivares", 400), exchange(2000, ref="C2"))
    assert block["groups"] == [group("Bolívares", 3000, count=2, exchange=True),
                               group("bolivares", 400, day="2026-11-10")]


def test_every_cost_that_does_not_count_is_missing_but_an_undone_exchange():
    gone = {"missing": "gone", "day": None, "currency": None}
    block = only(
        payment("Hotel", missing="not_own", amount=8000), payment("Taxi", **gone),
        payment("Comida", missing="no_rate", currency="VES", amount=500000),
        exchange(ref="C4", **gone), exchange(ref=None, **gone),
        exchange(ref="C5", missing="no_rate", currency="USD", amount=12000),
        exchange(ref="C6", missing="not_own", currency="USD", amount=0), payment("Vuelos", 100))
    assert block["missing"] == [
        missing("Hotel", "not_own", None, "EUR", 8000), missing("Taxi", "gone"),
        missing("Comida", "no_rate", None, "VES", 500000),
        missing("Bolívares", "no_rate", "C5", "USD", 12000),
        missing("Bolívares", "not_own", "C6", "USD", 0)]
    assert block["unvalued"] == ["USD", "VES"]
    assert block["groups"] == [group("Vuelos", 100, day="2026-11-10")]


def test_a_trip_with_nothing_to_say_is_left_out():
    undone = exchange(missing="gone", day=None, currency=None)
    unpaid = exchange(missing="unpaid", currency="USD", amount=100)
    views = [trip(undone, number=4), trip(unpaid, number=3), trip(number=2),
             trip(payment("Vuelos", 100), number=1)]
    assert [(t["ref"], t["total_eur_minor"]) for t in trips_block(views)] == [
        ("T3", 0), ("T1", 100)]
    assert trips_block([]) == []
