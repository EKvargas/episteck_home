"""The REST boundary: routes, refusals and what stays out of logs."""
from __future__ import annotations

import json
import logging
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from app.api import create_app
from app.domain.records import KINDS
from tests.support import DAY, DENY, NOW, OK, P, SETTINGS

HEADER = "X-Episteck-Delegation"


@pytest.fixture
def client(service):
    return TestClient(create_app(service))


def auth(token=OK):
    return {HEADER: token}


def propose(client, session=OK, **over):
    body = {"kind": "DAY", "key": "2027-01-01", "base_version": 0, "payload": DAY, **over}
    return client.post(f"/people/{P}/drafts", json=body, headers=auth(session))


def confirm(client, draft_id, kind="DAY", token=OK):
    return client.post(
        f"/people/{P}/drafts/{draft_id}/confirm", json={"kind": kind}, headers=auth(token))


def test_health_needs_no_session(client):
    assert client.get("/health").json() == {"status": "ok"}


def test_propose_confirm_and_read(client, repo_spy):
    proposed = propose(client).json()
    assert set(proposed) == {"draft_id", "key", "payload", "changes", "alerts", "totals"}
    assert confirm(client, proposed["draft_id"]).json() == {"key": "2027-01-01", "version": 1}
    assert repo_spy.latest(P, "DAY", "2027-01-01")["source"] == "APP_FORM"
    day = client.get(f"/people/{P}/days/2027-01-01", headers=auth()).json()
    assert day["version"] == 1
    assert client.get(f"/people/{P}/days/today", headers=auth()).json()["date"] == "2027-01-15"
    summary = client.get(f"/people/{P}/summary", headers=auth()).json()
    assert summary["today"]["date"] == "2027-01-15"
    records = client.get(
        f"/people/{P}/records/DAY", params={"start": "2027-01-01"}, headers=auth()).json()
    assert [r["key"] for r in records["records"]] == ["2027-01-01"]


def test_session_invalid_is_401(client):
    response = client.get(f"/people/{P}/summary")
    assert (response.status_code, response.json()) == (401, {"detail": "SESSION_INVALID"})


def test_access_denied_is_403(client):
    response = client.get(f"/people/{P}/summary", headers=auth(DENY))
    assert (response.status_code, response.json()) == (403, {"detail": "ACCESS_DENIED"})


def test_an_unknown_draft_is_404(client):
    response = confirm(client, "missing")
    assert (response.status_code, response.json()) == (404, {"detail": "NOT_FOUND"})


def test_a_version_conflict_is_409(client):
    response = propose(client, base_version=3)
    assert (response.status_code, response.json()) == (409, {"detail": "VERSION_CONFLICT"})


def test_an_expired_draft_is_409(client, clock):
    draft_id = propose(client).json()["draft_id"]
    clock.now = NOW + timedelta(minutes=31)
    response = confirm(client, draft_id)
    assert (response.status_code, response.json()) == (409, {"detail": "DRAFT_EXPIRED"})


def test_a_future_day_view_is_422(client):
    response = client.get(f"/people/{P}/days/2027-02-01", headers=auth())
    assert (response.status_code, response.json()) == (
        422, {"detail": "INVALID_FIELD", "field": "key", "reason": "IN_FUTURE"})


def test_an_invalid_field_is_422(client):
    response = propose(client, key="2027-02-01")
    assert (response.status_code, response.json()) == (
        422, {"detail": "INVALID_FIELD", "field": "key", "reason": "IN_FUTURE"})


def test_home_in_doubt_is_503(client, authorizer):
    authorizer.mode = "unavailable"
    response = client.get(f"/people/{P}/summary", headers=auth())
    assert (response.status_code, response.json()) == (503, {"detail": "SERVICE_UNAVAILABLE"})


def test_an_unexpected_error_is_503_and_logs_no_payload(client, repo_spy, caplog):
    def explode(*args):
        raise RuntimeError("SECRET value")

    repo_spy.save_draft = explode
    response = propose(client, payload={"meals": {"LUNCH": "SECRET lunch"}})
    assert (response.status_code, response.json()) == (503, {"detail": "SERVICE_UNAVAILABLE"})
    assert "SECRET" not in caplog.text and P not in caplog.text
    assert "Traceback" not in caplog.text


@pytest.mark.parametrize("body, field, reason", [
    ({"actor": "SECRET"}, "actor", "UNKNOWN_FIELD"),
    ({"actor_person_id": "SECRET"}, "actor_person_id", "UNKNOWN_FIELD"),
    ({"token": "SECRET"}, "token", "UNKNOWN_FIELD"),
    ({"source": "AGENT_PHOTO"}, "source", "UNKNOWN_FIELD"),
    ({"base_version": "SECRET"}, "base_version", "INVALID"),
    ({"base_version": "0"}, "base_version", "INVALID"),
    ({"payload": "SECRET"}, "payload", "INVALID"),
])
def test_a_refused_body_is_neither_echoed_nor_logged(client, repo_spy, caplog, body, field, reason):
    caplog.set_level(logging.DEBUG)
    response = propose(client, **body)
    assert response.status_code == 422
    assert response.json() == {"detail": "INVALID_FIELD", "field": field, "reason": reason}
    assert "SECRET" not in caplog.text
    assert repo_spy.calls == []


@pytest.mark.parametrize("content", [b'{"payload": SECRET', b'["SECRET"]', b""])
def test_a_body_that_is_not_an_object_is_422(client, content):
    response = client.post(
        f"/people/{P}/drafts", content=content,
        headers={**auth(), "Content-Type": "application/json"})
    assert response.status_code == 422
    assert response.json()["detail"] == "INVALID_FIELD" and "SECRET" not in response.text


@pytest.mark.parametrize("content", [
    b'{"kind": "SECRET\xff\xfe"}',
    b"[" * 100_000,
    b'{"payload": ' + b'{"a":' * 100_000,
])
def test_a_body_that_cannot_be_parsed_is_422(client, repo_spy, content):
    response = client.post(
        f"/people/{P}/drafts", content=content,
        headers={**auth(), "Content-Type": "application/json"})
    assert (response.status_code, response.json()) == (
        422, {"detail": "INVALID_FIELD", "field": "body", "reason": "INVALID"})
    assert repo_spy.calls == []


def test_an_unknown_route_is_still_404(client):
    assert client.get("/nowhere").status_code == 404


def test_a_lone_surrogate_in_a_key_is_422(client):
    body = {"kind": "QUESTION", "key": "\ud800", "base_version": 0, "payload": {}}
    response = client.post(
        f"/people/{P}/drafts", content=json.dumps(body),
        headers={**auth(), "Content-Type": "application/json"})
    assert response.status_code == 422
    assert response.json()["field"] == "key"


def test_confirm_refuses_unknown_fields(client):
    draft_id = propose(client).json()["draft_id"]
    response = client.post(
        f"/people/{P}/drafts/{draft_id}/confirm", json={"kind": "DAY", "actor": "x"},
        headers=auth())
    assert response.json()["field"] == "actor"


def test_typed_text_in_a_field_name_goes_to_the_caller_only(client, caplog):
    caplog.set_level(logging.DEBUG, logger="health")
    body = {"kind": "DAY", "key": "2027-01-01", "base_version": 0,
            "payload": {"doses": {"SECRET\ud800": {"state": "TAKEN"}}}}
    response = client.post(  # json.dumps escapes the lone surrogate; the client cannot send it raw
        f"/people/{P}/drafts", content=json.dumps(body),
        headers={**auth(), "Content-Type": "application/json"})
    assert response.status_code == 422
    assert response.json()["field"].startswith("doses.SECRET")
    assert "SECRET" not in "".join(
        r.getMessage() for r in caplog.records if r.name.startswith("health"))


def test_a_sibling_cannot_change_the_settings_over_rest(client):
    response = propose(client, session="token-sibling", kind="SETTINGS", key=None, payload=SETTINGS)
    assert response.status_code == 403


APP_KINDS = ("DAY", "QUESTION", "SETTINGS")
NOT_THE_APPS = {"detail": "INVALID_FIELD", "field": "kind", "reason": "INVALID_CHOICE"}


@pytest.mark.parametrize("kind, key, base, payload", [
    ("DAY", "2027-01-01", 0, DAY), ("QUESTION", None, 0, {"text": "¿Una pregunta de ejemplo?"}),
    ("SETTINGS", None, 1, SETTINGS),
])
def test_the_kinds_the_app_writes(client, kind, key, base, payload):
    proposed = propose(client, kind=kind, key=key, base_version=base, payload=payload)
    assert proposed.status_code == 200
    saved = confirm(client, proposed.json()["draft_id"], kind)
    assert (saved.status_code, saved.json()["version"]) == (200, base + 1)


@pytest.mark.parametrize("kind", [
    *(kind for kind in KINDS if kind not in APP_KINDS), "SECRET", "day", "", None, 5, ["DAY"]])
@pytest.mark.parametrize("session", [OK, DENY, "unknown"])
def test_the_app_writes_no_other_kind(client, repo_spy, authorizer, caplog, kind, session):
    caplog.set_level(logging.DEBUG)
    for response in (
        propose(client, session=session, kind=kind, key=None, payload={"text": "SECRET"}),
        confirm(client, "some-draft", kind, token=session),
    ):
        assert (response.status_code, response.json()) == (422, NOT_THE_APPS)
    assert authorizer.calls == [] and repo_spy.calls == []
    assert "SECRET" not in caplog.text


@pytest.mark.parametrize("kind", KINDS)
def test_the_app_reads_every_kind(client, kind):
    response = client.get(f"/people/{P}/records/{kind}", headers=auth())
    assert response.status_code == 200


def test_no_route_accepts_an_actor_or_token(client):
    schema = client.get("/openapi.json").json()
    names = {p["name"] for path in schema["paths"].values()
             for operation in path.values() for p in operation.get("parameters", [])}
    names |= {n for s in schema["components"]["schemas"].values() for n in s.get("properties", {})}
    assert not {"actor", "actor_person_id", "delegation", "token", "source"} & names


def test_the_saved_days_of_a_range(client):
    for key in ("2027-01-13", "2027-01-11"):
        draft = propose(client, key=key).json()["draft_id"]
        confirm(client, draft)
    url = f"/people/{P}/days"
    response = client.get(
        url, params={"start": "2027-01-09", "end": "2027-01-15"}, headers=auth())
    assert response.status_code == 200
    assert list(response.json()) == ["days"]
    assert [day["date"] for day in response.json()["days"]] == ["2027-01-11", "2027-01-13"]
    one = client.get(f"{url}/2027-01-11", headers=auth()).json()
    assert response.json()["days"][0] == one


@pytest.mark.parametrize("params, field, reason", [
    ({}, "start", "REQUIRED"),
    ({"start": "2027-01-09"}, "end", "REQUIRED"),
    ({"start": "2027-01-15", "end": "2027-01-09"}, "start", "AFTER_END"),
    ({"start": "2027-01-01", "end": "2027-02-01"}, "end", "TOO_LONG"),
])
def test_a_wrong_range_of_days_is_422(client, params, field, reason):
    response = client.get(f"/people/{P}/days", params=params, headers=auth())
    assert (response.status_code, response.json()) == (
        422, {"detail": "INVALID_FIELD", "field": field, "reason": reason})


def test_days_need_a_session_and_permission(client):
    params = {"start": "2027-01-09", "end": "2027-01-15"}
    url = f"/people/{P}/days"
    assert client.get(url, params=params).status_code == 401
    assert client.get(url, params=params, headers=auth(DENY)).status_code == 403
