"""Debts outside the exchanges, in both directions: what someone owes the owner and what the
owner owes (a person, a bank).

They never enter the exchange ledger. ``D<n>`` is a debt with its starting amount;
``D<n>-<k>`` an entry of it: a payment, an increase, or a correction to what is left. An entry
stores a signed change, and what is left is the start plus the live entries, never below zero.
A debt names the bank payments that created it and an entry the one it was (``links``). The
caller owns the transaction; every function validates before its first write. Undo is a
``revocation`` of the fact, with its bank payments set free.
"""
from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import replace
from datetime import date, datetime

from ..money import format_minor
from ..store.household_repo import HouseholdRepository
from ..store.receivables_repo import ReceivablesRepository
from .household_model import DebtDirection, DebtEntryKind, OtherDebt, OtherDebtEntry
from .ledger import DEBT_CURRENCIES, ValidationError
from .links import free_refs, link, refuse_used
from .pending import PendingQueue


def _entry_ref(debt: OtherDebt, entry: OtherDebtEntry) -> str:
    return f"D{debt.number}-{entry.number}"


# --- record ----------------------------------------------------------------------------
def check_ends_on(started_on: date, ends_on: date | None) -> None:
    if ends_on is not None and ends_on <= started_on:
        raise ValidationError("ends_on", {"reason": "before_start",
                                          "started_on": started_on.isoformat()})


def check_on(debt: OtherDebt, on: date | None) -> None:
    """An entry is never dated before its debt starts."""
    if on is not None and on < debt.started_on:
        raise ValidationError("on", {"min": debt.started_on.isoformat()})


def check_change(debt: OtherDebt, left: int, kind: DebtEntryKind, change_minor: int) -> None:
    """A payment lowers what is left and an increase raises it; a correction does either, but
    never nothing. What is left never goes below zero."""
    wrong_way = {DebtEntryKind.PAYMENT: change_minor >= 0,
                 DebtEntryKind.INCREASE: change_minor <= 0}.get(kind, False)
    if wrong_way:
        raise ValidationError("amount")
    if change_minor == 0:
        raise ValidationError("amount", {"reason": "same"})
    if left + change_minor < 0:
        raise ValidationError("amount", {"max": format_minor(left, debt.currency)})


def record_debt(repo: ReceivablesRepository, conn, ws: str, debt: OtherDebt,
                roots: Sequence[str], queue: PendingQueue) -> OtherDebt:
    """Records a debt and ties the bank payments that created it (``roots``) to its ``D<n>``.
    Their sum is not compared with the amount: it may have been handed over in another currency.

    ``debt.number`` is not used: the next one is given here, after the checks, and returned."""
    if debt.currency not in DEBT_CURRENCIES:
        raise ValidationError("currency")
    if debt.amount_minor <= 0:
        raise ValidationError("amount")
    if not debt.label.strip() or (debt.counterparty_id is not None and
                                  repo.get_counterparty(conn, ws, debt.counterparty_id) is None):
        raise ValidationError("who")
    if debt.monthly_minor is not None and debt.monthly_minor <= 0:
        raise ValidationError("monthly_amount")
    check_ends_on(debt.started_on, debt.ends_on)
    if len({repo.movement_root(conn, root) for root in roots}) < len(roots):
        raise ValidationError("payments", {"reason": "repeated"})
    for root in roots:
        refuse_used(repo, conn, ws, root)
    debt = replace(debt, number=repo.next_number(conn, ws, "D"))
    HouseholdRepository(repo).insert_debt(conn, debt)
    for root in roots:
        link(repo, conn, ws, root, f"D{debt.number}", queue)
    return debt


def add_entry(repo: ReceivablesRepository, conn, ws: str, debt_id: str, kind: DebtEntryKind,
              change_minor: int, on: date, note: str, root_id: str | None, queue: PendingQueue,
              now: datetime) -> OtherDebtEntry:
    """Changes what is left of a live debt by ``change_minor`` (signed) and ties the bank
    payment it was (``root_id``), if any, to its ``D<n>-<k>``.

    ``now`` is not used (the shape the fact writers share): its only date is ``on``."""
    household = HouseholdRepository(repo)
    debt = household.debt_by_id(conn, ws, debt_id)
    if debt is None:
        raise ValidationError("debt")
    check_change(debt, household.debt_left(conn, debt), kind, change_minor)
    check_on(debt, on)
    if root_id is not None:
        refuse_used(repo, conn, ws, root_id)
    entry = OtherDebtEntry(uuid.uuid4().hex, ws, debt.id,
                           household.next_entry_number(conn, debt.id), kind, change_minor, on,
                           note)
    household.insert_debt_entry(conn, entry)
    if root_id is not None:
        link(repo, conn, ws, root_id, _entry_ref(debt, entry), queue)
    return entry


# --- undo ------------------------------------------------------------------------------
def _named(repo: ReceivablesRepository, conn, ws: str,
           ref: str) -> tuple[OtherDebt, OtherDebtEntry | None]:
    """The live debt ``D<n>``, or the live entry ``D<n>-<k>`` with its debt."""
    household = HouseholdRepository(repo)
    if "-" in ref:
        found = household.debt_entry_by_ref(conn, ws, ref)
        if found is None:
            raise ValidationError("debt_entry")
        return found
    debt = household.debt_by_ref(conn, ws, ref)
    if debt is None:
        raise ValidationError("debt")
    return debt, None


def _left_without(left: int, debt: OtherDebt, entry: OtherDebtEntry) -> int:
    """What is left once ``entry`` is undone. Refused below zero: an increase that was paid
    since needs that payment undone first."""
    after = left - entry.amount_minor
    if after < 0:
        raise ValidationError("ref", {"reason": "below_zero",
                                      "left_after": format_minor(after, debt.currency)})
    return after


def undo_preview(repo: ReceivablesRepository, conn, ws: str, ref: str) -> tuple[dict, list[int]]:
    """Read-only: the echo of undoing ``D<n>`` or ``D<n>-<k>``, and the numbers of the debt's
    live entries it was made from (``live_entries``)."""
    household = HouseholdRepository(repo)
    debt, entry = _named(repo, conn, ws, ref)
    left, cur = household.debt_left(conn, debt), debt.currency
    entries = household.debt_entries(conn, debt.id)
    refs = [_entry_ref(debt, e) for e in entries]
    echo = {"counterparty": debt.label, "direction": debt.direction.value, "currency": cur,
            "left": format_minor(left, cur)}
    if entry is None:
        echo.update(what="other_debt", amount=format_minor(debt.amount_minor, cur),
                    started_on=debt.started_on.isoformat(), entries=refs)
        freed = [f"D{debt.number}", *refs]
    else:
        echo.update(what="other_debt_entry", entry_kind=entry.kind.value,
                    change=format_minor(entry.amount_minor, cur),
                    on=entry.effective_on.isoformat(),
                    left_after=format_minor(_left_without(left, debt, entry), cur))
        freed = [_entry_ref(debt, entry)]
    echo["frees_payments"] = sum(len(household.link_ids(conn, ws, r)) for r in freed)
    return echo, [e.number for e in entries]


def live_entries(repo: ReceivablesRepository, conn, ws: str, ref: str) -> list[int] | None:
    """The numbers of the live entries of the debt that ``D<n>`` or ``D<n>-<k>`` names;
    ``None`` once that debt is gone. Entries are never edited, so the same numbers mean the
    same figures."""
    household = HouseholdRepository(repo)
    debt = household.debt_by_ref(conn, ws, ref.partition("-")[0])
    return None if debt is None else [e.number for e in household.debt_entries(conn, debt.id)]


def undo_debt(repo: ReceivablesRepository, conn, ws: str, ref: str, reason: str,
              queue: PendingQueue, now: datetime) -> dict:
    """Undoes ``D<n>`` with all its entries, or only ``D<n>-<k>``. The bank payments tied to
    what is undone are free, with the questions about them now open (``questions``,
    ``links.free_refs``)."""
    household = HouseholdRepository(repo)
    debt, entry = _named(repo, conn, ws, ref)
    if entry is None:  # its entries stay as they were, out of reach with the debt
        refs = [f"D{debt.number}",
                *(_entry_ref(debt, e) for e in household.debt_entries(conn, debt.id))]
        freed = free_refs(repo, conn, ws, refs, reason, queue, now)
        repo.revoke(conn, ws, "other_debt", debt.id, reason, now)
        return {"ok": True, "status": "reversed", "ref": refs[0], **freed}
    after = _left_without(household.debt_left(conn, debt), debt, entry)
    freed = free_refs(repo, conn, ws, [_entry_ref(debt, entry)], reason, queue, now)
    repo.revoke(conn, ws, "other_debt_entry", entry.id, reason, now)
    return {"ok": True, "status": "reversed", "ref": _entry_ref(debt, entry),
            "currency": debt.currency, "left": format_minor(after, debt.currency), **freed}


# --- read ------------------------------------------------------------------------------
def debt_row(repo: ReceivablesRepository, conn, debt: OtherDebt) -> dict:
    household, cur = HouseholdRepository(repo), debt.currency
    left = household.debt_left(conn, debt)
    days = [e.effective_on for e in household.debt_entries(conn, debt.id)]
    return {
        "ref": f"D{debt.number}", "direction": debt.direction.value,
        "counterparty": debt.label, "known_person": debt.counterparty_id is not None,
        "currency": cur, "left": format_minor(left, cur), "left_minor": left,
        "started_amount": format_minor(debt.amount_minor, cur),
        "started_on": debt.started_on.isoformat(),
        "monthly": None if debt.monthly_minor is None else format_minor(debt.monthly_minor, cur),
        "ends_on": debt.ends_on.isoformat() if debt.ends_on else None,
        "note": debt.note or None, "last_entry_on": max(days).isoformat() if days else None}


def entry_rows(repo: ReceivablesRepository, conn, debt: OtherDebt) -> list[dict]:
    return [{"ref": _entry_ref(debt, e), "entry_kind": e.kind.value,
             "change": format_minor(e.amount_minor, debt.currency),
             "on": e.effective_on.isoformat(), "note": e.note or None}
            for e in HouseholdRepository(repo).debt_entries(conn, debt.id)]


def other_debts_view(repo: ReceivablesRepository, conn, ws: str) -> list[dict]:
    """The live debts with something left: what is owed to the owner first, then the oldest."""
    debts = sorted(HouseholdRepository(repo).live_debts(conn, ws), key=lambda d: (
        d.direction is not DebtDirection.OWED_TO_ME, d.started_on, d.number))
    return [r for r in (debt_row(repo, conn, d) for d in debts) if r["left_minor"]]
