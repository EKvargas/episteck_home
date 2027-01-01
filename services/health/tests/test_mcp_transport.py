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
from app.domain.day import BP_MOMENTS, DOSE_STATES, FILL_QUARTERS, MEALS, SYMPTOMS
from app.domain import story
from app.domain.records import (
    CALL_TESTS, CARE_SECTIONS, KINDS, LAB_TESTS, MANAGED_KINDS, PLAN_MOMENTS, PROFILE_KINDS,
)
from app.mcp.server import create_mcp
from tests.support import (
    DAY, DENY, EMERGENCY, OK, P, PLAN, QUESTION, SETTINGS, STORY, TARGETS, lab,
)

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
    ("get_health_day", ("stopped", "plan_changed", "ask the doctor", "never advise",
                        "``in_current_plan``", "never say that it was stopped")),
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
    ("LAB result test", LAB_TESTS), ("DAY bp moment", BP_MOMENTS),
    ("DAY urine void fill", FILL_QUARTERS), ("DAY meals", MEALS),
    ("DAY symptom flag", SYMPTOMS), ("SETTINGS profile kind", PROFILE_KINDS),
    ("SETTINGS profile sections", CARE_SECTIONS), ("STORY card tone", story.TONES),
    ("STORY chart test", CALL_TESTS), ("STORY picture", story.PICTURES),
    ("EMERGENCY protected_arm", story.ARMS),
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


@pytest.mark.parametrize("phrase", [
    "you draft it, and it is saved only when the owner says yes",
    "``think`` items are theories.",
    "``known`` items are facts from saved reports.",
    "Every number in a card must be in a saved report.",
])
def test_the_propose_tool_keeps_a_theory_apart_from_a_fact(mcp_tools, phrase):
    assert phrase in description(mcp_tools, "propose_health_record")


@pytest.mark.parametrize("name", ["list_health_records", "propose_health_record"])
def test_a_theory_has_one_place_in_a_card(mcp_tools, name):
    assert ("A theory goes only in ``think``, never as a fact in any other field of the card"
            in description(mcp_tools, name))


@pytest.mark.parametrize("phrase", [
    "A card never says what to take, change or stop unless the doctor said it",
    "and it never reassures",
    'GOOD marks good news that a saved report shows, never "all is well"',
    "URGENT marks what to call about",
])
def test_a_card_neither_advises_nor_reassures(mcp_tools, phrase):
    assert phrase in description(mcp_tools, "propose_health_record")


def test_an_answer_is_what_the_doctor_said(mcp_tools):
    said = "``answer`` is what the doctor said, as somebody reports it, never your own"
    for name in ("list_health_records", "propose_health_record"):
        assert said in description(mcp_tools, name)
    assert f"{said}: leave it out until then" in description(mcp_tools, "propose_health_record")


def test_the_list_tool_says_the_order_of_the_questions(mcp_tools):
    assert ("``asked_at`` is when it was first asked, and the questions come in that order, "
            "oldest first") in description(mcp_tools, "list_health_records")


def test_the_propose_tool_says_who_may_be_the_source_of_an_emergency_fact(mcp_tools):
    text = description(mcp_tools, "propose_health_record")
    family = text.index("As the doctor, a paper or the family says them:")
    medical = text.index(
        "Medical instructions, only as the doctor or a paper says them, never the family:")
    end = text.index("Allowed codes.")
    for field in ("allergies", "conditions", "protected_arm", "hospital"):
        assert f"``{field}`` (" in text[family:medical]
    for field in ("sick_day", "ask_before"):
        assert f"``{field}`` (" in text[medical:end]


def test_the_summary_tool_says_what_it_leaves_out(mcp_tools):
    assert ("The explanation (STORY), the questions for the doctor (QUESTION) and the emergency "
            "facts (EMERGENCY) are never in this result, even when there are some: read them "
            "with list_health_records.") in description(mcp_tools, "get_health_summary")


@pytest.mark.parametrize("phrase", [
    f"1 to {story.MAX_CARDS} ``cards``", f"``title`` ({story.MAX_TITLE} characters)",
    f"``line`` ({story.MAX_LINE})", f"``text`` ({story.MAX_CARD_TEXT})",
    f"up to {story.MAX_ITEMS} ``items``", f"``label`` ({story.MAX_ITEM_LABEL})",
    f"up to {story.MAX_CARD_LIST} texts each", f"up to {story.MAX_MARKS} ``marks``",
    f"``text`` ({story.MAX_QUESTION})", f"``asks`` ({story.MAX_ASKS}",
    f"``answer`` ({story.MAX_ANSWER})", f"``allergies`` ({story.MAX_ALLERGIES})",
    f"``sick_day`` ({story.MAX_SICK_DAY}", f"``hospital`` ({story.MAX_HOSPITAL})",
    f"``conditions`` (up to {story.MAX_FACTS} of {story.SHORT_TEXT}",
    f"``ask_before`` (up to {story.MAX_FACTS} of {story.SHORT_TEXT}",
    "A new LAB, APPOINTMENT, NOTE or QUESTION has no key",
    "A LAB, APPOINTMENT, NOTE or QUESTION takes ``withdrawn``",
])
def test_the_propose_tool_says_what_the_new_kinds_take(mcp_tools, phrase):
    assert phrase in description(mcp_tools, "propose_health_record")


def test_the_tools_never_turn_a_missing_fact_into_none(mcp_tools):
    assert ("In an EMERGENCY, null means that nobody wrote it down, and so does having no "
            'EMERGENCY record: say that it is unknown, never "none"') in description(
        mcp_tools, "list_health_records")
    text = description(mcp_tools, "propose_health_record")
    assert "Leave out what nobody said: it is saved as null, and so is an empty list" in text
    assert 'write "ninguna conocida" only when somebody said so' in text


@pytest.mark.parametrize("name", ["list_health_records", "propose_health_record"])
def test_the_tools_name_every_kind(mcp_tools, name):
    listed = f"{', '.join(KINDS[:-1])} or {KINDS[-1]}"
    assert listed in description(mcp_tools, name)


@pytest.mark.parametrize("name", ["get_health_summary", "list_health_records"])
def test_a_settled_call_is_not_raised_again(mcp_tools, name):
    text = description(mcp_tools, name)
    assert ("a CALL_DOCTOR of a saved lab that is not in ``open_lab_calls`` was settled by a "
            "later result, so do not raise it again") in text
    assert text.index("Always say aloud every alert") < text.index("was settled by a later result")


def test_the_summary_tool_says_what_this_person_may_do(mcp_tools):
    text = description(mcp_tools, "get_health_summary")
    managed = [kind for kind in KINDS if kind in MANAGED_KINDS]
    others = [kind for kind in KINDS if kind not in MANAGED_KINDS]
    for name, kinds in (("may_write", others), ("may_manage", managed)):
        assert f"``{name}`` is for a {', '.join(kinds[:-1])} or {kinds[-1]}" in text


def test_the_tools_say_to_name_pills_already_taken(mcp_tools):
    text = description(mcp_tools, "propose_health_record")
    for phrase in ("marked_today", "already taken or marked today"):
        assert phrase in text
    assert text.index("marked_today") < text.index("¿Lo guardo?")
    for name in ("get_health_summary", "get_health_day"):
        assert "Always say the stopped rows aloud with the rest" in description(mcp_tools, name)


def test_a_moment_that_left_the_list_is_never_told_as_the_medicine(mcp_tools):
    """A pill that went from two moments to one is still to be taken at the other."""
    for name, said in (
        ("get_health_summary", "never say that the medicine left the list, only that this moment did"),
        ("get_health_day", "never say that the medicine left the list or came into it, only that "
                           "this moment did"),
    ):
        text = description(mcp_tools, name)
        assert "Always say the stopped rows aloud with the rest, each with its moment" in text
        assert f"When the same medicine has a row at another moment, {said}." in text


@pytest.mark.parametrize("name, phrases", [
    ("get_health_summary", ("``profile``", "``sections``", "``weeks``", "``saved_by_name``",
                            "never what warns", "``NOT_DAILY``", "``last_taken_on``",
                            "``open_lab_calls``", "older than the latest labs")),
    ("get_health_day", ("``payload``", "``weight_g``", "``saved_by_name``", "``other_pills``",
                        "``NOT_DAILY``", "``last_taken_on``")),
    ("list_health_records", ("``saved_by_name``", "A LAB and a DAY carry ``alerts``")),
    ("propose_health_record", ("``weight_g``", "whole grams", "``profile``", "``people``",
                               "``moment_times``", "``due_date``", "``label``", "``doctor``")),
])
def test_the_tools_explain_the_fields_of_the_screens(mcp_tools, name, phrases):
    for phrase in phrases:
        assert phrase in description(mcp_tools, name)


@pytest.mark.parametrize("name", ["get_health_summary", "get_health_day"])
def test_a_pill_that_is_not_daily_is_never_pending(mcp_tools, name):
    text = description(mcp_tools, name)
    assert "is not pending when UNMARKED" in text and "never say it is due" in text
    assert "follows the medicine's name, so a changed dose keeps the date" in text


def test_the_summary_says_what_no_missing_limits_can_mean(mcp_tools):
    text = description(mcp_tools, "get_health_summary")
    assert "either nobody follows limits here or everything it looks for is recorded" in text


def test_the_summary_never_lets_the_amount_of_water_be_called_a_limit(mcp_tools):
    text = description(mcp_tools, "get_health_summary")
    assert "the limits of BP and POTASSIUM, and the amount of WATER" in text
    assert "never call the water a limit" in text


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


SAMPLES = {
    "DAY": DAY, "LAB": lab("5,9"), "APPOINTMENT": {"on": "2027-02-01"},
    "NOTE": {"on": "2027-01-01", "text": "Una nota de ejemplo."}, "PLAN": PLAN,
    "TARGETS": TARGETS, "SETTINGS": SETTINGS, "STORY": STORY, "QUESTION": QUESTION,
    "EMERGENCY": EMERGENCY,
}


def test_the_agent_can_save_every_kind(url, repo_spy):
    assert tuple(SAMPLES) == KINDS
    for kind, payload in SAMPLES.items():
        base = 1 if kind in ("PLAN", "SETTINGS") else 0  # the two that are seeded
        key = "2027-01-01" if kind == "DAY" else None
        proposed = call(url, "propose_health_record", day_args(
            kind=kind, key=key, base_version=base, payload=payload))
        done = call(url, "confirm_health_record",
                    {"person_id": P, "kind": kind, "draft_id": proposed["draft_id"]})
        assert done == {"key": proposed["key"], "version": base + 1}, kind
        assert repo_spy.latest(P, kind, done["key"])["source"] == "AGENT_CHAT"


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
