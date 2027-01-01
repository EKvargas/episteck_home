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
        """A person's health at a glance: today's day, latest labs and notes, lab calls
        still open, next appointment, the doctor's limits and settings.
        ``missing_limits`` names what the doctor has not recorded: the limits of BP and
        POTASSIUM, and the amount of WATER. Nobody recorded whether that amount is the
        most or the least to drink, so never call the water a limit. Say what is missing,
        and never assume a value for it. Every figure you state must come from this result.

        ``may_write`` is for a DAY, LAB, APPOINTMENT, NOTE or QUESTION, and ``may_manage``
        is for a PLAN, TARGETS, SETTINGS, STORY or EMERGENCY. False means that whoever is
        asking cannot save one for this person: say so before you prepare it.

        The explanation (STORY), the questions for the doctor (QUESTION) and the emergency
        facts (EMERGENCY) are never in this result, even when there are some: read them with
        list_health_records.

        ``open_lab_calls`` are the lab results beyond a doctor's limit that no later
        compared result has settled, from every report, so one can be older than the
        latest labs. Always say each one aloud with its date, and to call the doctor. An
        empty list is never "all fine": a limit may be missing, or a value unverified.

        ``alerts`` compare with the limits recorded now. A lab result with ``checked``
        false could not be read, had nothing to be compared with, or could not be
        compared with the doctor's limit because of its unit; it may still have been
        compared with the printed range. Show it as "sin verificar". Always say aloud
        every alert and every lab result to show as "sin verificar", with one exception:
        a CALL_DOCTOR of a saved lab that is not in ``open_lab_calls`` was settled by a
        later result, so do not raise it again.

        In today's doses, ``stopped`` is a pill already marked that the current plan no
        longer has. Always say the stopped rows aloud with the rest, each with its moment.
        When the same medicine has a row at another moment, never say that the medicine
        left the list, only that this moment did. ``plan_changed`` means the plan was
        changed today, or the day was first saved under another plan. If the plan changed
        today, tell the person to ask the doctor what to take today, and never advise it
        yourself. A dose whose moment is ``NOT_DAILY`` is not taken
        every day: it is not pending when UNMARKED, so never say it is due or late, only
        when it was last taken (``last_taken_on``; null means no date is recorded). That
        date follows the medicine's name, so a changed dose keeps the date of the old one.

        ``profile`` is what this person is shown and asked, never what warns: alerts are
        the same in every profile. kind is STANDARD, PREGNANCY or CARE; ``label`` and
        ``doctor`` are the family's own words for a CARE condition and for whom to ask;
        ``weeks`` are completed weeks of pregnancy today, null without a usable
        ``due_date``; ``sections`` are the parts in use, so do not ask for the others.
        An empty ``missing_limits`` means either nobody follows limits here or everything
        it looks for is recorded; it is never "all fine". ``saved_by_name`` is what the
        family calls who saved a record; null means no name is recorded, so do not guess
        one."""
        return _call(service.get_summary, person_id)

    @mcp.tool
    def get_health_day(person_id: str, day: str | None = None) -> dict:
        """One day (YYYY-MM-DD, default today): pills, blood pressure, weight, water,
        urine, meals and symptoms. null means not recorded, never zero. ``weight_g`` is
        in grams: say it in kilograms. ``version`` is the base_version of a correction,
        and ``payload`` the record as saved: start a correction from it, so that nothing
        is lost. ``saved_by_name`` is who saved it, null when no name is recorded. Always
        say aloud every alert and every lab result to show as "sin verificar".

        A past day shows the plan of that day. A dose with ``stopped`` true was marked but
        is not in the plan shown: it comes from another plan of that day. Always say the
        stopped rows aloud with the rest, each with its moment: a new pill may look pending
        when the one it replaces was already taken. ``plan_changed`` true means the plan
        was changed on that date, or the day was first saved under another plan. If the
        plan changed today, tell the person to ask the doctor what to take today, and never
        advise it yourself.

        ``other_pills`` are unmarked pills of the other plans in force that day. They can
        still be marked if they were taken; they are not pending.

        ``in_current_plan``, in ``doses`` and in ``other_pills``, is whether the pill is in
        the person's list now. A ``stopped`` or other pill with it true came into the list
        after that day was last saved: never say that it was stopped or that it left the
        list. With it false the pill left the list. When the same medicine has a row at
        another moment, never say that the medicine left the list or came into it, only
        that this moment did. A dose whose moment is ``NOT_DAILY`` is not taken every day:
        it is not pending when UNMARKED, so never say it is due or late, only when it was
        last taken (``last_taken_on``, up to that day; null means no date is recorded).
        That date follows the medicine's name, so a changed dose keeps the date of the old
        one."""
        return _call(service.get_day, person_id, None if day == "today" else day)

    @mcp.tool
    def list_health_records(person_id: str, kind: str, start: str | None = None,
                            end: str | None = None) -> dict:
        """The latest version of each record of one kind: DAY, LAB, APPOINTMENT, NOTE,
        PLAN, TARGETS, SETTINGS, STORY, QUESTION or EMERGENCY. The first four can be
        limited to the days between two dates (YYYY-MM-DD). A record with ``withdrawn``
        true was cancelled, repeated or not this person's: never use its values.

        A LAB and a DAY carry ``alerts``, which compare with the limits recorded now. A
        lab result with ``checked`` false could not be read, had nothing to be compared
        with, or could not be compared with the doctor's limit because of its unit; it may
        still have been compared with the printed range. Show it as "sin verificar".
        Always say aloud every alert and every lab result to show as "sin verificar", with
        one exception: a CALL_DOCTOR of a saved lab that is not in ``open_lab_calls`` was
        settled by a later result, so do not raise it again. get_health_summary has that
        list.

        A STORY is the explanation of what happened, true up to its ``as_of``: when a report
        is newer, say that the explanation does not include it. A theory goes only in
        ``think``, never as a fact in any other field of the card: say it as a theory.

        A QUESTION is one the family has for the doctor. ``answer`` is what the doctor said,
        as somebody reports it, never your own; null means that nobody has reported one.
        ``asked_at`` is when it was first asked, and the questions come in that order, oldest
        first.

        In an EMERGENCY, null means that nobody wrote it down, and so does having no
        EMERGENCY record: say that it is unknown, never "none".

        ``saved_by_name`` is who saved the record, null when no name is recorded."""

        def records(delegation: str | None) -> dict:
            return {"records": service.list_records(delegation, person_id, kind, start, end)}

        return _call(records)

    @mcp.tool
    def propose_health_record(person_id: str, kind: str, base_version: int, payload: dict,
                              source: str, key: str | None = None) -> dict:
        """Prepare a record. Nothing is saved until confirm_health_record.

        kind is DAY, LAB, APPOINTMENT, NOTE, PLAN, TARGETS, SETTINGS, STORY, QUESTION or
        EMERGENCY. source is AGENT_PHOTO (read from a photo) or AGENT_CHAT (said in the
        chat). key is the date for a DAY. A new LAB, APPOINTMENT, NOTE or QUESTION has no
        key: omit it. base_version is the version you read, 0 for a new record. The
        payload replaces the whole record, so send everything that must stay.

        In a PLAN an item id stands for one name and dose for ever: a changed name or dose
        needs a new id. Keep the id of an unchanged pill; a new one is refused. A DAY takes
        a mark for any pill of a plan in force at some time that day, even if the plan
        changed later that day.

        A LAB, APPOINTMENT, NOTE or QUESTION takes ``withdrawn`` true: use it for a cancelled
        appointment, a duplicate or a report of another person. It leaves the summary and
        raises no alerts, but nothing is deleted. A LAB or NOTE cannot be dated after
        today, and neither can the ``as_of`` of a STORY, the ``set_on`` of an EMERGENCY or
        the ``answered_on`` of a QUESTION.

        DAY fields, each left out when nobody said it: ``doses``, ``bp``, ``water``,
        ``urine``, ``meals``, ``symptoms`` and ``weight_g``, the weight in whole grams
        (70,5 kg is 70500). A PLAN item of the moment NOT_DAILY is a medicine that is not
        taken every day; it is never overdue.

        SETTINGS fields: ``timezone``, ``water_bottle_ml``, ``urine_bottle_ml`` and, each
        only as the person says it, ``profile``, ``people`` and ``moment_times``.
        ``profile`` has a ``kind`` (none is STANDARD), ``doctor`` (whom to ask, as the
        family says it), ``label`` (CARE only, and required there: the condition in the
        family's words), ``due_date`` (PREGNANCY only) and ``sections`` (none in
        STANDARD). It changes what is shown and asked, never what warns. ``people`` is a
        list of ``person_id`` and ``name``, for who saved each record. ``moment_times``
        gives an HH:MM to any plan item moment except NOT_DAILY.

        TARGETS ``doctor_phone`` and ``emergency_phone`` take one number per field, as it is
        written: no second number, extension, hours or words. INVALID_PHONE means the text is
        not clearly one number.

        A STORY explains to the family what happened: you draft it, and it is saved only when
        the owner says yes. ``known`` items are facts from saved reports. ``think`` items are
        theories. ``ask`` items are what is still to be found out. A theory goes only in
        ``think``, never as a fact in any other field of the card. Every number in a card must
        be in a saved report. A card never says what to take, change or stop unless the doctor
        said it, and it never reassures. As ``tone``, GOOD marks good news that a saved report
        shows, never "all is well", URGENT marks what to call about, and PLAIN is the rest.

        STORY fields: ``as_of``, the day up to which it is true, and 1 to 6 ``cards``. A card
        has a ``picture``, ``title`` (80 characters), ``line`` (160) and ``tone``, and may
        have ``text`` (600), up to 6 ``items`` (each a ``picture``, a ``label`` (40) and
        ``text`` (200) or none), ``known``, ``think`` and ``ask`` (up to 4 texts each, of 200)
        and a ``chart``: 1 or 2 ``tests``, ``start``, ``end`` (null when it is still open) and
        up to 4 ``marks``, each with ``on`` and ``text`` (60).

        QUESTION fields: ``text`` (300), ``asks`` (40, the name of who will ask it),
        ``answer`` (1000) and ``answered_on``, which needs an answer. ``answer`` is what the
        doctor said, as somebody reports it, never your own: leave it out until then.

        EMERGENCY fields: ``set_by``, ``set_on`` and the facts. As the doctor, a paper or the
        family says them: ``allergies`` (300), ``conditions`` (up to 20 of 120 each),
        ``protected_arm`` (the arm to keep free of needles and pressure cuffs) and
        ``hospital`` (200). Medical instructions, only as the doctor or a paper says them,
        never the family: ``sick_day`` (600, what to do on a day of illness) and
        ``ask_before`` (up to 20 of 120 each, what not to give or do without asking the doctor
        first). Leave out what nobody said: it is saved as null, and so is an empty list. In
        ``allergies`` or in a list, write "ninguna conocida" only when somebody said so.

        Allowed codes. kind: DAY, LAB, APPOINTMENT, NOTE, PLAN, TARGETS, SETTINGS, STORY,
        QUESTION, EMERGENCY. PLAN item moment: BREAKFAST, MIDDAY, LUNCH, EVENING_18, DINNER,
        NIGHT, NOT_DAILY. DAY dose state: TAKEN, SKIPPED. DAY bp moment: MORNING, NIGHT. DAY
        urine void fill: QUARTER, HALF, THREE_QUARTERS, FULL. DAY meals: BREAKFAST, LUNCH,
        DINNER, OTHER. DAY symptom flag: SWELLING, DIZZINESS, BREATHLESSNESS, NAUSEA. LAB
        result test: POTASSIUM, CREATININE, PHOSPHORUS, UREA, HEMOGLOBIN, SODIUM, CALCIUM,
        OTHER. SETTINGS profile kind: STANDARD, PREGNANCY, CARE. SETTINGS profile sections:
        WATER, URINE, MEALS, LIMITS, EXPLANATION. STORY card tone: PLAIN, GOOD, URGENT. STORY
        chart test: POTASSIUM, CREATININE, PHOSPHORUS, UREA, HEMOGLOBIN, SODIUM, CALCIUM. STORY
        picture: KIDNEYS, GAUGE_HIGH, GAUGE_OK, SUN, PLATE, HEART, PILLS, DOSE_UP, LOW_WATER,
        BOTTLE, PRESSURE, FOOD, CHEST_PAIN, BREATH, FAINT, SCALE, ARM, ASK_FIRST, SICK_DAY,
        DOCTOR. EMERGENCY protected_arm: LEFT, RIGHT.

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
