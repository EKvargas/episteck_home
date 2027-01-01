"""What each kind of record accepts and how it comes back. Synthetic data only."""
from __future__ import annotations

from decimal import Decimal

import pytest

from app.domain.day import HealthInvalid, parse_day
from app.domain.records import (
    CARE_SECTIONS,
    KINDS,
    MANAGED_KINDS,
    PLAN_MOMENTS,
    parse_lab_value,
    parse_record,
)


def LAB_WITH_POTASSIUM(text):
    return {"taken_on": "2027-01-02", "results": [{
        "test": "POTASSIUM", "value_text": text, "unit": "mmol/L",
        "ref_low": "3.5", "ref_high": "5.1"}]}


ITEM_A = {"id": "a", "name": "Pill A", "dose": "10 mg", "moment": "BREAKFAST"}
TARGETS = {"set_by": "Dr. Example", "set_on": "2027-01-02"}
RESULT = {"test": "SODIUM", "value_text": "140"}


def test_the_kinds():
    assert KINDS == (
        "DAY", "LAB", "APPOINTMENT", "NOTE", "PLAN", "TARGETS", "SETTINGS", "STORY", "QUESTION",
        "EMERGENCY")
    assert MANAGED_KINDS == frozenset({"PLAN", "TARGETS", "SETTINGS", "STORY", "EMERGENCY"})


def test_a_day_is_parsed_as_a_day():
    raw = {"meals": {"LUNCH": " rice "}}
    assert parse_record("DAY", raw) == parse_day(raw)


@pytest.mark.parametrize("kind,reason", [
    ("DIAGNOSIS", "INVALID_CHOICE"), ("day", "INVALID_CHOICE"), ([], "INVALID_CHOICE"),
    (None, "REQUIRED"),
])
def test_an_unknown_kind_is_refused(kind, reason):
    with pytest.raises(HealthInvalid) as e:
        parse_record(kind, {})
    assert (e.value.field, str(e.value)) == ("kind", reason)


@pytest.mark.parametrize("text,value", [
    ("5,8", "5.8"), ("5.8", "5.8"), ("<0,5", None), ("negativo", None),
    (" 140 ", "140"), ("-2,5", "-2.5"), ("+3", "3"),
    ("1.234,5", None), ("1,234.5", None), ("5.8 H", None), ("5,", None), (",5", None),
    ("1e3", None), ("NaN", None), ("", None),
])
def test_lab_value_text(text, value):
    assert parse_lab_value(text) == (Decimal(value) if value else None)


def test_the_printed_text_is_kept():
    lab = parse_record("LAB", LAB_WITH_POTASSIUM("<0,5"))
    assert lab["results"][0]["value_text"] == "<0,5"


def test_a_lab_comes_back_normalized():
    raw = {"taken_on": "2027-01-02", "results": [
        {"test": "OTHER", "value_text": " 5,80 ", "ref_low": "3,5", "ref_high": 6}]}
    assert parse_record("LAB", raw) == {
        "taken_on": "2027-01-02", "lab_name": None, "withdrawn": False, "results": [
        {"test": "OTHER", "label": None, "value_text": "5,80", "unit": None,
         "ref_low": "3.5", "ref_high": "6"}]}


def test_a_plan_comes_back_normalized():
    assert parse_record("PLAN", {"items": [ITEM_A]}) == {
        "items": [{**ITEM_A, "missed_instruction": None}]}


@pytest.mark.parametrize("raw", [{}, {"items": None}])
def test_a_plan_without_its_items_is_refused(raw):
    with pytest.raises(HealthInvalid) as e:
        parse_record("PLAN", raw)
    assert (e.value.field, str(e.value)) == ("items", "REQUIRED")


def test_an_explicitly_empty_plan_is_accepted():
    assert parse_record("PLAN", {"items": []}) == {"items": []}


def test_plan_item_ids_are_unique():
    with pytest.raises(HealthInvalid) as e:
        parse_record("PLAN", {"items": [ITEM_A, ITEM_A]})
    assert e.value.field == "items.1.id"


def test_targets_nobody_set_stay_null():
    assert parse_record("TARGETS", TARGETS) == {
        **TARGETS, "water_ml": None, "bp_call_above": None, "bp_call_below": None,
        "lab_call": [], "foods": None, "doctor_phone": None, "emergency_phone": None}


def test_full_targets_come_back_normalized():
    raw = {
        **TARGETS, "water_ml": 1500,
        "bp_call_above": {"systolic": 170, "diastolic": 100},
        "bp_call_below": {"systolic": 90, "diastolic": 50},
        "lab_call": [{"test": "POTASSIUM", "unit": "mmol/L", "above": "5,5"}],
        "foods": {"avoid": [" food A "]},
        "doctor_phone": "000 111 222", "emergency_phone": "000",
    }
    assert parse_record("TARGETS", raw) == {
        **raw,
        "lab_call": [{"test": "POTASSIUM", "unit": "mmol/L", "above": "5.5", "below": None}],
        "foods": {"allowed": [], "limited": [], "avoid": ["food A"]},
    }


PHONES = ("doctor_phone", "emergency_phone")


def _refused_phone(name, written):
    with pytest.raises(HealthInvalid) as e:
        parse_record("TARGETS", {**TARGETS, name: written})
    return e.value.field, str(e.value)


@pytest.mark.parametrize("name", PHONES)
@pytest.mark.parametrize("written", [
    "0000-1234567", "(0000) 123 4567", "0000 123.45.67", "0001 765 43 21", "0001 - 765 43 21",
    "0002 12 34 56 78", "000 111 222", "5551234", "000 1234567-12", "000 111 222 333",
    "+58 000 1234567", "+58 (000) 123 4567", "+58 100 1234567", "+58 (100) 123 4567",
    "+581001234567", "+33 1 00 11 22 33", "+99 100 111 222 33",
    # The one 0 after a country that people write and nobody dials. It is not counted.
    "+49 (0)176 1234567", "+49(0)1761234567", "+99 (0)100 111 222 33",
    "0099 100 1234567", "0099 (0)100 1234567", "0099 100 111 222 33",
    "00 49 176 1234567", "0049 (0)176 1234567", "00 49 (0)176 1234567", "00 58 (0)100 1234567",
    # The field holds one number, so these digits are part of it.
    "555 1234 12",
])
def test_one_phone_number_is_kept_as_it_was_written(name, written):
    targets = parse_record("TARGETS", {**TARGETS, name: f"  {written}\n"})
    assert targets[name] == written


@pytest.mark.parametrize("name", PHONES)
@pytest.mark.parametrize("empty", [None, "", "  "])
def test_a_phone_nobody_wrote_down_is_null(name, empty):
    assert parse_record("TARGETS", {**TARGETS, name: empty})[name] is None


@pytest.mark.parametrize("written", ["000", "911", "112", "11223", "112233"])
def test_only_an_emergency_number_can_be_short(written):
    assert parse_record(
        "TARGETS", {**TARGETS, "emergency_phone": written})["emergency_phone"] == written
    assert _refused_phone("doctor_phone", written) == ("doctor_phone", "INVALID_PHONE")


@pytest.mark.parametrize("name", PHONES)
@pytest.mark.parametrize("written", [
    # Two numbers.
    "0000 1234567 / 0001 7654321", "0000 1234567, 0001 7654321", "0000 1234567; 0001 7654321",
    "0000 1234567\n0001 7654321", "0000 1234567 o 0001 7654321", "0000 1234567 y 0001 7654321",
    "0000 1234567 - 0001 7654321", "0000 1234567 0001 7654321", "555-1234/555-5678",
    "555 1234 555 5678", "0000 1234567 +99 100 1234567", "0000 1234567 (casa) 0001 7654321",
    # An extension.
    "555 1234 ext. 12", "555 1234 x12", "555 1234 int. 3", "555 1234 #3",
    # Hours and anything else beside the number.
    "0000 123 4567 (24 h)", "0001 765 43 21 (8 a 5)", "555 1234 (24 h)", "000 111 222 (24 h)",
    "0001 765 4321 8 a 5", "000 111 222 24 h", "000 111 222 08:00", "24 h: 0000 1234567",
    "Casa: 0000 1234567", "Horario 0800 - 1700: 0000 1234567", "15-03-2025: 0001 1234567",
    "CI 12.345.678 tel 0001 1234567", "por la tarde", "javascript:x",
    # Too long: 12 digits, 13 after a +, 15 with 00 and a country.
    "0000 123 4567 12", "0100 123 4567 12", "+99 100 111 222 333", "0099 100 111 222 333",
    # A 0 that is not dialed after a country, or a country that does not exist.
    "+58 0100 1234567", "+58 (0100) 123 4567", "+58 0 100 1234567", "+58-0100-1234567",
    "+49 (0)0176 1234567", "0099 0100 1234567", "+0100 123 4567",
    "00 49 (0)0176 1234567", "00 58 0100 1234567", "00-58-0100-1234567", "00 58 (0100) 123 4567",
    "(00) 58 0100 1234567",
    # A + anywhere but in front, no digits, other digits, other signs.
    "(+99) 100 1234567", "00+11", "99+100 1234567", "++99 100 1234567", "+", "()", "- - -",
    "\u0661\u0662\u0663\u0664\u0665\u0666\u0667", "0000\t1234567", "0000\u20131234567",
    # Emergency numbers stand alone.
    "911 171", "911 - 171", "911-171", "911 (171)", "911 / 171", "112 (24 h)", "112 24 h",
    "+112", "12",
])
def test_a_phone_that_is_not_one_number_is_refused(name, written):
    assert _refused_phone(name, written) == (name, "INVALID_PHONE")


@pytest.mark.parametrize("name", PHONES)
@pytest.mark.parametrize("value, reason", [
    (5551234, "INVALID_TYPE"), (["5551234"], "INVALID_TYPE"), ("0" * 121, "TOO_LONG"),
])
def test_a_phone_is_a_short_text(name, value, reason):
    assert _refused_phone(name, value) == (name, reason)


def test_settings_with_an_unmeasured_bottle():
    raw = {"timezone": "America/Bogota", "water_bottle_ml": 2000}
    assert parse_record("SETTINGS", raw) == {
        **raw, "urine_bottle_ml": None, "profile": None, "people": [], "moment_times": None}


def test_unknown_timezone_is_refused():
    with pytest.raises(HealthInvalid):
        parse_record("SETTINGS", {"timezone": "Bogota"})


def test_an_appointment_and_a_note_come_back_normalized():
    assert parse_record("APPOINTMENT", {"on": "2027-02-01", "questions": " diet? "}) == {
        "on": "2027-02-01", "time": None, "doctor": None, "place": None, "questions": "diet?",
        "withdrawn": False}
    assert parse_record("NOTE", {"on": "2027-01-02", "text": "x" * 4000}) == {
        "on": "2027-01-02", "doctor": None, "text": "x" * 4000, "withdrawn": False}


WITHDRAWABLE = {
    "LAB": {"taken_on": "2027-01-02"}, "APPOINTMENT": {"on": "2027-02-01"},
    "NOTE": {"on": "2027-01-02", "text": "x"},
}


@pytest.mark.parametrize("kind", WITHDRAWABLE)
@pytest.mark.parametrize("given, kept", [
    ({}, False), ({"withdrawn": None}, False), ({"withdrawn": False}, False),
    ({"withdrawn": True}, True),
])
def test_a_dated_record_can_be_withdrawn(kind, given, kept):
    assert parse_record(kind, {**WITHDRAWABLE[kind], **given})["withdrawn"] is kept


@pytest.mark.parametrize("kind", WITHDRAWABLE)
@pytest.mark.parametrize("value", [1, "true", []])
def test_withdrawn_is_a_boolean(kind, value):
    with pytest.raises(HealthInvalid) as e:
        parse_record(kind, {**WITHDRAWABLE[kind], "withdrawn": value})
    assert (e.value.field, str(e.value)) == ("withdrawn", "INVALID_TYPE")


@pytest.mark.parametrize("kind, raw", [
    ("DAY", {}), ("PLAN", {"items": []}), ("TARGETS", TARGETS),
    ("SETTINGS", {"timezone": "America/Bogota"}),
])
def test_other_kinds_are_never_withdrawn(kind, raw):
    with pytest.raises(HealthInvalid) as e:
        parse_record(kind, {**raw, "withdrawn": True})
    assert (e.value.field, str(e.value)) == ("withdrawn", "UNKNOWN_FIELD")


def _target(**extra):
    return {**TARGETS, **extra}


def _call(**entry):
    return _target(lab_call=[{"test": "SODIUM", "unit": "mmol/L", "above": 150, **entry}])


def _result(**entry):
    return {"taken_on": "2027-01-02", "results": [{**RESULT, **entry}]}


@pytest.mark.parametrize("kind,raw,field,reason", [
    ("PLAN", [], "plan", "INVALID_TYPE"),
    ("PLAN", {"diagnosis": "x"}, "diagnosis", "UNKNOWN_FIELD"),
    ("PLAN", {"k" * 500: 1}, "k" * 64, "UNKNOWN_FIELD"),
    ("PLAN", {"items": [{**ITEM_A, "extra": 1}]}, "items.0.extra", "UNKNOWN_FIELD"),
    ("PLAN", {"items": [{**ITEM_A, "id": "x" * 65}]}, "items.0.id", "TOO_LONG"),
    ("PLAN", {"items": [{**ITEM_A, "name": " "}]}, "items.0.name", "REQUIRED"),
    ("PLAN", {"items": [{**ITEM_A, "dose": None}]}, "items.0.dose", "REQUIRED"),
    ("PLAN", {"items": [{**ITEM_A, "dose": "x" * 121}]}, "items.0.dose", "TOO_LONG"),
    ("PLAN", {"items": [{**ITEM_A, "moment": "SNACK"}]}, "items.0.moment", "INVALID_CHOICE"),
    ("PLAN", {"items": [ITEM_A] * 41}, "items", "TOO_MANY"),
    ("TARGETS", {"set_on": "2027-01-02"}, "set_by", "REQUIRED"),
    ("TARGETS", {"set_by": "Dr. Example"}, "set_on", "REQUIRED"),
    ("TARGETS", _target(set_on="20270102"), "set_on", "INVALID_DATE"),
    ("TARGETS", _target(set_on="2027-02-30"), "set_on", "INVALID_DATE"),
    ("TARGETS", _target(water_ml=1.5), "water_ml", "INVALID_TYPE"),
    ("TARGETS", _target(bp_call_above={"systolic": 170}), "bp_call_above.diastolic", "REQUIRED"),
    ("TARGETS", _target(bp_call_below={"diastolic": 50}), "bp_call_below.systolic", "REQUIRED"),
    ("TARGETS", _call(test="OTHER"), "lab_call.0.test", "INVALID_CHOICE"),
    ("TARGETS", _call(unit=None), "lab_call.0.unit", "REQUIRED"),
    ("TARGETS", _call(above=None), "lab_call.0", "REQUIRED"),
    ("TARGETS", _call(above=5.5), "lab_call.0.above", "INVALID_TYPE"),
    ("TARGETS", _call(below=True), "lab_call.0.below", "INVALID_TYPE"),
    ("TARGETS", _call(above="high"), "lab_call.0.above", "INVALID_NUMBER"),
    ("TARGETS", _target(foods={"other": []}), "foods.other", "UNKNOWN_FIELD"),
    ("TARGETS", _target(foods={"avoid": ["x"] * 101}), "foods.avoid", "TOO_MANY"),
    ("TARGETS", _target(foods={"avoid": [None]}), "foods.avoid.0", "REQUIRED"),
    ("SETTINGS", {}, "timezone", "REQUIRED"),
    ("SETTINGS", {"timezone": "Bogota"}, "timezone", "UNKNOWN_TIME_ZONE"),
    ("SETTINGS", {"timezone": "America/Bogota", "urine_bottle_ml": 0},
     "urine_bottle_ml", "OUT_OF_RANGE"),
    ("LAB", {"results": []}, "taken_on", "REQUIRED"),
    ("LAB", _result(test="IRON"), "results.0.test", "INVALID_CHOICE"),
    ("LAB", _result(value_text=None), "results.0.value_text", "REQUIRED"),
    ("LAB", _result(value_text=140), "results.0.value_text", "INVALID_TYPE"),
    ("LAB", _result(value_text="x" * 65), "results.0.value_text", "TOO_LONG"),
    ("LAB", _result(ref_low=3.5), "results.0.ref_low", "INVALID_TYPE"),
    ("LAB", _result(ref_high=False), "results.0.ref_high", "INVALID_TYPE"),
    ("LAB", _result(ref_high=10 ** 5000), "results.0.ref_high", "TOO_LONG"),
    ("LAB", _result(ref_low="6", ref_high="5,1"), "results.0.ref_low", "ABOVE_REF_HIGH"),
    ("LAB", {"taken_on": "2027-01-02", "results": [RESULT] * 61}, "results", "TOO_MANY"),
    ("APPOINTMENT", {}, "on", "REQUIRED"),
    ("APPOINTMENT", {"on": "2027-02-01", "time": "9:00"}, "time", "INVALID_TIME"),
    ("APPOINTMENT", {"on": "2027-02-01", "place": "x" * 121}, "place", "TOO_LONG"),
    ("NOTE", {"on": "2027-01-02"}, "text", "REQUIRED"),
    ("NOTE", {"on": "2027-01-02", "text": "x" * 4001}, "text", "TOO_LONG"),
])
def test_refusals_carry_a_static_reason(kind, raw, field, reason):
    with pytest.raises(HealthInvalid) as e:
        parse_record(kind, raw)
    assert (e.value.field, e.value.reason) == (field, reason)
    assert str(e.value) == reason


def test_values_at_the_limit_are_accepted():
    plan = parse_record("PLAN", {"items": [{**ITEM_A, "id": str(n)} for n in range(40)]})
    lab = parse_record("LAB", {"taken_on": "2027-01-02", "results": [RESULT] * 60})
    targets = parse_record("TARGETS", _target(foods={"allowed": ["x" * 120] * 100}))
    assert (len(plan["items"]), len(lab["results"]), len(targets["foods"]["allowed"])) == (
        40, 60, 100)


@pytest.mark.parametrize("text", [
    "1,234", "250.000", "-1,234", "+12.500", "100,000", "00,123",
])
def test_a_value_that_could_be_thousands_or_decimals_is_not_read(text):
    assert parse_lab_value(text) is None


@pytest.mark.parametrize("text,value", [
    ("0,123", "0.123"), ("-0,123", "-0.123"), ("5,85", "5.85"), ("5,8", "5.8"),
    ("1234,567", "1234.567"), ("1,2345", "1.2345"), ("1234", "1234"),
])
def test_a_value_with_one_reading_is_still_a_number(text, value):
    assert parse_lab_value(text) == Decimal(value)


@pytest.mark.parametrize("kind,raw,field", [
    ("LAB", _result(ref_low="1,234"), "results.0.ref_low"),
    ("LAB", _result(ref_high="250.000"), "results.0.ref_high"),
    ("TARGETS", _call(above="1,234"), "lab_call.0.above"),
    ("TARGETS", _call(below="250.000"), "lab_call.0.below"),
])
def test_an_ambiguous_limit_is_refused_not_dropped(kind, raw, field):
    with pytest.raises(HealthInvalid) as e:
        parse_record(kind, raw)
    assert (e.value.field, str(e.value)) == (field, "INVALID_NUMBER")


def _pressures(above, below):
    return _target(
        bp_call_above=dict(zip(("systolic", "diastolic"), above)),
        bp_call_below=dict(zip(("systolic", "diastolic"), below)),
    )


@pytest.mark.parametrize("raw,field", [
    (_call(above="140", below="150"), "lab_call.0.below"),
    (_pressures((170, 100), (170, 50)), "bp_call_below.systolic"),
    (_pressures((170, 100), (180, 50)), "bp_call_below.systolic"),
    (_pressures((170, 100), (90, 100)), "bp_call_below.diastolic"),
    (_pressures((170, 100), (90, 110)), "bp_call_below.diastolic"),
])
def test_inverted_call_limits_are_refused(raw, field):
    with pytest.raises(HealthInvalid) as e:
        parse_record("TARGETS", raw)
    assert (e.value.field, str(e.value)) == (field, "LIMITS_CROSSED")


def test_call_limits_that_do_not_cross_are_accepted():
    lab = parse_record("TARGETS", _call(above="150", below="150"))["lab_call"]
    assert (lab[0]["above"], lab[0]["below"]) == ("150", "150")
    pressures = parse_record("TARGETS", _pressures((170, 100), (169, 99)))
    assert pressures["bp_call_below"] == {"systolic": 169, "diastolic": 99}


def test_the_plan_moments_in_order_of_the_day():
    assert PLAN_MOMENTS == (
        "BREAKFAST", "MIDDAY", "LUNCH", "EVENING_18", "DINNER", "NIGHT", "NOT_DAILY")


@pytest.mark.parametrize("moment", ["MIDDAY", "DINNER", "NOT_DAILY"])
def test_a_plan_item_can_be_at_midday_or_dinner_or_not_daily(moment):
    plan = parse_record("PLAN", {"items": [{**ITEM_A, "moment": moment}]})
    assert plan["items"][0]["moment"] == moment


def test_calcium_is_a_test_and_can_have_a_call_limit():
    result = {"test": "CALCIUM", "value_text": "2,4", "unit": "mmol/L"}
    assert parse_record("LAB", _result(**result))["results"][0]["test"] == "CALCIUM"
    calls = parse_record("TARGETS", _call(test="CALCIUM", unit="mg/dL", above="10,5"))
    assert calls["lab_call"][0]["test"] == "CALCIUM"


# --- settings: profile, people and moment times ------------------------------------
CARE = {"kind": "CARE", "label": "An example condition"}


def settings(**over):
    return parse_record("SETTINGS", {"timezone": "America/Bogota", **over})


def refused_settings(**over):
    with pytest.raises(HealthInvalid) as e:
        settings(**over)
    return e.value.field, str(e.value)


def test_the_care_sections():
    assert CARE_SECTIONS == ("WATER", "URINE", "MEALS", "LIMITS", "EXPLANATION")


@pytest.mark.parametrize("raw, kept", [
    ({"kind": "STANDARD"}, {}),
    ({"kind": "STANDARD", "doctor": " Dr X ", "sections": []}, {"doctor": "Dr X"}),
    ({"kind": "PREGNANCY"}, {}),
    ({"kind": "PREGNANCY", "due_date": "2027-05-07", "sections": ["EXPLANATION"]},
     {"due_date": "2027-05-07", "sections": ["EXPLANATION"]}),
    ({**CARE, "label": "x" * 60, "doctor": "y" * 40, "sections": list(CARE_SECTIONS)},
     {"label": "x" * 60, "doctor": "y" * 40, "sections": list(CARE_SECTIONS)}),
])
def test_a_profile_comes_back_normalized(raw, kept):
    assert settings(profile=raw)["profile"] == {
        "kind": raw["kind"], "label": None, "doctor": None, "due_date": None, "sections": [],
        **kept}


@pytest.mark.parametrize("profile, field", [
    ({**CARE, "due_date": "2027-05-07"}, "due_date"),
    ({"kind": "STANDARD", "due_date": "2027-05-07"}, "due_date"),
    ({"kind": "PREGNANCY", "label": "x"}, "label"),
    ({"kind": "STANDARD", "label": "x"}, "label"),
    ({"kind": "STANDARD", "sections": ["WATER"]}, "sections"),
])
def test_profile_fields_belong_to_their_kind(profile, field):
    assert refused_settings(profile=profile) == (f"profile.{field}", "NOT_FOR_KIND")


@pytest.mark.parametrize("over, field, reason", [
    ({"sections": ["WATER", "SLEEP"]}, "profile.sections.1", "INVALID_CHOICE"),
    ({"sections": ["WATER", "WATER"]}, "profile.sections.1", "DUPLICATE"),
    ({"sections": ["WATER"] * 6}, "profile.sections", "TOO_MANY"),
    ({"label": None}, "profile.label", "REQUIRED"),
    ({"label": "  "}, "profile.label", "REQUIRED"),
])
def test_care_refuses_unknown_or_repeated_sections(over, field, reason):
    assert refused_settings(profile={**CARE, **over}) == (field, reason)


@pytest.mark.parametrize("profile, field, reason", [
    ([], "profile", "INVALID_TYPE"),
    ({}, "profile.kind", "REQUIRED"),
    ({"kind": "OTHER"}, "profile.kind", "INVALID_CHOICE"),
    ({**CARE, "weeks": 3}, "profile.weeks", "UNKNOWN_FIELD"),
    ({**CARE, "label": "x" * 61}, "profile.label", "TOO_LONG"),
    ({**CARE, "doctor": "x" * 41}, "profile.doctor", "TOO_LONG"),
    ({"kind": "PREGNANCY", "due_date": "2027-02-30"}, "profile.due_date", "INVALID_DATE"),
])
def test_a_profile_is_refused_by_field(profile, field, reason):
    assert refused_settings(profile=profile) == (field, reason)


LUZ = {"person_id": "PSN-00002", "name": "Luz"}


def test_people_come_back_normalized():
    people = [{"person_id": " PSN-00001 ", "name": "x" * 40}, {**LUZ, "name": " Luz "}]
    assert settings(people=people)["people"] == [
        {"person_id": "PSN-00001", "name": "x" * 40}, LUZ]
    ten = [{**LUZ, "person_id": str(n)} for n in range(10)]
    assert len(settings(people=ten)["people"]) == 10


@pytest.mark.parametrize("people, field, reason", [
    ({}, "people", "INVALID_TYPE"),
    ([LUZ] * 11, "people", "TOO_MANY"),
    ([LUZ, LUZ], "people.1.person_id", "DUPLICATE"),
    ([{"name": "Luz"}], "people.0.person_id", "REQUIRED"),
    ([{"person_id": "PSN-00002"}], "people.0.name", "REQUIRED"),
    ([{**LUZ, "name": "x" * 41}], "people.0.name", "TOO_LONG"),
    ([{**LUZ, "phone": "0"}], "people.0.phone", "UNKNOWN_FIELD"),
])
def test_people_are_refused_by_field(people, field, reason):
    assert refused_settings(people=people) == (field, reason)


def test_moment_times_keep_the_order_of_the_day_and_only_what_was_said():
    times = settings(moment_times={"NIGHT": "22:00", "LUNCH": None, "BREAKFAST": "08:00"})
    assert list(times["moment_times"].items()) == [("BREAKFAST", "08:00"), ("NIGHT", "22:00")]
    for nothing in (None, {}, {"LUNCH": None}):
        assert settings(moment_times=nothing)["moment_times"] is None


def test_moment_times_reject_not_daily():
    assert refused_settings(moment_times={"NOT_DAILY": "08:00"}) == (
        "moment_times.NOT_DAILY", "UNKNOWN_FIELD")
    assert refused_settings(moment_times={"LUNCH": "1pm"}) == (
        "moment_times.LUNCH", "INVALID_TIME")
    assert refused_settings(moment_times=[]) == ("moment_times", "INVALID_TYPE")
