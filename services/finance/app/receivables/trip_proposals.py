"""The proposal that marks the costs of a trip: the stored payload and the owner's echo.
Nothing here writes.

Same rules as ``proposals``. ``free_name``, ``own_payment`` and ``own_part`` are what "yes"
(``commands``) checks again, because ``trips.add_costs`` leaves that to its caller.
"""
from __future__ import annotations

import re
from collections.abc import Iterator

from ..domain import Movement, MovementStatus
from ..money import format_minor
from ..movements.help import help_items, own_usd
from ..movements.model import Kind, movement_day
from ..movements.trips import payment_meaning
from ..store.household_repo import HouseholdRepository
from .commands import Ctx
from .household_model import EXCHANGE_WORD, Trip, TripCostKind
from .household_proposals import payment_echo
from .ledger import ValidationError
from .links import DAY_WINDOW, find_payment, own_accounts
from .model import Exchange
from .proposals import Clarify, Proposal, text
from .text import normalize_alias
from .trips import find_trip

MAX_COSTS = 20  # that one call may mark
MAX_NAME_CHARS, MAX_WORD_CHARS = 60, 40  # a longer one makes a tall card on the page
_TRIP_REF = re.compile(r"T\d+", re.IGNORECASE | re.ASCII)


def _short(said: str, field: str, limit: int) -> str:
    if len(said) > limit:
        raise ValidationError(field, {"reason": "too_long"})
    return said


# --- checked again at "yes" --------------------------------------------------------------
def free_name(ctx: Ctx, conn, name: str) -> str:
    """The name of a trip to create: not one in use, nor one that reads as a reference, since
    a trip is found by both."""
    if not normalize_alias(name):
        raise ValidationError("trip")
    name = _short(name.strip(), "trip", MAX_NAME_CHARS)
    if _TRIP_REF.fullmatch(name):
        raise ValidationError("trip", {"reason": "reserved"})
    if HouseholdRepository(ctx.repo).trip_by_name(conn, ctx.ws, name) is not None:
        raise ValidationError("trip", {"reason": "exists"})
    return name


def own_payment(ctx: Ctx, conn, root: str) -> Movement:
    """The current row of a payment that counts as the owner's own spending; refused when it
    has not posted, or with what it is instead (never whose: a refusal carries no label)."""
    found = payment_meaning(ctx.repo, conn, ctx.ws,
                            own_accounts(ctx.repo.base.list_accounts(ctx.ws), ctx.actor), root,
                            ctx.now.date(), description_rules=ctx.description_rules,
                            default_help=ctx.default_help)
    if found is None:
        raise ValidationError("payment", {"reason": "not_found"})
    mv, meaning = found
    if mv.status is not MovementStatus.BOOKED:
        raise ValidationError("payment", {"reason": "pending"})
    if meaning.kind is not Kind.OWN:
        detail = {"reason": "not_own", "is": meaning.kind.value.lower()}
        raise ValidationError(
            "payment", {**detail, "ref": meaning.ref} if meaning.ref else detail)
    return mv


def own_part(ctx: Ctx, conn, exchange_id: str) -> int:
    """USD cents of the owner's own lines of an exchange; 0 once it is undone."""
    if ctx.repo.exchange_by_id(conn, ctx.ws, exchange_id) is None:
        return 0
    return own_usd(ctx.repo, conn, ctx.repo.interpretation_facts(conn, ctx.ws), exchange_id,
                   ctx.default_help)


# --- the proposal ------------------------------------------------------------------------
def _listed(value, field: str) -> list:
    if value is None:
        return []
    if not isinstance(value, list):
        raise ValidationError(field)
    return value


def _existing(ctx: Ctx, conn, said: str) -> Trip:
    trip = find_trip(ctx.repo, conn, ctx.ws, said)
    if trip is None:
        names = [t.name for t in HouseholdRepository(ctx.repo).live_trips(conn, ctx.ws)]
        raise ValidationError("trip", {"reason": "unknown", "trips": names})
    return trip


def _equal_payments(ctx: Ctx, conn, said: dict) -> Iterator[str]:
    """The posted payment that ``said`` describes, then those that read the same (two equal
    tickets). Never one that reads otherwise, such as the same amount of the day after."""
    def shown(root: str) -> dict:
        return payment_echo(ctx, ctx.repo.movement_current(conn, ctx.ws, root))

    first = root = find_payment(ctx, conn, ctx.actor, said, -1, posted=True)
    passed: list[str] = []
    while True:
        yield root
        passed.append(root)
        try:
            root = find_payment(ctx, conn, ctx.actor, said, -1, passed, posted=True)
        except (ValidationError, Clarify):  # none is left, or only others
            return
        if shown(root) != shown(first):
            return


def _another_waits(ctx: Ctx, conn, root: str) -> bool:
    """Whether a payment of the same amount as ``root`` has not posted yet. Several that wait
    at a time post beside their PENDING rows, which stay (``ingest_movements``): a posted row
    that came later and replaced none answers for one of them."""
    mv = ctx.repo.movement_current(conn, ctx.ws, root)
    day, waiting = movement_day(mv), 0
    for _rowid, other in sorted(ctx.repo.current_movements_between(
            conn, ctx.ws, [mv.account_id], day - DAY_WINDOW, day + DAY_WINDOW),
            key=lambda row: row[0]):  # as they came in
        if other.amount_minor != mv.amount_minor:
            continue
        if other.status is not MovementStatus.BOOKED:
            waiting += 1
        elif waiting and other.supersedes_id is None:
            waiting -= 1
    return waiting > 0


def _find(ctx: Ctx, conn, said: dict, taken: list[str]) -> str:
    """The first of the equal payments that no trip has and this call has not named yet
    (``taken``). Refused when none is left: the other one has not posted, the call names one
    twice, or a trip has them all."""
    household, marked = HouseholdRepository(ctx.repo), []
    for root in _equal_payments(ctx, conn, said):
        held = household.trip_cost_ref(conn, ctx.ws, TripCostKind.PAYMENT, root)
        if held is None and root not in taken:
            return root
        marked.append(held)
    if None in marked:  # in no trip, so this call named it
        waits = _another_waits(ctx, conn, root)
        raise ValidationError("payment", {"reason": "pending" if waits else "repeated"})
    raise ValidationError("payment", {"reason": "in_trip", "ref": marked[0]})


def _payment(ctx: Ctx, conn, payment, taken: list[str]) -> tuple[str, Movement, str]:
    """(root id, current row, word) of one named payment."""
    if not isinstance(payment, dict):
        raise ValidationError("payment")
    word = _short(text(payment.get("word"), "payment.word"), "payment.word", MAX_WORD_CHARS)
    root = _find(ctx, conn, {k: v for k, v in payment.items() if k != "word"}, taken)
    return root, own_payment(ctx, conn, root), word


def _payments(ctx: Ctx, conn, payments: list) -> list[tuple[str, Movement, str]]:
    """Each one a different movement. A refusal or a question names which: ``payments[1]``."""
    found: list[tuple[str, Movement, str]] = []
    for i, payment in enumerate(payments):
        try:
            found.append(_payment(ctx, conn, payment, [root for root, _mv, _word in found]))
        except (ValidationError, Clarify) as exc:
            exc.field = exc.field.replace("payment", f"payments[{i}]", 1)
            raise
    return found


def _exchanges(ctx: Ctx, conn, refs: list) -> list[tuple[Exchange, int]]:
    """Each live exchange with the USD cents of the owner's part."""
    found: list[tuple[Exchange, int]] = []
    for i, ref in enumerate(refs):
        field = f"exchanges[{i}]"
        ex = ctx.repo.exchange_by_ref(conn, ctx.ws, text(ref, field))
        if ex is None:
            raise ValidationError(field, {"reason": "not_found"})
        usd = own_part(ctx, conn, ex.id)
        if not usd:
            raise ValidationError(field, {"reason": "no_own_part"})
        if ex.id in [known.id for known, _usd in found]:
            raise ValidationError(field, {"reason": "repeated"})
        held = HouseholdRepository(ctx.repo).trip_cost_ref(
            conn, ctx.ws, TripCostKind.EXCHANGE, ex.id)
        if held is not None:
            raise ValidationError(field, {"reason": "in_trip", "ref": held})
        found.append((ex, usd))
    return found


def _counting(ctx: Ctx, conn) -> set[str | None]:
    """The ids of the exchanges whose own part counts as spending already."""
    facts = ctx.repo.interpretation_facts(conn, ctx.ws)
    return {item.exchange_id for item in help_items(ctx.repo, conn, ctx.ws, facts,
                                                    ctx.default_help)
            if item.source == "exchange_own"}


def trip_costs(ctx: Ctx, conn, trip, new_trip=False, payments=None, exchanges=None) -> Proposal:
    """Mark posted payments of the owner's own spending, and exchanges, as costs of one trip.

    ``trip`` is the name or ``T<n>`` of a live trip, or with ``new_trip`` the name of the one
    to create at "yes" (never silently: an unknown name is refused). Each payment carries the
    owner's ``word``; that of an exchange is fixed. ``paid`` in the echo: its part counts in
    the total already, because its payment posted or it was kept in a pot."""
    said = text(trip, "trip")
    if not isinstance(new_trip, bool):
        raise ValidationError("new_trip", {"expected": "true or false"})
    named, refs = _listed(payments, "payments"), _listed(exchanges, "exchanges")
    if not 1 <= len(named) + len(refs) <= MAX_COSTS:
        raise ValidationError("costs", {"min": "1", "max": str(MAX_COSTS)})
    known = None if new_trip else _existing(ctx, conn, said)
    name = free_name(ctx, conn, said) if known is None else known.name
    paid = _payments(ctx, conn, named)
    parts = _exchanges(ctx, conn, refs)
    counting = _counting(ctx, conn) if parts else set()
    return Proposal("trip_costs", {
        "trip_id": known.id if known else None, "name": name,
        "payments": [[root, mv.amount_minor, word] for root, mv, word in paid],
        "exchanges": [[ex.id, usd] for ex, usd in parts]}, {
        "type": "trip_costs", "trip": name, "trip_ref": f"T{known.number}" if known else None,
        "new_trip": new_trip, "costs": [
            *({"word": word, **payment_echo(ctx, mv)} for _root, mv, word in paid),
            *({"word": EXCHANGE_WORD, "exchange_ref": f"C{ex.number}",
               "delivered_on": ex.delivered_on.isoformat(), "amount": format_minor(usd, "USD"),
               "currency": "USD", "paid": ex.id in counting} for ex, usd in parts)]})
