"""Thin MCP adapter over HealthService. The agent and the app use the same functions.

No tool accepts an actor or a token. The delegated human session is read from the
transport by ``app.session``; Home resolves the actor.
"""
from __future__ import annotations

import logging
import os
from collections.abc import Callable
from typing import Any

from fastmcp import FastMCP
from fastmcp.exceptions import ValidationError
from fastmcp.server.middleware import Middleware
from fastmcp.tools import ToolResult

from ..service import HealthService, invalid, refusal
from ..session import current_delegation

logger = logging.getLogger("health.mcp")

AGENT_SOURCES = ("AGENT_PHOTO", "AGENT_CHAT")


def _refused(code: str, details: dict) -> dict:
    return {"ok": False, "error": code, **details}


class _ToolNameOnly(logging.Filter):
    """FastMCP logs rejected arguments with their values; keep the tool name only."""

    def filter(self, record: logging.LogRecord) -> bool:
        message = record.getMessage()
        if message.startswith("Invalid arguments for tool"):
            record.msg = message.split(":", 1)[0] + ": arguments rejected"
            record.args = None
            record.exc_info = None
        return True


def _quiet_invalid_arguments() -> None:
    log = logging.getLogger("fastmcp.server.server")
    if not any(isinstance(f, _ToolNameOnly) for f in log.filters):
        log.addFilter(_ToolNameOnly())


class _TypedArgumentErrors(Middleware):
    """FastMCP's own answer to a bad argument repeats its value; ours names the field."""

    async def on_call_tool(self, context, call_next):
        try:
            return await call_next(context)
        except ValidationError as error:
            errors = getattr(error.__cause__, "errors", None)
            loc = errors()[0]["loc"] if errors else ()
            field = ".".join(str(part) for part in loc) or "arguments"
            return ToolResult(
                structured_content=_refused("INVALID_FIELD", invalid(field, "INVALID"))
            )


def _call(method: Callable[..., Any], *args: Any) -> Any:
    """One service call with the caller's delegation; failures become typed results."""
    try:
        return method(current_delegation(), *args)
    except Exception as error:  # never str(error): it may hold what was typed
        _, code, details = refusal(error, logger)
        return _refused(code, details)


def create_mcp(service: HealthService) -> FastMCP:
    _quiet_invalid_arguments()
    mcp = FastMCP("episteck-health", middleware=[_TypedArgumentErrors()])

    @mcp.tool
    def get_health_summary(person_id: str) -> dict:
        """A person's health at a glance: today's day, latest labs and notes, next
        appointment, the doctor's limits and settings. ``missing_limits`` names limits the
        doctor has not recorded: say so, and never assume a value for them. Every figure
        you state must come from this result.

        ``alerts`` compare with the limits recorded now. A lab result with ``checked``
        false could not be read, had nothing to be compared with, or could not be
        compared with the doctor's limit because of its unit; it may still have been
        compared with the printed range. Show it as "sin verificar". Always say aloud
        every alert and every lab result to show as "sin verificar".

        In today's doses, ``stopped`` is a pill already marked that the current plan no
        longer has. Always say the stopped rows aloud with the rest. ``plan_changed`` means the plan was changed today, or
        the day was first saved under another plan. If the plan changed today, tell the
        person to ask the doctor what to take today, and never advise it yourself."""
        return _call(service.get_summary, person_id)

    @mcp.tool
    def get_health_day(person_id: str, day: str | None = None) -> dict:
        """One day (YYYY-MM-DD, default today): pills, blood pressure, water, urine, meals
        and symptoms. null means not recorded, never zero. ``version`` is the
        base_version of a correction. Always say aloud every alert and every lab result
        to show as "sin verificar".

        A past day shows the plan of that day. A dose with ``stopped`` true was marked but
        is not in the plan shown: it comes from another plan of that day. Always say the
        stopped rows aloud with the rest: a new pill may look pending when the one it
        replaces was already taken. ``plan_changed`` true means the plan was changed on
        that date, or the day was first saved under another plan. If the plan changed
        today, tell the person to ask the doctor what to take today, and never advise it
        yourself."""
        return _call(service.get_day, person_id, None if day == "today" else day)

    @mcp.tool
    def list_health_records(person_id: str, kind: str, start: str | None = None,
                            end: str | None = None) -> dict:
        """The latest version of each record of one kind: DAY, LAB, APPOINTMENT, NOTE,
        PLAN, TARGETS or SETTINGS, optionally between two dates (YYYY-MM-DD). A record
        with ``withdrawn`` true was cancelled, repeated or not this person's: never use
        its values.

        A LAB carries ``alerts``, which compare with the limits recorded now. A lab result
        with ``checked`` false could not be read, had nothing to be compared with, or
        could not be compared with the doctor's limit because of its unit; it may still
        have been compared with the printed range. Show it as "sin verificar". Always say
        aloud every alert and every lab result to show as "sin verificar"."""

        def records(delegation: str | None) -> dict:
            return {"records": service.list_records(delegation, person_id, kind, start, end)}

        return _call(records)

    @mcp.tool
    def propose_health_record(person_id: str, kind: str, base_version: int, payload: dict,
                              source: str, key: str | None = None) -> dict:
        """Prepare a record. Nothing is saved until confirm_health_record.

        kind is DAY, LAB, APPOINTMENT, NOTE, PLAN, TARGETS or SETTINGS. source is
        AGENT_PHOTO (read from a photo) or AGENT_CHAT (said in the chat). key: the date
        for a DAY; omit it for a new LAB, APPOINTMENT or NOTE. base_version is the version
        you read, 0 for a new record. The payload replaces the whole record, so send
        everything that must stay. In a PLAN an item id stands for one name and dose for
        ever: a changed name or dose needs a new id. Keep the id of an unchanged pill; a
        new one is refused. A DAY takes a mark for any pill of a plan in force at some
        time that day, even if the plan changed later that day.

        A LAB, APPOINTMENT or NOTE takes ``withdrawn`` true: use it for a cancelled
        appointment, a duplicate or a report of another person. It leaves the summary and
        raises no alerts, but nothing is deleted. A LAB or NOTE cannot be dated after
        today.

        Allowed codes. kind: DAY, LAB, APPOINTMENT, NOTE, PLAN, TARGETS, SETTINGS. PLAN
        item moment: BREAKFAST, MIDDAY, LUNCH, EVENING_18, DINNER, NIGHT. DAY dose state:
        TAKEN, SKIPPED. LAB result test: POTASSIUM, CREATININE, PHOSPHORUS, UREA,
        HEMOGLOBIN, SODIUM, CALCIUM, OTHER.

        If ``marked_today`` is not empty (PLAN only), first read those pills out and say
        they were already taken or marked today.

        Then name the person and the date, show the values read, list the doubtful fields
        one by one, and every change (before and after), alert and lab result with
        ``checked`` false (as "sin verificar"). For a DAY also say ``totals``, the water
        and urine it adds up to: a misread level shows there. Ask "¿Lo guardo?" and
        confirm only after a yes. Never advise taking a missed pill; quote the plan's
        missed_instruction only."""
        if source not in AGENT_SOURCES:
            return _refused("INVALID_FIELD", invalid("source", "INVALID_CHOICE"))
        return _call(
            lambda delegation: service.propose(
                delegation, person_id, kind, key, base_version, payload, source
            )
        )

    @mcp.tool
    def confirm_health_record(person_id: str, kind: str, draft_id: str) -> dict:
        """Save a proposed record, only after the person has said yes to what you showed."""
        return _call(service.confirm, person_id, kind, draft_id)

    return mcp


if __name__ == "__main__":  # pragma: no cover - container entrypoint
    from ..deps import build_service

    create_mcp(build_service()).run(
        transport="http", host="0.0.0.0", port=int(os.environ.get("MCP_PORT", "9939")))
