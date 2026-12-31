"""Who owes whom, what the pots hold and what is waiting for an answer.

A debt in one direction is never netted against one in the other, and amounts in different
currencies are never added. A pot's money is not a debt. Nothing here writes: reading the page
must not count as having been shown a question.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date, datetime, timezone

from .. import domain
from ..money import format_minor, parse_amount
from ..overview import STALE, consent_state
from ..receivables.household_model import PotMove
from ..receivables.model import CASH_ABROAD, EntryKind, PendingKind
from ..store.household_repo import HouseholdRepository
from ..store.receivables_repo import ReceivablesRepository
from .convert import RateBook
from .have import Held, held_sign

POT_MOVES = 10
_SIDES = ("owed_to_me", "i_owe")  # a ``DebtDirection`` in lower case
# fact name -> payload key: a question shows these and nothing else (no options, no ids)
_FACTS = {
    PendingKind.EXPLAIN_INCOMING: {"on": "booking_date", "currency": "currency",
                                   "amount": "amount", "sender": "sender"},
    PendingKind.LINK_FUNDING: {"on": "booking_date", "amount": "eur"},
    PendingKind.PREVIOUS_UNPAID: {"exchange_ref": "exchange_ref", "on": "delivered_on",
                                  "usd": "usd"},
    PendingKind.REVIEW_OPENING: {"counterparty": "counterparty", "is_pot": "kind"},
    PendingKind.CONFIRM: {"command": "command"},
}


# --- debts ---------------------------------------------------------------------------
def partner_rows(rx: ReceivablesRepository, conn, ws: str, view: dict) -> list[tuple[str, dict]]:
    """``(partner label, row)`` for each exchange of ``view["owed_to_partner"]``: the chat
    view does not say which partner each one is owed to."""
    labels = {cp.id: cp.label for cp in rx.list_counterparties(conn, ws)}
    partner = {f"C{ex.number}": labels[ex.partner_id] for ex in rx.open_exchanges(conn, ws)}
    return [(partner[r["exchange_ref"]], r) for r in view["owed_to_partner"]["exchanges"]]


def _exchange_parts(view: dict, partners: Sequence[tuple[str, dict]]) -> dict:
    """(direction, label, currency) -> what the exchange ledger says is owed."""
    parts = {}
    for row in view["owed_to_you"]:
        lines = row["lines"]  # an opening is an open item, but not an exchange
        parts["owed_to_me", row["counterparty"], row["currency"]] = (
            parse_amount(row["amount"], row["currency"]),
            len({ln["exchange_ref"] for ln in lines if ln["exchange_ref"]}),
            min((ln["delivered_on"] for ln in lines), default=None))
    for label, row in partners:
        amount, count, oldest = parts.get(("i_owe", label, "USD"), (0, 0, row["delivered_on"]))
        parts["i_owe", label, "USD"] = (amount + parse_amount(row["usd"], "USD"), count + 1,
                                        min(oldest, row["delivered_on"]))
    return parts


def _debt_row(label: str, currency: str, part: tuple, others: list[dict], book: RateBook,
              today: date) -> dict:
    amount, count, oldest = part
    total = amount + sum(d["left_minor"] for d in others)
    return {
        "label": label, "currency": currency, "total_minor": total,
        "total": format_minor(total, currency),
        "eur_minor": book.to_eur(total, currency, today),
        "exchanges": {"amount_minor": amount, "amount": format_minor(amount, currency),
                      "count": count, "oldest_on": oldest},
        "other": [{k: d[k] for k in ("ref", "left_minor", "left", "started_on", "monthly",
                                     "ends_on", "note")} for d in others]}


def _totals(rows: list[dict]) -> list[dict]:
    out = []
    for currency in sorted({r["currency"] for r in rows}):
        mine = [r for r in rows if r["currency"] == currency]
        total = sum(r["total_minor"] for r in mine)
        exchanges = sum(r["exchanges"]["amount_minor"] for r in mine)
        out.append({"currency": currency, "total_minor": total,
                    "total": format_minor(total, currency), "exchanges_minor": exchanges,
                    "other_minor": total - exchanges})
    return out


def debts_block(view: dict, other: list[dict], partner_rows: Sequence[tuple[str, dict]],
                book: RateBook, today: date) -> dict:
    """``view`` is the chat's receivables view, ``other`` its ``other_debts_view``. One row per
    person, currency and direction; what a person paid ahead is money held, not a debt."""
    parts = _exchange_parts(view, partner_rows)
    others: dict[tuple[str, str, str], list[dict]] = {}
    for debt in other:
        side = debt["direction"].lower()
        others.setdefault((side, debt["counterparty"], debt["currency"]), []).append(debt)

    rows: dict[str, list[dict]] = {side: [] for side in _SIDES}
    for key in parts.keys() | others.keys():
        side, label, currency = key
        rows[side].append(_debt_row(label, currency, parts.get(key, (0, 0, None)),
                                    others.get(key, []), book, today))
    for side in rows.values():
        side.sort(key=lambda r: (r["eur_minor"] is None, -(r["eur_minor"] or 0), r["label"],
                                 r["currency"]))
    to_fix = dict.fromkeys((r["exchange_ref"], r["counterparty"]) for r in view["to_fix"])
    return {**rows, "totals": {side: _totals(r) for side, r in rows.items()},
            "to_fix": [{"exchange_ref": ref, "counterparty": who} for ref, who in to_fix]}


# --- pots ----------------------------------------------------------------------------
def _pot_moves(rx: ReceivablesRepository, conn, ws: str, pot: Held,
               pot_moves: Mapping[str, PotMove]) -> list[dict]:
    """The newest ledger entries of a pot, each as money in, out or the stated start."""
    out = []
    for entry in rx.recent_entries(conn, ws, pot.cp_id, pot.currency, POT_MOVES):
        held = held_sign(entry.amount_minor)
        if entry.kind is EntryKind.OPENING:
            kind, amount = "START", held  # below zero: opened already advanced
        else:
            kind, amount = "IN" if held > 0 else "OUT", abs(held)
        move = pot_moves.get(entry.source_ref)
        line = None if move else rx.line_with_exchange(conn, ws, entry.source_ref)
        if move:
            ref, what = f"W{move.number}", move.description
        elif line:
            ref, what = f"C{line[1].number}", line[0].beneficiary_note
        else:
            ref, what = f"E{entry.number}", None
        out.append({"on": entry.effective_on.isoformat(), "kind": kind, "amount_minor": amount,
                    "amount": format_minor(amount, pot.currency), "what": what or None,
                    "ref": ref})
    return out


def pots_block(rx: ReceivablesRepository, hh: HouseholdRepository, conn, ws: str,
               held: Sequence[Held], names: Mapping[str, str]) -> list[dict]:
    """``held`` is ``held_rows``, ``names`` the page's ``account_names``. An active fund has a
    row there even when empty; a hidden account has no name."""
    pot_moves = {m.id: m for m in hh.live_pot_moves(conn, ws)}
    return [{
        "label": pot.label, "currency": pot.currency, "balance_minor": pot.amount_minor,
        "balance": None if pot.amount_minor is None
        else format_minor(pot.amount_minor, pot.currency),
        "place": pot.place if pot.place == CASH_ABROAD else names.get(pot.place_account_id),
        "advanced": pot.amount_minor is not None and pot.amount_minor < 0,
        "moves": _pot_moves(rx, conn, ws, pot, pot_moves),
    } for pot in held if pot.kind == "POT"]


# --- open items ----------------------------------------------------------------------
def _facts(kind: PendingKind, payload: Mapping) -> dict:
    facts = {fact: payload.get(key) for fact, key in _FACTS.get(kind, {}).items()}
    if facts.get("is_pot") is not None:
        facts["is_pot"] = facts["is_pot"] == "FUND"
    return facts


def _connection_item(link: domain.Connection, accounts: Sequence[tuple[str, dict]],
                     now: datetime) -> dict | None:
    """``accounts``: (institution, overview row) of the connection's visible accounts. One bank
    behind an aggregator can stop while the connection itself says OK: hence STALE."""
    consent = consent_state(link, now)
    stale = [(name, row) for name, row in accounts if row["status"] == STALE]
    success = link.last_success_at
    on = success.astimezone(timezone.utc).date().isoformat() if success else None
    if consent == domain.ConnectionStatus.REAUTH_REQUIRED.value:
        status = consent
    elif link.status is domain.ConnectionStatus.FAILING:
        status = link.status.value
    elif consent:
        status = consent
    elif stale:
        status, accounts = STALE, stale
        on = min(datetime.fromisoformat(row["as_of"]).astimezone(timezone.utc)
                 for _, row in stale).date().isoformat()
    else:
        return None
    names = ", ".join(dict.fromkeys(name for name, _ in accounts))
    return {"code": None, "kind": "CONNECTION",
            "facts": {"name": names, "status": status, "last_success_on": on}}


def open_items_block(rx: ReceivablesRepository, conn, ws: str,
                     connections: Mapping[str, domain.Connection],
                     accounts: Sequence[domain.Account], now: datetime, *,
                     overview: dict) -> list[dict]:
    """The questions waiting for an answer, oldest first, then the connections that need
    attention. Only accounts with a row in ``overview`` (the visible ones) count."""
    items = [{"code": p.code, "kind": p.kind.value, "facts": _facts(p.kind, p.payload)}
             for p in rx.pending_open(conn, ws)
             if p.requires_answer and p.kind is not PendingKind.INFO]
    rows = {row["id"]: row for row in overview["accounts"]}
    behind: dict[str, list[tuple[str, dict]]] = {}
    for account in accounts:
        if account.id in rows and account.connection_id in connections:
            behind.setdefault(account.connection_id, []).append(
                (account.institution, rows[account.id]))
    found = (_connection_item(connections[cid], mine, now) for cid, mine in behind.items())
    return items + sorted((i for i in found if i), key=lambda i: i["facts"]["name"])
