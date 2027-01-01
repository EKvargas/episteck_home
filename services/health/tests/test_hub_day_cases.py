"""What the service says to a form, in ``health-day-cases.json``: the Hub's fake service must
say the same.

``payloads`` are days as a form could send them, each with the refusal or with what the service
keeps of it: one for every rule of ``app/domain/day.py``. ``views`` are days read back after
some saves. A new rule needs a case here. To accept a change on purpose, run this file with
``UPDATE_HUB_FIXTURE=1`` and commit the JSON.
"""
from __future__ import annotations

import json
import os
from collections.abc import Callable
from pathlib import Path

import pytest

from tests.test_hub_fixture import (
    PERSON, TODAY, Person, added, care, pressure, standard, taken)

CASES = Path(__file__).parents[3] / "apps/home-hub/test-support/health-day-cases.json"

PILL = {"state": "TAKEN", "time": "08:05"}
NIGHT = pressure(121, 79, "NIGHT", "21:30")
FULL_DAY = {
    "doses": {"a": PILL, "b": {"state": "SKIPPED"}, "x": {"state": "TAKEN"}},
    "bp": [pressure(121, 79), {"moment": "NIGHT", "systolic": 119, "diastolic": 78}],
    "water": {"opening_ml": 2000, "closing_ml": 800, "refills_left_ml": [500], "other_ml": 200,
              "other_text": " Jugo "},
    "urine": {"voids": [{"fill": "FULL", "time": "07:00"}, {"fill": "HALF"}], "elsewhere": 1},
    "meals": {"BREAKFAST": "Pan", "LUNCH": "Arroz", "DINNER": "", "OTHER": "Fruta"},
    "symptoms": {"flags": ["SWELLING", "DIZZINESS", "SWELLING"], "text": "Por la tarde"},
    "weight_g": 70500,
}
HIGHEST = {
    "bp": [{"moment": "NIGHT", "systolic": 300, "diastolic": 200, "pulse": 250, "time": "23:59"}],
    "water": {"opening_ml": 10000, "closing_ml": 10000, "refills_left_ml": [10000] * 10,
              "other_ml": 10000},
    "urine": {"voids": [{"fill": "FULL"}] * 30, "elsewhere": 30},
    "symptoms": {"flags": ["NAUSEA"] * 10},
    "weight_g": 300000,
}
LOWEST = {
    "bp": [{"moment": "NIGHT", "systolic": 50, "diastolic": 20, "pulse": 20, "time": "00:00"}],
    "water": {"opening_ml": 0, "closing_ml": 0, "refills_left_ml": [], "other_ml": 0},
    "urine": {"voids": [], "elsewhere": 0},
    "weight_g": 20000,
}


def dose(**fields: object) -> dict:
    return {"doses": {"a": {**PILL, **fields}}}


def reading(**fields: object) -> dict:
    return {"bp": [{**pressure(121, 79), **fields}]}


def void(**fields: object) -> dict:
    return {"urine": {"voids": [{"fill": "FULL", **fields}]}}


def water(**fields: object) -> dict:
    return {"water": fields}


PAYLOADS: dict[str, object] = {
    # --- the day
    "a full day": FULL_DAY,
    "an empty day": {},
    "every section null": dict.fromkeys(FULL_DAY),
    "the highest numbers": HIGHEST,
    "the lowest numbers": LOWEST,
    "no payload": None,
    "a list as payload": [],
    "an unknown section": {"sleep": 8},
    "a very long name of a section": {"s" * 70: 8},
    # --- doses
    "doses as a list": {"doses": []},
    "41 doses": {"doses": {f"p{number}": PILL for number in range(41)}},
    "40 doses of nobody": {"doses": {f"p{number}": PILL for number in range(40)}},
    "a dose without an id": {"doses": {"": PILL}},
    "a dose with a very long id": {"doses": {"p" * 65: PILL}},
    "a dose of nobody with the longest id": {"doses": {"p" * 64: PILL}},
    "a dose that is null": {"doses": {"a": None}},
    "a dose with its name": dose(name="Pastilla a"),
    "a dose without a state": {"doses": {"a": {"time": "08:05"}}},
    "a dose sent back as unmarked": dose(state="UNMARKED"),
    "a dose at 8:05": dose(time="8:05"),
    "a dose at 24:00": dose(time="24:00"),
    "a dose at no time": dose(time=None),
    "a pill of nobody": {"doses": {"q": PILL}},
    # --- pressure
    "pressure as an object": {"bp": pressure(121, 79)},
    "no pressure": {"bp": []},
    "three pressures": {"bp": [pressure(121, 79), NIGHT, NIGHT]},
    "a pressure that is null": {"bp": [None]},
    "a pressure with an unknown field": reading(arm="LEFT"),
    "a pressure without a moment": reading(moment=None),
    "a pressure at noon": reading(moment="NOON"),
    "two pressures of one night": {"bp": [NIGHT, NIGHT]},
    "a systolic as text": reading(systolic="121"),
    "a systolic that is not whole": reading(systolic=121.5),
    "a systolic too high": reading(systolic=301),
    "a systolic too low": reading(systolic=49, diastolic=30),
    "a diastolic as text": reading(diastolic="79"),
    "a diastolic too high": reading(systolic=300, diastolic=201),
    "a diastolic too low": reading(diastolic=19),
    "a diastolic as high as the systolic": reading(diastolic=121),
    "a pulse as text": reading(pulse="70"),
    "a pulse too high": reading(pulse=251),
    "a pulse too low": reading(pulse=19),
    "a pressure at 9 p. m.": reading(time="9 p. m."),
    "a pressure with a systolic alone": {"bp": [{"moment": "MORNING", "systolic": 121}]},
    # --- water
    "water as a number": {"water": 1200},
    "water sent back with its total": water(
        opening_ml=2000, closing_ml=800, total={"ml": 1200, "status": "COMPLETE"}),
    "nothing written about water": water(),
    "no refills": water(opening_ml=2000, refills_left_ml=None),
    "an opening as text": water(opening_ml="2000"),
    "an opening as a yes": water(opening_ml=True),
    "an opening too high": water(opening_ml=10001),
    "a closing below 0": water(opening_ml=2000, closing_ml=-1),
    "a closing as text": water(closing_ml=""),
    "refills as a number": water(refills_left_ml=500),
    "11 refills": water(refills_left_ml=[0] * 11),
    "a refill nobody measured": water(opening_ml=2000, closing_ml=800, refills_left_ml=[None]),
    "a refill as text": water(refills_left_ml=[500, "500"]),
    "a refill too high": water(refills_left_ml=[10001]),
    "another drink as text": water(other_ml="200"),
    "another drink too high": water(other_ml=10001),
    "the name of a drink as a number": water(other_text=200),
    "the name of a drink too long": water(other_text="a" * 1001),
    "the name of a drink as long as it may be": water(other_text=f" {'a' * 1000} "),
    "the name of a drink with half an emoji": water(other_text="Jugo \ud83e"),
    "a closing above the opening": water(opening_ml=800, closing_ml=2000),
    "a closing 1 ml above the opening": water(opening_ml=800, closing_ml=801),
    "a closing as high as the opening": water(opening_ml=800, closing_ml=800),
    "a closing above the opening and too little else": water(
        opening_ml=800, closing_ml=2000, other_ml=1199),
    "a closing that another drink explains": water(
        opening_ml=800, closing_ml=2000, other_ml=1200),
    "a closing that an unmeasured drink may explain": water(
        opening_ml=800, closing_ml=2000, other_text="Jugo"),
    "a closing that a refill may explain": water(
        opening_ml=800, closing_ml=2000, refills_left_ml=[500]),
    # --- urine
    "urine as a list": {"urine": []},
    "urine sent back with its total": {
        "urine": {"voids": [], "total": {"ml": None, "count": 0, "status": "NO_DATA"}}},
    "no list of voids": {"urine": {"voids": None}},
    "voids as a number": {"urine": {"voids": 3}},
    "31 voids": {"urine": {"voids": [{"fill": "FULL"}] * 31}},
    "a void that is text": {"urine": {"voids": ["FULL"]}},
    "a void with an unknown field": void(ml=500),
    "a void without how full": void(fill=None),
    "a void that is empty": void(fill="EMPTY"),
    "a void at 7:00": void(time="7:00"),
    "elsewhere as text": {"urine": {"elsewhere": "1"}},
    "elsewhere too often": {"urine": {"elsewhere": 31}},
    "elsewhere below 0": {"urine": {"elsewhere": -1}},
    # --- meals
    "meals as text": {"meals": "Pan"},
    "an unknown meal": {"meals": {"SNACK": "Pan"}},
    "a meal that is null": {"meals": {"BREAKFAST": "Pan", "LUNCH": None}},
    "a meal as a list": {"meals": {"LUNCH": ["Arroz"]}},
    "a meal too long": {"meals": {"LUNCH": "a" * 1001}},
    # --- symptoms
    "symptoms as a list": {"symptoms": ["SWELLING"]},
    "symptoms with an unknown field": {"symptoms": {"pain": 3}},
    "no list of flags": {"symptoms": {"flags": None, "text": " Un momento "}},
    "flags as text": {"symptoms": {"flags": "SWELLING"}},
    "11 flags": {"symptoms": {"flags": ["SWELLING"] * 11}},
    "a flag that is null": {"symptoms": {"flags": [None]}},
    "an unknown flag": {"symptoms": {"flags": ["SWELLING", "PAIN"]}},
    "the text of symptoms as a number": {"symptoms": {"text": 1}},
    "the text of symptoms too long": {"symptoms": {"text": "a" * 1001}},
    # --- weight
    "a weight as text": {"weight_g": "70500"},
    "a weight that is not whole": {"weight_g": 70500.5},
    "a weight in kilos": {"weight_g": 70},
    "a weight too low": {"weight_g": 19999},
    "a weight too high": {"weight_g": 300001},
}

# What is saved, in order, and then the day that is read.
Saves = list[tuple[str, dict]]
VIEWS: dict[str, tuple[Callable[[Person], dict], Saves, str]] = {
    "a day nobody saved": (standard, [], "2027-01-12"),
    "a day nobody saved, with the pills of that time": (care, [], "2027-01-07"),
    "the first save of a past day": (
        care, [("2027-01-07", {"doses": taken("z", "22:00")})], "2027-01-07"),
    "a pill that is not daily, marked today": (
        care, [(TODAY, {"doses": taken("x", "10:00")})], TODAY),
    "the same mark cleared": (
        care, [(TODAY, {"doses": taken("x", "10:00")}), (TODAY, {})], TODAY),
    "the same mark on an earlier day, seen today": (
        care, [("2027-01-13", {"doses": taken("x")})], TODAY),
    "a pill of the plan before, marked": (
        care, [("2027-01-12", {"doses": taken("az")})], "2027-01-12"),
    "that mark cleared": (
        care, [("2027-01-12", {"doses": taken("az")}), ("2027-01-12", {"doses": taken("a")})],
        "2027-01-12"),
    "a pill that came into the list after the last save": (added, [], "2027-01-14"),
    "that pill, marked": (
        added, [("2027-01-14", {"doses": taken("an")})], "2027-01-14"),
}


def said(person: Person, payload: object) -> dict:
    """The refusal, or what the service keeps of the payload."""
    response = person.proposed("DAY", payload, TODAY, 1)
    body = response.json()
    if response.status_code == 200:
        return {"kept": body["payload"]}
    assert (response.status_code, body["detail"]) == (422, "INVALID_FIELD"), body
    return {"refused": {"field": body["field"], "reason": body["reason"]}}


def read_back(person: Person, saves: Saves, day: str) -> dict:
    for on, payload in saves:
        person.save("DAY", payload, on, person.get(f"days/{on}")["version"])
    view = person.get(f"days/{day}")
    # The Hub's fake has its own person and clock.
    return {name: value for name, value in view.items() if not name.startswith("saved_")}


@pytest.fixture(scope="module")
def cases(tmp_path_factory) -> dict:
    def new(records: Callable[[Person], dict]) -> Person:
        person = Person(tmp_path_factory.mktemp("person"), saved_by=PERSON)
        records(person)
        return person

    patient = new(care)
    return {
        "payloads": [
            {"name": name, "payload": payload, **said(patient, payload)}
            for name, payload in PAYLOADS.items()
        ],
        "views": [
            {"name": name, "person": records.__name__,
             "saves": [{"day": on, "payload": payload} for on, payload in saves],
             "day": day, "view": read_back(new(records), saves, day)}
            for name, (records, saves, day) in VIEWS.items()
        ],
    }


def test_the_day_cases_are_what_the_service_answers(cases):
    if os.environ.get("UPDATE_HUB_FIXTURE") == "1":
        CASES.write_text(json.dumps(cases, indent=1) + "\n", encoding="utf-8", newline="\n")
    assert json.loads(CASES.read_text(encoding="utf-8")) == cases


def test_the_cases_say_both_yes_and_no(cases):
    answers = {case["name"]: case for case in cases["payloads"]}
    assert set(answers["a full day"]["kept"]) == set(FULL_DAY)
    reasons = {case["refused"]["reason"] for case in answers.values() if "refused" in case}
    assert reasons == {
        "INVALID", "UNKNOWN_FIELD", "INVALID_TYPE", "TOO_MANY", "INVALID_ID", "REQUIRED",
        "INVALID_CHOICE", "INVALID_TIME", "UNKNOWN_ITEM", "DUPLICATE", "OUT_OF_RANGE",
        "NOT_BELOW_SYSTOLIC", "TOO_LONG", "INVALID_TEXT", "NEGATIVE_TOTAL",
    }
