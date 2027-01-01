"""The day record: what parse_day accepts and what the totals say. Synthetic data only."""
from __future__ import annotations

from datetime import date, datetime, timezone

import pytest

from app.domain.day import (
    HealthInvalid,
    dose_view,
    local_today,
    parse_day,
    urine_total,
    water_total,
)


def test_water_adds_what_each_refill_put_in():
    w = {"opening_ml": 1000, "closing_ml": 1500, "refills_left_ml": [500], "other_ml": 200}
    assert water_total(w, 2000) == {"ml": 1200, "status": "COMPLETE"}


@pytest.mark.parametrize("w", [
    {"opening_ml": 2000, "closing_ml": None, "refills_left_ml": []},
    {"opening_ml": 2000, "closing_ml": 500, "refills_left_ml": [None]},
    {"opening_ml": 2000, "closing_ml": 500, "refills_left_ml": [], "other_text": "soup"},
])
def test_water_with_a_gap_has_no_total(w):
    assert water_total(w, 2000) == {"ml": None, "status": "INCOMPLETE"}


def test_water_that_comes_out_negative_is_refused():
    with pytest.raises(HealthInvalid) as e:
        parse_day({"water": {"opening_ml": 500, "closing_ml": 2000, "refills_left_ml": []}})
    assert (e.value.field, e.value.reason) == ("water", "NEGATIVE_TOTAL")


def test_urine_counts_until_the_bottle_is_measured():
    u = {"voids": [{"fill": "FULL"}, {"fill": "HALF"}], "elsewhere": 0}
    assert urine_total(u, None) == {"ml": None, "count": 2, "status": "UNMEASURED"}
    assert urine_total(u, 500) == {"ml": 750, "count": 2, "status": "COMPLETE"}
    assert urine_total({**u, "elsewhere": 1}, 500) == {"ml": 750, "count": 3, "status": "PARTIAL"}


def test_today_is_the_day_where_the_person_lives():
    now = datetime(2027, 1, 2, 3, 30, tzinfo=timezone.utc)
    assert local_today(now, "America/Bogota") == date(2027, 1, 1)


def test_a_dose_nobody_marked_is_unmarked():
    plan = {"items": [{"id": "a", "name": "Pill A", "dose": "10 mg", "moment": "BREAKFAST"}]}
    assert dose_view({}, plan)[0]["state"] == "UNMARKED"


@pytest.mark.parametrize("raw,field", [
    ({"bp": [{"moment": "NIGHT", "systolic": 79, "diastolic": 121}]}, "bp.0.diastolic"),
    ({"bp": [{"moment": "NIGHT", "systolic": 120, "diastolic": 80}] * 2}, "bp.1.moment"),
    ({"doses": {"a": {"state": "TAKEN", "time": "25:00"}}}, "doses.a.time"),
    ({"diagnosis": "x"}, "diagnosis"),
])
def test_bad_input_names_its_field(raw, field):
    with pytest.raises(HealthInvalid) as e:
        parse_day(raw)
    assert e.value.field == field


@pytest.mark.parametrize("raw,field,reason", [
    ([], "day", "INVALID_TYPE"),
    ({"water": []}, "water", "INVALID_TYPE"),
    ({"water": {"litres": 1}}, "water.litres", "UNKNOWN_FIELD"),
    ({"doses": {"a": {"state": "UNMARKED"}}}, "doses.a.state", "INVALID_CHOICE"),
    ({"doses": {"a": {}}}, "doses.a.state", "REQUIRED"),
    ({"doses": {"a": {"state": []}}}, "doses.a.state", "INVALID_CHOICE"),
    ({"doses": {"a": {"state": "TAKEN", "time": "8:40"}}}, "doses.a.time", "INVALID_TIME"),
    ({"bp": [{"systolic": 120}]}, "bp.0.moment", "REQUIRED"),
    ({"bp": [{"moment": "NIGHT"}] * 3}, "bp", "TOO_MANY"),
    ({"bp": [{"moment": "NIGHT", "systolic": 49}]}, "bp.0.systolic", "OUT_OF_RANGE"),
    ({"bp": [{"moment": "NIGHT", "systolic": 301}]}, "bp.0.systolic", "OUT_OF_RANGE"),
    ({"bp": [{"moment": "NIGHT", "diastolic": 19}]}, "bp.0.diastolic", "OUT_OF_RANGE"),
    ({"bp": [{"moment": "NIGHT", "diastolic": 201}]}, "bp.0.diastolic", "OUT_OF_RANGE"),
    ({"bp": [{"moment": "NIGHT", "pulse": 251}]}, "bp.0.pulse", "OUT_OF_RANGE"),
    ({"bp": [{"moment": "NIGHT", "systolic": 120.0}]}, "bp.0.systolic", "INVALID_TYPE"),
    ({"bp": [{"moment": "NIGHT", "pulse": True}]}, "bp.0.pulse", "INVALID_TYPE"),
    ({"bp": [{"moment": "NIGHT", "systolic": 90, "diastolic": 90}]},
     "bp.0.diastolic", "NOT_BELOW_SYSTOLIC"),
    ({"water": {"opening_ml": 500.0}}, "water.opening_ml", "INVALID_TYPE"),
    ({"water": {"closing_ml": 10001}}, "water.closing_ml", "OUT_OF_RANGE"),
    ({"water": {"other_ml": -1}}, "water.other_ml", "OUT_OF_RANGE"),
    ({"water": {"refills_left_ml": [True]}}, "water.refills_left_ml.0", "INVALID_TYPE"),
    ({"urine": {"voids": [{"fill": "FULL"}] * 31}}, "urine.voids", "TOO_MANY"),
    ({"urine": {"voids": [{}]}}, "urine.voids.0.fill", "REQUIRED"),
    ({"urine": {"elsewhere": True}}, "urine.elsewhere", "INVALID_TYPE"),
    ({"urine": {"elsewhere": 31}}, "urine.elsewhere", "OUT_OF_RANGE"),
    ({"meals": {"SNACK": ""}}, "meals.SNACK", "UNKNOWN_FIELD"),
    ({"meals": {"LUNCH": "x" * 1001}}, "meals.LUNCH", "TOO_LONG"),
    ({"symptoms": {"flags": ["FEVER"]}}, "symptoms.flags.0", "INVALID_CHOICE"),
    ({"symptoms": {"text": 7}}, "symptoms.text", "INVALID_TYPE"),
])
def test_refusals_carry_a_static_reason(raw, field, reason):
    with pytest.raises(HealthInvalid) as e:
        parse_day(raw)
    assert (e.value.field, e.value.reason) == (field, reason)
    assert str(e.value) == reason


def test_a_full_day_comes_back_normalized():
    raw = {
        "doses": {"a": {"state": "SKIPPED"}},
        "bp": [{"moment": "MORNING", "systolic": 121, "diastolic": 79, "pulse": 70,
                "time": "08:40"}],
        "water": {"opening_ml": 2000, "closing_ml": 800, "refills_left_ml": [0, None],
                  "other_ml": None, "other_text": "  "},
        "urine": {"voids": [{"fill": "THREE_QUARTERS"}]},
        "meals": {"BREAKFAST": "  bread  ", "DINNER": None},
        "symptoms": {"flags": ["NAUSEA", "NAUSEA"], "text": " tired "},
    }
    assert parse_day(raw) == {
        "doses": {"a": {"state": "SKIPPED", "time": None}},
        "bp": [{"moment": "MORNING", "systolic": 121, "diastolic": 79, "pulse": 70,
                "time": "08:40"}],
        "water": {"opening_ml": 2000, "closing_ml": 800, "refills_left_ml": [0, None],
                  "other_ml": None, "other_text": ""},
        "urine": {"voids": [{"fill": "THREE_QUARTERS", "time": None}], "elsewhere": None},
        "meals": {"BREAKFAST": "bread"},
        "symptoms": {"flags": ["NAUSEA"], "text": "tired"},
    }


def test_nothing_is_filled_in_for_what_was_not_recorded():
    assert parse_day({}) == {}
    assert parse_day({"water": None}) == {}
    assert parse_day({"water": {}, "urine": {}}) == {
        "water": {"opening_ml": None, "closing_ml": None, "refills_left_ml": [],
                  "other_ml": None, "other_text": ""},
        "urine": {"voids": [], "elsewhere": None},
    }


@pytest.mark.parametrize("water", [
    {"opening_ml": 500, "closing_ml": 2000, "refills_left_ml": [0]},
    {"opening_ml": 500, "closing_ml": 2000, "other_text": "soup"},
])
def test_a_negative_bottle_is_accepted_when_something_else_can_explain_it(water):
    assert parse_day({"water": water})["water"]["closing_ml"] == 2000


@pytest.mark.parametrize("water", [None, {}, parse_day({"water": {}})["water"]])
def test_water_nobody_recorded_is_no_data(water):
    assert water_total(water, 2000) == {"ml": None, "status": "NO_DATA"}


def test_a_refill_without_a_measured_bottle_is_incomplete():
    w = {"opening_ml": 2000, "closing_ml": 500, "refills_left_ml": [0]}
    assert water_total(w, None) == {"ml": None, "status": "INCOMPLETE"}


def test_water_without_refills_needs_no_bottle_size():
    w = {"opening_ml": 2000, "closing_ml": 500, "refills_left_ml": []}
    assert water_total(w, None) == {"ml": 1500, "status": "COMPLETE"}


def test_a_negative_total_after_refills_is_incomplete():
    w = {"opening_ml": 0, "closing_ml": 2000, "refills_left_ml": [2000]}
    assert water_total(w, 2000) == {"ml": None, "status": "INCOMPLETE"}


@pytest.mark.parametrize("urine", [None, {}, {"voids": [], "elsewhere": None}])
def test_urine_nobody_recorded_is_no_data(urine):
    assert urine_total(urine, 500) == {"ml": None, "count": 0, "status": "NO_DATA"}


def test_urine_only_elsewhere_has_a_count_and_no_volume():
    u = {"voids": [], "elsewhere": 2}
    assert urine_total(u, 500) == {"ml": None, "count": 2, "status": "PARTIAL"}


def test_today_refuses_a_clock_without_a_time_zone():
    with pytest.raises(ValueError):
        local_today(datetime(2027, 1, 2, 3, 30), "America/Bogota")


@pytest.mark.parametrize("tz", ["Mars/Olympus", "../etc", ""])
def test_an_unknown_time_zone_is_refused_without_echoing_it(tz):
    with pytest.raises(HealthInvalid) as e:
        local_today(datetime(2027, 1, 2, tzinfo=timezone.utc), tz)
    assert (e.value.field, str(e.value)) == ("tz", "UNKNOWN_TIME_ZONE")


def test_dose_view_has_one_row_per_plan_item():
    plan = {"items": [
        {"id": "a", "name": "Pill A", "dose": "10 mg", "moment": "BREAKFAST"},
        {"id": "b", "name": "Pill B", "dose": "5 mg", "moment": "DINNER"},
    ]}
    day = {"doses": {"b": {"state": "TAKEN", "time": "20:10"}, "gone": {"state": "TAKEN"}}}
    assert dose_view(day, plan) == [
        {"item_id": "a", "name": "Pill A", "dose": "10 mg", "moment": "BREAKFAST",
         "state": "UNMARKED", "time": None},
        {"item_id": "b", "name": "Pill B", "dose": "5 mg", "moment": "DINNER",
         "state": "TAKEN", "time": "20:10"},
    ]
    assert [row["state"] for row in dose_view(None, plan)] == ["UNMARKED", "UNMARKED"]
    assert dose_view(day, None) == []


@pytest.mark.parametrize("w", [
    {"opening_ml": 2100, "closing_ml": 500, "refills_left_ml": []},
    {"opening_ml": 2000, "closing_ml": 2100, "refills_left_ml": [0]},
    {"opening_ml": 2000, "closing_ml": 500, "refills_left_ml": [2100]},
])
def test_a_level_above_the_bottle_gives_no_total(w):
    assert water_total(w, 2000) == {"ml": None, "status": "INCOMPLETE"}


def test_ten_refills_and_forty_doses_are_accepted():
    day = parse_day({
        "water": {"refills_left_ml": [0] * 10},
        "doses": {f"{n:064d}": {"state": "TAKEN"} for n in range(40)},
    })
    assert (len(day["water"]["refills_left_ml"]), len(day["doses"])) == (10, 40)


@pytest.mark.parametrize("raw,field,reason", [
    ({"water": {"refills_left_ml": [0] * 11}}, "water.refills_left_ml", "TOO_MANY"),
    ({"doses": {str(n): {"state": "TAKEN"} for n in range(41)}}, "doses", "TOO_MANY"),
    ({"doses": {"": {"state": "TAKEN"}}}, "doses", "INVALID_ID"),
    ({"doses": {"x" * 65: {"state": "TAKEN"}}}, "doses", "INVALID_ID"),
    ({"doses": {"x" * 65: {"state": "wrong"}}}, "doses", "INVALID_ID"),
])
def test_refills_and_doses_are_bounded(raw, field, reason):
    with pytest.raises(HealthInvalid) as e:
        parse_day(raw)
    assert (e.value.field, str(e.value)) == (field, reason)


@pytest.mark.parametrize("tz", [None, 5])
def test_a_time_zone_that_is_not_text_is_refused(tz):
    with pytest.raises(HealthInvalid) as e:
        local_today(datetime(2027, 1, 2, tzinfo=timezone.utc), tz)
    assert (e.value.field, str(e.value)) == ("tz", "UNKNOWN_TIME_ZONE")


def test_the_symptom_list_is_bounded_before_repeats_are_dropped():
    assert parse_day({"symptoms": {"flags": ["NAUSEA"] * 10}})["symptoms"]["flags"] == ["NAUSEA"]
    with pytest.raises(HealthInvalid) as e:
        parse_day({"symptoms": {"flags": ["NAUSEA"] * 11}})
    assert (e.value.field, str(e.value)) == ("symptoms.flags", "TOO_MANY")


def test_values_at_the_limit_are_accepted():
    day = parse_day({
        "bp": [{"moment": "NIGHT", "systolic": 300}],
        "meals": {"LUNCH": "x" * 1000},
        "urine": {"voids": [{"fill": "FULL"}] * 30},
    })
    assert day["bp"][0]["systolic"] == 300
    assert len(day["meals"]["LUNCH"]) == 1000
    assert len(day["urine"]["voids"]) == 30


@pytest.mark.parametrize("raw,prefix", [
    ({"k" * 500: 1}, ""),
    ({"water": {"k" * 500: 1}}, "water."),
])
def test_a_long_unknown_key_is_cut_short_in_the_field(raw, prefix):
    with pytest.raises(HealthInvalid) as e:
        parse_day(raw)
    assert (e.value.field, str(e.value)) == (prefix + "k" * 64, "UNKNOWN_FIELD")


def test_weight_is_whole_grams():
    assert parse_day({"weight_g": 70500})["weight_g"] == 70500
    assert parse_day({"weight_g": None}) == {}
    for wrong, reason in (
        (70.5, "INVALID_TYPE"), ("70500", "INVALID_TYPE"), (True, "INVALID_TYPE"),
        (19999, "OUT_OF_RANGE"), (300001, "OUT_OF_RANGE"),
    ):
        with pytest.raises(HealthInvalid) as e:
            parse_day({"weight_g": wrong})
        assert (e.value.field, str(e.value)) == ("weight_g", reason)
