"""The MCP adapter over a real FastMCP HTTP server, as in the Finance suite."""
from __future__ import annotations

import asyncio
import logging
import socket
import threading
import time

import pytest
from fastapi.testclient import TestClient
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

from app.api import create_app
from app.domain.day import DOSE_STATES
from app.domain.records import KINDS, LAB_TESTS, PLAN_MOMENTS
from app.mcp.server import create_mcp
from tests.support import DAY, DENY, OK, P, PLAN

HEADER = "X-Episteck-Delegation"
NAMES = {
    "get_health_summary", "get_health_day", "list_health_records",
    "propose_health_record", "confirm_health_record",
}


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _serve(service):
    mcp = create_mcp(service)
    port = _free_port()
    threading.Thread(
        target=lambda: mcp.run(transport="http", host="127.0.0.1", port=port), daemon=True
    ).start()
    for _ in range(80):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                break
        except OSError:
            time.sleep(0.1)
    else:  # pragma: no cover
        pytest.fail("FastMCP server did not start")
    return f"http://127.0.0.1:{port}/mcp"


@pytest.fixture
def url(service):
    return _serve(service)


@pytest.fixture
def mcp_tools(service):
    return asyncio.run(create_mcp(service).list_tools())


def call(url, tool, args, token=OK):
    headers = {"Authorization": "Bearer machine", "Cookie": "s=1"}
    if token:
        headers[HEADER] = token

    async def run():
        async with Client(StreamableHttpTransport(url, headers=headers)) as client:
            result = await client.call_tool(tool, args, raise_on_error=False)
            return result.structured_content

    return asyncio.run(run())


def day_args(**over):
    return {"person_id": P, "kind": "DAY", "key": "2027-01-01", "base_version": 0,
            "payload": DAY, "source": "AGENT_CHAT", **over}


def test_the_five_tools(mcp_tools):
    assert {tool.name for tool in mcp_tools} == NAMES


def test_no_tool_accepts_an_actor_or_token(mcp_tools):
    for tool in mcp_tools:
        assert not {"actor", "actor_person_id", "delegation", "token"} & set(tool.parameters["properties"])


def test_the_propose_tool_tells_the_agent_how_to_ask(mcp_tools):
    (tool,) = [t for t in mcp_tools if t.name == "propose_health_record"]
    for phrase in ("¿Lo guardo?", "only after a yes", "missed_instruction", "one by one"):
        assert phrase in tool.description


@pytest.mark.parametrize("name, phrases", [
    ("get_health_summary", ("sin verificar", "printed range", "stopped", "plan_changed",
                            "ask the doctor", "never advise")),
    ("get_health_day", ("stopped", "plan_changed", "ask the doctor", "never advise")),
    ("list_health_records", ("sin verificar", "unit", "printed range")),
    ("propose_health_record", ("sin verificar", "new id")),
])
def test_the_tools_explain_the_new_flags(mcp_tools, name, phrases):
    (tool,) = [t for t in mcp_tools if t.name == name]
    text = " ".join(tool.description.split())
    for phrase in phrases:
        assert phrase in text


def description(mcp_tools, name):
    (tool,) = [t for t in mcp_tools if t.name == name]
    return " ".join(tool.description.split())


@pytest.mark.parametrize("name, codes", [
    ("kind", KINDS), ("PLAN item moment", PLAN_MOMENTS), ("DAY dose state", DOSE_STATES),
    ("LAB result test", LAB_TESTS),
])
def test_the_propose_tool_lists_exactly_the_allowed_codes(mcp_tools, name, codes):
    """The name and the full stop catch a code missing at either end, on either side."""
    assert f" {name}: {', '.join(codes)}." in description(mcp_tools, "propose_health_record")


@pytest.mark.parametrize("name", [
    "get_health_summary", "get_health_day", "list_health_records"])
def test_the_read_tools_say_every_warning_aloud(mcp_tools, name):
    assert ('Always say aloud every alert and every lab result to show as "sin verificar"'
            in description(mcp_tools, name))


@pytest.mark.parametrize("name", ["get_health_summary", "list_health_records"])
def test_the_read_tools_say_when_a_result_was_compared_with_nothing(mcp_tools, name):
    text = description(mcp_tools, name)
    assert "had nothing to be compared with" in text and "``alerts``" in text


def test_the_propose_tool_explains_totals_withdrawal_and_pill_ids(mcp_tools):
    text = description(mcp_tools, "propose_health_record")
    for phrase in ("``totals``", "``withdrawn``", "cancelled appointment", "duplicate",
                   "another person", "Keep the id of an unchanged pill"):
        assert phrase in text


def test_the_tools_say_to_name_pills_already_taken(mcp_tools):
    text = description(mcp_tools, "propose_health_record")
    for phrase in ("marked_today", "already taken or marked today"):
        assert phrase in text
    assert text.index("marked_today") < text.index("¿Lo guardo?")
    for name in ("get_health_summary", "get_health_day"):
        assert "Always say the stopped rows aloud with the rest" in description(mcp_tools, name)


@pytest.mark.parametrize("source", ["AGENT_PHOTO", "AGENT_CHAT"])
def test_propose_and_confirm_with_the_header_delegation(url, authorizer, repo_spy, source):
    proposed = call(url, "propose_health_record", day_args(source=source))
    assert authorizer.calls[-1][0] == OK
    done = call(url, "confirm_health_record",
                {"person_id": P, "kind": "DAY", "draft_id": proposed["draft_id"]})
    assert done == {"key": "2027-01-01", "version": 1}
    assert repo_spy.latest(P, "DAY", "2027-01-01")["source"] == source
    records = call(url, "list_health_records", {"person_id": P, "kind": "DAY"})
    assert [r["key"] for r in records["records"]] == ["2027-01-01"]
    assert call(url, "get_health_summary", {"person_id": P})["today"]["date"] == "2027-01-15"


@pytest.mark.parametrize("source", ["APP_FORM", "SECRET"])
def test_the_agent_cannot_claim_another_source(url, repo_spy, source):
    data = call(url, "propose_health_record", day_args(source=source))
    assert data == {"ok": False, "error": "INVALID_FIELD", "field": "source",
                    "reason": "INVALID_CHOICE"}
    assert repo_spy.calls == []


@pytest.mark.parametrize("day", ["2027-01-01", "today", None])
def test_rest_and_mcp_return_the_same_day_view(url, service, day):
    proposed = call(url, "propose_health_record", day_args())
    call(url, "confirm_health_record",
         {"person_id": P, "kind": "DAY", "draft_id": proposed["draft_id"]})
    rest = TestClient(create_app(service)).get(
        f"/people/{P}/days/{day or 'today'}", headers={HEADER: OK}).json()
    assert call(url, "get_health_day", {"person_id": P, "day": day}) == rest


@pytest.mark.parametrize("token, tool, args, code", [
    (None, "get_health_summary", {"person_id": P}, "SESSION_INVALID"),
    (DENY, "get_health_summary", {"person_id": P}, "ACCESS_DENIED"),
    ("token-sibling", "propose_health_record",
     day_args(kind="PLAN", key=None, payload=PLAN), "ACCESS_DENIED"),
    (OK, "confirm_health_record",
     {"person_id": P, "kind": "DAY", "draft_id": "missing"}, "NOT_FOUND"),
    (OK, "propose_health_record", day_args(base_version=4), "VERSION_CONFLICT"),
])
def test_refusals_are_typed(url, token, tool, args, code):
    assert call(url, tool, args, token) == {"ok": False, "error": code}


def test_an_unexpected_error_is_unavailable_and_logs_no_payload(url, repo_spy, caplog):
    def explode(*args):
        raise RuntimeError("SECRET value")

    repo_spy.save_draft = explode
    data = call(url, "propose_health_record", day_args(payload={"meals": {"LUNCH": "SECRET"}}))
    assert data == {"ok": False, "error": "SERVICE_UNAVAILABLE"}
    assert "SECRET" not in caplog.text and P not in caplog.text


@pytest.mark.parametrize("args, field", [
    (day_args(actor="SECRET"), "actor"),
    (day_args(base_version="SECRET"), "base_version"),
    (day_args(payload="SECRET"), "payload"),
])
def test_rejected_arguments_are_neither_echoed_nor_logged(url, repo_spy, args, field):
    # FastMCP's logger does not propagate, so caplog cannot see it: listen to it directly.
    lines: list[str] = []

    class Keep(logging.Handler):
        def emit(self, record):
            lines.append(record.getMessage())

    handler = Keep(logging.DEBUG)
    loggers = [logging.getLogger("fastmcp"), logging.getLogger()]
    for logger in loggers:
        logger.addHandler(handler)
    try:
        data = call(url, "propose_health_record", args)
    finally:
        for logger in loggers:
            logger.removeHandler(handler)
    assert data == {"ok": False, "error": "INVALID_FIELD", "field": field, "reason": "INVALID"}
    assert any("arguments rejected" in line for line in lines)
    assert not [line for line in lines if "SECRET" in line or P in line]
    assert repo_spy.calls == []
