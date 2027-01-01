"""The explanation of what happened, the family's questions and the emergency facts.

Pure code. It checks shapes and sizes. Whether a text is true is for the person who says
yes to it: no code here can tell a fact from a theory.
"""
from __future__ import annotations

from app.domain.lab_tests import CALL_TESTS
from app.domain.validate import (
    SHORT_TEXT,
    HealthInvalid,
    array,
    choice,
    choices,
    flag,
    iso_date,
    obj,
    optional_text,
    required_text,
)

# The drawings a card can name. The Hub draws each one, so a new name needs a drawing there.
PICTURES = (
    "KIDNEYS", "GAUGE_HIGH", "GAUGE_OK", "SUN", "PLATE", "HEART", "PILLS", "DOSE_UP",
    "LOW_WATER", "BOTTLE", "PRESSURE", "FOOD", "CHEST_PAIN", "BREATH", "FAINT", "SCALE",
    "ARM", "ASK_FIRST", "SICK_DAY", "DOCTOR",
)
TONES = ("PLAIN", "GOOD", "URGENT")
ARMS = ("LEFT", "RIGHT")

MAX_CARDS = 6
MAX_TITLE = 80
MAX_LINE = 160
MAX_CARD_TEXT = 600
MAX_ITEMS = 6
MAX_ITEM_LABEL = 40
MAX_ITEM_TEXT = 200
CARD_LISTS = ("known", "think", "ask")  # facts, theories and what is still to be found out
MAX_CARD_LIST = 4
MAX_CARD_LIST_TEXT = 200
MAX_CHART_TESTS = 2
MAX_MARKS = 4
MAX_MARK_TEXT = 60

MAX_QUESTION = 300
MAX_ASKS = 40
MAX_ANSWER = 1000

MAX_FACTS = 20
MAX_ALLERGIES = 300
MAX_SICK_DAY = 600
MAX_HOSPITAL = 200


def _texts(raw: object, field: str, most: int, longest: int) -> list[str]:
    """Up to ``most`` texts, none of them empty."""
    return [
        required_text(value, f"{field}.{index}", longest)
        for index, value in enumerate(array(raw, field, most))
    ]


def _marks(raw: object, field: str) -> list[dict]:
    marks = []
    for index, value in enumerate(array(raw, field, MAX_MARKS)):
        path = f"{field}.{index}"
        mark = obj(value, path, ("on", "text"))
        marks.append({
            "on": iso_date(mark.get("on"), f"{path}.on"),
            "text": required_text(mark.get("text"), f"{path}.text", MAX_MARK_TEXT),
        })
    return marks


def _chart(raw: object, field: str) -> dict | None:
    if raw is None:
        return None
    chart = obj(raw, field, ("tests", "start", "end", "marks"))
    tests = choices(chart.get("tests"), f"{field}.tests", CALL_TESTS, MAX_CHART_TESTS)
    if not tests:
        raise HealthInvalid(f"{field}.tests", "REQUIRED")
    start, end = iso_date(chart.get("start"), f"{field}.start"), chart.get("end")
    if end is not None and start > iso_date(end, f"{field}.end"):
        raise HealthInvalid(f"{field}.start", "AFTER_END")
    return {
        "tests": tests, "start": start, "end": end,
        "marks": _marks(chart.get("marks"), f"{field}.marks"),
    }


def _items(raw: object, field: str) -> list[dict]:
    items = []
    for index, value in enumerate(array(raw, field, MAX_ITEMS)):
        path = f"{field}.{index}"
        item = obj(value, path, ("picture", "label", "text"))
        items.append({
            "picture": choice(item.get("picture"), f"{path}.picture", PICTURES),
            "label": required_text(item.get("label"), f"{path}.label", MAX_ITEM_LABEL),
            "text": optional_text(item.get("text"), f"{path}.text", MAX_ITEM_TEXT),
        })
    return items


def _card(raw: object, field: str) -> dict:
    card = obj(
        raw, field, ("picture", "title", "line", "tone", "text", "items", *CARD_LISTS, "chart")
    )
    return {
        "picture": choice(card.get("picture"), f"{field}.picture", PICTURES),
        "title": required_text(card.get("title"), f"{field}.title", MAX_TITLE),
        "line": required_text(card.get("line"), f"{field}.line", MAX_LINE),
        "tone": choice(card.get("tone"), f"{field}.tone", TONES),
        "text": optional_text(card.get("text"), f"{field}.text", MAX_CARD_TEXT),
        "items": _items(card.get("items"), f"{field}.items"),
        **{
            name: _texts(card.get(name), f"{field}.{name}", MAX_CARD_LIST, MAX_CARD_LIST_TEXT)
            for name in CARD_LISTS
        },
        "chart": _chart(card.get("chart"), f"{field}.chart"),
    }


def parse_story(raw: object) -> dict:
    """The explanation: a few cards, true up to the day ``as_of``."""
    story = obj(raw, "story", ("as_of", "cards"), root=True)
    as_of = iso_date(story.get("as_of"), "as_of")
    cards = array(story.get("cards"), "cards", MAX_CARDS)
    if not cards:
        raise HealthInvalid("cards", "REQUIRED")
    return {
        "as_of": as_of,
        "cards": [_card(value, f"cards.{index}") for index, value in enumerate(cards)],
    }


def parse_question(raw: object) -> dict:
    """A question for the doctor, who will ask it, and what was answered."""
    question = obj(
        raw, "question", ("text", "asks", "answer", "answered_on", "withdrawn"), root=True
    )
    answered_on = question.get("answered_on")
    result = {
        "text": required_text(question.get("text"), "text", MAX_QUESTION),
        "asks": optional_text(question.get("asks"), "asks", MAX_ASKS),
        "answer": optional_text(question.get("answer"), "answer", MAX_ANSWER),
        "answered_on": None if answered_on is None else iso_date(answered_on, "answered_on"),
        "withdrawn": flag(question.get("withdrawn"), "withdrawn"),
    }
    if result["answered_on"] and result["answer"] is None:
        raise HealthInvalid("answer", "REQUIRED")
    return result


def parse_emergency(raw: object) -> dict:
    """What a stranger has to know at once.

    None is "nobody wrote it down" for every fact, and an empty list says no more than that.
    "None" exists only in somebody's words.
    """
    facts = obj(raw, "emergency", (
        "set_by", "set_on", "conditions", "allergies", "protected_arm", "ask_before",
        "sick_day", "hospital",
    ), root=True)
    arm = facts.get("protected_arm")
    return {
        "set_by": required_text(facts.get("set_by"), "set_by"),
        "set_on": iso_date(facts.get("set_on"), "set_on"),
        "conditions": _texts(
            facts.get("conditions"), "conditions", MAX_FACTS, SHORT_TEXT) or None,
        "allergies": optional_text(facts.get("allergies"), "allergies", MAX_ALLERGIES),
        "protected_arm": None if arm is None else choice(arm, "protected_arm", ARMS),
        "ask_before": _texts(
            facts.get("ask_before"), "ask_before", MAX_FACTS, SHORT_TEXT) or None,
        "sick_day": optional_text(facts.get("sick_day"), "sick_day", MAX_SICK_DAY),
        "hospital": optional_text(facts.get("hospital"), "hospital", MAX_HOSPITAL),
    }
