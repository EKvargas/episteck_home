"""What each trip cost, for the chat and the Hub page. Read only.

A marked cost is worth what the spending figures say of it: the same meaning, loaded by the
same calendar month, and the same rate of its day. One that is not the owner's own spending
(any more) stays in the trip, says why and adds nothing.
"""
from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from typing import TYPE_CHECKING

from .. import domain
from ..receivables.household_model import Trip, TripCost, TripCostKind
from ..store.household_repo import HouseholdRepository
from ..store.receivables_repo import ReceivablesRepository
from .help import help_items, own_usd
from .load import load_movements
from .model import HelpItem, Interpretation, InterpretationFacts, Kind, Period, movement_day

if TYPE_CHECKING:
    from ..dashboard.convert import RateBook

Meaning = tuple[domain.Movement, Interpretation]


@dataclass(frozen=True)
class CostView:
    cost: TripCost
    ref: str  # T<n>-<k>
    day: date | None  # of the payment or the keep; else the delivery of the exchange
    currency: str | None
    amount_minor: int | None  # positive; in USD for an exchange without a posted payment
    eur_minor: int | None  # None unless it counts
    counts: bool  # it is in the trip's total
    # why not: "unpaid" (no posted payment of the exchange, maybe one on its way), "not_own"
    # (something else now, or a payment not posted yet), "gone" or "no_rate"
    missing: str | None
    exchange_ref: str | None  # C<n>


@dataclass(frozen=True)
class TripView:
    trip: Trip
    costs: tuple[CostView, ...]  # by number
    total_eur_minor: int
    unvalued: tuple[str, ...]  # currencies of the costs without a rate


def _month(day: date) -> Period:
    """The calendar month of ``day``, as ``month_spans`` writes it. Any month: the chat's
    periods stop two years back, a trip does not."""
    start = day.replace(day=1)
    end = (start + timedelta(days=32)).replace(day=1) - timedelta(days=1)
    return Period(start, end, start.strftime("%Y-%m"))


def _loader(rx: ReceivablesRepository, conn, ws: str, visible: Sequence[domain.Account],
            today: date, description_rules: bool, default_help: str | None,
            loads: Mapping[Period, tuple] | None = None) -> Callable[[Period], tuple]:
    """``load_movements`` of a span, each read once; ``loads`` are those already read."""
    known = dict(loads or {})

    def load(span: Period) -> tuple:
        if span not in known:
            known[span] = load_movements(
                rx, conn, ws, visible, span.start, span.end, today,
                description_rules=description_rules, default_help=default_help)
        return known[span]

    return load


def _meaning(rx: ReceivablesRepository, conn, ws: str, root: str,
             load: Callable[[Period], tuple]) -> Meaning | None:
    mv = rx.movement_current(conn, ws, root)
    if mv is None or movement_day(mv) is None:
        return None
    interp = load(_month(movement_day(mv)))[0].get(mv.id)  # only visible accounts are loaded
    return None if interp is None else (mv, interp)


def payment_meaning(rx: ReceivablesRepository, conn, ws: str,
                    visible: Sequence[domain.Account], root: str, today: date, *,
                    description_rules: bool, default_help: str | None) -> Meaning | None:
    """The current row of a payment and what it is in the spending figures of its month;
    ``None`` when it is unknown or not in a visible account."""
    return _meaning(rx, conn, ws, root,
                    _loader(rx, conn, ws, visible, today, description_rules, default_help))


def trip_views(rx: ReceivablesRepository, conn, ws: str, visible: Sequence[domain.Account],
               today: date, book: RateBook, *, description_rules: bool,
               default_help: str | None,
               loads: Mapping[Period, tuple] | None = None) -> list[TripView]:
    """Every live trip with its live costs, the newest first (``_newest``).
    ``loads`` are the months the caller has already loaded for the same accounts."""
    household = HouseholdRepository(rx)
    trips = household.live_trips(conn, ws)
    if not trips:
        return []
    load = _loader(rx, conn, ws, visible, today, description_rules, default_help, loads)
    facts = rx.interpretation_facts(conn, ws)
    own: dict[str, list[HelpItem]] = {}
    for item in help_items(rx, conn, ws, facts, default_help):
        if item.source == "exchange_own":
            own.setdefault(item.exchange_id, []).append(item)

    views = []
    for trip in trips:
        costs = []
        for cost in household.trip_costs(conn, trip.id):
            ref = f"T{trip.number}-{cost.number}"
            if cost.kind is TripCostKind.PAYMENT:
                costs.append(_payment(
                    cost, ref, _meaning(rx, conn, ws, cost.target_id, load), book))
            else:
                costs.append(_exchange(rx, conn, ws, facts, default_help, cost, ref,
                                       own.get(cost.target_id, ()), book))
        views.append(TripView(
            trip, tuple(costs), sum(c.eur_minor for c in costs if c.counts),
            tuple(sorted({c.currency for c in costs if c.missing == "no_rate"}))))
    return sorted(views, key=_newest, reverse=True)


def _newest(view: TripView) -> tuple[date, int]:
    """By the newest day of its counted costs. Without one, of any of its costs, so that it does
    not go before a trip that came later; without a day at all, the one it was created."""
    days = ([c.day for c in view.costs if c.counts]
            or [c.day for c in view.costs if c.day is not None])
    return max(days, default=view.trip.created_at.date()), view.trip.number


def _gone(cost: TripCost, ref: str, exchange_ref: str | None = None) -> CostView:
    return CostView(cost, ref, None, None, None, None, False, "gone", exchange_ref)


def _payment(cost: TripCost, ref: str, meaning: Meaning | None, book: RateBook) -> CostView:
    if meaning is None:
        return _gone(cost, ref)
    mv, interp = meaning
    day, eur, missing = movement_day(mv), None, "not_own"
    if (interp.kind is Kind.OWN and mv.amount_minor < 0
            and mv.status is domain.MovementStatus.BOOKED):  # as ``spend_items`` counts it
        eur = book.to_eur(-mv.amount_minor, mv.currency, day)
        missing = "no_rate" if eur is None else None
    return CostView(cost, ref, day, mv.currency, abs(mv.amount_minor), eur, missing is None,
                    missing, None)


def _exchange(rx: ReceivablesRepository, conn, ws: str, facts: InterpretationFacts,
              default_help: str | None, cost: TripCost, ref: str, own: Sequence[HelpItem],
              book: RateBook) -> CostView:
    """``own``: the ``exchange_own`` items of this exchange. They share one day and currency."""
    ex = rx.exchange_by_id(conn, ws, cost.target_id, include_revoked=True)
    exchange_ref = f"C{ex.number}" if ex else None
    if ex is None or not rx.is_live(conn, "exchange", ex.id):
        return _gone(cost, ref, exchange_ref)
    if not own:
        usd = own_usd(rx, conn, facts, ex.id, default_help)
        return CostView(cost, ref, ex.delivered_on, "USD", usd, None, False,
                        "unpaid" if usd else "not_own", exchange_ref)
    # each line on its own, as the month values it: rounding the sum could differ by a cent
    eurs = [book.to_eur(i.amount_minor, i.currency, i.day) for i in own]
    eur = None if None in eurs else sum(eurs)
    return CostView(cost, ref, own[0].day, own[0].currency, sum(i.amount_minor for i in own), eur,
                    eur is not None, "no_rate" if eur is None else None, exchange_ref)
