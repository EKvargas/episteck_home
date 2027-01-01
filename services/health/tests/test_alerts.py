"""Which alert codes a day and a lab raise. Synthetic data only."""
from __future__ import annotations

import pytest

from app.domain.alerts import day_alerts, lab_alerts, lab_checked, open_lab_calls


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


# --- which lab results are still to call about ------------------------------------------
def _potassium(value, unit="mmol/L"):
    return _result("POTASSIUM", unit, value)


def _report(taken_on, *results, key="r", withdrawn=False):
    return {"key": key, "payload": {
        "taken_on": taken_on, "results": list(results), "withdrawn": withdrawn}}


BOTH_LIMITS = {"lab_call": [*_calls()["lab_call"],
                            {"test": "SODIUM", "unit": "mmol/L", "above": "150", "below": None}]}
HIGH = _report("2027-01-02", _potassium("5,9"), key="old")
STILL_OPEN = [("2027-01-02", "POTASSIUM", "5,9")]


def still_open(*reports, targets=BOTH_LIMITS):
    """``reports`` in date order, as the repository lists them."""
    return [(call["taken_on"], call["test"], call["value_text"])
            for call in open_lab_calls(list(reports), targets)]


def test_an_open_call_names_its_report_and_the_result_as_printed():
    result = {**_potassium("5,9"), "label": "Potasio en suero", "ref_high": "5.1"}
    assert open_lab_calls([_report("2027-01-02", result, key="old")], _calls()) == [{
        "key": "old", "taken_on": "2027-01-02", "test": "POTASSIUM",
        "label": "Potasio en suero", "value_text": "5,9", "unit": "mmol/L"}]


def test_newer_reports_without_the_test_leave_the_call_open():
    newer = [_report(f"2027-01-0{day}", _result("SODIUM", "mmol/L", "140")) for day in (3, 4, 5, 6)]
    assert still_open(HIGH, *newer) == STILL_OPEN


@pytest.mark.parametrize("later, expected", [
    pytest.param(_potassium("4,9"), [], id="compared"),
    pytest.param(_potassium("4,9", "meq/L"), [], id="compared, an equal unit"),
    pytest.param(_potassium("4,9", "mg/dL"), STILL_OPEN, id="another unit"),
    pytest.param(_potassium("4,9", None), STILL_OPEN, id="no unit"),
    pytest.param(_potassium("<0,5"), STILL_OPEN, id="no readable number"),
    pytest.param(_potassium("6,1"), [("2027-01-03", "POTASSIUM", "6,1")], id="also beyond"),
])
def test_only_a_later_result_that_was_compared_settles_a_call(later, expected):
    assert still_open(HIGH, _report("2027-01-03", later)) == expected


def test_two_reports_of_one_date_do_not_settle_each_other():
    calm = _report("2027-01-02", _potassium("4,9"))
    assert still_open(HIGH, calm) == still_open(calm, HIGH) == STILL_OPEN
    again = _report("2027-01-02", _potassium("6,1"))
    assert still_open(HIGH, again) == [("2027-01-02", "POTASSIUM", "6,1"), *STILL_OPEN]


def test_an_earlier_report_settles_nothing():
    assert still_open(_report("2027-01-01", _potassium("4,9")), HIGH) == STILL_OPEN


def test_each_call_of_a_report_is_settled_on_its_own():
    both = _report("2027-01-02", _result("SODIUM", "mmol/L", "155"), _potassium("5,9"))
    assert still_open(both) == [("2027-01-02", "SODIUM", "155"), *STILL_OPEN]
    assert still_open(both, _report("2027-01-03", _result("SODIUM", "mmol/L", "140"))) == STILL_OPEN


def test_the_newest_report_comes_first_and_its_results_keep_their_order():
    newer = _report("2027-01-03", _result("SODIUM", "mmol/L", "155"),
                    _result("CALCIUM", "mg/dL", "12"))
    limits = {"lab_call": [*BOTH_LIMITS["lab_call"], *_limit("CALCIUM", "mg/dL")["lab_call"]]}
    assert still_open(HIGH, newer, targets=limits) == [
        ("2027-01-03", "SODIUM", "155"), ("2027-01-03", "CALCIUM", "12"), *STILL_OPEN]


def test_a_withdrawn_report_neither_calls_nor_settles():
    assert still_open(_report("2027-01-02", _potassium("5,9"), withdrawn=True)) == []
    assert still_open(HIGH, _report("2027-01-03", _potassium("4,9"), withdrawn=True)) == STILL_OPEN


def test_the_limits_of_today_decide_about_old_reports():
    later = _report("2027-01-03", _potassium("5,3"))
    assert still_open(HIGH, targets=_calls(above="6")) == []
    assert still_open(HIGH, later, targets=_calls(above="5.2")) == [
        ("2027-01-03", "POTASSIUM", "5,3")]
    # A second limit, in a unit the later result does not have: it was not fully compared.
    two_units = {"lab_call": [*_calls()["lab_call"], *_calls(unit="mg/dL", above="20")["lab_call"]]}
    assert still_open(HIGH, later, targets=two_units) == STILL_OPEN


@pytest.mark.parametrize("targets", [None, {}, {"lab_call": []}])
def test_without_a_limit_nothing_is_to_call_about(targets):
    out_of_range = {**_potassium("5,9"), "ref_high": "5.1"}
    assert still_open(_report("2027-01-02", out_of_range), targets=targets) == []


def test_a_result_out_of_the_printed_range_only_is_never_a_call():
    report = _report("2027-01-02", {**_potassium("3,0"), "ref_low": "3.5"})
    assert lab_alerts(report["payload"], _calls()) == [
        {"code": "ASK_SPECIALIST", "field": "POTASSIUM"}]
    assert still_open(report) == []


@pytest.mark.parametrize("in_order", [True, False])
def test_of_two_results_of_one_test_the_one_beyond_the_limit_is_shown(in_order):
    beyond, other = _potassium("5,9"), _potassium("23", "mg/dL")
    results = [beyond, other] if in_order else [other, beyond]
    assert still_open(_report("2027-01-02", *results)) == STILL_OPEN


def test_one_result_printed_twice_is_one_call():
    assert still_open(_report("2027-01-02", _potassium("5,9"), _potassium("5,9"))) == STILL_OPEN
