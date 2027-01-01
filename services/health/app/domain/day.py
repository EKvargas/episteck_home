"""One day of a person's health record: input rules and what the totals say.

Pure code. Absent means unknown (None), never 0, and a dose nobody marked is UNMARKED.
Errors name the field and a static reason code, never the submitted value.
"""
from __future__ import annotations

from datetime import date, datetime

from app.domain.validate import (
    HealthInvalid,
    array as _array,
    choice as _choice,
    clock_time as _time,
    integer as _integer,
    obj as _object,
    text as _text,
    zone_info,
)

DOSE_STATES = ("TAKEN", "SKIPPED")  # UNMARKED is what dose_view says, never an input
BP_MOMENTS = ("MORNING", "NIGHT")
# How full the urine bottle was, in quarters of it.
FILL_QUARTERS = {"QUARTER": 1, "HALF": 2, "THREE_QUARTERS": 3, "FULL": 4}
MEALS = ("BREAKFAST", "LUNCH", "DINNER", "OTHER")
SYMPTOMS = ("SWELLING", "DIZZINESS", "BREATHLESSNESS", "NAUSEA")

SYSTOLIC = (50, 300)
DIASTOLIC = (20, 200)
PULSE = (20, 250)
VOLUME_ML = (0, 10000)
WEIGHT_G = (20000, 300000)
MAX_TEXT = 1000
MAX_BP_ROWS = 2
MAX_VOIDS = 30
MAX_REFILLS = 10
MAX_DOSES = 40
MAX_DOSE_ID = 64
MAX_FLAGS = 10


def _doses(raw: object) -> dict:
    doses = {}
    marked = _object(raw, "doses")
    if len(marked) > MAX_DOSES:
        raise HealthInvalid("doses", "TOO_MANY")
    for item_id, value in marked.items():
        # A refused id is submitted text, so it stays out of the field path.
        if not isinstance(item_id, str) or not 1 <= len(item_id) <= MAX_DOSE_ID:
            raise HealthInvalid("doses", "INVALID_ID")
        field = f"doses.{item_id}"
        dose = _object(value, field, ("state", "time"))
        doses[item_id] = {
            "state": _choice(dose.get("state"), f"{field}.state", DOSE_STATES),
            "time": _time(dose.get("time"), f"{field}.time"),
        }
    return doses


def _bp(raw: object) -> list[dict]:
    rows: list[dict] = []
    for index, value in enumerate(_array(raw, "bp", MAX_BP_ROWS)):
        field = f"bp.{index}"
        row = _object(value, field, ("moment", "systolic", "diastolic", "pulse", "time"))
        moment = _choice(row.get("moment"), f"{field}.moment", BP_MOMENTS)
        if any(moment == earlier["moment"] for earlier in rows):
            raise HealthInvalid(f"{field}.moment", "DUPLICATE")
        systolic = _integer(row.get("systolic"), f"{field}.systolic", SYSTOLIC)
        diastolic = _integer(row.get("diastolic"), f"{field}.diastolic", DIASTOLIC)
        if systolic is not None and diastolic is not None and diastolic >= systolic:
            raise HealthInvalid(f"{field}.diastolic", "NOT_BELOW_SYSTOLIC")
        rows.append({
            "moment": moment,
            "systolic": systolic,
            "diastolic": diastolic,
            "pulse": _integer(row.get("pulse"), f"{field}.pulse", PULSE),
            "time": _time(row.get("time"), f"{field}.time"),
        })
    return rows


def _water(raw: object) -> dict:
    water = _object(
        raw, "water",
        ("opening_ml", "closing_ml", "refills_left_ml", "other_ml", "other_text"),
    )
    result = {
        "opening_ml": _integer(water.get("opening_ml"), "water.opening_ml", VOLUME_ML),
        "closing_ml": _integer(water.get("closing_ml"), "water.closing_ml", VOLUME_ML),
        "refills_left_ml": [
            _integer(left, f"water.refills_left_ml.{index}", VOLUME_ML)
            for index, left in enumerate(
                _array(
                    water.get("refills_left_ml"), "water.refills_left_ml", MAX_REFILLS
                )
            )
        ],
        "other_ml": _integer(water.get("other_ml"), "water.other_ml", VOLUME_ML),
        "other_text": _text(water.get("other_text"), "water.other_text", MAX_TEXT),
    }
    # Only refused when nothing else can explain it: no refill and no unmeasured drink.
    opening, closing = result["opening_ml"], result["closing_ml"]
    unmeasured_other = result["other_text"] and result["other_ml"] is None
    if (
        not result["refills_left_ml"]
        and not unmeasured_other
        and opening is not None
        and closing is not None
        and opening + (result["other_ml"] or 0) < closing
    ):
        raise HealthInvalid("water", "NEGATIVE_TOTAL")
    return result


def _urine(raw: object) -> dict:
    urine = _object(raw, "urine", ("voids", "elsewhere"))
    voids = []
    for index, value in enumerate(_array(urine.get("voids"), "urine.voids", MAX_VOIDS)):
        field = f"urine.voids.{index}"
        void = _object(value, field, ("fill", "time"))
        voids.append({
            "fill": _choice(void.get("fill"), f"{field}.fill", tuple(FILL_QUARTERS)),
            "time": _time(void.get("time"), f"{field}.time"),
        })
    return {
        "voids": voids,
        "elsewhere": _integer(urine.get("elsewhere"), "urine.elsewhere", (0, MAX_VOIDS)),
    }


def _meals(raw: object) -> dict:
    meals = _object(raw, "meals", MEALS)
    return {
        meal: _text(text, f"meals.{meal}", MAX_TEXT)
        for meal, text in meals.items()
        if text is not None
    }


def _symptoms(raw: object) -> dict:
    symptoms = _object(raw, "symptoms", ("flags", "text"))
    flags = [
        _choice(flag, f"symptoms.flags.{index}", SYMPTOMS)
        for index, flag in enumerate(_array(symptoms.get("flags"), "symptoms.flags", MAX_FLAGS))
    ]
    return {
        "flags": list(dict.fromkeys(flags)),
        "text": _text(symptoms.get("text"), "symptoms.text", MAX_TEXT),
    }


def _weight(raw: object) -> int | None:
    """Whole grams, so that no digit read from the scale is rounded away."""
    return _integer(raw, "weight_g", WEIGHT_G)


_SECTIONS = {
    "doses": _doses,
    "bp": _bp,
    "water": _water,
    "urine": _urine,
    "meals": _meals,
    "symptoms": _symptoms,
    "weight_g": _weight,
}


def parse_day(raw: dict) -> dict:
    """Validate a day payload and return it normalized.

    Sections that are absent (or null) stay absent; inside a present section every
    unrecorded value is None, an empty list or empty text.
    """
    day = _object(raw, "day", tuple(_SECTIONS), root=True)
    return {
        name: parse(day[name])
        for name, parse in _SECTIONS.items()
        if day.get(name) is not None
    }


def local_today(now: datetime, tz: str) -> date:
    """The calendar date at ``now`` where the person lives. ``now`` must be aware."""
    if now.utcoffset() is None:
        raise ValueError("NAIVE_DATETIME")
    zone = zone_info(tz, "tz")
    return now.astimezone(zone).date()


def water_total(water: dict | None, bottle_ml: int | None) -> dict:
    """What was drunk: the bottle's drop, plus what refills put in, plus other drinks."""
    water = water or {}
    opening = water.get("opening_ml")
    closing = water.get("closing_ml")
    refills = water.get("refills_left_ml") or []
    other = water.get("other_ml")
    other_text = water.get("other_text")
    if opening is None and closing is None and other is None and not refills and not other_text:
        return {"ml": None, "status": "NO_DATA"}

    incomplete = {"ml": None, "status": "INCOMPLETE"}
    if opening is None or closing is None or (other_text and other is None):
        return incomplete
    if refills and (bottle_ml is None or None in refills):
        return incomplete
    # A level the bottle cannot hold is wrong, so no total built on it is believable.
    if bottle_ml is not None and any(
        level > bottle_ml for level in (opening, closing, *refills)
    ):
        return incomplete
    added = sum(bottle_ml - left for left in refills)
    total = opening + added + (other or 0) - closing
    if total < 0:
        return incomplete
    return {"ml": total, "status": "COMPLETE"}


def urine_total(urine: dict | None, bottle_ml: int | None) -> dict:
    """How many times, and how much of it was measured in the bottle."""
    urine = urine or {}
    voids = urine.get("voids") or []
    elsewhere = urine.get("elsewhere") or 0
    count = len(voids) + elsewhere
    if not count:
        return {"ml": None, "count": 0, "status": "NO_DATA"}
    if bottle_ml is None:
        return {"ml": None, "count": count, "status": "UNMEASURED"}
    quarters = sum(FILL_QUARTERS[void["fill"]] for void in voids)
    return {
        "ml": bottle_ml * quarters // 4 if voids else None,
        "count": count,
        "status": "PARTIAL" if elsewhere else "COMPLETE",
    }


def dose_view(day: dict | None, plan: dict | None) -> list[dict]:
    """One row per plan item, in plan order, with what was marked that day."""
    marked = (day or {}).get("doses") or {}
    rows = []
    for item in (plan or {}).get("items") or []:
        dose = marked.get(item["id"]) or {}
        rows.append({
            "item_id": item["id"],
            "name": item.get("name"),
            "dose": item.get("dose"),
            "moment": item.get("moment"),
            "state": dose.get("state", "UNMARKED"),
            "time": dose.get("time"),
        })
    return rows
