"""Pots: money the owner keeps for family, a ``FUND`` counterparty that relatives use over time.

A KEEP (``W<n>``) closes an open exchange into a pot instead of paying the partner: the owner
owes the partner nothing for it, the pot holds its USD total, and what each payer owes for
their own line does not change. A PAYOUT takes money out without an exchange (a transfer, a
purchase, cash) in USD or EUR, each counted apart, and may name the bank payment it was; it may
leave the pot below zero, the owner then advances the rest. The caller owns the transaction;
every function validates before its first write. Undo is a ``revocation`` of the move, a
``REVERSAL`` of its entry and the bank payment set free.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime

from ..money import format_minor
from ..store.household_repo import HouseholdRepository
from ..store.receivables_repo import ReceivablesRepository
from .funding import _charges_eur, refuse_kept
from .household_model import PotMove, PotMoveKind
from .ledger import DEBT_CURRENCIES, ValidationError, reverse_entry
from .links import free_refs, link, refuse_used
from .model import (
    Counterparty, CounterpartyKind, EntryKind, Exchange, LedgerEntry, Opening,
)
from .pending import PendingQueue


def _id() -> str:
    return uuid.uuid4().hex


def check_keep(repo: ReceivablesRepository, conn, ws: str, ex: Exchange) -> int:
    """The USD minor units that keeping ``ex`` would move into a pot: its current lines.

    Refused once it is paid or kept, and while a person owes their line in EUR: only a EUR
    payment to the partner fixes that debt."""
    funding = repo.live_funding_for_exchange(conn, ex.id)
    if funding is not None:
        raise ValidationError("exchange_ref", {"reason": "paid", "ref": f"F{funding.number}"})
    refuse_kept(repo, conn, ex.id)
    lines = repo.current_lines(conn, ex.id)
    if any(_charges_eur(repo, conn, ws, ln) for ln in lines):
        raise ValidationError("exchange_ref", {"reason": "eur_debt"})
    return sum(ln.usd_minor for ln in lines)


def check_kept_on(ex: Exchange, kept_on: date) -> None:
    if kept_on < ex.delivered_on:
        raise ValidationError("kept_on", {"reason": "before_delivery",
                                          "delivered_on": ex.delivered_on.isoformat()})


def pot_holds(repo: ReceivablesRepository, conn, ws: str, pot: Counterparty,
              currency: str) -> int | None:
    """What the pot holds (its ledger balance is stored negative); ``None`` while its opening
    is unknown, because the recorded flows alone are not its balance."""
    if pot.opening in (None, Opening.UNKNOWN):
        return None
    return -repo.balance(conn, ws, pot.id, currency)


def pot_after(held: int | None, change: int, currency: str) -> dict:
    """The echo of what a pot will hold; ``advanced`` is what the owner puts in below zero."""
    after = None if held is None else held + change
    return {"pot_balance_after": None if after is None else format_minor(after, currency),
            "advanced": format_minor(-after, currency) if after is not None and after < 0
            else None}


def other_balances(repo: ReceivablesRepository, conn, ws: str, pot: Counterparty,
                   currency: str) -> list[dict]:
    """What the pot holds in its other currencies, for the echo of a payout: nothing is ever
    converted, so the owner may prefer to take it from there."""
    held = {cur: pot_holds(repo, conn, ws, pot, cur) for cur in DEBT_CURRENCIES
            if cur != currency}
    return [{"currency": cur, "amount": format_minor(minor, cur)}
            for cur, minor in held.items() if minor]


def _active_pot(repo: ReceivablesRepository, conn, ws: str, pot_id: str) -> Counterparty:
    pot = repo.get_counterparty(conn, ws, pot_id)
    if pot is None or pot.kind is not CounterpartyKind.FUND or pot.status != "ACTIVE":
        raise ValidationError("pot")
    return pot


def keep_exchange(repo: ReceivablesRepository, conn, ws: str, exchange_id: str, pot_id: str,
                  moved_on: date, queue: PendingQueue, now: datetime) -> PotMove:
    """Closes an open exchange into a pot: the KEEP and a ``PAYMENT`` that raises what the pot
    holds, sourced to it.

    A KEEP uses neither ``queue`` nor ``now`` (the shape the fact writers share): it asks
    nothing and its only date is ``moved_on``. The question it answers is closed after the
    command (``close_settled_questions``)."""
    ex = repo.exchange_by_id(conn, ws, exchange_id)
    if ex is None:
        raise ValidationError("exchange_ref")
    usd = check_keep(repo, conn, ws, ex)
    check_kept_on(ex, moved_on)
    pot = _active_pot(repo, conn, ws, pot_id)
    move = PotMove(_id(), ws, repo.next_number(conn, ws, "W"), PotMoveKind.KEEP, pot.id, "USD",
                   usd, moved_on, ex.id, f"C{ex.number}")
    HouseholdRepository(repo).insert_pot_move(conn, move)
    repo.insert_entry(conn, LedgerEntry(
        _id(), ws, repo.next_number(conn, ws, "E"), pot.id, "USD", -usd, EntryKind.PAYMENT,
        moved_on, move.id))
    return move


def pay_out(repo: ReceivablesRepository, conn, ws: str, pot_id: str, currency: str,
            amount_minor: int, moved_on: date, description: str, root_id: str | None,
            queue: PendingQueue, now: datetime) -> PotMove:
    """Takes money out of a pot: the PAYOUT, a ``CHARGE`` that lowers what the pot holds,
    sourced to it, and the bank payment it was (``root_id``), if any, tied to its ``W<n>``.

    ``now`` is not used (the shape the fact writers share): its only date is ``moved_on``."""
    if currency not in DEBT_CURRENCIES:
        raise ValidationError("currency")
    if amount_minor <= 0:
        raise ValidationError("amount")
    if not description.strip():
        raise ValidationError("description")
    pot = _active_pot(repo, conn, ws, pot_id)
    if root_id is not None:
        refuse_used(repo, conn, ws, root_id)
    move = PotMove(_id(), ws, repo.next_number(conn, ws, "W"), PotMoveKind.PAYOUT, pot.id,
                   currency, amount_minor, moved_on, None, description.strip())
    HouseholdRepository(repo).insert_pot_move(conn, move)
    repo.insert_entry(conn, LedgerEntry(
        _id(), ws, repo.next_number(conn, ws, "E"), pot.id, currency, amount_minor,
        EntryKind.CHARGE, moved_on, move.id))
    if root_id is not None:
        link(repo, conn, ws, root_id, f"W{move.number}", queue)
    return move


def undo_pot_move(repo: ReceivablesRepository, conn, ws: str, ref: str, reason: str,
                  queue: PendingQueue, now: datetime) -> dict:
    """Undoes ``W<n>``. A KEEP: the pot gives the money back and the exchange is owed to the
    partner again. A PAYOUT: the money is back in the pot and its bank payment is free, with
    the question about it now open (``questions``, ``links.free_refs``)."""
    move = HouseholdRepository(repo).pot_move_by_ref(conn, ws, ref)
    if move is None:
        raise ValidationError("pot_move")
    for entry in repo.effective_entries_for_refs(conn, ws, [move.id],
                                                 (EntryKind.PAYMENT, EntryKind.CHARGE)):
        reverse_entry(repo, conn, ws, entry, reason, now)
    freed = free_refs(repo, conn, ws, [f"W{move.number}"], reason, queue, now)
    repo.revoke(conn, ws, "pot_move", move.id, reason, now)
    ex = repo.exchange_by_id(conn, ws, move.exchange_id) if move.exchange_id else None
    return {"ok": True, "status": "reversed", "ref": f"W{move.number}",
            "exchange_ref": f"C{ex.number}" if ex else None, **freed}
