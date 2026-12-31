"""What the owner has, without the money held for others, and its trend.

Money held for others (a pot, or a person's credit balance) sits inside the owner's bank
accounts. It is taken off only when its balance is known and its place is an account that
counts in the accounts total; otherwise it stays in and the row says why. Here held money is
POSITIVE (the ledger stores it negative). Debts, in either direction, are not part of what the
owner has.
"""
from __future__ import annotations

from bisect import bisect_right
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from decimal import ROUND_HALF_EVEN, Decimal
from types import SimpleNamespace

from .. import domain
from ..money import exponent, format_minor, parse_amount
from ..receivables.ledger import receivables_view
from ..receivables.model import CASH_ABROAD, CounterpartyKind, Opening
from ..receivables.proposals import place_names
from ..store.receivables_repo import ReceivablesRepository
from .convert import RateBook

HISTORY_DAYS = 400
# ``receivables_view`` dates its answer and counts a month's interventions with ``now``;
# neither is part of the held rows read here
_ANY_NOW = datetime(2000, 1, 1, tzinfo=timezone.utc)


@dataclass(frozen=True)
class Held:
    cp_id: str
    label: str
    kind: str  # POT | PREPAYMENT
    currency: str
    amount_minor: int | None  # positive: held; below zero: advanced; None: unknown
    place: str | None
    place_account_id: str | None  # internal: never in a result
    opening: str


def held_rows(rx: ReceivablesRepository, conn, ws: str) -> list[Held]:
    """The ``held_for_others`` rows of the receivables view, with the ids the page needs."""
    cps = {cp.label: cp for cp in rx.list_counterparties(conn, ws)}
    rows = []
    for row in receivables_view(rx, conn, ws, _ANY_NOW)["held_for_others"]:
        cp = cps[row["counterparty"]]
        amount = None if row["amount"] is None else parse_amount(row["amount"], row["currency"])
        rows.append(Held(
            cp.id, cp.label, "POT" if row["kind"] == "FUND" else row["kind"], row["currency"],
            amount, row["account"],
            None if cp.settles_to == CASH_ABROAD else cp.settles_to,
            row["opening"] or Opening.UNKNOWN.value))
    return rows


def trend_rows(rx: ReceivablesRepository, conn, ws: str) -> list[Held]:
    """Every fund and person with ledger entries, per currency, whatever they are today: a
    pot now empty or advanced, or a credit now used up, was still held on earlier days.
    ``amount_minor`` is below zero when the owner advances it or they owe."""
    cps = {cp.id: cp for cp in rx.list_counterparties(conn, ws)}
    rows = []
    for (cp_id, currency), balance in sorted(rx.balances(conn, ws).items()):
        cp = cps.get(cp_id)
        if cp is None or cp.kind not in (CounterpartyKind.PERSON, CounterpartyKind.FUND):
            continue
        fund = cp.kind is CounterpartyKind.FUND
        opening = (cp.opening or Opening.UNKNOWN).value
        rows.append(Held(
            cp.id, cp.label, "POT" if fund else "PREPAYMENT", currency,
            None if fund and opening == Opening.UNKNOWN.value else -balance,
            None, None if cp.settles_to == CASH_ABROAD else cp.settles_to, opening))
    return rows


def held_flows(rx: ReceivablesRepository, conn, ws: str) -> Callable[[Held, date], int]:
    """How much the money held grew after a day, from the ledger's recorded flows. Each
    counterparty and currency is read once: the trend asks for up to 400 days."""
    read: dict[tuple[str, str], list[tuple[date, int]]] = {}

    def after(held: Held, day: date) -> int:
        key = (held.cp_id, held.currency)
        if key not in read:
            read[key] = rx.flows(conn, ws, *key)
        return -sum(n for on, n in read[key] if on > day)  # the ledger stores held negative
    return after


def _counted(overview: dict) -> set[str]:
    """The accounts whose money is in the accounts total: visible, with a balance, in a
    currency the valuation includes."""
    unvalued = overview["valuation"]["unvalued"]
    return {r["id"] for r in overview["accounts"]
            if r["amount_minor"] is not None and r["currency"] not in unvalued}


def _reason(held: Held, counted: Collection[str], book: RateBook,
            today: date) -> str | None:
    """Why a row stays in the total; ``None``: it is taken off."""
    if held.amount_minor is None:
        return "unknown_balance"
    if held.amount_minor < 0:
        return "advanced"
    if held.place == CASH_ABROAD:
        return "cash_abroad"
    if held.place_account_id not in counted:
        return "unknown_place"
    if book.to_eur(held.amount_minor, held.currency, today) is None:
        return "no_rate"
    return None


def have_block(overview: dict, held: Sequence[Held], visible_ids: Collection[str],
               book: RateBook, today: date) -> dict:
    """``overview`` is the chat's, valued in EUR: its valuation is the accounts total."""
    valuation = overview["valuation"]
    names = place_names([SimpleNamespace(
        id=r["id"], institution=r["institution"], currency=r["currency"],
        type=domain.AccountType(r["type"])) for r in overview["accounts"]])
    accounts = [{
        "name": names[r["id"]], "currency": r["currency"], "type": r["type"],
        "amount_minor": r["amount_minor"], "amount": r["amount"],
        "eur_minor": None if r["amount_minor"] is None
        else book.to_eur(r["amount_minor"], r["currency"], today),
        "as_of": r["as_of"], "status": r["status"], "stale": r["stale"],
    } for r in overview["accounts"]]

    counted = _counted(overview)
    rows, subtracted = [], 0
    for h in held:
        reason = _reason(h, counted, book, today)
        eur = None if h.amount_minor is None \
            else book.to_eur(h.amount_minor, h.currency, today)
        if reason is None:
            subtracted += eur
        hidden = h.place_account_id is not None and h.place_account_id not in visible_ids
        rows.append({
            "label": h.label, "kind": h.kind, "currency": h.currency,
            "amount_minor": h.amount_minor,
            "amount": None if h.amount_minor is None
            else format_minor(h.amount_minor, h.currency),
            "eur_minor": eur, "place": None if hidden else h.place,
            "subtracted": reason is None, "reason": reason})

    in_accounts = valuation["amount_minor"] if counted else None
    return {
        "total_eur_minor": None if in_accounts is None else in_accounts - subtracted,
        "in_accounts_eur_minor": in_accounts, "rate_date": valuation["rate_date"],
        "stale_rates": valuation["stale_rates"], "unvalued": valuation["unvalued"],
        "accounts": accounts, "held": rows}


def history_block(accounts: Sequence[domain.Account], balances: Mapping[str, list],
                  held: Sequence[Held], flows_after: Callable[[Held, date], int],
                  book: RateBook, today: date, *, overview: dict) -> list[dict]:
    """The total at the end of each day, from the first day on which every account that has
    any balance has one. ``accounts`` are the visible ones, ``balances`` their
    ``balance_days``, ``held`` the ``trend_rows``. The last point is today's total: the latest
    balances and no flows, complete when no account of ``overview`` is stale."""
    series = [(a, balances[a.id]) for a in accounts if balances.get(a.id)]
    if not any(book.per_eur(a.currency, today) is not None for a, _ in series):
        return []
    counted = _counted(overview)
    # an amount below zero today may have been held before: only the other reasons exclude it
    taken = [h for h in held
             if h.amount_minor is not None and h.place_account_id in counted
             and book.per_eur(h.currency, today) is not None]
    days = {a.id: [day for day, _, _ in rows] for a, rows in series}
    first = min(max(rows[0][0] for _, rows in series), today)
    day = max(first, today - timedelta(days=HISTORY_DAYS - 1))

    points = []
    while day <= today:
        end = datetime.combine(day + timedelta(days=1), time(), timezone.utc)
        total, complete = Decimal(0), True
        for account, rows in series:
            # today takes the latest, even one already dated tomorrow in UTC
            at = len(rows) if day == today else bisect_right(days[account.id], day)
            _, amount, as_of = rows[at - 1]
            complete &= end - as_of <= timedelta(hours=account.freshness_sla_hours)
            rate = book.per_eur(account.currency, day)
            if rate is not None:
                total += Decimal(amount).scaleb(-exponent(account.currency)) / rate
        eur = int(total.quantize(Decimal("0.01"), rounding=ROUND_HALF_EVEN).scaleb(2))
        for h in taken:
            then = h.amount_minor if day == today else h.amount_minor - flows_after(h, day)
            eur -= book.to_eur(max(then, 0), h.currency, day)
        if day == today:  # the end of today has not come: judge the balances as they are now
            complete = not any(r["stale"] for r in overview["accounts"])
        points.append({"day": day.isoformat(), "eur_minor": eur, "complete": complete})
        day += timedelta(days=1)
    return points
