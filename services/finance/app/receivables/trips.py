"""Trips: the owner marks what belongs to one and gets its total.

``T<n>`` is a trip; ``T<n>-<k>`` a cost of it: a bank payment or an exchange, in one trip at
most. A mark ties nothing and changes no other figure: what it is worth is computed at read
time (``movements.trips``). Whether a payment is the owner's own spending is checked by the
caller, which also owns the transaction; every function validates before its first write. Undo
is a ``revocation``.
"""
from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import datetime

from ..store.household_repo import HouseholdRepository
from ..store.receivables_repo import ReceivablesRepository
from .household_model import EXCHANGE_WORD, Trip, TripCost, TripCostKind
from .ledger import ValidationError
from .pending import PendingQueue


def _checked(repo: ReceivablesRepository, conn, ws: str, kind: TripCostKind, target_id: str,
             word: str) -> tuple[TripCostKind, str, str]:
    """One cost as it is stored: the payment by its root, an exchange with its fixed word."""
    if kind is TripCostKind.EXCHANGE:
        if repo.exchange_by_id(conn, ws, target_id) is None:
            raise ValidationError("exchange")
        return kind, target_id, EXCHANGE_WORD
    if repo.movement_by_id(conn, ws, target_id) is None:
        raise ValidationError("payment", {"reason": "not_found"})
    if not word.strip():
        raise ValidationError("word")
    return kind, repo.movement_root(conn, target_id), word.strip()


def add_costs(repo: ReceivablesRepository, conn, ws: str, trip_id: str | None,
              name: str | None, costs: Sequence[tuple[TripCostKind, str, str]],
              now: datetime) -> tuple[Trip, list[TripCost]]:
    """Marks ``costs`` (kind, target id, word) in the live trip ``trip_id``, or in a new one
    called ``name`` when it is ``None``. All of them or none."""
    household = HouseholdRepository(repo)
    trip = None if trip_id is None else household.trip_by_id(conn, ws, trip_id)
    if trip_id is not None and trip is None:
        raise ValidationError("trip")
    if trip is None and not (name or "").strip():
        raise ValidationError("name")
    if not costs:
        raise ValidationError("costs")
    checked = [_checked(repo, conn, ws, *cost) for cost in costs]
    if len({(kind, target) for kind, target, _word in checked}) < len(checked):
        raise ValidationError("costs", {"reason": "repeated"})
    for kind, target, _word in checked:
        held = household.trip_cost_ref(conn, ws, kind, target)
        if held is not None:
            raise ValidationError("costs", {"reason": "in_trip", "ref": held})

    if trip is None:
        trip = Trip(uuid.uuid4().hex, ws, repo.next_number(conn, ws, "T"), name.strip(), now)
        household.insert_trip(conn, trip)
    first = household.next_trip_cost_number(conn, trip.id)
    added = [TripCost(uuid.uuid4().hex, ws, trip.id, number, kind, target, word, now)
             for number, (kind, target, word) in enumerate(checked, first)]
    for cost in added:
        household.insert_trip_cost(conn, cost)
    return trip, added


def find_trip(repo: ReceivablesRepository, conn, ws: str, said: str) -> Trip | None:
    """The live trip that the owner means by ``T<n>`` or by its name."""
    household = HouseholdRepository(repo)
    return household.trip_by_ref(conn, ws, said) or household.trip_by_name(conn, ws, said)


def named_trip(repo: ReceivablesRepository, conn, ws: str,
               ref: str) -> tuple[Trip, TripCost | None]:
    """The live trip ``T<n>``, or the live cost ``T<n>-<k>`` with its trip."""
    household = HouseholdRepository(repo)
    if "-" in ref:
        found = household.trip_cost_by_ref(conn, ws, ref)
        if found is None:
            raise ValidationError("trip_cost")
        return found
    trip = household.trip_by_ref(conn, ws, ref)
    if trip is None:
        raise ValidationError("trip")
    return trip, None


def live_costs(repo: ReceivablesRepository, conn, ws: str, ref: str) -> list[int] | None:
    """The numbers of the live costs of the trip ``T<n>``; ``None`` once it is undone. A
    number is never reused, so the same numbers are the same costs."""
    household = HouseholdRepository(repo)
    trip = household.trip_by_ref(conn, ws, ref)
    return None if trip is None else [k.number for k in household.trip_costs(conn, trip.id)]


def undo_trip(repo: ReceivablesRepository, conn, ws: str, ref: str, reason: str,
              queue: PendingQueue, now: datetime) -> dict:
    """Undoes ``T<n>`` with all its costs, or only ``T<n>-<k>``. What was marked can be marked
    again.

    ``queue`` is not used (the shape the undo handlers share): a mark closes no question."""
    trip, cost = named_trip(repo, conn, ws, ref)
    if cost is not None:
        repo.revoke(conn, ws, "trip_cost", cost.id, reason, now)
        return {"ok": True, "status": "reversed", "ref": f"T{trip.number}-{cost.number}"}
    for cost in HouseholdRepository(repo).trip_costs(conn, trip.id):
        repo.revoke(conn, ws, "trip_cost", cost.id, reason, now)
    repo.revoke(conn, ws, "trip", trip.id, reason, now)
    return {"ok": True, "status": "reversed", "ref": f"T{trip.number}"}
