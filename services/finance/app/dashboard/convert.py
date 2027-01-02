"""Approximate EUR value of a foreign amount, at the ECB rate of its day. Pure."""
from __future__ import annotations

from bisect import bisect_right
from collections.abc import Callable, Mapping, Sequence
from datetime import date
from decimal import ROUND_HALF_EVEN, Decimal

from ..money import EXPONENTS
from ..overview import NEVER_VALUED


class RateBook:
    def __init__(self, rates: Mapping[str, Sequence[tuple[date, Decimal]]]) -> None:
        """Per currency, its units per 1 EUR by day, oldest first."""
        self._days = {cur: [day for day, _ in rows] for cur, rows in rates.items()}
        self._rates = {cur: [rate for _, rate in rows] for cur, rows in rates.items()}

    def per_eur(self, currency: str, day: date) -> Decimal | None:
        """The last rate on or before ``day``, else the earliest one."""
        if currency == "EUR":
            return Decimal(1)
        if currency in NEVER_VALUED or not self._days.get(currency):
            return None
        at = bisect_right(self._days[currency], day)
        return self._rates[currency][max(at - 1, 0)]

    def to_eur(self, minor: int, currency: str, day: date) -> int | None:
        """EUR cents, ``ROUND_HALF_EVEN``; ``None`` when the amount cannot be valued."""
        rate = self.per_eur(currency, day)
        if rate is None or currency not in EXPONENTS:
            return None
        eur = Decimal(minor).scaleb(-EXPONENTS[currency]) / rate
        return int(eur.quantize(Decimal("0.01"), rounding=ROUND_HALF_EVEN).scaleb(2))


def rate_book(rates: Callable[[str], Sequence[tuple[date, Decimal]]]) -> RateBook:
    """Every currency that can be valued; ``rates`` gives the stored days of one."""
    return RateBook({c: rates(c) for c in EXPONENTS if c != "EUR" and c not in NEVER_VALUED})
