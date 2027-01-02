"""What each trip cost, by the owner's words. Pure: the values are those of ``trip_views``."""
from __future__ import annotations

from collections.abc import Sequence

from ..movements.trips import CostView, TripView
from ..receivables.household_model import TripCostKind
from ..receivables.text import normalize_alias


def trips_block(views: Sequence[TripView]) -> list[dict]:
    """In the order of ``views``. A trip with nothing to show is left out: only the chat can
    fill it or undo it."""
    return [block for block in map(_trip, views) if block["groups"] or block["missing"]]


def _trip(view: TripView) -> dict:
    return {"ref": f"T{view.trip.number}", "name": view.trip.name,
            "total_eur_minor": view.total_eur_minor, "groups": _groups(view.costs),
            "missing": [_missing(k) for k in view.costs if not k.counts and not _undone(k)],
            "unvalued": list(view.unvalued)}


def _groups(costs: Sequence[CostView]) -> list[dict]:
    """The costs that count by word (case and accents ignored, as first written), the largest
    first. Exchanges never join payments that carry their word."""
    groups: dict[tuple[bool, str], list[CostView]] = {}
    for cost in costs:
        if cost.counts:
            groups.setdefault((_is_exchange(cost), normalize_alias(cost.cost.word)),
                              []).append(cost)
    rows = [{"word": same[0].cost.word, "eur_minor": sum(k.eur_minor for k in same),
             "count": len(same), "exchange": exchange,
             "day": same[0].day.isoformat() if len(same) == 1 and not exchange else None}
            for (exchange, _word), same in groups.items()]
    return sorted(rows, key=lambda row: -row["eur_minor"])


def _missing(cost: CostView) -> dict:
    return {"word": cost.cost.word, "reason": cost.missing, "exchange_ref": cost.exchange_ref,
            "currency": cost.currency, "amount_minor": cost.amount_minor}


def _is_exchange(cost: CostView) -> bool:
    return cost.cost.kind is TripCostKind.EXCHANGE


def _undone(cost: CostView) -> bool:
    return _is_exchange(cost) and cost.missing == "gone"
