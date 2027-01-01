"""Synthetic fixtures: a scripted Home, a spying repository and neutral sample records."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from app.authz import SESSION_INVALID, UNAVAILABLE, BatchDecision, validate_batch
from app.domain.validate import HealthInvalid

P = "PSN-90001"
OTHER = "PSN-90002"
ACTOR = "PSN-90009"
OK, DENY, SIBLING = "token-ok", "token-deny", "token-sibling"
NOW = datetime(2027, 1, 15, 12, 0, tzinfo=timezone.utc)
TODAY = "2027-01-15"

SETTINGS = {"timezone": "America/Bogota", "water_bottle_ml": 2000, "urine_bottle_ml": 500}


def pill(item_id: str, **over) -> dict:
    return {"id": item_id, "name": f"Pill {item_id}", "dose": "1", "moment": "BREAKFAST", **over}


PLAN = {"items": [pill("a"), pill("b", moment="NIGHT")]}
DAY = {"doses": {"a": {"state": "TAKEN", "time": "08:40"}}}
TARGETS = {
    "set_by": "Dr X",
    "set_on": "2027-01-01",
    "water_ml": 2000,
    "bp_call_above": {"systolic": 150, "diastolic": 95},
    "lab_call": [{"test": "POTASSIUM", "unit": "mmol/L", "above": "5,5"}],
}


CARD = {"picture": "KIDNEYS", "title": "Un título", "line": "Una línea", "tone": "PLAIN"}
STORY = {"as_of": "2027-01-10", "cards": [CARD]}
QUESTION = {"text": "¿Una pregunta de ejemplo?"}
EMERGENCY = {"set_by": "Dr X", "set_on": "2027-01-10"}


def lab(value_text: str, taken_on: str = "2027-01-10") -> dict:
    return {
        "taken_on": taken_on,
        "results": [{"test": "POTASSIUM", "value_text": value_text, "unit": "mmol/L"}],
    }


def seed(repo, kind: str, payload: dict, key: str = "current", person: str = P,
         now: datetime = NOW) -> dict:
    """Store the next version straight in the repository, past the service."""
    latest = repo.latest(person, kind, key)
    draft = repo.save_draft(
        person, kind, key, latest["version"] if latest else 0, payload, ACTOR, "APP_FORM", now
    )
    return repo.confirm(draft, ACTOR, now)


def at(day, hour, minute=0):
    """A moment of January 2027 on the person's clock, which is five hours behind UTC."""
    return datetime(2027, 1, day, hour, minute, tzinfo=timezone.utc) + timedelta(hours=5)


def save(service, kind, key, payload, base=0, person=P):
    draft = service.propose(OK, person, kind, key, base, payload, "APP_FORM")["draft_id"]
    return service.confirm(OK, person, kind, draft)


def refused(call) -> tuple[str, str]:
    with pytest.raises(HealthInvalid) as error:
        call()
    return error.value.field, error.value.reason


def actions(authorizer):
    _, requirements = authorizer.calls[-1]
    assert {(r.subject, r.domain) for r in requirements} == {(P, "HEALTH")}
    return [r.action for r in requirements]


def changes(service, kind, key, payload, base=0):
    return service.propose(OK, P, kind, key, base, payload, "APP_FORM")["changes"]


def change(field, before, after):
    return {"field": field, "before": before, "after": after}


class FakeAuthorizer:
    """Scripted Home. Builds its answer through the real ``validate_batch``."""

    # delegation -> (actor, the actions that actor holds on any person)
    GRANTS = {
        OK: (ACTOR, {"VIEW", "CREATE", "UPDATE", "MANAGE"}),
        SIBLING: ("PSN-90008", {"VIEW", "CREATE", "UPDATE"}),
        DENY: ("PSN-90007", set()),
    }

    def __init__(self) -> None:
        self.calls: list = []
        self.mode = "answer"
        self.grants = dict(self.GRANTS)

    def authorize(self, delegation, requirements):
        self.calls.append((delegation, tuple(requirements)))
        if self.mode == "raise":
            raise RuntimeError("home exploded")
        if self.mode == "session_invalid" or delegation not in self.grants:
            return BatchDecision(SESSION_INVALID)
        if self.mode == "unavailable":
            return BatchDecision(UNAVAILABLE)
        actor, actions = self.grants[delegation]
        decisions = [
            {"subject": r.subject, "domain": r.domain, "action": r.action,
             "allow": r.action in actions, "reason": "scripted"}
            for r in requirements
        ]
        if self.mode == "partial":
            decisions = decisions[:-1]
        return validate_batch(requirements, {"actor_person_id": actor, "decisions": decisions})


class SpyRepo:
    """Records every repository method the service touches."""

    def __init__(self, repo) -> None:
        self._repo = repo
        self.calls: list[str] = []

    def __getattr__(self, name):
        attr = getattr(self._repo, name)
        if not callable(attr):
            return attr

        def wrapper(*args, **kwargs):
            self.calls.append(name)
            return attr(*args, **kwargs)

        return wrapper
