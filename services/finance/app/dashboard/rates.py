"""The rate the owner got for each exchange against the parallel market's.

The parallel rate is only compared: it never values money.
"""
from __future__ import annotations

from bisect import bisect_right
from collections.abc import Sequence
from datetime import date, timedelta
from decimal import ROUND_HALF_EVEN, Decimal

from ..connectors.dolarapi import SOURCE
from ..money import exponent
from ..store.receivables_repo import ReceivablesRepository

SHOWN = 12
QUOTE_MAX_AGE = timedelta(days=3)  # a weekend or a holiday


def _rate_text(rate: Decimal) -> str:
    return f"{rate.quantize(Decimal('0.01'), rounding=ROUND_HALF_EVEN):f}"


def _pct_text(pct: Decimal) -> str:
    rounded = pct.quantize(Decimal("0.1"), rounding=ROUND_HALF_EVEN)
    return f"{rounded if rounded else abs(rounded):f}"  # never "-0.0"


def rates_block(rx: ReceivablesRepository, conn, ws: str,
                market: Sequence[tuple[date, Decimal]], today: date) -> dict:
    """``market`` is ``repo.market_rates``, oldest first. The last ``SHOWN`` exchanges that
    have a VES amount, and the mean difference of this month's, all VES per USD."""
    days = [day for day, _ in market]
    rows, this_month = [], []
    for ex in sorted(rx.live_exchanges(conn, ws), key=lambda e: (e.delivered_on, e.number)):
        if ex.ves_amount_minor is None:
            continue
        usd = sum(line.usd_minor for line in rx.current_lines(conn, ex.id))
        own = (Decimal(ex.ves_amount_minor).scaleb(-exponent("VES"))
               / Decimal(usd).scaleb(-exponent("USD")))
        at = bisect_right(days, ex.delivered_on) - 1
        quoted, quote = market[at] if at >= 0 else (None, None)
        if quoted is not None and ex.delivered_on - quoted > QUOTE_MAX_AGE:
            quoted, quote = None, None
        diff = None if quote is None else (own - quote) / quote * 100
        if diff is not None and (ex.delivered_on.year, ex.delivered_on.month) == (
                today.year, today.month):
            this_month.append(diff)
        rows.append({
            "ref": f"C{ex.number}", "on": ex.delivered_on.isoformat(), "own": _rate_text(own),
            "market": None if quote is None else _rate_text(quote),
            "market_on": None if quoted is None else quoted.isoformat(),
            "diff_pct": None if diff is None else _pct_text(diff)})
    return {"source": SOURCE, "month": f"{today:%Y-%m}",
            "average_diff_pct": _pct_text(sum(this_month) / len(this_month))
            if this_month else None,
            "exchanges": rows[-SHOWN:]}
