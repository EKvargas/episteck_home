"""Which alert codes a day and a lab raise. Synthetic data only."""
from __future__ import annotations

import pytest

from app.domain.alerts import day_alerts, lab_alerts, lab_checked


def LAB_WITH_POTASSIUM(text):
    return {"taken_on": "2027-01-02", "results": [{
        "test": "POTASSIUM", "value_text": text, "unit": "mmol/L",
        "ref_low": "3.5", "ref_high": "5.1"}]}


def _night(systolic, diastolic):
    return {"bp": [{"moment": "NIGHT", "systolic": systolic, "diastolic": diastolic}]}


LIMITS = {
    "bp_call_above": {"systolic": 170, "diastolic": 100},
    "bp_call_below": {"systolic": 90, "diastolic": 50},
}


def test_breathlessness_says_call_now_without_any_target():
    assert day_alerts({"symptoms": {"flags": ["BREATHLESSNESS"]}}, None) == [
        {"code": "CALL_NOW", "field": "symptoms"}]


def test_other_symptoms_and_an_empty_day_give_no_alert():
    assert day_alerts({"symptoms": {"flags": ["NAUSEA"]}}, LIMITS) == []
    assert day_alerts({}, LIMITS) == []


def test_pressure_without_a_recorded_limit_gives_no_alert():
    assert day_alerts(_night(210, 110), None) == []


def test_pressure_beyond_the_doctors_limit():
    t = {"bp_call_above": {"systolic": 170, "diastolic": 100}}
    assert day_alerts(_night(171, 80), t) == [{"code": "CALL_DOCTOR", "field": "bp.NIGHT"}]


@pytest.mark.parametrize("systolic,diastolic", [
    (121, 101), (89, 70), (121, 49), (180, 110), (180, 40), (None, 101), (89, None),
])
def test_either_number_beyond_its_limit_gives_one_alert(systolic, diastolic):
    assert day_alerts(_night(systolic, diastolic), LIMITS) == [
        {"code": "CALL_DOCTOR", "field": "bp.NIGHT"}]


@pytest.mark.parametrize("systolic,diastolic", [(170, 100), (90, 50), (121, 79), (None, None)])
def test_pressure_at_the_limit_or_missing_gives_no_alert(systolic, diastolic):
    assert day_alerts(_night(systolic, diastolic), LIMITS) == []


def test_lab_out_of_range_and_unreadable():
    assert lab_alerts(LAB_WITH_POTASSIUM("5,9"), None) == [
        {"code": "ASK_SPECIALIST", "field": "POTASSIUM"}]
    assert lab_alerts(LAB_WITH_POTASSIUM("<0,5"), None) == []


@pytest.mark.parametrize("text,codes", [
    ("3,4", ["ASK_SPECIALIST"]), ("3,5", []), ("5,1", []),
])
def test_the_reference_range_needs_a_value_strictly_beyond_it(text, codes):
    assert [a["code"] for a in lab_alerts(LAB_WITH_POTASSIUM(text), None)] == codes


def _calls(unit="mmol/L", above="5.5", below=None):
    return {"lab_call": [{"test": "POTASSIUM", "unit": unit, "above": above, "below": below}]}


@pytest.mark.parametrize("text,targets,codes", [
    ("5,6", _calls(), ["CALL_DOCTOR"]),
    ("5,5", _calls(), []),
    ("5,3", _calls(), []),
    ("3,0", _calls(), ["ASK_SPECIALIST"]),
    ("3,9", _calls(above=None, below="4"), ["CALL_DOCTOR"]),
    ("4", _calls(above=None, below="4"), []),
    ("5,6", _calls(unit=" MMOL / l "), ["CALL_DOCTOR"]),
    ("5,3", _calls(unit="mg/dL"), ["ASK_SPECIALIST"]),
    ("5,3", {"lab_call": [{"test": "SODIUM", "unit": "mmol/L", "above": "150"}]},
     ["ASK_SPECIALIST"]),
])
def test_a_recorded_call_limit_replaces_the_reference_range(text, targets, codes):
    assert lab_alerts(LAB_WITH_POTASSIUM(text), targets) == [
        {"code": code, "field": "POTASSIUM"} for code in codes]


_TWO_SIDED = _calls(above="6", below="3")
_ONE_SIDE_EACH = {"lab_call": _calls()["lab_call"] + _calls(above=None, below="3")["lab_call"]}


@pytest.mark.parametrize("text,targets,codes", [
    ("5,9", _calls(above=None, below="4"), ["ASK_SPECIALIST"]),
    ("5,9", _TWO_SIDED, []),
    ("3,2", _TWO_SIDED, []),
    ("5,3", _ONE_SIDE_EACH, []),
    ("3,2", _ONE_SIDE_EACH, []),
    ("5,6", _ONE_SIDE_EACH, ["CALL_DOCTOR"]),
    ("2,9", _ONE_SIDE_EACH, ["CALL_DOCTOR"]),
])
def test_a_call_limit_replaces_only_the_side_it_records(text, targets, codes):
    assert lab_alerts(LAB_WITH_POTASSIUM(text), targets) == [
        {"code": code, "field": "POTASSIUM"} for code in codes]


def test_a_call_limit_needs_no_reference_range():
    lab = {"results": [{"test": "POTASSIUM", "value_text": "6", "unit": "mmol/L",
                        "ref_low": None, "ref_high": None}]}
    assert lab_alerts(lab, _calls()) == [{"code": "CALL_DOCTOR", "field": "POTASSIUM"}]
    assert lab_alerts(lab, None) == []


def test_a_withdrawn_lab_raises_nothing():
    assert lab_alerts({**LAB_WITH_POTASSIUM("5,9"), "withdrawn": True}, _calls()) == []


def test_identical_alerts_are_returned_once_in_order():
    def result(test, value):
        return {"test": test, "value_text": value, "unit": None,
                "ref_low": "1", "ref_high": "2"}

    lab = {"results": [result("OTHER", "3"), result("SODIUM", "3"), result("OTHER", "4")]}
    assert lab_alerts(lab, None) == [
        {"code": "ASK_SPECIALIST", "field": "OTHER"},
        {"code": "ASK_SPECIALIST", "field": "SODIUM"},
    ]
    day = {"bp": _night(180, 80)["bp"] * 2}
    assert day_alerts(day, LIMITS) == [{"code": "CALL_DOCTOR", "field": "bp.NIGHT"}]


def _result(test, unit, value="5,4"):
    return {"test": test, "value_text": value, "unit": unit,
            "ref_low": None, "ref_high": None}


def _limit(test, unit):
    return {"lab_call": [{"test": test, "unit": unit, "above": "5.2", "below": None}]}


@pytest.mark.parametrize("test", ["POTASSIUM", "SODIUM"])
@pytest.mark.parametrize("printed,recorded", [
    ("meq/L", "mmol/L"), ("meq/lt", "mmol/L"), ("mmol/lt", "mmol/L"),
    (" mEq / Lt ", "mmol/L"), ("MMOL/L", "mEq/L"), ("mmol/L", "meq/lt"),
])
def test_equal_units_are_compared_for_a_single_charge_ion(test, printed, recorded):
    result, targets = _result(test, printed), _limit(test, recorded)
    assert lab_alerts({"results": [result]}, targets) == [
        {"code": "CALL_DOCTOR", "field": test}]
    assert lab_checked(result, targets) is True


@pytest.mark.parametrize("test,printed,recorded", [
    ("PHOSPHORUS", "mmol/L", "mg/dL"),
    ("PHOSPHORUS", "meq/L", "mmol/L"),
    ("PHOSPHORUS", "mmol/lt", "mmol/L"),
    ("CREATININE", "meq/lt", "mmol/L"),
    ("POTASSIUM", "mg/dL", "mmol/L"),
    ("POTASSIUM", None, "mmol/L"),
    ("SODIUM", "  ", "mmol/L"),
])
def test_a_limit_left_out_for_its_unit_shows_as_unchecked(test, printed, recorded):
    result, targets = _result(test, printed), _limit(test, recorded)
    assert lab_alerts({"results": [result]}, targets) == []
    assert lab_checked(result, targets) is False


def test_one_limit_left_out_of_several_is_enough_to_be_unchecked():
    result = _result("POTASSIUM", "meq/L")
    targets = {"lab_call": _limit("POTASSIUM", "mmol/L")["lab_call"]
               + _limit("POTASSIUM", "mg/dL")["lab_call"]}
    assert lab_alerts({"results": [result]}, targets) == [
        {"code": "CALL_DOCTOR", "field": "POTASSIUM"}]
    assert lab_checked(result, targets) is False


def test_the_printed_range_still_applies_to_an_uncompared_limit():
    lab = LAB_WITH_POTASSIUM("5,9")
    assert lab_alerts(lab, _limit("POTASSIUM", "mg/dL")) == [
        {"code": "ASK_SPECIALIST", "field": "POTASSIUM"}]


@pytest.mark.parametrize("unit,value,targets,checked", [
    (None, "5,4", None, False),
    (None, "5,4", _limit("SODIUM", "mmol/L"), False),
    ("mg/dL", "5,4", {"lab_call": []}, False),
    ("mmol/L", "5,4", _limit("POTASSIUM", "mmol/L"), True),
    ("mmol/L", "<0,5", None, False),
    ("mmol/L", "<0,5", _limit("POTASSIUM", "mmol/L"), False),
])
def test_a_result_compared_with_nothing_is_not_checked(unit, value, targets, checked):
    assert lab_checked(_result("POTASSIUM", unit, value), targets) is checked


@pytest.mark.parametrize("bounds", [
    {"ref_low": "3.5"}, {"ref_high": "5.1"}, {"ref_low": "3.5", "ref_high": "5.1"},
])
def test_one_printed_bound_is_enough_to_be_checked(bounds):
    result = {**_result("POTASSIUM", None), **bounds}
    assert lab_checked(result, None) is True
    assert lab_checked({**result, "value_text": "> 5,4"}, None) is False


@pytest.mark.parametrize("unit,codes,checked", [
    ("mg/dL", ["CALL_DOCTOR"], True),
    ("mmol/L", [], False),
    ("meq/L", [], False),
])
def test_a_calcium_limit_is_compared_only_in_its_own_unit(unit, codes, checked):
    result, targets = _result("CALCIUM", unit, "10,9"), {"lab_call": [
        {"test": "CALCIUM", "unit": "mg/dL", "above": "10.5", "below": None}]}
    assert lab_alerts({"results": [result]}, targets) == [
        {"code": code, "field": "CALCIUM"} for code in codes]
    assert lab_checked(result, targets) is checked
