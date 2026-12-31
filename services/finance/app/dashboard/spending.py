"""Spending per month and family help per person, in approximate EUR. Pure.

The same items as the chat summary: BOOKED own bank spending and income, Zelle help, and
the help items of exchanges and forgiven debts.
"""
from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta

from .. import domain
from ..movements.model import HelpItem, Interpretation, Kind, Period, movement_day
from ..movements.service import _period
from ..movements.views import money
from .convert import RateBook

OTHERS_LABEL = "Otros"  # every note that names no counterparty


@dataclass(frozen=True)
class SpendItem:
    day: date
    currency: str
    amount_minor: int  # positive; negative only for forgiveness taken back
    group: str  # "own", "help" or "income"
    about: str | None  # help only: the label or note
    known: bool  # ``about`` is a counterparty's label


def month_spans(today: date, count: int = 3) -> list[Period]:
    """This month and the ones before it, newest first, as the chat's periods. Each is
    loaded on its own: a wider load can pair an edge movement differently."""
    spans = [_period(None, today)]
    while len(spans) < count:
        spans.append(_period((spans[-1].start - timedelta(days=1)).strftime("%Y-%m"), today))
    return spans


def spend_items(rows: Sequence[tuple[int, domain.Movement]],
                interp: Mapping[str, Interpretation], helps: Sequence[HelpItem],
                person_labels: Collection[str]) -> list[SpendItem]:
    """``person_labels`` takes the labels of ALL counterparties, not only persons: a
    forgiven debt of a fund or the partner keeps its name, as in the chat."""
    items: list[SpendItem] = []

    def add(day: date, currency: str, amount: int, group: str, about: str | None = None) -> None:
        items.append(SpendItem(day, currency, amount, group, about, about in person_labels))

    for _rowid, mv in rows:
        if mv.status is not domain.MovementStatus.BOOKED or mv.amount_minor == 0:
            continue
        kind, day = interp[mv.id].kind, movement_day(mv)
        if kind is Kind.FAMILY_HELP:
            add(day, mv.currency, -mv.amount_minor, "help", interp[mv.id].about)
        elif kind is Kind.OWN:
            add(day, mv.currency, abs(mv.amount_minor),
                "income" if mv.amount_minor > 0 else "own")
    for h in helps:
        add(h.day, h.currency, h.amount_minor,
            "own" if h.source == "exchange_own" else "help", h.about)
    return items


def month_block(items: Sequence[SpendItem], span: Period, today: date, book: RateBook,
                reasons: list[str]) -> dict:
    inside = [i for i in items if span.start <= i.day <= span.end]
    valued, unvalued = _valued(inside, book)
    totals = {group: sum(eur for i, eur in valued if i.group == group)
              for group in ("own", "help", "income")}
    total = totals["own"] + totals["help"]

    last = min(span.end, today)
    daily = []
    for offset in range((last - span.start).days + 1):
        day = span.start + timedelta(days=offset)
        daily.append({"day": day.isoformat(), "total_eur_minor": sum(
            eur for i, eur in valued
            # a bank can date a line tomorrow: the last point still equals the total
            if i.group != "income" and (i.day <= day or day == last))})

    by_currency = []
    for currency in sorted({i.currency for i in inside}):
        sums = {group: sum(i.amount_minor for i in inside
                           if i.currency == currency and i.group == group)
                for group in ("own", "help", "income")}
        by_currency.append({"currency": currency,
                            **{group: money(n, currency) for group, n in sums.items()}})

    return {"month": span.label, "from": span.start.isoformat(), "to": span.end.isoformat(),
            "own_eur_minor": totals["own"], "help_eur_minor": totals["help"],
            "total_eur_minor": total, "income_eur_minor": totals["income"],
            "net_eur_minor": totals["income"] - total, "unvalued": unvalued,
            "by_currency": by_currency, "daily": daily, "incomplete_reasons": reasons}


def help_year_block(items: Sequence[SpendItem], year: int, start: date,
                    book: RateBook) -> dict:
    helps = [i for i in items
             if i.group == "help" and i.day.year == year and i.day >= start]
    people: dict[tuple[bool, str], list[SpendItem]] = {}
    for item in helps:
        key = (True, item.about) if item.known else (False, OTHERS_LABEL)
        people.setdefault(key, []).append(item)
    rows = []
    for (known, label), own_items in people.items():
        sums: dict[str, int] = {}
        for item in own_items:
            sums[item.currency] = sums.get(item.currency, 0) + item.amount_minor
        amounts = [{"currency": cur, **money(n, cur)} for cur, n in sorted(sums.items()) if n]
        if amounts:
            eur = sum(eur for _, eur in _valued(own_items, book)[0])
            rows.append((known, {"label": label, "eur_minor": eur, "by_currency": amounts}))
    rows.sort(key=lambda r: (not r[0], -r[1]["eur_minor"], r[1]["label"]))
    return {"year": year, "from": start.isoformat(),
            "total_eur_minor": sum(row["eur_minor"] for _, row in rows),
            "people": [row for _, row in rows]}


def _valued(items: Iterable[SpendItem],
            book: RateBook) -> tuple[list[tuple[SpendItem, int]], list[str]]:
    """Each item with its EUR cents, and the currencies of those that have none."""
    valued: list[tuple[SpendItem, int]] = []
    unvalued: set[str] = set()
    for item in items:
        eur = book.to_eur(item.amount_minor, item.currency, item.day)
        if eur is None:
            unvalued.add(item.currency)
        else:
            valued.append((item, eur))
    return valued, sorted(unvalued)
