"""What each kind of record accepts, and the shape it is kept in.

Pure code. A normalized record is JSON-safe and holds only what was submitted: a value
nobody recorded is None, never 0 and never a default.
"""
from __future__ import annotations

import re
from decimal import Decimal

from app.domain.day import (
    DIASTOLIC,
    MAX_DOSE_ID,
    MAX_DOSES,
    SYSTOLIC,
    VOLUME_ML,
    parse_day,
)
from app.domain.lab_tests import CALL_TESTS, LAB_TESTS
from app.domain.story import parse_emergency, parse_question, parse_story
from app.domain.validate import (
    EMERGENCY_PHONE,
    FULL_PHONE,
    SHORT_TEXT,
    HealthInvalid,
    array,
    choice,
    choices,
    clock_time,
    flag,
    integer,
    iso_date,
    obj,
    optional_text as _optional,
    phone,
    required_text as _required,
    zone_info,
)

KINDS = (
    "DAY", "LAB", "APPOINTMENT", "NOTE", "PLAN", "TARGETS", "SETTINGS", "STORY", "QUESTION",
    "EMERGENCY",
)
MANAGED_KINDS = frozenset({"PLAN", "TARGETS", "SETTINGS", "STORY", "EMERGENCY"})

DAILY_MOMENTS = ("BREAKFAST", "MIDDAY", "LUNCH", "EVENING_18", "DINNER", "NIGHT")
NOT_DAILY = "NOT_DAILY"  # a medicine not taken every day, so a day without it is no gap
PLAN_MOMENTS = (*DAILY_MOMENTS, NOT_DAILY)
FOOD_LISTS = ("allowed", "limited", "avoid")

# A profile says what is shown and asked. It never changes what warns.
STANDARD = "STANDARD"  # where everyone starts
PREGNANCY = "PREGNANCY"
CARE = "CARE"
PROFILE_KINDS = (STANDARD, PREGNANCY, CARE)
CARE_SECTIONS = ("WATER", "URINE", "MEALS", "LIMITS", "EXPLANATION")
# The kinds that take each of these fields; the others refuse it.
_PROFILE_FIELD_KINDS = {
    "label": (CARE,), "due_date": (PREGNANCY,), "sections": (PREGNANCY, CARE),
}

BOTTLE_ML = (1, VOLUME_ML[1])
LONG_TEXT = 4000
# A plan never has more items than one day can mark.
MAX_PLAN_ITEMS = MAX_DOSES
MAX_RESULTS = 60
MAX_FOODS = 100
MAX_VALUE_TEXT = 64
MAX_LABEL = 60
MAX_DOCTOR = 40
MAX_PEOPLE = 10
MAX_PERSON_NAME = 40

_NUMBER = re.compile(r"[+-]?[0-9]+(?:[.,][0-9]+)?")
# "1,234" is one thousand and more, or one and a bit. A lone 0 in front settles it.
_AMBIGUOUS = re.compile(r"[+-]?(?!0[.,])[0-9]{1,3}[.,][0-9]{3}")


def parse_lab_value(text: str) -> Decimal | None:
    """The number in a printed lab value, or None when it has no single reading."""
    printed = text.strip()
    if not _NUMBER.fullmatch(printed) or _AMBIGUOUS.fullmatch(printed):
        return None
    return Decimal(printed.replace(",", "."))


def _number(value: object, field: str) -> str | None:
    """A lab number as a plain decimal string. A float has already lost its digits."""
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise HealthInvalid(field, "INVALID_TYPE")
    number = Decimal(value) if isinstance(value, int) else parse_lab_value(value)
    if number is None:
        raise HealthInvalid(field, "INVALID_NUMBER")
    plain = format(number, "f")
    if len(plain) > MAX_VALUE_TEXT:
        raise HealthInvalid(field, "TOO_LONG")
    return plain


def _not_above(low: str | None, high: str | None, field: str, reason: str) -> None:
    """Refuse a lower bound that is over its upper one; a missing side bounds nothing."""
    if low is not None and high is not None and Decimal(low) > Decimal(high):
        raise HealthInvalid(field, reason)


def _plan(raw: object) -> dict:
    plan = obj(raw, "plan", ("items",), root=True)
    # An empty plan has to be said: a payload that lost its items must not clear it.
    if plan.get("items") is None:
        raise HealthInvalid("items", "REQUIRED")
    items: list[dict] = []
    for index, value in enumerate(array(plan["items"], "items", MAX_PLAN_ITEMS)):
        field = f"items.{index}"
        item = obj(value, field, ("id", "name", "dose", "moment", "missed_instruction"))
        item_id = _required(item.get("id"), f"{field}.id", MAX_DOSE_ID)
        if any(item_id == earlier["id"] for earlier in items):
            raise HealthInvalid(f"{field}.id", "DUPLICATE")
        items.append({
            "id": item_id,
            "name": _required(item.get("name"), f"{field}.name"),
            "dose": _required(item.get("dose"), f"{field}.dose"),
            "moment": choice(item.get("moment"), f"{field}.moment", PLAN_MOMENTS),
            "missed_instruction": _optional(
                item.get("missed_instruction"), f"{field}.missed_instruction", LONG_TEXT
            ),
        })
    return {"items": items}


def _pressure(raw: object, field: str) -> dict | None:
    """A pressure limit: both numbers, or no limit at all."""
    if raw is None:
        return None
    limit = obj(raw, field, ("systolic", "diastolic"))
    result = {}
    for name, bounds in (("systolic", SYSTOLIC), ("diastolic", DIASTOLIC)):
        result[name] = integer(limit.get(name), f"{field}.{name}", bounds)
        if result[name] is None:
            raise HealthInvalid(f"{field}.{name}", "REQUIRED")
    return result


def _lab_calls(raw: object) -> list[dict]:
    calls = []
    for index, value in enumerate(array(raw, "lab_call", MAX_RESULTS)):
        field = f"lab_call.{index}"
        call = obj(value, field, ("test", "unit", "above", "below"))
        result = {
            "test": choice(call.get("test"), f"{field}.test", CALL_TESTS),
            "unit": _required(call.get("unit"), f"{field}.unit"),
            "above": _number(call.get("above"), f"{field}.above"),
            "below": _number(call.get("below"), f"{field}.below"),
        }
        if result["above"] is None and result["below"] is None:
            raise HealthInvalid(field, "REQUIRED")
        _not_above(
            result["below"], result["above"], f"{field}.below", "LIMITS_CROSSED"
        )
        calls.append(result)
    return calls


def _foods(raw: object) -> dict | None:
    if raw is None:
        return None
    foods = obj(raw, "foods", FOOD_LISTS)
    return {
        name: [
            _required(food, f"foods.{name}.{index}")
            for index, food in enumerate(
                array(foods.get(name), f"foods.{name}", MAX_FOODS)
            )
        ]
        for name in FOOD_LISTS
    }


def _targets(raw: object) -> dict:
    targets = obj(raw, "targets", (
        "set_by", "set_on", "water_ml", "bp_call_above", "bp_call_below", "lab_call",
        "foods", "doctor_phone", "emergency_phone",
    ), root=True)
    above = _pressure(targets.get("bp_call_above"), "bp_call_above")
    below = _pressure(targets.get("bp_call_below"), "bp_call_below")
    if above and below:
        for name in ("systolic", "diastolic"):
            # Equal limits cross too: a pressure has to fit between them.
            if below[name] >= above[name]:
                raise HealthInvalid(f"bp_call_below.{name}", "LIMITS_CROSSED")
    return {
        "set_by": _required(targets.get("set_by"), "set_by"),
        "set_on": iso_date(targets.get("set_on"), "set_on"),
        "water_ml": integer(targets.get("water_ml"), "water_ml", VOLUME_ML),
        "bp_call_above": above,
        "bp_call_below": below,
        "lab_call": _lab_calls(targets.get("lab_call")),
        "foods": _foods(targets.get("foods")),
        "doctor_phone": phone(
            targets.get("doctor_phone"), "doctor_phone", SHORT_TEXT, FULL_PHONE
        ),
        "emergency_phone": phone(
            targets.get("emergency_phone"), "emergency_phone", SHORT_TEXT, EMERGENCY_PHONE
        ),
    }


def _profile(raw: object) -> dict | None:
    if raw is None:
        return None
    profile = obj(raw, "profile", ("kind", "label", "doctor", "due_date", "sections"))
    due_date = profile.get("due_date")
    result = {
        "kind": choice(profile.get("kind"), "profile.kind", PROFILE_KINDS),
        "label": _optional(profile.get("label"), "profile.label", MAX_LABEL),
        "doctor": _optional(profile.get("doctor"), "profile.doctor", MAX_DOCTOR),
        "due_date": None if due_date is None else iso_date(due_date, "profile.due_date"),
        "sections": choices(
            profile.get("sections"), "profile.sections", CARE_SECTIONS, len(CARE_SECTIONS)
        ),
    }
    for name, kinds in _PROFILE_FIELD_KINDS.items():
        if result[name] and result["kind"] not in kinds:
            raise HealthInvalid(f"profile.{name}", "NOT_FOR_KIND")
    if result["kind"] == CARE and result["label"] is None:
        raise HealthInvalid("profile.label", "REQUIRED")
    return result


def _people(raw: object) -> list[dict]:
    """What the family calls each person who saves records."""
    people: list[dict] = []
    for index, value in enumerate(array(raw, "people", MAX_PEOPLE)):
        field = f"people.{index}"
        person = obj(value, field, ("person_id", "name"))
        person_id = _required(person.get("person_id"), f"{field}.person_id")
        if any(person_id == earlier["person_id"] for earlier in people):
            raise HealthInvalid(f"{field}.person_id", "DUPLICATE")
        people.append({
            "person_id": person_id,
            "name": _required(person.get("name"), f"{field}.name", MAX_PERSON_NAME),
        })
    return people


def _moment_times(raw: object) -> dict | None:
    """When each daily moment is, in the order of the day; None when nobody said any."""
    if raw is None:
        return None
    given = obj(raw, "moment_times", DAILY_MOMENTS)
    times = {
        moment: clock_time(given.get(moment), f"moment_times.{moment}")
        for moment in DAILY_MOMENTS
    }
    return {moment: time for moment, time in times.items() if time is not None} or None


def _settings(raw: object) -> dict:
    settings = obj(raw, "settings", (
        "timezone", "water_bottle_ml", "urine_bottle_ml", "profile", "people",
        "moment_times",
    ), root=True)
    timezone = _required(settings.get("timezone"), "timezone")
    zone_info(timezone, "timezone")
    return {
        "timezone": timezone,
        **{
            name: integer(settings.get(name), name, BOTTLE_ML)
            for name in ("water_bottle_ml", "urine_bottle_ml")
        },
        "profile": _profile(settings.get("profile")),
        "people": _people(settings.get("people")),
        "moment_times": _moment_times(settings.get("moment_times")),
    }


def _result(value: object, field: str) -> dict:
    result = obj(
        value, field, ("test", "label", "value_text", "unit", "ref_low", "ref_high")
    )
    test = choice(result.get("test"), f"{field}.test", LAB_TESTS)
    low = _number(result.get("ref_low"), f"{field}.ref_low")
    high = _number(result.get("ref_high"), f"{field}.ref_high")
    _not_above(low, high, f"{field}.ref_low", "ABOVE_REF_HIGH")
    return {
        "test": test,
        "label": _optional(result.get("label"), f"{field}.label"),
        "value_text": _required(
            result.get("value_text"), f"{field}.value_text", MAX_VALUE_TEXT
        ),
        "unit": _optional(result.get("unit"), f"{field}.unit"),
        "ref_low": low,
        "ref_high": high,
    }


def _lab(raw: object) -> dict:
    lab = obj(raw, "lab", ("taken_on", "lab_name", "results", "withdrawn"), root=True)
    return {
        "taken_on": iso_date(lab.get("taken_on"), "taken_on"),
        "lab_name": _optional(lab.get("lab_name"), "lab_name"),
        "results": [
            _result(value, f"results.{index}")
            for index, value in enumerate(
                array(lab.get("results"), "results", MAX_RESULTS)
            )
        ],
        "withdrawn": flag(lab.get("withdrawn"), "withdrawn"),
    }


def _appointment(raw: object) -> dict:
    appointment = obj(
        raw, "appointment",
        ("on", "time", "doctor", "place", "questions", "withdrawn"), root=True,
    )
    return {
        "on": iso_date(appointment.get("on"), "on"),
        "time": clock_time(appointment.get("time"), "time"),
        "doctor": _optional(appointment.get("doctor"), "doctor"),
        "place": _optional(appointment.get("place"), "place"),
        "questions": _optional(appointment.get("questions"), "questions", LONG_TEXT),
        "withdrawn": flag(appointment.get("withdrawn"), "withdrawn"),
    }


def _note(raw: object) -> dict:
    note = obj(raw, "note", ("on", "doctor", "text", "withdrawn"), root=True)
    return {
        "on": iso_date(note.get("on"), "on"),
        "doctor": _optional(note.get("doctor"), "doctor"),
        "text": _required(note.get("text"), "text", LONG_TEXT),
        "withdrawn": flag(note.get("withdrawn"), "withdrawn"),
    }


_PARSERS = {
    "DAY": parse_day,
    "LAB": _lab,
    "APPOINTMENT": _appointment,
    "NOTE": _note,
    "PLAN": _plan,
    "TARGETS": _targets,
    "SETTINGS": _settings,
    "STORY": parse_story,
    "QUESTION": parse_question,
    "EMERGENCY": parse_emergency,
}


def parse_record(kind: str, raw: dict) -> dict:
    """Validate a record of ``kind`` and return it normalized."""
    return _PARSERS[choice(kind, "kind", KINDS)](raw)
