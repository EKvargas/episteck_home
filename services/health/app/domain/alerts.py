"""Alert codes for a day and a lab, from the symptoms and the doctor's recorded limits.

Pure code over normalized records. Without a recorded limit nothing is assumed: the only
other bound used is the reference range the lab itself printed.
"""
from __future__ import annotations

from decimal import Decimal

from app.domain.records import parse_lab_value

CALL_NOW = "CALL_NOW"
CALL_DOCTOR = "CALL_DOCTOR"
ASK_SPECIALIST = "ASK_SPECIALIST"

PRESSURES = ("systolic", "diastolic")

# One charge per ion, so mmol and mEq are the same number; labs also print "lt" for litre.
ONE_CHARGE_TESTS = ("POTASSIUM", "SODIUM")
ONE_CHARGE_UNITS = ("mmol/l", "meq/l", "mmol/lt", "meq/lt")


def _alert(code: str, field: str) -> dict:
    return {"code": code, "field": field}


def _once(alerts: list[dict]) -> list[dict]:
    """The same alerts or calls, each one once, in the order first raised."""
    return [alert for i, alert in enumerate(alerts) if alert not in alerts[:i]]


def _beyond(value: int | Decimal | None, above: object, below: object) -> bool:
    """Strictly over ``above`` or under ``below``; a missing side bounds nothing."""
    if value is None:
        return False
    return (above is not None and value > Decimal(above)) or (
        below is not None and value < Decimal(below)
    )


def day_alerts(day: dict, targets: dict | None) -> list[dict]:
    alerts = []
    if "BREATHLESSNESS" in ((day.get("symptoms") or {}).get("flags") or []):
        alerts.append(_alert(CALL_NOW, "symptoms"))
    above = (targets or {}).get("bp_call_above") or {}
    below = (targets or {}).get("bp_call_below") or {}
    for reading in day.get("bp") or []:
        if any(
            _beyond(reading.get(name), above.get(name), below.get(name))
            for name in PRESSURES
        ):
            alerts.append(_alert(CALL_DOCTOR, f"bp.{reading['moment']}"))
    return _once(alerts)


def _unit(unit: str | None, test: str) -> str:
    """The unit as compared for ``test``. Nothing is converted."""
    plain = "".join((unit or "").split()).casefold()
    if test in ONE_CHARGE_TESTS and plain in ONE_CHARGE_UNITS:
        return ONE_CHARGE_UNITS[0]
    return plain


def _call_limits(result: dict, targets: dict | None) -> tuple[list[dict], bool]:
    """The call limits comparable with ``result``, and whether its unit left any out."""
    test = result["test"]
    unit = _unit(result.get("unit"), test)
    recorded = [c for c in (targets or {}).get("lab_call") or [] if c["test"] == test]
    calls = [c for c in recorded if unit and _unit(c["unit"], test) == unit]
    return calls, len(calls) < len(recorded)


def lab_checked(result: dict, targets: dict | None) -> bool:
    """Whether the silence of ``lab_alerts`` about this result means anything.

    Needs a readable number, something to compare it with (a printed bound or a recorded
    limit), and no recorded limit for its test left out for its unit.
    """
    calls, left_out = _call_limits(result, targets)
    bounded = bool(calls) or any(
        result.get(side) is not None for side in ("ref_low", "ref_high")
    )
    return bounded and not left_out and parse_lab_value(result["value_text"]) is not None


def lab_alerts(lab: dict, targets: dict | None) -> list[dict]:
    """A call limit in the result's unit replaces the side of the lab's range it records.

    The other side keeps the printed bound. Beyond a call limit is CALL_DOCTOR, and
    that result is not also raised as ASK_SPECIALIST. A withdrawn lab raises nothing.
    """
    if lab.get("withdrawn"):
        return []
    alerts = []
    for result in lab.get("results") or []:
        value = parse_lab_value(result["value_text"])
        calls, _ = _call_limits(result, targets)
        high, low = result.get("ref_high"), result.get("ref_low")
        if any(call.get("above") is not None for call in calls):
            high = None
        if any(call.get("below") is not None for call in calls):
            low = None
        if any(_beyond(value, c.get("above"), c.get("below")) for c in calls):
            alerts.append(_alert(CALL_DOCTOR, result["test"]))
        elif _beyond(value, high, low):
            alerts.append(_alert(ASK_SPECIALIST, result["test"]))
    return _once(alerts)


def open_lab_calls(labs: list[dict], targets: dict | None) -> list[dict]:
    """The CALL_DOCTOR results nothing has settled yet, the newest report first.

    ``labs`` are the latest version of every report, in date order. Only a later report
    settles a call: it must have the same test in a result that was compared (see
    ``lab_checked``). Two reports of one date do not say which came later, so neither
    settles the other. A later result beyond the limit is an open call of its own.
    """
    standing = [lab for lab in labs if not lab["payload"].get("withdrawn")]
    last_compared = {  # by test; the later date replaces the earlier one
        result["test"]: lab["payload"]["taken_on"]
        for lab in standing
        for result in lab["payload"]["results"]
        if lab_checked(result, targets)
    }
    calls = []
    for lab in reversed(standing):
        taken_on = lab["payload"]["taken_on"]
        for result in lab["payload"]["results"]:
            if last_compared.get(result["test"], taken_on) > taken_on:
                continue
            # One result at a time: a report can hold the same test twice, in two units.
            alerts = lab_alerts({"results": [result]}, targets)
            if _alert(CALL_DOCTOR, result["test"]) in alerts:
                calls.append({
                    "key": lab["key"],
                    "taken_on": taken_on,
                    "test": result["test"],
                    "label": result.get("label"),
                    "value_text": result["value_text"],
                    "unit": result.get("unit"),
                })
    return _once(calls)
