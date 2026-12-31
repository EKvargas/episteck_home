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
from app.domain.validate import (
    HealthInvalid,
    array,
    choice,
    clock_time,
    flag,
    integer,
    iso_date,
    obj,
    text,
    zone_info,
)

KINDS = ("DAY", "LAB", "APPOINTMENT", "NOTE", "PLAN", "TARGETS", "SETTINGS")
MANAGED_KINDS = frozenset({"PLAN", "TARGETS", "SETTINGS"})

PLAN_MOMENTS = ("BREAKFAST", "MIDDAY", "LUNCH", "EVENING_18", "DINNER", "NIGHT")
LAB_TESTS = (
    "POTASSIUM", "CREATININE", "PHOSPHORUS", "UREA", "HEMOGLOBIN", "SODIUM", "CALCIUM",
    "OTHER",
)
# A call limit is for one named test.
CALL_TESTS = tuple(test for test in LAB_TESTS if test != "OTHER")
FOOD_LISTS = ("allowed", "limited", "avoid")

BOTTLE_ML = (1, VOLUME_ML[1])
SHORT_TEXT = 120
LONG_TEXT = 4000
# A plan never has more items than one day can mark.
MAX_PLAN_ITEMS = MAX_DOSES
MAX_RESULTS = 60
MAX_FOODS = 100
MAX_VALUE_TEXT = 64

_NUMBER = re.compile(r"[+-]?[0-9]+(?:[.,][0-9]+)?")
# "1,234" is one thousand and more, or one and a bit. A lone 0 in front settles it.
_AMBIGUOUS = re.compile(r"[+-]?(?!0[.,])[0-9]{1,3}[.,][0-9]{3}")


def parse_lab_value(text: str) -> Decimal | None:
    """The number in a printed lab value, or None when it has no single reading."""
    printed = text.strip()
    if not _NUMBER.fullmatch(printed) or _AMBIGUOUS.fullmatch(printed):
        return None
    return Decimal(printed.replace(",", "."))


def _optional(value: object, field: str, most: int = SHORT_TEXT) -> str | None:
    return text(value, field, most) or None


def _required(value: object, field: str, most: int = SHORT_TEXT) -> str:
    trimmed = text(value, field, most)
    if not trimmed:
        raise HealthInvalid(field, "REQUIRED")
    return trimmed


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
        "doctor_phone": _optional(targets.get("doctor_phone"), "doctor_phone"),
        "emergency_phone": _optional(targets.get("emergency_phone"), "emergency_phone"),
    }


def _settings(raw: object) -> dict:
    settings = obj(
        raw, "settings", ("timezone", "water_bottle_ml", "urine_bottle_ml"), root=True
    )
    timezone = _required(settings.get("timezone"), "timezone")
    zone_info(timezone, "timezone")
    return {
        "timezone": timezone,
        **{
            name: integer(settings.get(name), name, BOTTLE_ML)
            for name in ("water_bottle_ml", "urine_bottle_ml")
        },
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
}


def parse_record(kind: str, raw: dict) -> dict:
    """Validate a record of ``kind`` and return it normalized."""
    return _PARSERS[choice(kind, "kind", KINDS)](raw)
