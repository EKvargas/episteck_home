"""Parallel USD/VES rate history from DolarApi (public, no key).

A reference only: it is compared with the owner's own exchanges and never used to value
money. The whole feed is third-party input, and the request carries nothing about the owner.
"""
from __future__ import annotations

import json
import logging
from collections.abc import Iterable
from datetime import date, datetime, timezone
from decimal import Decimal

import httpx

from ..store.repo import FinanceRepository
from .base import ConnectorError, ErrorKind, get_capped

logger = logging.getLogger("finance.dolarapi")

DOLARAPI_URL = "https://ve.dolarapi.com/v1/historicos/dolares/paralelo"
SOURCE = "dolarapi:paralelo"
CURRENCY = "VES"
_MAX_JUMP = Decimal("0.30")
_GAP_DAYS = 7
# Outside these a number is noise, and would overflow the comparison or bloat the store.
_MIN_RATE, _MAX_RATE, _MAX_DIGITS = Decimal("0.000001"), Decimal("1000000000000"), 20


class DolarApiRates:
    def __init__(self, *, transport: httpx.BaseTransport | None = None) -> None:
        self._client = httpx.Client(transport=transport, timeout=20.0)

    def fetch(self) -> list[tuple[date, Decimal]]:
        """The ``paralelo`` rows, oldest first. An unreadable row is dropped, not the feed."""
        body = get_capped(self._client, DOLARAPI_URL)
        try:
            data = json.loads(body, parse_float=Decimal)
        except (ValueError, RecursionError):
            raise ConnectorError(ErrorKind.MALFORMED) from None
        if not isinstance(data, list):
            raise ConnectorError(ErrorKind.MALFORMED)
        rows: list[tuple[date, Decimal]] = []
        unreadable = 0
        for item in data:
            if isinstance(item, dict) and item.get("fuente") != "paralelo":
                continue
            row = _row(item)
            if row is None:
                unreadable += 1
            else:
                rows.append(row)
        if not rows:  # a changed feed would otherwise store nothing without a word
            logger.warning("dolarapi: no usable paralelo row in %d items", len(data))
        elif unreadable:
            logger.warning("dolarapi: %d unreadable rows", unreadable)
        return sorted(rows, key=lambda r: r[0])  # stable: a day's rows keep the feed order


def _row(item: object) -> tuple[date, Decimal] | None:
    if not isinstance(item, dict):
        return None
    day, rate = item.get("fecha"), item.get("promedio")
    # type(), not isinstance(): a bool is an int, and NaN/Infinity arrive as floats.
    if not isinstance(day, str) or type(rate) not in (int, Decimal):
        return None
    try:
        return date.fromisoformat(day), Decimal(rate)
    except ValueError:
        return None


def _accepted(rows: Iterable[tuple[date, Decimal]], stored: dict[date, Decimal],
              today: date) -> list[tuple[date, Decimal]]:
    """The new days worth keeping, each compared with the accepted day before it.
    Today is left for a later run: a stored day never changes, and its figure is not final."""
    known = dict(stored)
    new: list[tuple[date, Decimal]] = []
    previous: tuple[date, Decimal] | None = None
    refused = 0
    # A stored day sorts before the feed's rows for it, and then those are ignored.
    merged = sorted([*((d, r, True) for d, r in stored.items()),
                     *((d, r, False) for d, r in rows)], key=lambda x: (x[0], not x[2]))
    for day, rate, is_stored in merged:
        if not is_stored:
            if day in known or day == today:
                continue
            if (day > today or not _MIN_RATE <= rate <= _MAX_RATE
                    or len(rate.as_tuple().digits) > _MAX_DIGITS
                    or (previous is not None and (day - previous[0]).days <= _GAP_DAYS
                        and abs(rate - previous[1]) > previous[1] * _MAX_JUMP)):
                refused += 1
                continue
            known[day] = rate
            new.append((day, rate))
        previous = (day, rate)
    if refused:
        logger.warning("dolarapi: %d rows refused", refused)
    return new


def refresh_market_rates(repo: FinanceRepository, fetcher: DolarApiRates,
                         today: date | None = None) -> int:
    """Store the new days before ``today`` (UTC date by default); how many were added.
    Never raises into the sync."""
    try:
        rows = fetcher.fetch()
        stored = dict(repo.market_rates(CURRENCY, SOURCE))
        today = today or datetime.now(timezone.utc).date()
        return repo.store_market_rates(CURRENCY, SOURCE, _accepted(rows, stored, today))
    except ConnectorError as error:
        logger.warning("dolarapi refresh failed: %s", error.kind.value)
    except Exception as error:
        logger.warning("dolarapi refresh failed: %s", type(error).__name__)
    return 0
