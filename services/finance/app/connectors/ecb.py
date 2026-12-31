"""ECB euro foreign exchange reference rates (daily XML feed).

Published around 16:00 CET on working days. The ECB states the rates are for information
only and discourages transaction use, which is why Finance only uses them for an explicit,
dated valuation line. (The SDMX data-api route was not reachable when this was written, so
the documented XML feed is used.)
"""
from __future__ import annotations

import logging
import xml.etree.ElementTree as ET
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation

import httpx

from ..store.repo import FinanceRepository
from .base import ConnectorError, ErrorKind, get_capped

logger = logging.getLogger("finance.ecb")

ECB_DAILY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
ECB_HISTORY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml"
_BACKFILL_DAYS = 85
_NS = "{http://www.ecb.int/vocabulary/2002-08-01/eurofxref}"


def _day_cubes(data: bytes) -> list[tuple[date, dict[str, Decimal]]]:
    """Every dated cube of an ECB feed, in the feed's order."""
    # ElementTree expands entities; the feed never needs a DTD, so any is refused. A NUL
    # means UTF-16/32, where that byte check would not see one.
    upper = data.upper()
    if b"<!DOCTYPE" in upper or b"<!ENTITY" in upper or b"\0" in data:
        raise ConnectorError(ErrorKind.MALFORMED)
    days: list[tuple[date, dict[str, Decimal]]] = []
    try:
        root = ET.fromstring(data)
        for day_cube in (c for c in root.iter(f"{_NS}Cube") if "time" in c.attrib):
            rates: dict[str, Decimal] = {}
            for cube in day_cube.findall(f"{_NS}Cube"):
                currency, rate = cube.attrib["currency"], Decimal(cube.attrib["rate"])
                if currency in rates or rate <= 0 or not rate.is_finite():
                    raise ConnectorError(ErrorKind.MALFORMED)
                rates[currency] = rate
            if not rates:
                raise ConnectorError(ErrorKind.MALFORMED)
            days.append((date.fromisoformat(day_cube.attrib["time"]), rates))
    except (ET.ParseError, ValueError, LookupError, InvalidOperation):
        raise ConnectorError(ErrorKind.MALFORMED) from None
    if not days:
        raise ConnectorError(ErrorKind.MALFORMED)
    return days


def parse_daily_xml(data: bytes) -> tuple[date, dict[str, Decimal]]:
    return _day_cubes(data)[0]


def parse_history_xml(data: bytes) -> list[tuple[date, dict[str, Decimal]]]:
    """The 90-day feed, oldest day first."""
    days = _day_cubes(data)
    if len({day for day, _ in days}) != len(days):
        raise ConnectorError(ErrorKind.MALFORMED)
    return sorted(days, key=lambda d: d[0])


class EcbRates:
    def __init__(self, *, transport: httpx.BaseTransport | None = None) -> None:
        self._client = httpx.Client(transport=transport, timeout=20.0)

    def fetch(self) -> tuple[date, dict[str, Decimal]]:
        try:
            response = self._client.get(ECB_DAILY_URL)
        except httpx.HTTPError:
            raise ConnectorError(ErrorKind.UNAVAILABLE) from None
        if response.status_code != 200:
            raise ConnectorError(ErrorKind.UNAVAILABLE)
        return parse_daily_xml(response.content)

    def fetch_history(self) -> list[tuple[date, dict[str, Decimal]]]:
        return parse_history_xml(get_capped(self._client, ECB_HISTORY_URL))


def refresh_rates(repo: FinanceRepository, fetcher: EcbRates) -> bool:
    """Store today's rates. Never raises into the sync: old rates simply stay."""
    try:
        day, rates = fetcher.fetch()
        repo.store_fx_rates(day, rates)
    except ConnectorError as error:
        logger.warning("ecb refresh failed: %s", error.kind.value)
        return False
    except ValueError:
        logger.warning("ecb refresh rejected: conflicting rate for a stored day")
        return False
    return True


def backfill_rates(repo: FinanceRepository, fetcher: EcbRates, today: date) -> int:
    """Fill in past days while the store does not reach back far enough; how many were added.
    Stored days are left alone. Never raises into the sync."""
    added = 0
    try:
        oldest = repo.oldest_fx_date()
        if oldest is not None and oldest <= today - timedelta(days=_BACKFILL_DAYS):
            return 0
        stored = repo.fx_days()
        # Newest first: the oldest day, which stops later runs, is stored last, so a run that
        # breaks off is completed by the next one.
        for day, rates in reversed(fetcher.fetch_history()):
            if day not in stored and day <= today:
                repo.store_fx_rates(day, rates)
                added += 1
    except ConnectorError as error:
        logger.warning("ecb backfill failed: %s", error.kind.value)
    except Exception as error:
        logger.warning("ecb backfill failed: %s", type(error).__name__)
    return added
