from __future__ import annotations

import gzip
import sqlite3
from datetime import date, timedelta
from decimal import Decimal

import httpx
import pytest

from app.connectors.base import ConnectorError, ErrorKind, get_capped
from app.connectors.ecb import (
    ECB_DAILY_URL, ECB_HISTORY_URL, EcbRates, backfill_rates, parse_daily_xml, parse_history_xml,
    refresh_rates,
)
from tests.support import make_repo

SAMPLE = b"""<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01"
                 xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
  <gesmes:subject>Reference rates</gesmes:subject>
  <Cube>
    <Cube time="2026-10-09">
      <Cube currency="USD" rate="1.0834"/>
      <Cube currency="CHF" rate="0.9512"/>
      <Cube currency="JPY" rate="162.31"/>
    </Cube>
  </Cube>
</gesmes:Envelope>"""


def _mutate(old: bytes, new: bytes) -> bytes:
    assert old in SAMPLE
    return SAMPLE.replace(old, new, 1)


def test_parses_the_daily_feed_into_exact_decimals():
    day, rates = parse_daily_xml(SAMPLE)
    assert day == date(2026, 10, 9)
    assert rates == {"USD": Decimal("1.0834"), "CHF": Decimal("0.9512"), "JPY": Decimal("162.31")}


@pytest.mark.parametrize("payload", [
    SAMPLE.replace(b"<gesmes:Envelope",                      # well-formed XML with an entity
                   b'<!DOCTYPE gesmes:Envelope [<!ENTITY a "aaaa">]>\n<gesmes:Envelope', 1),
    _mutate(b'time="2026-10-09"', b'time="soon"'),          # bad date
    _mutate(b'rate="1.0834"', b'rate="abc"'),               # not a number
    _mutate(b'rate="1.0834"', b'rate="-1"'),                # not positive
    _mutate(b'rate="0.9512"', b'rate="1.1"').replace(b'currency="CHF"', b'currency="USD"'),
    b"not xml at all",
    b"<a/>",
])
def test_anything_unexpected_is_malformed(payload):
    with pytest.raises(ConnectorError) as raised:
        parse_daily_xml(payload)
    assert raised.value.kind is ErrorKind.MALFORMED


def test_fetch_uses_the_documented_daily_feed():
    seen = {}

    def handler(request):
        seen["url"] = str(request.url)
        return httpx.Response(200, content=SAMPLE)

    day, rates = EcbRates(transport=httpx.MockTransport(handler)).fetch()
    assert seen["url"] == ECB_DAILY_URL
    assert ECB_DAILY_URL == "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
    assert day == date(2026, 10, 9) and "USD" in rates


def test_fetch_failures_are_typed():
    for response, kind in ((httpx.Response(503), ErrorKind.UNAVAILABLE),
                           (httpx.Response(200, content=b"junk"), ErrorKind.MALFORMED)):
        with pytest.raises(ConnectorError) as raised:
            EcbRates(transport=httpx.MockTransport(lambda r, resp=response: resp)).fetch()
        assert raised.value.kind is kind


def test_the_daily_feed_has_the_same_size_cap():
    fetcher = EcbRates(transport=httpx.MockTransport(
        lambda r: httpx.Response(200, content=SAMPLE + b" " * 6_000_000)))
    with pytest.raises(ConnectorError) as raised:
        fetcher.fetch()
    assert raised.value.kind is ErrorKind.MALFORMED


@pytest.mark.parametrize("headers,body", [
    ({}, b"abcd"),
    # the start of a gzip header: chunks that decode to nothing
    ({"content-encoding": "gzip"}, gzip.compress(b"x")[:4]),
])
def test_a_feed_slower_than_the_deadline_is_given_up(headers, body):
    now, sent = [0.0], []

    def trickle():
        for byte in body:
            now[0] += 15
            sent.append(byte)
            yield bytes([byte])

    client = httpx.Client(transport=httpx.MockTransport(
        lambda r: httpx.Response(200, headers=headers, content=trickle())))
    with pytest.raises(ConnectorError) as raised:
        get_capped(client, ECB_DAILY_URL, clock=lambda: now[0])
    assert raised.value.kind is ErrorKind.UNAVAILABLE
    assert len(sent) == 3  # 15 s and 30 s are in time, 45 s is not


def test_refresh_stores_rates_and_is_idempotent(tmp_path):
    repo = make_repo(tmp_path)
    fetcher = EcbRates(transport=httpx.MockTransport(lambda r: httpx.Response(200, content=SAMPLE)))
    assert refresh_rates(repo, fetcher) is True
    assert refresh_rates(repo, fetcher) is True
    assert repo.latest_fx_rates().per_eur["USD"] == Decimal("1.0834")


def test_a_failed_refresh_keeps_old_rates_and_never_raises(tmp_path):
    repo = make_repo(tmp_path)
    repo.store_fx_rates(date(2026, 10, 8), {"USD": Decimal("1.07")})
    broken = EcbRates(transport=httpx.MockTransport(lambda r: httpx.Response(500)))
    assert refresh_rates(repo, broken) is False
    assert repo.latest_fx_rates().per_eur["USD"] == Decimal("1.07")


def test_a_conflicting_rate_for_a_stored_day_is_rejected_without_raising(tmp_path):
    repo = make_repo(tmp_path)
    repo.store_fx_rates(date(2026, 10, 9), {"USD": Decimal("1.05")})
    fetcher = EcbRates(transport=httpx.MockTransport(lambda r: httpx.Response(200, content=SAMPLE)))
    assert refresh_rates(repo, fetcher) is False
    assert repo.latest_fx_rates().per_eur["USD"] == Decimal("1.05")


# --- the 90-day history -------------------------------------------------------------
TODAY = date(2026, 10, 10)


def _history(*days: tuple[str, str]) -> bytes:
    cubes = "".join(f'<Cube time="{d}"><Cube currency="USD" rate="{r}"/></Cube>' for d, r in days)
    return ('<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" '
            'xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">'
            f"<Cube>{cubes}</Cube></gesmes:Envelope>").encode()


OLD = (TODAY - timedelta(days=88)).isoformat()
HISTORY = _history(("2026-10-09", "1.10"), ("2026-10-08", "1.09"), (OLD, "1.02"))


def _history_fetcher(body=HISTORY, seen=None):
    def handler(request):
        if seen is not None:
            seen.append(str(request.url))
        return httpx.Response(200, content=body)
    return EcbRates(transport=httpx.MockTransport(handler))


def test_parses_the_history_oldest_first():
    assert parse_history_xml(HISTORY) == [
        (date.fromisoformat(OLD), {"USD": Decimal("1.02")}),
        (date(2026, 10, 8), {"USD": Decimal("1.09")}),
        (date(2026, 10, 9), {"USD": Decimal("1.10")}),
    ]


@pytest.mark.parametrize("payload", [
    b"not xml at all",
    b"<a/>",
    _history(),
    _history(("soon", "1.1")),
    _history(("2026-10-09", "NaN")),
    _history(("2026-10-09", "Infinity")),
    _history(("2026-10-09", "0")),
    _history(("2026-10-09", "1.1"), ("2026-10-09", "1.2")),                  # a day twice
    HISTORY.replace(b"<gesmes:Envelope",
                    b'<!DOCTYPE gesmes:Envelope [<!ENTITY a "a">]><gesmes:Envelope', 1),
    HISTORY.decode().encode("utf-16"),
    b'<?xml version="1.0" encoding="nope"?><a/>',
])
def test_a_bad_history_is_malformed(payload):
    with pytest.raises(ConnectorError) as raised:
        parse_history_xml(payload)
    assert raised.value.kind is ErrorKind.MALFORMED


def test_ecb_backfill_runs_once_and_keeps_existing_days(tmp_path):
    repo = make_repo(tmp_path)
    repo.store_fx_rates(date(2026, 10, 9), {"USD": Decimal("1.05")})
    assert repo.oldest_fx_date() == date(2026, 10, 9)
    seen = []
    fetcher = _history_fetcher(seen=seen)
    assert backfill_rates(repo, fetcher, TODAY) == 2
    assert seen == [ECB_HISTORY_URL]
    assert ECB_HISTORY_URL == "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml"
    assert repo.fx_rates("USD") == [(date.fromisoformat(OLD), Decimal("1.02")),
                                    (date(2026, 10, 8), Decimal("1.09")),
                                    (date(2026, 10, 9), Decimal("1.05"))]     # kept
    assert repo.oldest_fx_date() == date.fromisoformat(OLD)
    assert backfill_rates(repo, fetcher, TODAY) == 0
    assert len(seen) == 1                                                     # no request


def test_backfill_runs_on_an_empty_store_and_skips_days_after_today(tmp_path):
    repo = make_repo(tmp_path)
    assert repo.oldest_fx_date() is None
    body = _history(("2026-10-11", "1.5"), ("2026-10-09", "1.1"))
    assert backfill_rates(repo, _history_fetcher(body), TODAY) == 1
    assert repo.latest_fx_rates().date == date(2026, 10, 9)


def test_a_failed_backfill_stores_nothing_and_never_raises(tmp_path):
    repo = make_repo(tmp_path)
    for response in (httpx.Response(500), httpx.Response(200, content=b"junk"),
                     httpx.Response(200, content=b" " * 6_000_000)):
        fetcher = EcbRates(transport=httpx.MockTransport(lambda r, resp=response: resp))
        assert backfill_rates(repo, fetcher, TODAY) == 0
    assert repo.oldest_fx_date() is None


def test_a_backfill_that_stops_partway_is_completed_by_the_next_run(tmp_path, monkeypatch):
    repo = make_repo(tmp_path)
    original, calls = repo.store_fx_rates, []

    def locked_on_the_second_day(day, rates):
        calls.append(day)
        if len(calls) == 2:
            raise sqlite3.OperationalError("database is locked")
        original(day, rates)

    monkeypatch.setattr(repo, "store_fx_rates", locked_on_the_second_day)
    assert backfill_rates(repo, _history_fetcher(), TODAY) == 1
    monkeypatch.undo()
    assert backfill_rates(repo, _history_fetcher(), TODAY) == 2
    assert [day for day, _ in repo.fx_rates("USD")] == [
        date.fromisoformat(OLD), date(2026, 10, 8), date(2026, 10, 9)]
