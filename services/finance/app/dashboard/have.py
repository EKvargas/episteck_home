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
from ..receivables.model import CASH_ABROAD, Counterparty, CounterpartyKind, Opening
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


def held_sign(ledger_minor: int) -> int:
    """A ledger figure as money held: the ledger stores held money as negative."""
    return -ledger_minor


def _held(cp: Counterparty, currency: str, amount_minor: int | None,
          place: str | None = None) -> Held:
    return Held(
        cp.id, cp.label, "POT" if cp.kind is CounterpartyKind.FUND else "PREPAYMENT", currency,
        amount_minor, place, None if cp.settles_to == CASH_ABROAD else cp.settles_to,
        (cp.opening or Opening.UNKNOWN).value)


def held_rows(rx: ReceivablesRepository, conn, ws: str) -> list[Held]:
    """The ``held_for_others`` rows of the receivables view, with the ids the page needs."""
    cps = {cp.label: cp for cp in rx.list_counterparties(conn, ws)}
    rows = []
    for row in receivables_view(rx, conn, ws, _ANY_NOW)["held_for_others"]:
        amount = None if row["amount"] is None else parse_amount(row["amount"], row["currency"])
        rows.append(_held(cps[row["counterparty"]], row["currency"], amount, row["account"]))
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
        unknown = cp.kind is CounterpartyKind.FUND and cp.opening in (None, Opening.UNKNOWN)
        rows.append(_held(cp, currency, None if unknown else held_sign(balance)))
    return rows


def held_flows(rx: ReceivablesRepository, conn, ws: str) -> Callable[[Held, date], int]:
    """How much the money held grew after a day, from the ledger's recorded flows. Each
    counterparty and currency is read once: the trend asks for up to 400 days."""
    read: dict[tuple[str, str], list[tuple[date, int]]] = {}

    def after(held: Held, day: date) -> int:
        key = (held.cp_id, held.currency)
        if key not in read:
            read[key] = rx.flows(conn, ws, *key)
        return held_sign(sum(n for on, n in read[key] if on > day))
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
    if held.amount_minor == 0:
        return None  # nothing of anyone else's to explain
    if held.amount_minor < 0:
        return "advanced"
    if held.place == CASH_ABROAD:
        return "cash_abroad"
    if held.place_account_id not in counted:
        return "unknown_place"
    if book.to_eur(held.amount_minor, held.currency, today) is None:
        return "no_rate"
    return None


def account_names(overview: dict) -> dict[str, str]:
    """Account id -> its one name on the page, told apart among the visible accounts only."""
    return place_names([SimpleNamespace(
        id=r["id"], institution=r["institution"], currency=r["currency"],
        type=domain.AccountType(r["type"])) for r in overview["accounts"]])


def have_block(overview: dict, held: Sequence[Held], book: RateBook, today: date) -> dict:
    """``overview`` is the chat's, valued in EUR: its valuation is the accounts total."""
    valuation = overview["valuation"]
    names = account_names(overview)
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
            subtracted += eur or 0  # a zero needs no rate
        rows.append({
            "label": h.label, "kind": h.kind, "currency": h.currency,
            "amount_minor": h.amount_minor,
            "amount": None if h.amount_minor is None
            else format_minor(h.amount_minor, h.currency),
            "eur_minor": eur,
            # named as the account rows are; a hidden account has no row, so no name
            "place": h.place if h.place == CASH_ABROAD else names.get(h.place_account_id),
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
    ``balance_days``, ``held`` the ``trend_rows``. The last point is today's, built on the
    valuation of ``overview`` like the total itself, and complete when no account is stale."""
    counted = _counted(overview)
    if not counted:  # there is no total, so there is no trend
        return []
    series = [(a, balances[a.id]) for a in accounts if balances.get(a.id)]
    # an amount below zero today may have been held before: only the other reasons exclude it
    taken = [h for h in held
             if h.amount_minor is not None and h.place_account_id in counted
             and book.per_eur(h.currency, today) is not None]

    def point(day: date, accounts_eur: int, amounts: Sequence[int], complete: bool) -> dict:
        off = sum(book.to_eur(max(n, 0), h.currency, day) for h, n in zip(taken, amounts))
        return {"day": day.isoformat(), "eur_minor": accounts_eur - off, "complete": complete}

    days = {a.id: [day for day, _, _ in rows] for a, rows in series}
    first = max((rows[0][0] for _, rows in series), default=today)
    day = max(first, today - timedelta(days=HISTORY_DAYS - 1))
    points = []
    while day < today:
        end = datetime.combine(day + timedelta(days=1), time(), timezone.utc)
        total, complete = Decimal(0), True
        for account, rows in series:
            _, amount, as_of = rows[bisect_right(days[account.id], day) - 1]
            complete &= end - as_of <= timedelta(hours=account.freshness_sla_hours)
            rate = book.per_eur(account.currency, day)
            if rate is not None:
                total += Decimal(amount).scaleb(-exponent(account.currency)) / rate
        eur = int(total.quantize(Decimal("0.01"), rounding=ROUND_HALF_EVEN).scaleb(2))
        points.append(point(day, eur, [h.amount_minor - flows_after(h, day) for h in taken],
                            complete))
        day += timedelta(days=1)
    points.append(point(today, overview["valuation"]["amount_minor"],
                        [h.amount_minor for h in taken],
                        not any(r["stale"] for r in overview["accounts"])))
    return points
