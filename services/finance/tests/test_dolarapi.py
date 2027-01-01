"""The parallel USD/VES feed. Third-party input; synthetic values only."""
from __future__ import annotations

import json
import logging
from datetime import date, timedelta
from decimal import Decimal

import httpx
import pytest

from app.connectors.base import ConnectorError, ErrorKind
from app.connectors.dolarapi import (
    DOLARAPI_URL, SOURCE, DolarApiRates, refresh_market_rates,
)
from tests.support import make_repo, raw_execute

ROWS = [
    {"fuente": "paralelo", "promedio": 101, "fecha": "2026-11-14"},
    {"fuente": "oficial", "promedio": 55.5, "fecha": "2026-11-14"},
    {"fuente": "paralelo", "promedio": 100.50, "fecha": "2026-11-13"},
]


TODAY = date(2026, 12, 1)


def _refresh(repo, api, today=TODAY):
    return refresh_market_rates(repo, api, today)


@pytest.fixture
def repo(tmp_path):
    return make_repo(tmp_path)


def _api_raw(body, status=200):
    return DolarApiRates(transport=httpx.MockTransport(
        lambda r: httpx.Response(status, content=body)))


def _api(rows):
    # written by hand so that 100.50 keeps its trailing zero on the wire
    body = json.dumps(rows).replace("100.5,", "100.50,").encode()
    return _api_raw(body)


def _row(day, value):
    return {"fuente": "paralelo", "promedio": value, "fecha": day}


def _stored(repo):
    return repo.market_rates("VES", SOURCE)


def test_fetch_reads_paralelo_rows_as_exact_decimals():
    got = _api(ROWS).fetch()
    assert got == [(date(2026, 11, 13), Decimal("100.50")), (date(2026, 11, 14), Decimal("101"))]
    assert [str(rate) for _, rate in got] == ["100.50", "101"]
    assert SOURCE == "dolarapi:paralelo"


def test_fetch_failures_are_typed():
    for api, kind in ((_api_raw(b"[]", 503), ErrorKind.UNAVAILABLE),
                      (_api_raw(b"<html>"), ErrorKind.MALFORMED),
                      (_api_raw(b" " * 6_000_000), ErrorKind.MALFORMED),     # oversized
                      (_api_raw(b"[" * 100_000), ErrorKind.MALFORMED)):      # too deep
        with pytest.raises(ConnectorError) as raised:
            api.fetch()
        assert raised.value.kind is kind


@pytest.mark.parametrize("body", [
    b"[]", b"<html>", b'{"a":1}', b'[{"fuente":"paralelo","fecha":"x","promedio":1}]',
    b'[1, null, "x"]',
    b'[{"fuente":"paralelo","fecha":"2026-11-13","promedio":NaN}]',
    b'[{"fuente":"paralelo","fecha":"2026-11-13","promedio":Infinity}]',
    b'[{"fuente":"paralelo","fecha":"2026-11-13","promedio":true}]',
    b'[{"fuente":"paralelo","fecha":"2026-11-13","promedio":"1"}]',
    b'[{"fuente":"paralelo","fecha":"2026-11-13","promedio":1e999999999}]',
    b'[{"fuente":"paralelo","fecha":"2026-11-13","promedio":1e-999999999}]',
    b'[{"fuente":"paralelo","fecha":20261113,"promedio":1}]',
    b'[{"fuente":"paralelo","fecha":"2026-11-13","promedio":' + b"9" * 5000 + b"}]",
])
def test_a_bad_body_stores_nothing_and_never_raises(repo, body):            # Review Focus 4
    assert _refresh(repo, _api_raw(body)) == 0
    assert _stored(repo) == []


@pytest.mark.parametrize("body", [
    b"[]",
    b'[{"source":"paralelo","fecha":"2026-11-13","promedio":100}]',
    b'[{"fuente":"Paralelo","fecha":"2026-11-13","promedio":100}]',
    b'[{"fuente":"paralelo","fecha":"2026-11-13","promedio":"100"}]',
])
def test_a_feed_with_no_usable_row_is_one_warning_without_values(repo, caplog, body):
    with caplog.at_level(logging.WARNING, logger="finance.dolarapi"):
        assert _refresh(repo, _api_raw(body)) == 0
    [record] = caplog.records
    assert record.getMessage().startswith("dolarapi: no usable paralelo row")
    assert "100" not in caplog.text and "2026" not in caplog.text


def test_a_value_ten_times_too_large_is_not_stored(repo):                   # Review Focus 4
    _refresh(repo, _api([_row("2026-11-01", 100)]))
    assert _refresh(repo, _api([_row("2026-11-02", 1000)])) == 0
    assert _stored(repo) == [(date(2026, 11, 1), Decimal("100"))]


def test_one_unusable_row_does_not_block_the_rest(repo):
    rows = [_row("2026-11-01", None), _row("2026-11-02", 100)]
    assert _refresh(repo, _api(rows)) == 1
    assert _stored(repo) == [(date(2026, 11, 2), Decimal("100"))]


def test_jumps_over_30_percent_and_non_positive_are_refused(repo):
    rows = [_row("2026-11-01", 100), _row("2026-11-02", 131), _row("2026-11-03", 0),
            _row("2026-11-04", 129), _row("2026-11-05", -129)]
    assert _refresh(repo, _api(rows)) == 2
    assert _stored(repo) == [(date(2026, 11, 1), Decimal("100")),
                             (date(2026, 11, 4), Decimal("129"))]


def test_a_jump_down_is_refused_and_exactly_30_percent_is_accepted(repo):
    rows = [_row("2026-11-01", 100), _row("2026-11-02", 69), _row("2026-11-03", 130)]
    assert _refresh(repo, _api(rows)) == 2
    assert [d.day for d, _ in _stored(repo)] == [1, 3]


def test_a_jump_after_a_gap_of_more_than_7_days_is_accepted(repo):
    _refresh(repo, _api([_row("2026-11-01", 100)]))
    assert _refresh(repo, _api([_row("2026-11-08", 200)])) == 0   # 7 days
    assert _refresh(repo, _api([_row("2026-11-09", 200)])) == 1   # 8 days
    assert _stored(repo)[-1] == (date(2026, 11, 9), Decimal("200"))


@pytest.mark.parametrize("ahead", [0, 1])
def test_today_and_later_are_not_stored(repo, ahead):
    day = TODAY + timedelta(days=ahead)
    assert _refresh(repo, _api([_row(day.isoformat(), 100)])) == 0
    assert _stored(repo) == []


def test_a_quote_is_stored_once_its_day_is_over_with_the_value_it_has_then(repo):
    day = TODAY.isoformat()
    assert _refresh(repo, _api([_row(day, 100)])) == 0                     # early figure
    assert _refresh(repo, _api([_row(day, 104)]), TODAY + timedelta(days=1)) == 1
    assert _stored(repo) == [(TODAY, Decimal("104"))]


def test_a_stored_day_never_changes(repo):
    assert _refresh(repo, _api([_row("2026-11-01", 100)])) == 1
    rows = [_row("2026-11-01", 110), _row("2026-11-02", 111), _row("2026-11-02", 112)]
    assert _refresh(repo, _api(rows)) == 1
    assert _stored(repo) == [(date(2026, 11, 1), Decimal("100")),
                             (date(2026, 11, 2), Decimal("111"))]
    assert repo.store_market_rates("VES", SOURCE, [(date(2026, 11, 1), Decimal("5"))]) == 0
    assert _stored(repo)[0][1] == Decimal("100")


def test_a_database_error_never_raises(repo, caplog):
    raw_execute(repo, "DROP TABLE market_rate")
    assert _refresh(repo, _api(ROWS)) == 0
    assert "100" not in caplog.text


def test_the_request_carries_nothing_about_the_owner():
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, content=b"[]")

    DolarApiRates(transport=httpx.MockTransport(handler)).fetch()
    (request,) = seen
    assert DOLARAPI_URL == "https://ve.dolarapi.com/v1/historicos/dolares/paralelo"
    assert str(request.url) == DOLARAPI_URL and request.url.query == b""
    assert request.method == "GET" and request.content == b""
    assert "cookie" not in request.headers and "authorization" not in request.headers
    assert set(request.headers) == {"host", "accept", "accept-encoding", "connection", "user-agent"}
