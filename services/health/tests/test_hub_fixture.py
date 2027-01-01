"""The answers the Hub's own tests are built on, in ``health-fixture.json``.

Three synthetic people behind the real REST adapter. A change in what the service answers
fails here first, and then in the Hub's tests, before it can reach a screen. To accept a
change on purpose, run this file with ``UPDATE_HUB_FIXTURE=1`` and commit the JSON.
"""
from __future__ import annotations

import itertools
import json
import os
import uuid
from collections import Counter
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from app.api import create_app
from app.domain.records import CALL_TESTS, CARE_SECTIONS, DAILY_MOMENTS, NOT_DAILY
from app.domain.story import PICTURES
from app.service import HealthService
from app.store.repo import HealthRepository
from tests.support import OK, SETTINGS, FakeAuthorizer

FIXTURE = Path(__file__).parents[3] / "apps/home-hub/test-support/health-fixture.json"

PERSON, LUZ = "PSN-00001", "PSN-00002"
WEEK = ("2027-01-09", "2027-01-15")
TODAY = WEEK[1]


def at(day: int, hour: int, minute: int = 0) -> datetime:
    """A moment of January 2027 in Bogota, which is five hours behind UTC."""
    return datetime(2027, 1, day, hour, minute, tzinfo=timezone.utc) + timedelta(hours=5)


def counted_ids() -> SimpleNamespace:
    """A ``uuid`` module whose ids count up: every run gives the same ones."""
    numbers = itertools.count(1)
    return SimpleNamespace(uuid4=lambda: uuid.UUID(int=next(numbers), version=4))


BY_FORM = ("DAY", "QUESTION", "SETTINGS")  # the agent writes the other kinds


class Person:
    """One person's records behind the REST adapter, on a clock the test moves."""

    def __init__(self, folder: Path, saved_by: str) -> None:
        self.now = at(4, 8)
        home = FakeAuthorizer()
        home.grants[OK] = (saved_by, {"VIEW", "CREATE", "UPDATE", "MANAGE"})
        repo = HealthRepository(str(folder / "health.db"))
        self._service = HealthService(repo, home, lambda: self.now)
        self._client = TestClient(
            create_app(self._service), headers={"X-Episteck-Delegation": OK})

    def get(self, path: str, **params: str) -> dict:
        response = self._client.get(f"/people/{PERSON}/{path}", params=params)
        assert response.status_code == 200, response.text
        return response.json()

    def proposed(self, kind: str, payload: object, key: str | None, base: int) -> Response:
        """The answer to a proposal, refused or not."""
        body = {"kind": kind, "key": key, "base_version": base, "payload": payload}
        # Escaped, as a browser sends it: half an emoji has no other way onto the wire.
        return self._client.post(
            f"/people/{PERSON}/drafts", content=json.dumps(body),
            headers={"Content-Type": "application/json"})

    def propose(self, kind: str, payload: dict, key: str | None = None, base: int = 0) -> dict:
        response = self.proposed(kind, payload, key, base)
        assert response.status_code == 200, response.text
        return response.json()

    def save(self, kind: str, payload: dict, key: str | None = None, base: int = 0) -> str:
        """Save a record as the family or the agent does, and return its key."""
        if kind not in BY_FORM:
            draft = self._service.propose(
                OK, PERSON, kind, key, base, payload, "AGENT_CHAT")
            return self._service.confirm(OK, PERSON, kind, draft["draft_id"])["key"]
        draft_id = self.propose(kind, payload, key, base)["draft_id"]
        response = self._client.post(
            f"/people/{PERSON}/drafts/{draft_id}/confirm", json={"kind": kind})
        assert response.status_code == 200, response.text
        return response.json()["key"]

    def save_day(self, day: int, payload: dict, hour: int = 21) -> None:
        self.now = at(day, hour)
        self.save("DAY", payload, key=f"2027-01-{day:02}")

    def answers(self, entered: dict) -> dict:
        """Every read of the screens, and the draft of today with ``entered`` added."""
        self.now = at(15, 12, 30)
        day = self.get("days/today")
        return {
            "summary": self.get("summary"),
            "day": day,
            "days": self.get("days", start=WEEK[0], end=WEEK[1]),
            "labs": self.get("records/LAB"),
            "appointments": self.get("records/APPOINTMENT"),
            "notes": self.get("records/NOTE"),
            "draft": self.propose(
                "DAY", {**day["payload"], **entered}, TODAY, day["version"]),
        }


# --- synthetic records -------------------------------------------------------------
def pill(letter: str, moment: str, **over) -> dict:
    return {"id": letter, "name": f"Pastilla {letter}", "dose": "1 tableta",
            "moment": moment, **over}


def taken(letters: str, time: str | None = None) -> dict:
    return {letter: {"state": "TAKEN", "time": time} for letter in letters}


def pressure(systolic: int, diastolic: int, moment: str = "MORNING", time: str = "08:10") -> dict:
    return {"moment": moment, "systolic": systolic, "diastolic": diastolic, "pulse": 70,
            "time": time}


# test: (unit, printed low, printed high)
PRINTED = {
    "POTASSIUM": ("mmol/L", "3,5", "5,1"), "SODIUM": ("mmol/L", "135", "145"),
    "CREATININE": ("mg/dL", "0,7", "1,3"), "UREA": ("mg/dL", "15", "45"),
    "PHOSPHORUS": ("mg/dL", "2,5", "4,5"), "CALCIUM": ("mg/dL", "8,5", "10,5"),
    "HEMOGLOBIN": ("g/dL", "12", "17"),
}


def report(taken_on: str, *extra: dict, **values: str) -> dict:
    results = [
        {"test": test, "value_text": value,
         **dict(zip(("unit", "ref_low", "ref_high"), PRINTED[test]))}
        for test, value in values.items()
    ]
    return {"taken_on": taken_on, "lab_name": "Laboratorio de ejemplo",
            "results": [*results, *extra]}


def standard(person: Person, **settings) -> dict:
    """Two daily pills, pressure, weight, one report and one appointment."""
    person.save("SETTINGS", {**SETTINGS, **settings})
    person.save("PLAN", {"items": [pill("a", "BREAKFAST"), pill("b", "NIGHT")]})
    person.save("APPOINTMENT", {"on": "2027-01-20", "time": "09:00", "doctor": "Dr X"})
    person.save_day(13, {"doses": taken("ab"), "bp": [pressure(119, 78)], "weight_g": 70400})
    person.save("LAB", report("2027-01-11", POTASSIUM="4,8", HEMOGLOBIN="14,0"))
    person.save_day(14, {"doses": taken("a"), "bp": [pressure(123, 80)]})
    person.save_day(15, {"doses": taken("a", "08:05"), "bp": [pressure(121, 79)],
                         "weight_g": 70500}, hour=9)
    return person.answers({"symptoms": {"flags": ["DIZZINESS"], "text": "Un momento"}})


def pregnancy(person: Person) -> dict:
    return standard(person, profile={
        "kind": "PREGNANCY", "due_date": "2027-05-07", "sections": ["EXPLANATION"]})


DAILY = [
    pill("a", "BREAKFAST"), pill("b", "BREAKFAST"),
    pill("c", "BREAKFAST", missed_instruction="Llamar antes de darla tarde."),
    pill("d", "MIDDAY"), pill("e", "LUNCH"), pill("f", "EVENING_18"), pill("g", "DINNER"),
    pill("h", "NIGHT"),
]
WEEKLY = {"id": "x", "name": "Medicina x", "dose": "1 dosis", "moment": NOT_DAILY}


def care_settings(person: Person) -> None:
    person.save("SETTINGS", {
        **SETTINGS,
        "profile": {"kind": "CARE", "label": "Una condición de ejemplo",
                    "doctor": "el médico de cabecera", "sections": list(CARE_SECTIONS)},
        "people": [{"person_id": PERSON, "name": "Persona a"},
                   {"person_id": LUZ, "name": "Luz"}],
        "moment_times": dict(zip(
            DAILY_MOMENTS, ("08:00", "12:00", "13:00", "18:00", "20:00", "22:00"))),
    })
    person.save("TARGETS", {  # no water limit, so that the screens have one missing
        "set_by": "Dr X", "set_on": "2027-01-04",
        "bp_call_above": {"systolic": 150, "diastolic": 95},
        "lab_call": [{"test": "POTASSIUM", "unit": "mmol/L", "above": "5,5"}],
        "foods": {"allowed": ["Alimento a"], "limited": ["Alimento b"],
                  "avoid": ["Alimento c"]},
        "doctor_phone": "000 111 222", "emergency_phone": "000",
    })


def care_records(person: Person) -> None:
    person.save("LAB", report(
        "2026-10-05", POTASSIUM="4,8", CREATININE="1,0", UREA="30", HEMOGLOBIN="14,0"))
    person.save("LAB", report(
        "2026-11-09", POTASSIUM="5,0", SODIUM="140", CALCIUM="9,5", PHOSPHORUS="3,5"))
    unreadable = {"test": "OTHER", "label": "Prueba x", "value_text": "<0,5", "unit": "mg/L",
                  "ref_high": "5"}
    person.save("LAB", report(
        "2026-12-07", unreadable, POTASSIUM="5,1", SODIUM="150", CREATININE="1,0"))
    person.save("APPOINTMENT", {"on": "2026-12-10", "time": "10:00", "doctor": "Dr X"})
    person.save("APPOINTMENT", {
        "on": "2027-01-20", "time": "09:00", "doctor": "Dr X", "place": "Consultorio 1",
        "questions": "¿Qué hago si olvido una pastilla?"})
    person.save("NOTE", {"on": "2026-12-10", "doctor": "Dr X", "text": "Nota de ejemplo."})
    person.save("NOTE", {"on": "2027-01-04", "text": "Otra nota de ejemplo."})


def card(picture: str, title: str, line: str, tone: str = "PLAIN", **over) -> dict:
    return {"picture": picture, "title": title, "line": line, "tone": tone, **over}


def item(picture: str, label: str, text: str | None = None) -> dict:
    return {"picture": picture, "label": label, "text": text}


# No text says a date: the Hub's tests move the dates of this file to their own today.
# Every number is in a saved report.
EXPLANATION = [
    card("GAUGE_HIGH", "El potasio salió alto", "El último examen dio 5,9 y el anterior 5,1.",
         "URGENT", text="Es el número que el médico pidió vigilar. Subió un poco en cada examen.",
         items=[item("FOOD", "Alimentos", "Algunos tienen más potasio que otros."),
                item("PILLS", "Medicinas", "Algunas lo suben."),
                item("DOCTOR", "El médico", "Él dice qué cambiar.")],
         known=["El potasio fue 4,8, 5,0, 5,1 y 5,9 en los cuatro exámenes.",
                "El último pasa el límite que puso el médico."],
         think=["Quizás subió por la comida de esos días."],
         ask=["¿Hay que repetir el examen?", "¿Cambia alguna pastilla?"],
         chart={"tests": ["POTASSIUM"], "start": "2026-10-01",
                "marks": [{"on": "2027-01-12", "text": "Cambió el plan"}]}),
    card("GAUGE_OK", "La creatinina sigue igual", "Los tres exámenes dieron 1,0.", "GOOD",
         text="Está dentro del rango que imprime el laboratorio.",
         known=["La creatinina fue 1,0 las tres veces."],
         chart={"tests": ["CREATININE", "UREA"], "start": "2026-10-01", "end": "2027-01-11"}),
    card("PILLS", "Cambió una pastilla de la noche", "La Pastilla i reemplazó a la Pastilla z.",
         items=[item("PILLS", "Pastilla i", "Se toma en la noche"),
                item("ASK_FIRST", "Pastilla z", "Ya no está en el plan")],
         known=["El plan nuevo ya no tiene la Pastilla z."]),
    card("LOW_WATER", "Falta el límite de agua", "El médico todavía no lo ha dicho.",
         text="Mientras tanto se anota lo que toma, sin compararlo con nada.",
         ask=["¿Cuánta agua puede tomar al día?"]),
    card("PLATE", "Qué puede comer", "La lista del médico dice qué sí y qué no.",
         items=[item("FOOD", "Alimento a", "Permitido"), item("FOOD", "Alimento b", "Poco"),
                item("FOOD", "Alimento c", "Evitar")]),
    card("BREATH", "Cuándo pedir ayuda", "Si le falta el aire, llamen ya.", "URGENT",
         items=[item("BREATH", "Falta de aire"), item("CHEST_PAIN", "Dolor en el pecho"),
                item("FAINT", "Desmayo")]),
]


FOOD_QUESTION = {"text": "¿Puede comer el Alimento b?", "asks": "Persona a"}


def care_explained(person: Person) -> dict:
    """The explanation, the questions and the emergency facts, and what a screen reads."""
    person.save("STORY", {"as_of": "2027-01-12", "cards": EXPLANATION[:1]})
    person.save("STORY", {"as_of": "2027-01-12", "cards": EXPLANATION}, base=1)
    # The last one saved here was the first one asked, and it is the one with an answer.
    for day, question in (
        (13, {"text": "¿Hay que repetir el examen de potasio?", "asks": "Luz"}),
        (14, {"text": "Una pregunta repetida.", "withdrawn": True}),
        (12, {"text": "¿Cuánta agua puede tomar al día?"}),
        (9, FOOD_QUESTION),
    ):
        person.now = at(day, 18)
        key = person.save("QUESTION", question)
    person.now = at(15, 12, 30)
    person.save("QUESTION", {
        **FOOD_QUESTION, "answer": "Sí, una porción pequeña.", "answered_on": "2027-01-12",
    }, key=key, base=1)
    person.save("EMERGENCY", {"set_by": "Dr X", "set_on": "2027-01-12", "conditions": []})
    unknown = person.get("records/EMERGENCY")
    person.save("EMERGENCY", {
        "set_by": "Dr X", "set_on": "2027-01-12",
        "conditions": ["Una condición de ejemplo", "Otra condición de ejemplo"],
        "allergies": "Ninguna conocida", "protected_arm": "LEFT",
        "ask_before": ["Medicina de ejemplo a", "Medicina de ejemplo b"],
        "sick_day": "Llamar al médico ese mismo día y decirle qué pastillas toma.",
        "hospital": "Hospital de ejemplo",
    }, base=1)
    return {
        "story": person.get("records/STORY"),
        "questions": person.get("records/QUESTION"),
        "emergency": person.get("records/EMERGENCY"),
        "emergency_unknown": unknown,  # the same person, before anybody wrote a fact down
    }


def full_day(letters: str, closing_ml: int, *readings: dict, **over) -> dict:
    return {
        "doses": taken(letters),
        "bp": list(readings),
        "water": {"opening_ml": 2000, "closing_ml": closing_ml},
        "urine": {"voids": [{"fill": "FULL"}, {"fill": "HALF"}, {"fill": "THREE_QUARTERS"}]},
        "meals": {"BREAKFAST": "Pan", "LUNCH": "Arroz", "DINNER": "Sopa"},
        **over,
    }


NEW_LIST = [*DAILY, pill("i", "NIGHT"), WEEKLY]


def care(person: Person, added: bool = False) -> dict:
    """Every section on, nine daily pills over six moments and one that is not daily.

    With ``added`` the doctor adds a pill on the evening of the 14th, after that day was saved.
    """
    care_settings(person)
    person.save("PLAN", {"items": [*DAILY, pill("z", "NIGHT"), WEEKLY]})
    care_records(person)
    person.save_day(8, {"doses": taken("x", "10:00")})  # the day before the week shown
    person.save_day(9, full_day("abcdefghz", 500, pressure(121, 79)))
    person.save_day(10, full_day("abcdefgh", 800, pressure(119, 78)))
    person.save_day(11, full_day("abcdefghz", 1500, pressure(123, 80), water={
        "opening_ml": 2000, "closing_ml": 1500, "refills_left_ml": [500], "other_ml": 200,
        "other_text": "Jugo"}))
    person.save("LAB", report(
        "2027-01-11", POTASSIUM="5,9", CREATININE="1,0", UREA="32", HEMOGLOBIN="13,8"))
    # The plan changes: i takes the place of z, so that day offers z apart.
    person.now = at(12, 10)
    person.save("PLAN", {"items": NEW_LIST}, base=1)
    person.save_day(12, full_day("abcdefghi", 600, pressure(122, 80), urine={
        "voids": [{"fill": "FULL"}, {"fill": "QUARTER"}], "elsewhere": 1}))
    person.save_day(13, full_day(
        "abcdefgi", 500, pressure(121, 79), pressure(118, 77, "NIGHT", "21:30"),
        doses={**taken("abcdefgi"), "h": {"state": "SKIPPED", "time": None}}))
    person.save_day(14, full_day("abdefghi", 700, pressure(120, 78), symptoms={
        "flags": ["SWELLING", "DIZZINESS"], "text": "Por la tarde"}))
    if added:
        person.now = at(14, 22)
        person.save("PLAN", {"items": [*NEW_LIST, pill("n", "NIGHT")]}, base=2)
    person.save_day(15, {
        "doses": {**taken("ab", "08:05"), **taken("d", "12:02")},
        "bp": [pressure(121, 79)],
        "water": {"opening_ml": 2000},
        "urine": {"voids": [{"fill": "FULL", "time": "07:00"}, {"fill": "HALF"}]},
        "meals": {"BREAKFAST": "Pan"},
        "weight_g": 70500,
    }, hour=12)
    answers = person.answers({"water": {"opening_ml": 2000, "closing_ml": 800}})
    # Saved last: a test of the Hub knows the id of the draft above, and the ids count up.
    return {**answers, **care_explained(person)}


def added(person: Person) -> dict:
    """What differs for the ill person whose list got a pill yesterday: yesterday and today."""
    answers = care(person, added=True)
    return {"yesterday": answers["days"]["days"][-2], "day": answers["day"]}


# --- the fixture -------------------------------------------------------------------
@pytest.fixture(scope="module")
def answers(tmp_path_factory) -> dict:
    def build(records: Callable[[Person], dict], saved_by: str) -> dict:
        with pytest.MonkeyPatch.context() as patch:
            patch.setattr("app.service.uuid", counted_ids())
            patch.setattr("app.store.repo.uuid", counted_ids())
            return records(Person(tmp_path_factory.mktemp("person"), saved_by))

    return {
        "standard": build(standard, saved_by=PERSON),
        "pregnancy": build(pregnancy, saved_by=PERSON),
        "care": build(care, saved_by=LUZ),
        "added": build(added, saved_by=LUZ),
        "pictures": list(PICTURES),
    }


def test_the_hub_fixture_is_what_the_service_answers(answers):
    if os.environ.get("UPDATE_HUB_FIXTURE") == "1":
        text = json.dumps(answers, ensure_ascii=False, indent=1) + "\n"
        FIXTURE.write_text(text, encoding="utf-8", newline="\n")
    assert json.loads(FIXTURE.read_text(encoding="utf-8")) == answers


def test_the_standard_people(answers):
    plain, expecting = answers["standard"], answers["pregnancy"]
    assert plain["summary"]["profile"]["kind"] == "STANDARD"
    assert plain["summary"]["profile"]["sections"] == plain["summary"]["missing_limits"] == []
    assert (len(plain["labs"]["records"]), len(plain["appointments"]["records"])) == (1, 1)
    assert [row["moment"] for row in plain["day"]["doses"]] == ["BREAKFAST", "NIGHT"]
    assert plain["day"]["bp"] and plain["day"]["weight_g"] == 70500
    profile = expecting["summary"]["profile"]
    assert (profile["kind"], profile["weeks"]) == ("PREGNANCY", 24)
    assert profile["sections"] == ["EXPLANATION"]
    for part in ("day", "days", "labs", "appointments", "notes", "draft"):
        assert expecting[part] == plain[part]


def test_the_care_person_has_something_for_every_screen(answers):
    person = answers["care"]
    summary, today = person["summary"], person["day"]
    assert summary["profile"]["sections"] == list(CARE_SECTIONS)
    assert summary["missing_limits"] == ["WATER"]
    assert today["saved_by_name"] == "Luz"

    moments = Counter(row["moment"] for row in today["doses"])
    assert moments.pop(NOT_DAILY) == 1
    assert set(moments) == set(DAILY_MOMENTS) and moments.total() == 9
    assert [row["last_taken_on"] for row in today["doses"] if row["last_taken_on"]] == [
        "2027-01-08"]

    days = person["days"]["days"]
    assert [day["date"] for day in days] == [f"2027-01-{n:02}" for n in range(9, 16)]
    assert [row["item_id"] for day in days for row in day["other_pills"]] == ["z"]

    labs = person["labs"]["records"]
    results = [result for lab in labs for result in lab["payload"]["results"]]
    assert len(labs) == 4 and {result["test"] for result in results} >= set(CALL_TESTS)
    assert sorted(alert["code"] for lab in labs for alert in lab["alerts"]) == [
        "ASK_SPECIALIST", "CALL_DOCTOR"]
    assert [result["value_text"] for result in results if not result["checked"]] == ["<0,5"]
    assert [(call["taken_on"], call["test"], call["value_text"])
            for call in summary["open_lab_calls"]] == [("2027-01-11", "POTASSIUM", "5,9")]
    assert (len(person["appointments"]["records"]), len(person["notes"]["records"])) == (2, 2)
    assert person["draft"]["totals"]["water"] == {"ml": 1200, "status": "COMPLETE"}
    assert summary["may_write"] is summary["may_manage"] is True


def test_a_pill_added_after_the_last_save_is_outside_that_day_and_in_the_list_now(answers):
    yesterday, today = answers["added"]["yesterday"], answers["added"]["day"]
    assert (yesterday["date"], today["date"]) == ("2027-01-14", TODAY)
    (new,) = yesterday["other_pills"]
    assert (new["item_id"], new["moment"], new["in_current_plan"]) == ("n", "NIGHT", True)
    assert "n" in [row["item_id"] for row in today["doses"]]
    (gone,) = [row for day in answers["care"]["days"]["days"] for row in day["other_pills"]]
    assert (gone["item_id"], gone["in_current_plan"]) == ("z", False)


def test_the_care_person_has_an_explanation_questions_and_emergency_facts(answers):
    person = answers["care"]
    (story,) = person["story"]["records"]
    cards = story["payload"]["cards"]
    assert (story["version"], story["saved_by_name"], len(cards)) == (2, "Luz", 6)
    assert {card["tone"] for card in cards} == {"PLAIN", "GOOD", "URGENT"}
    assert [card["chart"]["tests"] for card in cards if card["chart"]] == [
        ["POTASSIUM"], ["CREATININE", "UREA"]]
    assert cards[0]["known"] and cards[0]["think"] and cards[0]["ask"]
    # The newest report is in it.
    assert story["payload"]["as_of"] >= person["labs"]["records"][-1]["payload"]["taken_on"]

    questions = person["questions"]["records"]
    assert [row["asked_at"][:10] for row in questions] == [
        "2027-01-09", "2027-01-12", "2027-01-13", "2027-01-14"]
    assert [row["key"] for row in questions] != sorted(row["key"] for row in questions)
    assert [(one["asks"], one["answered_on"], one["withdrawn"])
            for one in (row["payload"] for row in questions)] == [
        ("Persona a", "2027-01-12", False), (None, None, False), ("Luz", None, False),
        (None, None, True)]
    (facts,) = person["emergency"]["records"]
    assert all(value for value in facts["payload"].values())
    (unknown,) = person["emergency_unknown"]["records"]
    assert [name for name, value in unknown["payload"].items() if value is not None] == [
        "set_by", "set_on"]
