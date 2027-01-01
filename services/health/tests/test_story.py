"""The explanation, the family's questions and the emergency facts. Synthetic data only."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from app.domain.records import CALL_TESTS, parse_record
from app.domain.story import ARMS, PICTURES, TONES
from app.domain.validate import HealthInvalid
from app.service import AccessDenied
from app.store.repo import VersionConflict
from tests.support import (
    ACTOR, CARD, EMERGENCY, OK, P, QUESTION, SIBLING, STORY, TODAY,
    actions, at, change, changes, refused, save,
)

CHART = {"tests": ["POTASSIUM"], "start": "2027-01-01"}


def story(**card) -> dict:
    return {**STORY, "cards": [{**CARD, **card}]}


def charted(**chart) -> dict:
    return story(chart={**CHART, **chart})


def refusal_of(kind: str, raw: object) -> tuple[str, str]:
    with pytest.raises(HealthInvalid) as error:
        parse_record(kind, raw)
    assert str(error.value) == error.value.reason
    return error.value.field, error.value.reason


# --- the explanation ---------------------------------------------------------------
def test_the_pictures_tones_and_arms():
    assert PICTURES == (
        "KIDNEYS", "GAUGE_HIGH", "GAUGE_OK", "SUN", "PLATE", "HEART", "PILLS", "DOSE_UP",
        "LOW_WATER", "BOTTLE", "PRESSURE", "FOOD", "CHEST_PAIN", "BREATH", "FAINT", "SCALE",
        "ARM", "ASK_FIRST", "SICK_DAY", "DOCTOR")
    assert TONES == ("PLAIN", "GOOD", "URGENT")
    assert ARMS == ("LEFT", "RIGHT")


def test_a_short_explanation_keeps_what_nobody_wrote_as_missing():
    assert parse_record("STORY", STORY) == {"as_of": "2027-01-10", "cards": [{
        **CARD, "text": None, "items": [], "known": [], "think": [], "ask": [], "chart": None}]}


def test_a_full_explanation_comes_back_trimmed():
    card = {
        **CARD, "title": " Un título ", "text": " Un texto. ",
        "items": [{"picture": "FOOD", "label": " Comida ", "text": "  "}],
        "known": [" Un dato "], "think": ["Una idea"], "ask": ["Una duda"],
        "chart": {"tests": ["POTASSIUM", "SODIUM"], "start": "2027-01-01", "end": "2027-01-10",
                  "marks": [{"on": "2027-01-05", "text": " Un cambio "}]},
    }
    assert parse_record("STORY", {**STORY, "cards": [card]})["cards"] == [{
        **card, "title": "Un título", "text": "Un texto.",
        "items": [{"picture": "FOOD", "label": "Comida", "text": None}], "known": ["Un dato"],
        "chart": {**card["chart"], "marks": [{"on": "2027-01-05", "text": "Un cambio"}]}}]


def test_an_open_chart_has_no_end_and_no_marks():
    (card,) = parse_record("STORY", charted())["cards"]
    assert card["chart"] == {**CHART, "end": None, "marks": []}


@pytest.mark.parametrize("picture", PICTURES)
@pytest.mark.parametrize("tone", TONES)
def test_every_picture_and_tone_is_accepted(picture, tone):
    raw = story(picture=picture, tone=tone, items=[{"picture": picture, "label": "x"}])
    (card,) = parse_record("STORY", raw)["cards"]
    assert (card["picture"], card["tone"], card["items"][0]["picture"]) == (picture, tone, picture)


@pytest.mark.parametrize("test", CALL_TESTS)
def test_a_chart_takes_every_named_test(test):
    assert parse_record("STORY", charted(tests=[test]))["cards"][0]["chart"]["tests"] == [test]


def test_an_explanation_at_every_limit_is_accepted():
    card = {
        "picture": "DOCTOR", "title": "t" * 80, "line": "l" * 160, "tone": "URGENT",
        "text": "x" * 600, "items": [{"picture": "ARM", "label": "l" * 40, "text": "x" * 200}] * 6,
        **{name: ["x" * 200] * 4 for name in ("known", "think", "ask")},
        "chart": {"tests": ["POTASSIUM", "CREATININE"], "start": "2027-01-01",
                  "end": "2027-01-01", "marks": [{"on": "2027-01-01", "text": "x" * 60}] * 4},
    }
    full = {**STORY, "cards": [card] * 6}
    assert parse_record("STORY", full) == full


ITEM = {"picture": "FOOD", "label": "x"}
MARK = {"on": "2027-01-05", "text": "x"}


@pytest.mark.parametrize("raw, field, reason", [
    ([], "story", "INVALID_TYPE"),
    ({"cards": [CARD]}, "as_of", "REQUIRED"),
    ({**STORY, "as_of": "10/01/2027"}, "as_of", "INVALID_DATE"),
    ({**STORY, "withdrawn": True}, "withdrawn", "UNKNOWN_FIELD"),
    ({"as_of": "2027-01-10"}, "cards", "REQUIRED"),
    ({**STORY, "cards": []}, "cards", "REQUIRED"),
    ({**STORY, "cards": [CARD] * 7}, "cards", "TOO_MANY"),
    ({**STORY, "cards": [CARD, None]}, "cards.1", "INVALID_TYPE"),
    (story(source="x"), "cards.0.source", "UNKNOWN_FIELD"),
    (story(picture="LIVER"), "cards.0.picture", "INVALID_CHOICE"),
    (story(picture=None), "cards.0.picture", "REQUIRED"),
    (story(tone="BAD"), "cards.0.tone", "INVALID_CHOICE"),
    (story(tone=None), "cards.0.tone", "REQUIRED"),
    (story(title=" "), "cards.0.title", "REQUIRED"),
    (story(title="x" * 81), "cards.0.title", "TOO_LONG"),
    (story(line=None), "cards.0.line", "REQUIRED"),
    (story(line="x" * 161), "cards.0.line", "TOO_LONG"),
    (story(text="x" * 601), "cards.0.text", "TOO_LONG"),
    (story(text="x\ud800"), "cards.0.text", "INVALID_TEXT"),
    (story(items=[ITEM] * 7), "cards.0.items", "TOO_MANY"),
    (story(items=[{**ITEM, "tone": "GOOD"}]), "cards.0.items.0.tone", "UNKNOWN_FIELD"),
    (story(items=[ITEM, {**ITEM, "picture": "LIVER"}]), "cards.0.items.1.picture",
     "INVALID_CHOICE"),
    (story(items=[{"picture": "FOOD"}]), "cards.0.items.0.label", "REQUIRED"),
    (story(items=[{**ITEM, "label": "x" * 41}]), "cards.0.items.0.label", "TOO_LONG"),
    (story(items=[{**ITEM, "text": "x" * 201}]), "cards.0.items.0.text", "TOO_LONG"),
    *(case for name in ("known", "think", "ask") for case in (
        (story(**{name: "x"}), f"cards.0.{name}", "INVALID_TYPE"),
        (story(**{name: ["x"] * 5}), f"cards.0.{name}", "TOO_MANY"),
        (story(**{name: ["x", " "]}), f"cards.0.{name}.1", "REQUIRED"),
        (story(**{name: ["x" * 201]}), f"cards.0.{name}.0", "TOO_LONG"),
    )),
    (story(chart=[]), "cards.0.chart", "INVALID_TYPE"),
    (charted(title="x"), "cards.0.chart.title", "UNKNOWN_FIELD"),
    (charted(tests=None), "cards.0.chart.tests", "REQUIRED"),
    (charted(tests=[]), "cards.0.chart.tests", "REQUIRED"),
    (charted(tests=["POTASSIUM", "SODIUM", "UREA"]), "cards.0.chart.tests", "TOO_MANY"),
    (charted(tests=["OTHER"]), "cards.0.chart.tests.0", "INVALID_CHOICE"),
    (charted(tests=["UREA", "UREA"]), "cards.0.chart.tests.1", "DUPLICATE"),
    (charted(start=None), "cards.0.chart.start", "REQUIRED"),
    (charted(end="2027-02-30"), "cards.0.chart.end", "INVALID_DATE"),
    (charted(end="2026-12-31"), "cards.0.chart.start", "AFTER_END"),
    (charted(marks=[MARK] * 5), "cards.0.chart.marks", "TOO_MANY"),
    (charted(marks=[{**MARK, "tone": "GOOD"}]), "cards.0.chart.marks.0.tone", "UNKNOWN_FIELD"),
    (charted(marks=[{"text": "x"}]), "cards.0.chart.marks.0.on", "REQUIRED"),
    (charted(marks=[{"on": "2027-01-05"}]), "cards.0.chart.marks.0.text", "REQUIRED"),
    (charted(marks=[{**MARK, "text": "x" * 61}]), "cards.0.chart.marks.0.text", "TOO_LONG"),
])
def test_an_explanation_is_refused_by_field(raw, field, reason):
    assert refusal_of("STORY", raw) == (field, reason)


# --- a question for the doctor -----------------------------------------------------
def test_a_question_nobody_asks_or_answered_yet():
    assert parse_record("QUESTION", {"text": " ¿Una pregunta? ", "asks": " ", "answer": ""}) == {
        "text": "¿Una pregunta?", "asks": None, "answer": None, "answered_on": None,
        "withdrawn": False}


def test_a_question_at_every_limit_is_accepted():
    full = {"text": "x" * 300, "asks": "x" * 40, "answer": "x" * 1000,
            "answered_on": "2027-01-10", "withdrawn": True}
    assert parse_record("QUESTION", full) == full


def test_an_answer_may_have_no_date():
    asked = parse_record("QUESTION", {**QUESTION, "answer": "Sí"})
    assert (asked["answer"], asked["answered_on"]) == ("Sí", None)


@pytest.mark.parametrize("over, field, reason", [
    ({"text": None}, "text", "REQUIRED"),
    ({"text": "x" * 301}, "text", "TOO_LONG"),
    ({"asks": "x" * 41}, "asks", "TOO_LONG"),
    ({"answer": "x" * 1001}, "answer", "TOO_LONG"),
    ({"answered_on": "2027-01-10"}, "answer", "REQUIRED"),
    ({"answered_on": "2027-01-10", "answer": " "}, "answer", "REQUIRED"),
    ({"answered_on": "ayer", "answer": "Sí"}, "answered_on", "INVALID_DATE"),
    ({"withdrawn": "no"}, "withdrawn", "INVALID_TYPE"),
    ({"doctor": "Dr X"}, "doctor", "UNKNOWN_FIELD"),
])
def test_a_question_is_refused_by_field(over, field, reason):
    assert refusal_of("QUESTION", {**QUESTION, **over}) == (field, reason)


# --- the emergency facts -----------------------------------------------------------
FACTS = ("conditions", "allergies", "protected_arm", "ask_before", "sick_day", "hospital")
NOBODY_WROTE = dict.fromkeys(FACTS)


@pytest.mark.parametrize("written", [{}, NOBODY_WROTE, {"conditions": [], "ask_before": []}])
def test_every_emergency_fact_nobody_wrote_down_is_null(service, written):
    unknown = {**EMERGENCY, **NOBODY_WROTE}
    assert parse_record("EMERGENCY", {**EMERGENCY, **written}) == unknown
    save(service, "EMERGENCY", None, {**EMERGENCY, **written})
    (record,) = service.list_records(OK, P, "EMERGENCY", None, None)
    assert record["payload"] == unknown


@pytest.mark.parametrize("field", ["conditions", "ask_before"])
def test_none_in_a_list_exists_only_in_somebodys_words(field):
    raw = {**EMERGENCY, field: [" ninguna conocida "]}
    assert parse_record("EMERGENCY", raw)[field] == ["ninguna conocida"]


@pytest.mark.parametrize("written, kept", [
    (None, None), ("", None), ("  ", None), (" ninguna conocida ", "ninguna conocida"),
])
def test_no_known_allergies_is_not_the_same_as_nobody_wrote_it(written, kept):
    assert parse_record("EMERGENCY", {**EMERGENCY, "allergies": written})["allergies"] == kept


@pytest.mark.parametrize("arm", ARMS)
def test_emergency_facts_at_every_limit_are_accepted(arm):
    full = {"set_by": "x" * 120, "set_on": "2027-01-10", "conditions": ["x" * 120] * 20,
            "allergies": "x" * 300, "protected_arm": arm, "ask_before": ["x" * 120] * 20,
            "sick_day": "x" * 600, "hospital": "x" * 200}
    assert parse_record("EMERGENCY", full) == full


@pytest.mark.parametrize("over, field, reason", [
    ({"set_by": " "}, "set_by", "REQUIRED"),
    ({"set_on": None}, "set_on", "REQUIRED"),
    ({"conditions": ["x"] * 21}, "conditions", "TOO_MANY"),
    ({"conditions": ["x" * 121]}, "conditions.0", "TOO_LONG"),
    ({"conditions": ["x", ""]}, "conditions.1", "REQUIRED"),
    ({"allergies": "x" * 301}, "allergies", "TOO_LONG"),
    ({"allergies": []}, "allergies", "INVALID_TYPE"),
    ({"protected_arm": "BOTH"}, "protected_arm", "INVALID_CHOICE"),
    ({"ask_before": ["x"] * 21}, "ask_before", "TOO_MANY"),
    ({"ask_before": ["x" * 121]}, "ask_before.0", "TOO_LONG"),
    ({"sick_day": "x" * 601}, "sick_day", "TOO_LONG"),
    ({"hospital": "x" * 201}, "hospital", "TOO_LONG"),
    ({"withdrawn": True}, "withdrawn", "UNKNOWN_FIELD"),
])
def test_emergency_facts_are_refused_by_field(over, field, reason):
    assert refusal_of("EMERGENCY", {**EMERGENCY, **over}) == (field, reason)


# --- who may save them, and when ---------------------------------------------------
RECORDS = {"STORY": STORY, "QUESTION": QUESTION, "EMERGENCY": EMERGENCY}


@pytest.mark.parametrize("kind, needed", [
    ("STORY", ["VIEW", "MANAGE"]), ("EMERGENCY", ["VIEW", "MANAGE"]),
    ("QUESTION", ["VIEW", "CREATE", "UPDATE"]),
])
def test_what_each_kind_asks_home_for(service, authorizer, kind, needed):
    save(service, kind, None, RECORDS[kind])
    assert [[r.action for r in requirements] for _, requirements in authorizer.calls] == [
        needed, needed]
    assert actions(authorizer) == needed


@pytest.mark.parametrize("kind", ["STORY", "EMERGENCY"])
def test_a_relative_who_may_write_cannot_change_a_managed_record(service, repo_spy, kind):
    with pytest.raises(AccessDenied):
        service.propose(SIBLING, P, kind, None, 0, RECORDS[kind], "AGENT_CHAT")
    assert repo_spy.calls == []
    service.propose(SIBLING, P, "QUESTION", None, 0, QUESTION, "APP_FORM")


@pytest.mark.parametrize("kind", ["STORY", "EMERGENCY"])
def test_a_new_version_needs_the_one_it_replaces_and_keeps_it(service, repo_spy, kind):
    assert save(service, kind, None, RECORDS[kind]) == {"key": "current", "version": 1}
    first = repo_spy.version(P, kind, "current", 1)
    newer = {**RECORDS[kind], **({"as_of": TODAY} if kind == "STORY" else {"set_on": TODAY})}
    with pytest.raises(VersionConflict):
        service.propose(OK, P, kind, None, 0, newer, "AGENT_CHAT")
    assert save(service, kind, "current", newer, base=1) == {"key": "current", "version": 2}
    assert repo_spy.version(P, kind, "current", 1) == first
    (record,) = service.list_records(OK, P, kind, None, None)
    assert (record["version"], record["saved_by"]) == (2, ACTOR)
    assert record["payload"] == parse_record(kind, newer)


def test_a_question_is_answered_in_a_new_version_and_shows_what_changes(service):
    key = save(service, "QUESTION", None, QUESTION)["key"]
    answered = {**QUESTION, "asks": "Luz", "answer": "Sí", "answered_on": TODAY}
    assert changes(service, "QUESTION", key, answered, base=1) == [
        change("asks", None, "Luz"), change("answer", None, "Sí"),
        change("answered_on", None, TODAY)]
    assert save(service, "QUESTION", key, answered, base=1) == {"key": key, "version": 2}
    (record,) = service.list_records(OK, P, "QUESTION", None, None)
    assert record["payload"] == {**answered, "withdrawn": False}


def test_an_answer_changes_neither_when_a_question_was_asked_nor_its_place(service, clock):
    asked = {}
    for day in (9, 10, 11):
        clock.now = at(day, 8)
        key = save(service, "QUESTION", None, QUESTION)["key"]
        asked[key] = f"2027-01-{day:02}T13:00:00.000000+00:00"

    def listed():
        return service.list_records(OK, P, "QUESTION", None, None)

    assert [(row["key"], row["asked_at"]) for row in listed()] == list(asked.items())
    for day, key in zip((13, 14), reversed(list(asked)[:2]), strict=True):  # the oldest last
        clock.now = at(day, 8)
        save(service, "QUESTION", key, {**QUESTION, "answer": "Sí"}, base=1)
    assert [(row["key"], row["asked_at"]) for row in listed()] == list(asked.items())
    assert [row["saved_at"][:10] for row in listed()] == ["2027-01-14", "2027-01-13", "2027-01-11"]


@pytest.mark.parametrize("kind", ["STORY", "EMERGENCY"])
def test_only_a_question_says_when_it_was_asked(service, kind):
    save(service, kind, None, RECORDS[kind])
    (record,) = service.list_records(OK, P, kind, None, None)
    assert "asked_at" not in record


DATED = [
    ("STORY", "as_of", STORY), ("EMERGENCY", "set_on", EMERGENCY),
    ("QUESTION", "answered_on", {**QUESTION, "answer": "Sí"}),
]


@pytest.mark.parametrize("kind, field, payload", DATED)
def test_no_date_of_these_is_after_today_at_home(service, clock, kind, field, payload):
    clock.now = at(15, 23)  # already the 16th in UTC
    tomorrow = {**payload, field: "2027-01-16"}
    assert refused(lambda: service.propose(OK, P, kind, None, 0, tomorrow, "AGENT_CHAT")) == (
        field, "IN_FUTURE")
    save(service, kind, None, {**payload, field: TODAY})


@pytest.mark.parametrize("kind, field, payload", DATED)
def test_without_a_time_zone_a_date_that_began_nowhere_is_refused(
    service_without_settings, clock, kind, field, payload
):
    service = service_without_settings
    clock.now = datetime(2027, 1, 15, 9, 59, tzinfo=timezone.utc)  # the 15th at UTC+14
    tomorrow = {**payload, field: "2027-01-16"}
    assert refused(lambda: service.propose(OK, P, kind, None, 0, tomorrow, "AGENT_CHAT")) == (
        field, "IN_FUTURE")
    clock.now += timedelta(minutes=1)
    save(service, kind, None, tomorrow)


def test_a_question_without_an_answer_has_no_date_to_check(service_without_settings):
    save(service_without_settings, "QUESTION", None, QUESTION)
