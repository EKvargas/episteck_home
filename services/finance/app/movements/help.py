"""Family help and the owner's own part of exchanges (spec 5.3), computed from I2 data.

An exchange paid in EUR gives items in EUR; one kept in a pot gives them in USD.
Read only. ``help_items`` covers every period; ``summarize`` filters by ``day``.
"""
from __future__ import annotations

from datetime import date

from .. import domain
from ..receivables.fx import split_largest_remainder
from ..receivables.household_model import PotMoveKind
from ..receivables.model import OWNER, Counterparty, EntryKind, ExchangeLine, Funding
from ..receivables.proposals import OWNER_WORDS
from ..receivables.text import normalize_alias
from ..store.household_repo import HouseholdRepository
from ..store.receivables_repo import ReceivablesRepository
from .model import HelpItem, InterpretationFacts, movement_day


def person_named(facts: InterpretationFacts, name: str) -> Counterparty | None:
    """The PERSON with this label or alias (case and accents ignored); aliases are unique."""
    return facts.counterparties.get(facts.person_names.get(normalize_alias(name), ""))


def help_items(rx: ReceivablesRepository, conn, ws: str, facts: InterpretationFacts,
               default_help: str | None = None) -> list[HelpItem]:
    """``default_help`` names the person the owner's lines without a note are help for."""
    default = person_named(facts, default_help) if default_help else None
    items: list[HelpItem] = []
    seen: set[str] = set()
    for funding in sorted(facts.fundings.values(), key=lambda f: f.number):
        if funding.id not in seen:
            seen.add(funding.id)
            items.extend(_exchange_parts(rx, conn, ws, facts, funding, default))
    items.extend(_kept_parts(rx, conn, ws, facts, default))
    items.extend(_forgiven(rx, conn, ws, facts))
    return items


def _exchange_parts(rx, conn, ws: str, facts: InterpretationFacts,
                    funding: Funding, default: Counterparty | None) -> list[HelpItem]:
    owner_share = rx.funding_shares(conn, funding.id).get(OWNER, 0)
    if owner_share == 0:
        return []
    day = None
    for root in funding.movement_ids:
        mv = rx.movement_current(conn, ws, root)
        if mv is None or mv.status is not domain.MovementStatus.BOOKED:
            return []  # wait until every payment is booked
        d = movement_day(mv)
        if d is None:
            return []
        day = d if day is None or d > day else day
    if day is None:
        return []
    exchanges = [ex for ex in (rx.exchange_by_id(conn, ws, eid) for eid in funding.exchange_ids)
                 if ex is not None]
    lines = [ln for ex in sorted(exchanges, key=lambda e: e.number)
             for ln in rx.current_lines(conn, ex.id) if ln.payer_id == OWNER]
    if not lines:
        return []
    parts = split_largest_remainder(owner_share, [ln.usd_minor for ln in lines])
    ref = f"F{funding.number}"
    return [_item(facts, default, ln, "EUR", amount, day, ref)
            for ln, amount in zip(lines, parts)]


def _kept_parts(rx, conn, ws: str, facts: InterpretationFacts,
                default: Counterparty | None) -> list[HelpItem]:
    """The owner's lines of the exchanges kept in a pot: their own USD, on the day kept.

    A funded exchange cannot be kept, nor a kept one funded: none gives items twice."""
    out: list[HelpItem] = []
    for move in HouseholdRepository(rx).live_pot_moves(conn, ws):
        if move.kind is not PotMoveKind.KEEP \
                or rx.exchange_by_id(conn, ws, move.exchange_id) is None:
            continue
        out.extend(
            _item(facts, default, ln, "USD", ln.usd_minor, move.moved_on, f"W{move.number}")
            for ln in rx.current_lines(conn, move.exchange_id) if ln.payer_id == OWNER)
    return out


def _about(facts: InterpretationFacts, default: Counterparty | None,
           line: ExchangeLine) -> str | None:
    """Whom one of the owner's lines was for, by its note; ``None``: the owner."""
    note = (line.beneficiary_note or "").strip()
    if normalize_alias(note) in OWNER_WORDS:
        return None
    if not note:
        return default.label if default else None
    person = person_named(facts, note)
    return person.label if person else note


def _item(facts: InterpretationFacts, default: Counterparty | None, line: ExchangeLine,
          currency: str, amount: int, day: date, ref: str) -> HelpItem:
    about = _about(facts, default, line)
    source = "exchange_own" if about is None else "exchange_help"
    return HelpItem(source, currency, amount, day, about, ref, line.exchange_id)


def own_usd(rx: ReceivablesRepository, conn, facts: InterpretationFacts, exchange_id: str,
            default_help: str | None = None) -> int:
    """USD cents of the lines ``help_items`` calls ``exchange_own``, paid or not yet."""
    default = person_named(facts, default_help) if default_help else None
    return sum(ln.usd_minor for ln in rx.current_lines(conn, exchange_id)
               if ln.payer_id == OWNER and _about(facts, default, ln) is None)


def _forgiven(rx, conn, ws: str, facts: InterpretationFacts) -> list[HelpItem]:
    out: list[HelpItem] = []
    for entry in rx.forgive_history(conn, ws):
        if entry.kind not in (EntryKind.FORGIVE, EntryKind.REVERSAL):
            continue
        cp = facts.counterparties.get(entry.counterparty_id)
        out.append(HelpItem("forgiven", entry.currency, -entry.amount_minor, entry.effective_on,
                            cp.label if cp else None, None))
    return out
