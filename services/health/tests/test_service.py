"""HealthService: Home decides first, then the record rules. Synthetic data only."""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from app.domain.day import parse_day
from app.domain.validate import HealthInvalid
from app.service import (
    AccessDenied,
    HealthService,
    PolicyUnavailable,
    SessionInvalid,
)
from app.store.repo import DraftExpired, DraftNotFound, VersionConflict
from tests.support import (
    ACTOR, DAY, DENY, NOW, OK, OTHER, P, PLAN, SETTINGS, SIBLING, TARGETS, TODAY,
    actions, at, change, changes, lab, pill, refused, save, seed,
)

NOTE = {"on": "2027-01-01", "doctor": "Dr X", "text": "drink as agreed"}


def save_day(service, payload, key="2027-01-01", base=0):
    return save(service, "DAY", key, payload, base)


# --- access ------------------------------------------------------------------------
def test_denied_access_reads_nothing(service, repo_spy):
    with pytest.raises(AccessDenied):
        service.get_day(DENY, P, None)
    assert repo_spy.calls == []


def operations(service):
    return {
        "propose": lambda t: service.propose(t, P, "DAY", "2027-01-01", 0, DAY, "APP_FORM"),
        "confirm": lambda t: service.confirm(t, P, "DAY", "some-draft"),
        "get_day": lambda t: service.get_day(t, P, None),
        "get_summary": lambda t: service.get_summary(t, P),
        "get_days": lambda t: service.get_days(t, P, "2027-01-09", TODAY),
        "list_records": lambda t: service.list_records(t, P, "PLAN", None, None),
    }


OPERATIONS = ["propose", "confirm", "get_day", "get_days", "get_summary", "list_records"]


@pytest.mark.parametrize("name", OPERATIONS)
@pytest.mark.parametrize("token, mode, error", [
    (None, "answer", SessionInvalid),
    ("", "answer", SessionInvalid),
    (OK, "session_invalid", SessionInvalid),
    (OK, "unavailable", PolicyUnavailable),
    (OK, "partial", PolicyUnavailable),
    (OK, "raise", PolicyUnavailable),
    (DENY, "answer", AccessDenied),
])
def test_any_doubt_fails_closed_before_the_repository(
    service, repo_spy, authorizer, name, token, mode, error
):
    authorizer.mode = mode
    with pytest.raises(error):
        operations(service)[name](token)
    assert repo_spy.calls == []
    assert len(authorizer.calls) == (1 if token else 0)


@pytest.mark.parametrize("missing", ["VIEW", "CREATE", "UPDATE"])
def test_a_write_needs_every_one_of_its_actions(service, repo_spy, authorizer, missing):
    authorizer.grants[OK] = (ACTOR, {"VIEW", "CREATE", "UPDATE", "MANAGE"} - {missing})
    with pytest.raises(AccessDenied):
        service.propose(OK, P, "DAY", "2027-01-01", 0, DAY, "APP_FORM")
    assert repo_spy.calls == []


def test_each_operation_asks_home_once(service, authorizer):
    service.propose(OK, P, "DAY", "2027-01-01", 0, DAY, "APP_FORM")
    assert len(authorizer.calls) == 1


@pytest.mark.parametrize("kind, expected", [
    ("DAY", ["VIEW", "CREATE", "UPDATE"]),
    ("LAB", ["VIEW", "CREATE", "UPDATE"]),
    ("APPOINTMENT", ["VIEW", "CREATE", "UPDATE"]),
    ("NOTE", ["VIEW", "CREATE", "UPDATE"]),
    ("PLAN", ["VIEW", "MANAGE"]),
    ("TARGETS", ["VIEW", "MANAGE"]),
    ("SETTINGS", ["VIEW", "MANAGE"]),
    ("STORY", ["VIEW", "MANAGE"]),
    ("QUESTION", ["VIEW", "CREATE", "UPDATE"]),
    ("EMERGENCY", ["VIEW", "MANAGE"]),
])
def test_the_actions_of_a_write_go_in_one_batch(service, authorizer, kind, expected):
    with pytest.raises(DraftNotFound):
        service.confirm(OK, P, kind, "missing")
    assert len(authorizer.calls) == 1
    assert actions(authorizer) == expected


@pytest.mark.parametrize("name", ["get_day", "get_days", "list_records"])
def test_reading_needs_view_only(service, authorizer, name):
    operations(service)[name](OK)
    assert len(authorizer.calls) == 1
    assert actions(authorizer) == ["VIEW"]


@pytest.mark.parametrize("granted, may_write, may_manage", [
    ((), False, False),
    (("CREATE",), False, False),
    (("UPDATE",), False, False),
    (("CREATE", "UPDATE"), True, False),
    (("MANAGE",), False, True),
    (("CREATE", "MANAGE"), False, True),
    (("UPDATE", "MANAGE"), False, True),
    (("CREATE", "UPDATE", "MANAGE"), True, True),
])
def test_the_summary_says_what_the_viewer_may_do(
    service, authorizer, granted, may_write, may_manage
):
    authorizer.grants[OK] = (ACTOR, {"VIEW", *granted})
    summary = service.get_summary(OK, P)
    assert (summary["may_write"], summary["may_manage"]) == (may_write, may_manage)
    assert type(summary["may_write"]) is type(summary["may_manage"]) is bool
    assert len(authorizer.calls) == 1
    assert actions(authorizer) == ["VIEW", "CREATE", "UPDATE", "MANAGE"]


def test_no_other_permission_replaces_view(service, repo_spy, authorizer):
    authorizer.grants[OK] = (ACTOR, {"CREATE", "UPDATE", "MANAGE"})
    with pytest.raises(AccessDenied):
        service.get_summary(OK, P)
    assert repo_spy.calls == [] and len(authorizer.calls) == 1


@pytest.mark.parametrize("person", ["SELF", "", "  ", f" {P}", f"{P} "])
def test_a_person_must_be_named(service, repo_spy, authorizer, person):
    """Home resolves "SELF" to the actor; stored as written it would be shared by all."""
    assert refused(lambda: service.get_day(OK, person, None)) == ("person_id", "INVALID_ID")
    assert repo_spy.calls == [] and authorizer.calls == []


def test_a_sibling_cannot_change_the_pill_plan(service):
    with pytest.raises(AccessDenied):
        service.propose(SIBLING, P, "PLAN", None, 0, PLAN, "APP_FORM")


def test_the_actor_is_the_one_home_returns(service, repo_spy):
    save_day(service, DAY)
    assert repo_spy.latest(P, "DAY", "2027-01-01")["actor"] == ACTOR


# --- drafts ------------------------------------------------------------------------
def test_confirm_checks_the_draft_belongs_to_that_person_and_kind(service):
    d = service.propose(OK, P, "DAY", "2027-01-01", 0, DAY, "APP_FORM")["draft_id"]
    with pytest.raises(DraftNotFound):
        service.confirm(OK, OTHER, "DAY", d)
    with pytest.raises(DraftNotFound):
        service.confirm(OK, P, "NOTE", d)


@pytest.mark.parametrize("minutes", [0, 31])
def test_a_draft_is_invisible_to_anyone_but_its_proposer(service, repo_spy, clock, minutes):
    d = service.propose(OK, P, "DAY", "2027-01-01", 0, DAY, "APP_FORM")["draft_id"]
    clock.now = NOW + timedelta(minutes=minutes)
    for token, person, kind in [(SIBLING, P, "DAY"), (OK, OTHER, "DAY"), (OK, P, "NOTE")]:
        with pytest.raises(DraftNotFound):
            service.confirm(token, person, kind, d)
    assert repo_spy.latest(P, "DAY", "2027-01-01") is None


def test_an_expired_draft_tells_its_proposer(service, clock):
    d = service.propose(OK, P, "DAY", "2027-01-01", 0, DAY, "APP_FORM")["draft_id"]
    clock.now = NOW + timedelta(minutes=31)
    with pytest.raises(DraftExpired):
        service.confirm(OK, P, "DAY", d)


def test_a_deleted_draft_is_no_draft(service, clock):
    d = service.propose(OK, P, "DAY", "2027-01-01", 0, DAY, "APP_FORM")["draft_id"]
    clock.now = NOW + timedelta(days=8)
    service.propose(OK, OTHER, "NOTE", None, 0, NOTE, "APP_FORM")
    with pytest.raises(DraftNotFound):
        service.confirm(OK, P, "DAY", d)


def test_confirm_returns_key_and_version_again_on_a_retry(service):
    d = service.propose(OK, P, "DAY", "2027-01-01", 0, DAY, "APP_FORM")["draft_id"]
    for _ in range(2):
        assert service.confirm(OK, P, "DAY", d) == {"key": "2027-01-01", "version": 1}


@pytest.mark.parametrize("base", [1, -1])
def test_a_wrong_base_version_is_a_conflict(service, base):
    with pytest.raises(VersionConflict):
        service.propose(OK, P, "DAY", "2027-01-01", base, DAY, "APP_FORM")


@pytest.mark.parametrize("base", ["0", None, True, 0.0])
def test_base_version_must_be_an_integer(service, base):
    assert refused(lambda: service.propose(OK, P, "NOTE", None, base, NOTE, "APP_FORM")) == (
        "base_version", "INVALID_TYPE")


def test_two_drafts_on_one_version_conflict_on_confirm(service):
    first, second = (
        service.propose(OK, P, "DAY", "2027-01-01", 0, DAY, "APP_FORM")["draft_id"]
        for _ in range(2)
    )
    service.confirm(OK, P, "DAY", first)
    with pytest.raises(VersionConflict):
        service.confirm(OK, P, "DAY", second)


def test_a_plan_changed_while_proposing_a_day_is_a_conflict(service, seeded, repo_spy):
    def change_the_plan_first(*args, **kwargs):
        seed(seeded, "PLAN", {"items": [pill("z")]})
        return seeded.save_draft(*args, **kwargs)

    repo_spy.save_draft = change_the_plan_first
    with pytest.raises(VersionConflict):
        service.propose(OK, P, "DAY", "2027-01-01", 0, DAY, "APP_FORM")


# --- changes -----------------------------------------------------------------------
def test_a_second_mark_shows_the_first(service):
    save_day(service, {"doses": {"a": {"state": "TAKEN", "time": "08:40"}}})
    r = service.propose(OK, P, "DAY", "2027-01-01", 1, {"doses": {"a": {"state": "TAKEN", "time": "10:00"}}}, "APP_FORM")
    assert r["changes"] == [{"field": "doses.a.time", "before": "08:40", "after": "10:00"}]


def test_a_first_version_is_compared_with_an_empty_record(service):
    assert changes(service, "DAY", "2027-01-01", DAY) == [
        change("doses.a.state", None, "TAKEN"), change("doses.a.time", None, "08:40")]


def test_what_a_correction_drops_is_shown_and_a_list_is_one_field(service):
    bp = [{"moment": "MORNING", "systolic": 121, "diastolic": 79}]
    row = {"moment": "MORNING", "systolic": 121, "diastolic": 79, "pulse": None, "time": None}
    save_day(service, {**DAY, "bp": bp, "meals": {"LUNCH": "rice"}})
    assert changes(service, "DAY", "2027-01-01", DAY, base=1) == [
        change("bp", [row], None), change("meals.LUNCH", "rice", None)]


def test_zero_is_a_value_in_changes(service):
    water = {"water": {"opening_ml": 0}}
    assert changes(service, "DAY", "2027-01-01", water) == [
        change("water.opening_ml", None, 0)]


# --- keys, dates and doses ---------------------------------------------------------
def test_future_day_and_unknown_pill_are_refused(service):
    for key, day, field in [("2027-02-01", DAY, "key"), ("2027-01-01", {"doses": {"zz": {"state": "TAKEN"}}}, "doses.zz")]:
        with pytest.raises(HealthInvalid) as e:
            service.propose(OK, P, "DAY", key, 0, day, "APP_FORM")
        assert e.value.field == field


@pytest.mark.parametrize("key", [None, "today", "20270101", "2027-02-30", 5])
def test_a_day_needs_an_iso_date(service, key):
    assert refused(lambda: service.propose(OK, P, "DAY", key, 0, DAY, "APP_FORM"))[0] == "key"


def test_today_is_the_day_where_the_person_lives(service, clock):
    clock.now = datetime(2027, 1, 16, 3, 0, tzinfo=timezone.utc)  # still the 15th there
    service.propose(OK, P, "DAY", TODAY, 0, DAY, "APP_FORM")
    assert refused(lambda: service.propose(OK, P, "DAY", "2027-01-16", 0, DAY, "APP_FORM")) == (
        "key", "IN_FUTURE")
    assert service.get_day(OK, P, None)["date"] == TODAY


def test_a_day_needs_the_timezone_first(service_without_settings):
    with pytest.raises(HealthInvalid) as e:
        service_without_settings.propose(OK, P, "DAY", "2027-01-01", 0, DAY, "APP_FORM")
    assert (e.value.field, e.value.reason) == ("settings.timezone", "MISSING")
    assert refused(lambda: service_without_settings.get_day(OK, P, None)) == (
        "settings.timezone", "MISSING")


def test_a_correction_is_checked_against_the_plan_of_its_day(service, seeded):
    save_day(service, DAY)
    seed(seeded, "PLAN", {"items": [pill("z")]})
    service.propose(OK, P, "DAY", "2027-01-01", 1, DAY, "APP_FORM")
    marked_z = {"doses": {"z": {"state": "TAKEN"}}}
    assert refused(lambda: service.propose(OK, P, "DAY", "2027-01-01", 1, marked_z, "APP_FORM")) == (
        "doses.z", "UNKNOWN_ITEM")
    service.propose(OK, P, "DAY", "2027-01-02", 0, marked_z, "APP_FORM")


@pytest.mark.parametrize("kind", ["PLAN", "TARGETS", "SETTINGS"])
def test_a_managed_record_has_one_key(service_without_settings, kind):
    payload = {"PLAN": PLAN, "TARGETS": TARGETS, "SETTINGS": SETTINGS}[kind]
    service = service_without_settings
    for key in (None, "current"):
        assert service.propose(OK, P, kind, key, 0, payload, "APP_FORM")["key"] == "current"
    assert refused(lambda: service.propose(OK, P, kind, "other", 0, payload, "APP_FORM")) == (
        "key", "INVALID_KEY")


@pytest.mark.parametrize("kind, payload", [
    ("LAB", lab("5,9")), ("APPOINTMENT", {"on": "2027-02-01"}), ("NOTE", NOTE),
    ("QUESTION", {"text": "¿Una pregunta de ejemplo?"}),
])
def test_the_service_makes_new_keys_and_accepts_only_existing_ones(service, kind, payload):
    key = save(service, kind, None, payload)["key"]
    assert str(uuid.UUID(key)) == key
    assert save(service, kind, key, payload, base=1) == {"key": key, "version": 2}
    for person, given in ((P, "made-up"), (OTHER, key)):
        assert refused(lambda: service.propose(OK, person, kind, given, 0, payload, "APP_FORM")) == (
            "key", "UNKNOWN_KEY")


def test_an_unknown_kind_is_refused(service, repo_spy):
    assert refused(lambda: service.list_records(OK, P, "OTHER", None, None)) == (
        "kind", "INVALID_CHOICE")
    assert repo_spy.calls == []


# --- alerts and lab results --------------------------------------------------------
def test_a_proposal_carries_its_alerts(service, seeded):
    seed(seeded, "TARGETS", service.propose(OK, P, "TARGETS", None, 0, TARGETS, "APP_FORM")["payload"])
    proposed = service.propose(OK, P, "LAB", None, 0, lab("5,9"), "AGENT_PHOTO")
    assert proposed["alerts"] == [{"code": "CALL_DOCTOR", "field": "POTASSIUM"}]
    breathless = {"symptoms": {"flags": ["BREATHLESSNESS"]}}
    proposed = service.propose(OK, P, "DAY", "2027-01-01", 0, breathless, "APP_FORM")
    assert proposed["alerts"] == [{"code": "CALL_NOW", "field": "symptoms"}]


@pytest.mark.parametrize("value, checked", [("5,9", True), ("> 5,9", False), ("1,234", False)])
def test_every_view_says_whether_a_lab_value_was_checked(service, repo_spy, value, checked):
    save(service, "TARGETS", None, TARGETS)
    proposed = service.propose(OK, P, "LAB", None, 0, lab(value), "APP_FORM")
    assert proposed["payload"]["results"][0]["checked"] is checked
    assert proposed["changes"][-1]["after"][0]["checked"] is checked
    service.confirm(OK, P, "LAB", proposed["draft_id"])
    (record,) = service.list_records(OK, P, "LAB", None, None)
    assert record["payload"]["results"][0]["checked"] is checked
    (latest,) = service.get_summary(OK, P)["latest_labs"]
    assert latest["payload"]["results"][0]["checked"] is checked
    stored = repo_spy.latest(P, "LAB", proposed["key"])["payload"]
    assert "checked" not in stored["results"][0]


@pytest.mark.parametrize("unit, checked, code", [
    ("meq/lt", True, "CALL_DOCTOR"), ("mg/dL", False, None), (None, False, None),
])
def test_every_view_agrees_on_a_unit_against_the_recorded_limit(
    service, seeded, unit, checked, code
):
    seed(seeded, "TARGETS", service.propose(OK, P, "TARGETS", None, 0, TARGETS, "APP_FORM")["payload"])
    payload = lab("5,9")
    payload["results"][0]["unit"] = unit
    proposed = service.propose(OK, P, "LAB", None, 0, payload, "APP_FORM")
    assert proposed["alerts"] == ([{"code": code, "field": "POTASSIUM"}] if code else [])
    assert proposed["changes"][-1]["after"][0]["checked"] is checked
    service.confirm(OK, P, "LAB", proposed["draft_id"])
    (record,) = service.list_records(OK, P, "LAB", None, None)
    (latest,) = service.get_summary(OK, P)["latest_labs"]
    assert [view["results"][0]["checked"] for view in (
        proposed["payload"], record["payload"], latest["payload"])] == [checked] * 3


def lab_views(service):
    (record,) = service.list_records(OK, P, "LAB", None, None)
    (latest,) = service.get_summary(OK, P)["latest_labs"]
    return record, latest


def test_every_view_of_a_lab_carries_its_alerts(service, repo_spy):
    payload = lab("5,9")
    payload["results"][0]["ref_high"] = "5,1"
    proposed = service.propose(OK, P, "LAB", None, 0, payload, "APP_FORM")
    ask = [{"code": "ASK_SPECIALIST", "field": "POTASSIUM"}]
    assert proposed["alerts"] == ask
    service.confirm(OK, P, "LAB", proposed["draft_id"])
    assert [view["alerts"] for view in lab_views(service)] == [ask, ask]
    # A limit recorded later applies to a result saved before it.
    save(service, "TARGETS", None, TARGETS)
    call = [{"code": "CALL_DOCTOR", "field": "POTASSIUM"}]
    assert [view["alerts"] for view in lab_views(service)] == [call, call]
    assert "alerts" not in repo_spy.latest(P, "LAB", proposed["key"])["payload"]


def test_a_lab_with_nothing_to_warn_about_has_no_alerts(service):
    save(service, "TARGETS", None, TARGETS)
    save(service, "LAB", None, lab("5,1"))
    assert [view["alerts"] for view in lab_views(service)] == [[], []]


# --- reading -----------------------------------------------------------------------
def test_a_day_never_saved(service):
    view = service.get_day(OK, P, None)
    assert [(row["item_id"], row["state"], row["time"]) for row in view["doses"]] == [
        ("a", "UNMARKED", None), ("b", "UNMARKED", None)]
    assert view == {
        "date": TODAY, "version": 0, "saved_by": None, "saved_by_name": None,
        "saved_at": None, "payload": {}, "doses": view["doses"], "other_pills": [],
        "bp": None, "weight_g": None, "water": None, "urine": None, "meals": None,
        "symptoms": None, "alerts": [], "plan_version": None, "plan_changed": False,
    }


def test_a_saved_day_uses_the_plan_of_that_day(service, seeded):
    save_day(service, {**DAY, "water": {"opening_ml": 2000, "closing_ml": 500},
                       "urine": {"voids": [{"fill": "HALF"}]}})
    seed(seeded, "PLAN", {"items": [pill("z")]})
    view = service.get_day(OK, P, "2027-01-01")
    assert [(row["item_id"], row["state"]) for row in view["doses"]] == [
        ("a", "TAKEN"), ("b", "UNMARKED")]
    assert (view["version"], view["plan_version"], view["saved_by"]) == (1, 1, ACTOR)
    assert view["saved_at"] == "2027-01-15T12:00:00.000000+00:00"
    assert view["water"]["total"] == {"ml": 1500, "status": "COMPLETE"}
    assert view["urine"]["total"] == {"ml": 250, "count": 1, "status": "COMPLETE"}
    assert view["bp"] is None and view["meals"] is None


def test_a_day_saved_before_any_plan_shows_no_pills(service_without_settings, repo):
    seed(repo, "SETTINGS", SETTINGS)
    service = service_without_settings
    save_day(service, {"meals": {"LUNCH": "rice"}})
    seed(repo, "PLAN", PLAN)
    view = service.get_day(OK, P, "2027-01-01")
    assert (view["doses"], view["plan_version"], view["plan_changed"]) == ([], None, False)
    # A correction takes the current plan, so the day can take a mark after all.
    save_day(service, DAY, base=1)
    view = service.get_day(OK, P, "2027-01-01")
    assert states(view) == [("a", "TAKEN", False), ("b", "UNMARKED", False)]
    assert (view["plan_version"], view["plan_changed"]) == (1, True)


@pytest.mark.parametrize("day", ["yesterday", "20270101", "2027-13-01"])
def test_a_day_view_needs_an_iso_date(service, day):
    assert refused(lambda: service.get_day(OK, P, day)) == ("day", "INVALID_DATE")


def test_the_summary(service, seeded):
    seed(seeded, "TARGETS", service.propose(OK, P, "TARGETS", None, 0, TARGETS, "APP_FORM")["payload"])
    for on in ("2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04"):
        save(service, "LAB", None, lab("5,9", on))
        save(service, "NOTE", None, {**NOTE, "on": on})
    for on, time in [("2027-01-14", "09:00"), ("2027-03-01", None), (TODAY, "16:00"), (TODAY, "09:00")]:
        save(service, "APPOINTMENT", None, {"on": on, "time": time})
    summary = service.get_summary(OK, P)
    assert summary["today"] == service.get_day(OK, P, None)
    assert [r["payload"]["taken_on"][-2:] for r in summary["latest_labs"]] == ["04", "03", "02"]
    assert [r["payload"]["on"][-2:] for r in summary["latest_notes"]] == ["04", "03", "02"]
    assert summary["next_appointment"]["payload"] == {
        "on": TODAY, "time": "09:00", "doctor": None, "place": None, "questions": None,
        "withdrawn": False}
    assert summary["targets"]["version"] == 1
    assert summary["targets"]["payload"]["water_ml"] == 2000
    assert summary["settings"]["payload"] == SETTINGS
    assert summary["missing_limits"] == []


def test_the_summary_keeps_a_lab_call_that_the_newest_reports_do_not_carry(service):
    sodium = {"test": "SODIUM", "value_text": "140", "unit": "mmol/L"}
    old = save(service, "LAB", None, lab("5,9", "2027-01-01"))["key"]
    for on in ("2027-01-02", "2027-01-03", "2027-01-04"):
        save(service, "LAB", None, {"taken_on": on, "results": [sodium]})
    # No limits yet: nothing to call about, and the list is there.
    assert service.get_summary(OK, P)["open_lab_calls"] == []

    save(service, "TARGETS", None, TARGETS)
    summary = service.get_summary(OK, P)
    assert old not in [row["key"] for row in summary["latest_labs"]]
    assert summary["open_lab_calls"] == [{
        "key": old, "taken_on": "2027-01-01", "test": "POTASSIUM", "label": None,
        "value_text": "5,9", "unit": "mmol/L"}]
    assert service.get_summary(OK, OTHER)["open_lab_calls"] == []

    settling = save(service, "LAB", None, lab("4,9", "2027-01-05"))["key"]
    assert service.get_summary(OK, P)["open_lab_calls"] == []
    save(service, "LAB", settling, {**lab("4,9", "2027-01-05"), "withdrawn": True}, base=1)
    assert [call["key"] for call in service.get_summary(OK, P)["open_lab_calls"]] == [old]


def test_a_call_opens_again_when_the_report_that_settled_it_is_corrected(service):
    save(service, "TARGETS", None, TARGETS)
    old = save(service, "LAB", None, lab("5,9", "2027-01-02"))["key"]
    settling = save(service, "LAB", None, lab("4,9", "2027-01-05"))["key"]

    def open_calls():
        calls = service.get_summary(OK, P)["open_lab_calls"]
        return [(call["key"], call["value_text"]) for call in calls]

    assert open_calls() == []
    # It was taken before the one it seemed to settle.
    save(service, "LAB", settling, lab("4,9", "2027-01-01"), base=1)
    assert open_calls() == [(old, "5,9")]
    save(service, "LAB", settling, lab("4,9", "2027-01-05"), base=2)
    assert open_calls() == []
    # Its value cannot be read, so it was compared with nothing.
    save(service, "LAB", settling, lab("<4,9", "2027-01-05"), base=3)
    assert open_calls() == [(old, "5,9")]
    # Read again, it is beyond the limit too: the newest call is the one that stands.
    save(service, "LAB", settling, lab("5,8", "2027-01-05"), base=4)
    assert open_calls() == [(settling, "5,8")]


def test_the_summary_without_a_time_zone(service_without_settings, repo):
    service = service_without_settings
    save(service, "APPOINTMENT", None, {"on": "2027-03-01"})
    save(service, "LAB", None, lab("5,9"))
    summary = service.get_summary(OK, P)
    assert summary["today"] is None and summary["next_appointment"] is None
    assert summary["targets"] is None and summary["settings"] is None
    assert len(summary["latest_labs"]) == 1
    assert summary["open_lab_calls"] == []
    save(service, "TARGETS", None, TARGETS)
    assert len(service.get_summary(OK, P)["open_lab_calls"]) == 1


@pytest.mark.parametrize("over, missing", [
    ({"bp_call_above": None}, ["BP"]),
    ({"bp_call_above": None, "bp_call_below": {"systolic": 90, "diastolic": 50}}, ["BP"]),
    ({"bp_call_below": {"systolic": 90, "diastolic": 50}}, []),
    ({"water_ml": None}, ["WATER"]),
    ({"water_ml": 0}, []),
    ({"lab_call": [{"test": "SODIUM", "unit": "mmol/L", "below": "130"}]}, ["POTASSIUM"]),
])
def test_missing_limits(service, over, missing):
    save(service, "TARGETS", None, {**TARGETS, **over})
    assert service.get_summary(OK, P)["missing_limits"] == missing


def test_records_are_listed_with_their_version_and_range(service):
    save(service, "NOTE", None, NOTE)
    save(service, "NOTE", None, {**NOTE, "on": "2027-01-05"})
    (record,) = service.list_records(OK, P, "NOTE", "2027-01-02", "2027-01-05")
    assert record == {
        "key": record["key"], "version": 1, "plan_version": None, "saved_by": ACTOR,
        "saved_by_name": None, "saved_at": "2027-01-15T12:00:00.000000+00:00",
        "source": "APP_FORM",
        "payload": {**NOTE, "on": "2027-01-05", "withdrawn": False},
    }
    assert service.list_records(OK, OTHER, "NOTE", None, None) == []


@pytest.mark.parametrize("name", ["start", "end"])
def test_a_range_needs_iso_dates(service, name):
    bounds = {"start": None, "end": None, name: "january"}
    assert refused(lambda: service.list_records(OK, P, "NOTE", **bounds)) == (name, "INVALID_DATE")


# --- logs --------------------------------------------------------------------------
def test_logs_hold_no_health_data(service, caplog):
    caplog.set_level(logging.DEBUG)
    service.propose(OK, P, "NOTE", None, 0, {"on": "2027-01-01", "doctor": "Dr X", "text": "SECRET"}, "AGENT_CHAT")
    assert "SECRET" not in caplog.text and P not in caplog.text


def test_the_service_takes_no_actor():
    import inspect

    for name in OPERATIONS:
        parameters = list(inspect.signature(getattr(HealthService, name)).parameters)
        assert parameters[:2] == ["self", "delegation"]
        assert not {"actor", "actor_person_id"} & set(parameters)


# --- a plan that changes -----------------------------------------------------------
def states(view):
    return [(row["item_id"], row["state"], row["stopped"]) for row in view["doses"]]


NEW_PLAN = {"items": [pill("a"), pill("new", moment="NIGHT")]}
TAKEN = {"state": "TAKEN"}


def unknown(service, item_id, key, base=0) -> bool:
    marked = {"doses": {item_id: TAKEN}}
    return refused(lambda: service.propose(OK, P, "DAY", key, base, marked, "APP_FORM")) == (
        f"doses.{item_id}", "UNKNOWN_ITEM")


def replace_b_with_new(service):
    save(service, "PLAN", None, NEW_PLAN, base=1)


@pytest.mark.parametrize("first", [{"bp": [{"moment": "MORNING"}]}, {"meals": {"LUNCH": "rice"}}])
def test_today_always_uses_the_current_plan(service, repo_spy, first):
    save_day(service, first, key=TODAY)
    replace_b_with_new(service)
    view = service.get_day(OK, P, None)
    assert states(view) == [("a", "UNMARKED", False), ("new", "UNMARKED", False)]
    assert (view["plan_version"], view["plan_changed"]) == (2, True)
    assert service.get_summary(OK, P)["today"] == view
    save_day(service, {"doses": {"new": TAKEN}}, key=TODAY, base=1)
    assert repo_spy.latest(P, "DAY", TODAY)["plan_version"] == 2
    assert states(service.get_day(OK, P, None))[1] == ("new", "TAKEN", False)


def test_a_day_saved_before_any_plan_takes_marks_today(service_without_settings, repo):
    seed(repo, "SETTINGS", SETTINGS)
    service = service_without_settings
    save_day(service, {"meals": {"LUNCH": "rice"}}, key=TODAY)
    seed(repo, "PLAN", PLAN)
    view = service.get_day(OK, P, None)
    assert states(view) == [("a", "UNMARKED", False), ("b", "UNMARKED", False)]
    assert view["plan_changed"] is True
    save_day(service, DAY, key=TODAY, base=1)
    assert states(service.get_day(OK, P, None))[0] == ("a", "TAKEN", False)


@pytest.mark.parametrize("state", ["TAKEN", "SKIPPED"])
def test_a_marked_pill_the_new_plan_stopped_stays(service, seeded, state):
    seed(seeded, "PLAN", {"items": [pill("a"), pill("old", moment="NIGHT", dose="2",
                                                   missed_instruction="ask")]})
    save_day(service, {"doses": {"old": {"state": state, "time": "08:00"}}}, key=TODAY)
    save(service, "PLAN", None, NEW_PLAN, base=2)
    stopped = {"item_id": "old", "name": "Pill old", "dose": "2", "moment": "NIGHT",
               "state": state, "time": "08:00", "missed_instruction": None, "stopped": True,
               "last_taken_on": None, "in_current_plan": False}
    assert service.get_day(OK, P, None)["doses"][0] == stopped
    # Saved again under the new plan, twice: still valid and still named.
    again = {"doses": {"old": {"state": state, "time": "08:00"}, "a": TAKEN}}
    save_day(service, again, key=TODAY, base=1)
    save_day(service, again, key=TODAY, base=2)
    view = service.get_day(OK, P, None)
    assert view["plan_version"] == 3 and view["doses"][0] == stopped
    assert [row["item_id"] for row in view["doses"]] == ["old", "a", "new"]


def test_an_unmarked_pill_of_an_old_plan_is_gone_and_a_stranger_is_refused(service):
    save_day(service, DAY, key=TODAY)
    replace_b_with_new(service)
    assert [row["item_id"] for row in service.get_day(OK, P, None)["doses"]] == ["a", "new"]
    assert unknown(service, "zz", TODAY, base=1)


def test_a_past_day_keeps_the_plan_of_its_latest_version(service, repo_spy, clock):
    save_day(service, {"doses": {"b": TAKEN}}, key=TODAY)
    replace_b_with_new(service)
    save_day(service, {"doses": {"b": TAKEN}}, key=TODAY, base=1)
    clock.now = NOW + timedelta(days=1)
    save(service, "PLAN", None, {"items": [pill("third")]}, base=2)
    view = service.get_day(OK, P, TODAY)
    assert states(view) == [
        ("b", "TAKEN", True), ("a", "UNMARKED", False), ("new", "UNMARKED", False)]
    assert (view["plan_version"], view["plan_changed"]) == (2, True)
    correction = {"doses": {"b": {"state": "SKIPPED"}, "new": TAKEN}}
    save_day(service, correction, key=TODAY, base=2)
    assert repo_spy.latest(P, "DAY", TODAY)["plan_version"] == 2
    assert refused(lambda: service.propose(
        OK, P, "DAY", TODAY, 3, {"doses": {"third": TAKEN}}, "APP_FORM"))[1] == "UNKNOWN_ITEM"


def test_a_draft_confirmed_after_midnight_stores_what_was_shown(service, repo_spy, clock):
    clock.now = datetime(2027, 1, 16, 4, 59, tzinfo=timezone.utc)  # 23:59 on the 15th there
    save_day(service, {"meals": {"LUNCH": "rice"}}, key=TODAY)
    replace_b_with_new(service)
    draft = service.propose(OK, P, "DAY", TODAY, 1, {"doses": {"new": TAKEN}}, "APP_FORM")
    clock.now += timedelta(minutes=2)
    service.confirm(OK, P, "DAY", draft["draft_id"])
    assert repo_spy.latest(P, "DAY", TODAY)["plan_version"] == 2
    assert states(service.get_day(OK, P, TODAY)) == [
        ("a", "UNMARKED", False), ("new", "TAKEN", False)]


@pytest.mark.parametrize("changed", [{"name": "Other"}, {"dose": "2"}])
def test_a_pill_id_keeps_its_name_and_dose_for_ever(service, changed):
    replace_b_with_new(service)  # b is now only in an earlier version
    for item_id in ("a", "b"):
        items = {"items": [pill("new", moment="NIGHT"), pill(item_id, **changed)]}
        assert refused(lambda: service.propose(OK, P, "PLAN", None, 2, items, "APP_FORM")) == (
            "items.1.id", "REUSED")


def test_a_pill_id_may_change_its_moment_and_instruction(service):
    replace_b_with_new(service)
    items = {"items": [pill("a", moment="NIGHT", missed_instruction="ask"), pill("b")]}
    save(service, "PLAN", None, items, base=2)


def test_a_new_id_for_an_unchanged_pill_is_refused(service):
    same = {"items": [pill("b", moment="NIGHT"), pill("a2", name="Pill a")]}
    assert refused(lambda: proposed_plan(service, same)) == ("items.1.id", "SAME_PILL")
    # Its instruction is not what makes it the same pill.
    same["items"][1]["missed_instruction"] = "ask"
    assert refused(lambda: proposed_plan(service, same)) == ("items.1.id", "SAME_PILL")


@pytest.mark.parametrize("item", [
    pill("a2", name="Pill a", dose="2"), pill("a2", name="Pill a", moment="NIGHT"),
])
def test_a_new_id_for_a_changed_pill_is_accepted(service, item):
    proposed_plan(service, {"items": [item, pill("b", moment="NIGHT")]})


def test_a_second_equal_pill_beside_the_current_one_is_accepted(service):
    proposed_plan(service, {"items": [*PLAN["items"], pill("a2", name="Pill a")]})


def test_one_of_two_equal_pills_can_be_dropped(service):
    twins = {"items": [*PLAN["items"], pill("a2", name="Pill a")]}
    save(service, "PLAN", None, twins, base=1)
    proposed_plan(service, PLAN, base=2)
    proposed_plan(service, {"items": twins["items"][1:]}, base=2)


def test_a_pill_of_an_earlier_plan_may_come_back_with_a_new_id(service):
    replace_b_with_new(service)
    back = {"items": [*NEW_PLAN["items"], pill("b2", name="Pill b", moment="NIGHT")]}
    proposed_plan(service, back, base=2)


def test_another_persons_pill_ids_are_their_own(service):
    save(service, "PLAN", None, {"items": [pill("a", dose="9")]}, person=OTHER)


def test_dose_rows_carry_the_missed_instruction(service):
    save(service, "PLAN", None, {"items": [pill("a", missed_instruction="ask"), pill("b", moment="NIGHT")]}, base=1)
    assert [row["missed_instruction"] for row in service.get_day(OK, P, None)["doses"]] == [
        "ask", None]


# --- a sheet that arrives after the plan changed -----------------------------------
@pytest.fixture
def history(service_without_settings, repo, clock):
    """Plan 1 (a, b) from the 10th, plan 2 (a, new) from 12:00 on the 12th; it is the 15th."""
    seed(repo, "SETTINGS", SETTINGS, now=at(10, 9))
    seed(repo, "PLAN", PLAN, now=at(10, 9))
    seed(repo, "PLAN", NEW_PLAN, now=at(12, 12))
    return service_without_settings


def item_ids(view):
    return [row["item_id"] for row in view["doses"]]


@pytest.mark.parametrize("day, plan_version, ids", [
    ("2027-01-11", 1, ["a", "b"]),
    ("2027-01-10", 1, ["a", "b"]),  # the plan was made during that day
    ("2027-01-12", 2, ["a", "new"]),
    ("2027-01-13", 2, ["a", "new"]),
    ("2027-01-09", 2, ["a", "new"]),  # before any plan: the current one
])
def test_a_late_sheet_uses_the_plan_of_its_own_day(history, repo, day, plan_version, ids):
    assert item_ids(history.get_day(OK, P, day)) == ids
    save_day(history, {"doses": {ids[1]: TAKEN}}, key=day)
    assert repo.latest(P, "DAY", day)["plan_version"] == plan_version
    view = history.get_day(OK, P, day)
    assert view["plan_version"] == plan_version
    assert states(view) == [("a", "UNMARKED", False), (ids[1], "TAKEN", False)]


def test_a_pill_of_a_plan_not_in_force_that_day_is_refused(history):
    assert unknown(history, "new", "2027-01-11")
    assert unknown(history, "b", "2027-01-13")
    assert unknown(history, "b", TODAY)
    assert unknown(history, "b", "2027-01-09")


@pytest.mark.parametrize("moment, on_the_11th, on_the_12th", [
    (at(11, 23, 59), 2, 2),  # already the 12th in UTC
    (at(12, 0, 0), 1, 2),
    (at(12, 0, 1), 1, 2),
])
def test_the_plan_of_a_day_goes_by_the_persons_midnight(
    service_without_settings, repo, moment, on_the_11th, on_the_12th
):
    seed(repo, "SETTINGS", SETTINGS, now=at(10, 9))
    seed(repo, "PLAN", PLAN, now=at(10, 9))
    seed(repo, "PLAN", NEW_PLAN, now=moment)
    for day, version in (("2027-01-11", on_the_11th), ("2027-01-12", on_the_12th)):
        save_day(service_without_settings, {"doses": {"a": TAKEN}}, key=day)
        assert repo.latest(P, "DAY", day)["plan_version"] == version


@pytest.mark.parametrize("moment, accepted", [
    (at(12, 0, 0), False),  # replaced as the day began: never in force that day
    (at(12, 0, 1), True),
    (at(12, 23, 59), True),
])
def test_a_plan_replaced_at_midnight_was_not_in_force_that_day(
    service_without_settings, repo, moment, accepted
):
    seed(repo, "SETTINGS", SETTINGS, now=at(10, 9))
    seed(repo, "PLAN", PLAN, now=at(10, 9))
    seed(repo, "PLAN", NEW_PLAN, now=moment)
    service = service_without_settings
    if accepted:
        save_day(service, {"doses": {"b": TAKEN}}, key="2027-01-12")
        assert states(service.get_day(OK, P, "2027-01-12"))[0] == ("b", "TAKEN", True)
    else:
        assert unknown(service, "b", "2027-01-12")


REPLACED = {"items": [pill("a2", dose="2"), pill("b", moment="NIGHT")]}


@pytest.mark.parametrize("day_of_entry", [12, 13])
def test_a_pill_taken_before_the_plan_changed_that_day_is_accepted(
    service_without_settings, repo, clock, day_of_entry
):
    """Taken in the morning, plan replaced at midday, first saved that evening or later."""
    seed(repo, "SETTINGS", SETTINGS, now=at(10, 9))
    seed(repo, "PLAN", {"items": [pill("a", missed_instruction="ask"), pill("b", moment="NIGHT")]},
         now=at(10, 9))
    seed(repo, "PLAN", REPLACED, now=at(12, 12))
    service = service_without_settings
    clock.now = at(day_of_entry, 20)
    save_day(service, DAY, key="2027-01-12")
    view = service.get_day(OK, P, "2027-01-12")
    assert states(view) == [
        ("a", "TAKEN", True), ("a2", "UNMARKED", False), ("b", "UNMARKED", False)]
    assert view["doses"][0] == {
        "item_id": "a", "name": "Pill a", "dose": "1", "moment": "BREAKFAST",
        "state": "TAKEN", "time": "08:40", "missed_instruction": None, "stopped": True,
        "last_taken_on": None, "in_current_plan": False}
    assert (view["plan_version"], view["plan_changed"]) == (2, True)
    if day_of_entry == 12:
        assert service.get_summary(OK, P)["today"] == view
        assert proposed_plan(service, REPLACED, base=2)["marked_today"] == [MARKED_A]


def test_every_plan_of_a_day_with_two_changes_counts(service_without_settings, repo, clock):
    seed(repo, "SETTINGS", SETTINGS, now=at(10, 9))
    for hour, item_id in ((0, "p1"), (10, "p2"), (18, "p3")):
        seed(repo, "PLAN", {"items": [pill(item_id)]}, now=at(12, hour))
    service, day = service_without_settings, "2027-01-12"
    clock.now = at(12, 21)
    save_day(service, {"doses": {"p1": TAKEN, "p2": TAKEN, "p3": TAKEN}}, key=day)
    expected = [("p1", "TAKEN", True), ("p2", "TAKEN", True), ("p3", "TAKEN", False)]
    assert states(service.get_day(OK, P, day)) == expected
    clock.now = at(13, 9)
    view = service.get_day(OK, P, day)
    assert states(view) == expected and view["plan_changed"] is True
    assert unknown(service, "p1", "2027-01-13")


def test_a_day_proposal_confirmed_after_another_plan_change(service, repo_spy, clock):
    draft = service.propose(OK, P, "DAY", TODAY, 0, DAY, "APP_FORM")["draft_id"]
    clock.now = NOW + timedelta(minutes=5)
    save(service, "PLAN", None, RENAMED, base=1)
    clock.now = NOW + timedelta(minutes=10)
    service.confirm(OK, P, "DAY", draft)
    assert repo_spy.latest(P, "DAY", TODAY)["plan_version"] == 1  # what was shown
    view = service.get_day(OK, P, None)
    assert states(view) == [
        ("a", "TAKEN", True), ("a2", "UNMARKED", False), ("b", "UNMARKED", False)]
    assert (view["plan_version"], view["plan_changed"]) == (2, True)
    clock.now = NOW + timedelta(days=1)
    view = service.get_day(OK, P, TODAY)
    assert states(view) == [("a", "TAKEN", False), ("b", "UNMARKED", False)]
    assert (view["plan_version"], view["plan_changed"]) == (1, True)
    # The replacement was in force that day too, so a late mark for it is accepted.
    save_day(service, {"doses": {**DAY["doses"], "a2": TAKEN}}, key=TODAY, base=1)
    assert states(service.get_day(OK, P, TODAY))[0] == ("a2", "TAKEN", True)


def test_a_plan_changed_while_proposing_a_past_day_with_its_own_plan(history, repo, monkeypatch):
    """The plan of a past day is settled, so a change made now is no conflict for it."""
    keep = repo.save_draft

    def change_the_plan_first(*args, **kwargs):
        monkeypatch.setattr(repo, "save_draft", keep)
        seed(repo, "PLAN", {"items": [pill("z")]})
        return keep(*args, **kwargs)

    monkeypatch.setattr(repo, "save_draft", change_the_plan_first)
    save_day(history, {"doses": {"b": TAKEN}}, key="2027-01-11")
    assert repo.latest(P, "DAY", "2027-01-11")["plan_version"] == 1


def test_a_marked_pill_is_still_named_after_the_time_zone_moves(
    service_without_settings, repo, clock
):
    seed(repo, "SETTINGS", SETTINGS, now=at(10, 9))
    seed(repo, "PLAN", PLAN, now=at(10, 9))
    seed(repo, "PLAN", RENAMED, now=at(12, 1))
    service = service_without_settings
    clock.now = at(12, 20)
    save_day(service, DAY, key="2027-01-12")
    # Where it was still the 11th at that moment, plan 1 was never in force on the 12th.
    seed(repo, "SETTINGS", {**SETTINGS, "timezone": "Pacific/Pago_Pago"}, now=clock.now)
    clock.now = at(13, 20)
    assert states(service.get_day(OK, P, "2027-01-12"))[0] == ("a", "TAKEN", True)


# --- totals and bottle sizes -------------------------------------------------------
FULL_VOID = {"urine": {"voids": [{"fill": "FULL"}]}}


@pytest.mark.parametrize("key", ["2027-01-01", TODAY])
def test_a_total_changes_only_with_a_new_version_of_the_day(service, seeded, clock, key):
    save_day(service, FULL_VOID, key=key)
    clock.now = NOW + timedelta(minutes=1)
    seed(seeded, "SETTINGS", {**SETTINGS, "urine_bottle_ml": 1000}, now=clock.now)
    assert service.get_day(OK, P, key)["urine"]["total"]["ml"] == 500
    # Saving the day again with no other change applies the corrected size.
    clock.now = NOW + timedelta(minutes=2)
    proposed = service.propose(OK, P, "DAY", key, 1, FULL_VOID, "APP_FORM")
    assert proposed["changes"] == []
    assert service.confirm(OK, P, "DAY", proposed["draft_id"])["version"] == 2
    assert service.get_day(OK, P, key)["urine"]["total"]["ml"] == 1000


MISREAD = {"water": {"opening_ml": 2000, "closing_ml": 500},
           "urine": {"voids": [{"fill": "HALF"}], "elsewhere": 1}}


def test_a_day_proposal_shows_its_totals(service):
    proposed = service.propose(OK, P, "DAY", TODAY, 0, MISREAD, "APP_FORM")
    assert proposed["totals"] == {
        "water": {"ml": 1500, "status": "COMPLETE"},
        "urine": {"ml": 250, "count": 2, "status": "PARTIAL"},
    }
    service.confirm(OK, P, "DAY", proposed["draft_id"])
    view = service.get_day(OK, P, None)
    assert {name: view[name]["total"] for name in ("water", "urine")} == proposed["totals"]


def test_a_proposal_uses_the_bottles_in_force_now(service, clock):
    save_day(service, MISREAD, key=TODAY)
    clock.now = NOW + timedelta(minutes=1)
    save(service, "SETTINGS", None, {**SETTINGS, "urine_bottle_ml": 1000}, base=1)
    proposed = service.propose(OK, P, "DAY", TODAY, 1, MISREAD, "APP_FORM")
    assert proposed["totals"]["urine"]["ml"] == 500


def test_the_totals_of_a_day_without_water_or_urine(service):
    proposed = service.propose(OK, P, "DAY", TODAY, 0, DAY, "APP_FORM")
    assert proposed["totals"] == {"water": None, "urine": None}
    level_only = {"water": {"opening_ml": 2000}}
    proposed = service.propose(OK, P, "DAY", TODAY, 0, level_only, "APP_FORM")
    assert proposed["totals"]["water"] == {"ml": None, "status": "INCOMPLETE"}


def test_only_a_day_proposal_has_totals(service):
    assert "totals" not in service.propose(OK, P, "NOTE", None, 0, NOTE, "APP_FORM")


# --- dates after today -------------------------------------------------------------
@pytest.mark.parametrize("kind, field, payload", [
    ("LAB", "taken_on", lab("5,9")), ("NOTE", "on", NOTE),
])
def test_a_lab_or_a_note_cannot_be_dated_after_today(service, clock, kind, field, payload):
    clock.now = at(15, 23)  # already the 16th in UTC
    save(service, kind, None, {**payload, field: TODAY})
    future = {**payload, field: "2027-01-16"}
    assert refused(lambda: service.propose(OK, P, kind, None, 0, future, "APP_FORM")) == (
        field, "IN_FUTURE")


@pytest.mark.parametrize("kind, field, payload", [
    ("LAB", "taken_on", lab("5,9")), ("NOTE", "on", NOTE),
])
def test_without_a_time_zone_today_is_the_latest_date_on_earth(
    service_without_settings, clock, kind, field, payload
):
    service = service_without_settings
    clock.now = datetime(2027, 1, 15, 9, 59, tzinfo=timezone.utc)  # the 15th at UTC+14
    tomorrow = {**payload, field: "2027-01-16"}
    assert refused(lambda: service.propose(OK, P, kind, None, 0, tomorrow, "APP_FORM")) == (
        field, "IN_FUTURE")
    clock.now += timedelta(minutes=1)
    save(service, kind, None, tomorrow)


def test_a_day_view_after_today_is_refused_like_a_future_day(service, clock):
    clock.now = at(15, 23)
    assert service.get_day(OK, P, TODAY)["date"] == TODAY
    view = refused(lambda: service.get_day(OK, P, "2027-01-16"))
    proposal = refused(lambda: service.propose(OK, P, "DAY", "2027-01-16", 0, DAY, "APP_FORM"))
    assert view == proposal == ("key", "IN_FUTURE")


# --- withdrawn records -------------------------------------------------------------
def test_a_withdrawn_lab_leaves_the_summary_and_stays_on_the_record(service, repo_spy):
    save(service, "TARGETS", None, TARGETS)
    for day in ("01", "02", "03"):
        save(service, "LAB", None, lab("5,1", f"2027-01-{day}"))
    key = save(service, "LAB", None, lab("5,9"))["key"]
    proposed = service.propose(
        OK, P, "LAB", key, 1, {**lab("5,9"), "withdrawn": True}, "APP_FORM")
    assert proposed["changes"] == [change("withdrawn", False, True)]
    assert proposed["alerts"] == []
    service.confirm(OK, P, "LAB", proposed["draft_id"])
    latest = service.get_summary(OK, P)["latest_labs"]
    assert [r["payload"]["taken_on"][-2:] for r in latest] == ["03", "02", "01"]
    record = service.list_records(OK, P, "LAB", None, None)[-1]
    assert (record["key"], record["version"], record["alerts"]) == (key, 2, [])
    assert record["payload"]["withdrawn"] is True
    assert len(repo_spy.history(P, "LAB", key)) == 2


def test_a_withdrawn_appointment_or_note_leaves_the_summary(service):
    for kind, first, second in [
        ("APPOINTMENT", {"on": "2027-02-01"}, {"on": "2027-02-02"}),
        ("NOTE", {**NOTE, "on": "2027-01-02"}, NOTE),
    ]:
        key = save(service, kind, None, first)["key"]
        save(service, kind, None, second)
        save(service, kind, key, {**first, "withdrawn": True}, base=1)
        assert len(service.list_records(OK, P, kind, None, None)) == 2
    summary = service.get_summary(OK, P)
    assert summary["next_appointment"]["payload"]["on"] == "2027-02-02"
    assert [note["payload"]["on"] for note in summary["latest_notes"]] == ["2027-01-01"]


def test_a_new_record_does_not_announce_that_it_is_not_withdrawn(service):
    assert [c["field"] for c in changes(service, "NOTE", None, NOTE)] == ["on", "doctor", "text"]


def test_a_withdrawal_can_be_taken_back(service):
    key = save(service, "NOTE", None, {**NOTE, "withdrawn": True})["key"]
    assert service.get_summary(OK, P)["latest_notes"] == []
    assert changes(service, "NOTE", key, NOTE, base=1) == [change("withdrawn", True, False)]
    save(service, "NOTE", key, NOTE, base=1)
    assert len(service.get_summary(OK, P)["latest_notes"]) == 1


# --- summary and views -------------------------------------------------------------
@pytest.mark.parametrize("time, stays", [("06:59", False), ("07:00", True), (None, True)])
def test_the_next_appointment_has_not_passed_yet(service, time, stays):
    save(service, "APPOINTMENT", None, {"on": TODAY, "time": time})  # it is 07:00 there
    save(service, "APPOINTMENT", None, {"on": "2027-02-01", "time": "00:01"})
    on = service.get_summary(OK, P)["next_appointment"]["payload"]["on"]
    assert on == (TODAY if stays else "2027-02-01")


def test_potassium_needs_an_upper_limit(service):
    below = {"test": "POTASSIUM", "unit": "mmol/L", "below": "3,5"}
    save(service, "TARGETS", None, {**TARGETS, "lab_call": [below]})
    assert service.get_summary(OK, P)["missing_limits"] == ["POTASSIUM"]


@pytest.mark.parametrize("kind, payload, field", [
    ("NOTE", {"on": "2027-01-01", "text": "x\ud800"}, "text"),
    ("DAY", {"meals": {"LUNCH": "\udfff"}}, "meals.LUNCH"),
    ("PLAN", {"items": [pill("c\ud800")]}, "items.0.id"),
])
def test_a_lone_surrogate_in_a_text_is_refused(service, kind, payload, field):
    key = {"DAY": TODAY}.get(kind)
    base = 1 if kind == "PLAN" else 0
    assert refused(lambda: service.propose(OK, P, kind, key, base, payload, "APP_FORM")) == (
        field, "INVALID_TEXT")


# --- a pill already taken, then the plan changes -----------------------------------
RENAMED = {"items": [pill("a2", name="Pill A"), pill("b", moment="NIGHT")]}
MARKED_A = {"item_id": "a", "name": "Pill a", "dose": "1", "state": "TAKEN", "time": "08:40"}


def test_a_taken_pill_is_seen_before_its_replacement(service):
    save_day(service, DAY, key=TODAY)
    save(service, "PLAN", None, RENAMED, base=1)
    assert states(service.get_day(OK, P, None)) == [
        ("a", "TAKEN", True), ("a2", "UNMARKED", False), ("b", "UNMARKED", False)]


def proposed_plan(service, plan, base=1):
    return service.propose(OK, P, "PLAN", None, base, plan, "APP_FORM")


def test_a_plan_proposal_names_the_pills_marked_today_that_it_drops(
    service, repo_spy, authorizer
):
    save_day(service, {"doses": {"a": DAY["doses"]["a"], "b": {"state": "SKIPPED"}}}, key=TODAY)
    authorizer.calls.clear()
    assert proposed_plan(service, RENAMED)["marked_today"] == [MARKED_A]
    assert len(authorizer.calls) == 1 and actions(authorizer) == ["VIEW", "MANAGE"]
    assert proposed_plan(service, {"items": []})["marked_today"] == [
        MARKED_A, {"item_id": "b", "name": "Pill b", "dose": "1", "state": "SKIPPED",
                   "time": None}]
    assert proposed_plan(service, PLAN)["marked_today"] == []


def test_a_pill_stopped_earlier_today_is_still_named(service):
    save_day(service, DAY, key=TODAY)
    save(service, "PLAN", None, RENAMED, base=1)
    assert proposed_plan(service, RENAMED, base=2)["marked_today"] == [MARKED_A]


@pytest.mark.parametrize("key", ["2027-01-14", None])
def test_nothing_is_marked_today(service, key):
    if key:
        save_day(service, DAY, key=key)
    assert proposed_plan(service, RENAMED)["marked_today"] == []


def test_without_a_time_zone_nothing_is_marked_today(service_without_settings):
    assert proposed_plan(service_without_settings, PLAN, base=0)["marked_today"] == []


@pytest.mark.parametrize("kind, key, payload", [
    ("DAY", TODAY, DAY), ("LAB", None, lab("5,9")), ("NOTE", None, NOTE),
    ("TARGETS", None, TARGETS), ("SETTINGS", None, SETTINGS),
])
def test_only_a_plan_proposal_has_marked_today(service, kind, key, payload):
    base = 1 if kind == "SETTINGS" else 0
    assert "marked_today" not in service.propose(OK, P, kind, key, base, payload, "APP_FORM")


@pytest.mark.parametrize("saved_at, changed", [
    (NOW, True),
    (datetime(2027, 1, 15, 5, 0, tzinfo=timezone.utc), True),  # 00:00 there
    (datetime(2027, 1, 15, 4, 59, tzinfo=timezone.utc), False),  # still the 14th there
])
def test_a_plan_saved_today_has_changed_before_the_day_is_saved(
    service, seeded, saved_at, changed
):
    seed(seeded, "PLAN", NEW_PLAN, now=saved_at)
    assert service.get_day(OK, P, None)["plan_changed"] is changed
    assert service.get_summary(OK, P)["today"]["plan_changed"] is changed
    # A past day is judged by its own saved versions.
    assert service.get_day(OK, P, "2027-01-01")["plan_changed"] is False


def test_a_first_plan_saved_today_is_not_a_change(service):
    assert service.get_day(OK, P, None)["plan_changed"] is False


def test_a_plan_changed_today_shows_on_a_day_first_saved_after_it(service):
    replace_b_with_new(service)
    save_day(service, {"doses": {"new": TAKEN}}, key=TODAY)
    assert service.get_day(OK, P, None)["plan_changed"] is True


# --- text that cannot be stored ----------------------------------------------------
@pytest.mark.parametrize("kind", ["DAY", "LAB", "APPOINTMENT", "NOTE", "PLAN"])
def test_a_lone_surrogate_in_a_key_is_an_unknown_key(service, kind):
    assert refused(lambda: service.propose(OK, P, kind, "\ud800", 0, NOTE, "APP_FORM")) == (
        "key", "UNKNOWN_KEY")


def test_a_lone_surrogate_as_a_draft_id_is_no_draft(service):
    with pytest.raises(DraftNotFound):
        service.confirm(OK, P, "DAY", "\ud800")


# --- what the screens need ---------------------------------------------------------
def with_settings(service, base=1, **over):
    save(service, "SETTINGS", None, {**SETTINGS, **over}, base=base)


def ids(rows):
    return [row["item_id"] for row in rows]


def test_day_view_carries_the_saved_payload(service):
    save_day(service, {**DAY, "weight_g": 70500})
    view = service.get_day(OK, P, "2027-01-01")
    assert view["payload"] == parse_day({**DAY, "weight_g": 70500})
    assert view["weight_g"] == 70500
    assert service.get_day(OK, P, None)["payload"] == {}


def test_a_pill_dropped_today_is_offered_apart(service):
    save(service, "PLAN", None, {"items": [pill("a")]}, base=1)
    view = service.get_day(OK, P, None)
    assert view["other_pills"] == [
        {"item_id": "b", "name": "Pill b", "dose": "1", "moment": "NIGHT",
         "in_current_plan": False}]
    assert ids(view["doses"]) == ["a"]
    # It can still be marked, and yesterday had no such pill.
    save_day(service, {"doses": {"b": TAKEN}}, key=TODAY)
    assert service.get_day(OK, P, "2027-01-14")["other_pills"] == []


def test_a_marked_dropped_pill_is_not_offered_again(service):
    save_day(service, {"doses": {"b": TAKEN}}, key=TODAY)
    save(service, "PLAN", None, {"items": [pill("a")]}, base=1)
    view = service.get_day(OK, P, None)
    assert states(view) == [("b", "TAKEN", True), ("a", "UNMARKED", False)]
    assert view["other_pills"] == []


def test_a_past_day_offers_the_pills_of_the_plan_that_came_later_that_day(service, clock):
    save_day(service, DAY, key=TODAY)
    save(service, "PLAN", None, {"items": [pill("c")]}, base=1)
    save(service, "PLAN", None, {"items": [pill("d"), pill("c", moment="LUNCH")]}, base=2)
    clock.now = NOW + timedelta(days=1)
    view = service.get_day(OK, P, TODAY)
    assert ids(view["doses"]) == ["a", "b"]
    assert [(row["item_id"], row["moment"]) for row in view["other_pills"]] == [
        ("d", "BREAKFAST"), ("c", "LUNCH")]


def in_list_now(rows):
    return {row["item_id"]: row["in_current_plan"] for row in rows}


def test_a_pill_that_came_after_the_last_save_is_in_the_list_now(service, clock):
    """Both are outside the list the day keeps, but only one of them is over."""
    save_day(service, {"doses": {"b": TAKEN}}, key=TODAY)
    replace_b_with_new(service)
    clock.now = NOW + timedelta(days=1)
    view = service.get_day(OK, P, TODAY)
    assert in_list_now(view["doses"]) == {"a": True, "b": False}
    assert in_list_now(view["other_pills"]) == {"new": True}
    # Marked, it is a row outside the list of that day, and still in the one of now.
    save_day(service, {"doses": {"b": TAKEN, "new": TAKEN}}, key=TODAY, base=1)
    view = service.get_day(OK, P, TODAY)
    assert states(view)[0] == ("new", "TAKEN", True) and view["other_pills"] == []
    assert in_list_now(view["doses"]) == {"new": True, "a": True, "b": False}
    save(service, "PLAN", None, {"items": [pill("a")]}, base=2)
    assert in_list_now(service.get_day(OK, P, TODAY)["doses"]) == {
        "new": False, "a": True, "b": False}


def test_a_changed_dose_is_a_new_pill_of_the_list(service, clock):
    save_day(service, DAY, key=TODAY)
    save(service, "PLAN", None, RENAMED, base=1)
    clock.now = NOW + timedelta(days=1)
    view = service.get_day(OK, P, TODAY)
    assert in_list_now(view["doses"]) == {"a": False, "b": True}
    assert in_list_now(view["other_pills"]) == {"a2": True}


def test_without_a_list_no_pill_is_in_it(service, clock):
    save_day(service, DAY, key=TODAY)
    save(service, "PLAN", None, {"items": []}, base=1)
    assert in_list_now(service.get_day(OK, P, None)["doses"]) == {"a": False}


def with_injection(service):
    items = [pill("a"), pill("x", moment="NOT_DAILY")]
    save(service, "PLAN", None, {"items": items}, base=1)


def last_taken(view):
    return {row["item_id"]: (row["state"], row["last_taken_on"]) for row in view["doses"]}


def test_not_daily_says_when_it_was_last_taken(service):
    with_injection(service)
    assert last_taken(service.get_day(OK, P, None))["x"] == ("UNMARKED", None)
    save_day(service, {"doses": {"x": TAKEN, "a": TAKEN}}, key="2027-01-08")
    # A daily pill has no such date: the day itself says it.
    assert last_taken(service.get_day(OK, P, None)) == {
        "a": ("UNMARKED", None), "x": ("UNMARKED", "2027-01-08")}
    assert last_taken(service.get_day(OK, P, "2027-01-08"))["x"] == ("TAKEN", "2027-01-08")


def test_last_taken_ignores_later_days(service):
    with_injection(service)
    save_day(service, {"doses": {"x": TAKEN}}, key="2027-01-08")
    assert last_taken(service.get_day(OK, P, "2027-01-07"))["x"] == ("UNMARKED", None)


def given_then_replaced(service, *, old, new):
    """``old`` was taken on 8 January; then the plan has ``new`` in its place."""
    save(service, "PLAN", None, {"items": [pill("a"), old]}, base=1)
    save_day(service, {"doses": {old["id"]: TAKEN}}, key="2027-01-08")
    save(service, "PLAN", None, {"items": [pill("a"), new]}, base=2)


STRONGER = pill("x2", name="Pill x", dose="2", moment="NOT_DAILY")


@pytest.mark.parametrize("old", [
    pill("x", moment="NOT_DAILY"),
    pill("x", moment="BREAKFAST"),  # it was daily then
    pill("x", moment="NOT_DAILY", name="PILL   X"),
])
def test_a_changed_dose_keeps_the_last_date_of_the_medicine(service, old):
    given_then_replaced(service, old=old, new=STRONGER)
    assert last_taken(service.get_day(OK, P, None))["x2"] == ("UNMARKED", "2027-01-08")
    # The later day is still unknown to an earlier one.
    assert last_taken(service.get_day(OK, P, "2027-01-07"))["x2"] == ("UNMARKED", None)


def test_another_medicine_does_not_lend_its_date(service):
    given_then_replaced(
        service, old=pill("y", moment="NOT_DAILY"), new=pill("x", moment="NOT_DAILY"))
    assert last_taken(service.get_day(OK, P, None))["x"] == ("UNMARKED", None)


def test_the_new_dose_shows_that_the_old_one_was_taken_today(service):
    with_injection(service)
    save_day(service, {"doses": {"x": TAKEN}}, key=TODAY)
    save(service, "PLAN", None, {"items": [STRONGER]}, base=2)
    assert last_taken(service.get_day(OK, P, None)) == {
        "x": ("TAKEN", TODAY), "x2": ("UNMARKED", TODAY)}


def test_the_store_is_asked_once_for_each_medicine_that_is_not_daily(service, repo_spy):
    given_then_replaced(service, old=pill("x", moment="NOT_DAILY"), new=STRONGER)
    repo_spy.calls.clear()
    service.get_day(OK, P, None)
    assert repo_spy.calls.count("last_taken") == 1


def test_saved_by_name_comes_from_settings(service):
    save_day(service, DAY)
    save(service, "NOTE", None, NOTE)
    save(service, "LAB", None, lab("5,1"))
    save(service, "APPOINTMENT", None, {"on": "2027-02-01"})
    save(service, "TARGETS", None, TARGETS)

    def names():
        summary = service.get_summary(OK, P)
        return {
            service.get_day(OK, P, "2027-01-01")["saved_by_name"],
            *(row["saved_by_name"] for kind in ("DAY", "NOTE", "LAB", "SETTINGS")
              for row in service.list_records(OK, P, kind, None, None)),
            *(summary[one]["saved_by_name"]
              for one in ("next_appointment", "targets", "settings")),
            *(row["saved_by_name"] for many in ("latest_labs", "latest_notes")
              for row in summary[many]),
        }

    assert names() == {None}
    with_settings(service, people=[{"person_id": ACTOR, "name": "Luz"}])
    assert names() == {"Luz"}
    assert service.get_day(OK, P, None)["saved_by_name"] is None  # nobody saved it
    with_settings(service, base=2, people=[{"person_id": OTHER, "name": "Luz"}])
    assert names() == {None}


def test_get_days_returns_saved_days_in_order(service):
    for key in ("2027-01-13", "2027-01-11", "2027-01-08"):
        save_day(service, DAY, key=key)
    days = service.get_days(OK, P, "2027-01-09", TODAY)
    assert [day["date"] for day in days] == ["2027-01-11", "2027-01-13"]
    assert days == [service.get_day(OK, P, day) for day in ("2027-01-11", "2027-01-13")]
    assert service.get_days(OK, P, "2027-01-09", "2027-01-10") == []


def test_get_days_refuses_more_than_31_days(service):
    def days(start, end):
        return lambda: service.get_days(OK, P, start, end)

    assert refused(days("2027-01-01", "2027-02-01")) == ("end", "TOO_LONG")
    assert days("2027-01-01", "2027-01-31")() == []
    assert refused(days("2027-01-02", "2027-01-01")) == ("start", "AFTER_END")
    assert days(TODAY, TODAY)() == []
    assert refused(days(None, TODAY)) == ("start", "REQUIRED")
    assert refused(days(TODAY, "tomorrow")) == ("end", "INVALID_DATE")


def test_get_days_needs_view(service, authorizer):
    with pytest.raises(AccessDenied):
        service.get_days(DENY, P, "2027-01-09", TODAY)
    save_day(service, DAY, key=TODAY)
    save_day(service, DAY, key="2027-01-14")
    authorizer.calls.clear()
    assert len(service.get_days(OK, P, "2027-01-09", TODAY)) == 2
    assert len(authorizer.calls) == 1 and actions(authorizer) == ["VIEW"]


HIGH = {"bp": [{"moment": "MORNING", "systolic": 160, "diastolic": 90}]}
CALL_FOR_PRESSURE = [{"code": "CALL_DOCTOR", "field": "bp.MORNING"}]


def test_day_records_carry_alerts(service):
    save_day(service, HIGH)
    (record,) = service.list_records(OK, P, "DAY", None, None)
    assert record["alerts"] == []
    save(service, "TARGETS", None, TARGETS)
    (record,) = service.list_records(OK, P, "DAY", None, None)
    assert record["alerts"] == CALL_FOR_PRESSURE


# --- the profile -------------------------------------------------------------------
STANDARD = {"kind": "STANDARD", "label": None, "doctor": None, "due_date": None,
            "weeks": None, "sections": []}


@pytest.mark.parametrize("due_date, weeks", [
    ("2027-05-07", 24), ("2027-05-08", 23), ("2026-10-01", None), (None, None),
    ("2027-10-22", 0), ("2027-10-23", None), ("2026-12-26", 42), ("2026-12-25", None),
])
def test_pregnancy_counts_weeks(service, due_date, weeks):
    with_settings(service, profile={"kind": "PREGNANCY", "due_date": due_date})
    assert service.get_summary(OK, P)["profile"] == {
        **STANDARD, "kind": "PREGNANCY", "due_date": due_date, "weeks": weeks}


def test_weeks_change_at_the_persons_midnight(service, clock):
    with_settings(service, profile={"kind": "PREGNANCY", "due_date": "2027-05-08"})
    for now, weeks in ((at(15, 23, 59), 23), (at(16, 0), 24)):  # both the 16th in UTC
        clock.now = now
        assert service.get_summary(OK, P)["profile"]["weeks"] == weeks


def test_everyone_starts_standard(service_without_settings, repo):
    def shown():
        summary = service_without_settings.get_summary(OK, P)
        return summary["profile"], summary["missing_limits"]

    assert shown() == (STANDARD, [])
    seed(repo, "SETTINGS", SETTINGS)  # saved before there were profiles
    assert shown() == (STANDARD, [])


def test_a_default_profile_is_never_shared(service):
    service.get_summary(OK, P)["profile"]["sections"].append("WATER")
    assert service.get_summary(OK, P)["profile"] == STANDARD


def test_care_turns_sections_on(service):
    care = {"kind": "CARE", "label": "An example condition", "doctor": "Dr X"}
    with_settings(service, profile={**care, "sections": ["WATER", "LIMITS"]})
    summary = service.get_summary(OK, P)
    assert summary["profile"] == {**STANDARD, **care, "sections": ["WATER", "LIMITS"]}
    assert summary["missing_limits"] == ["BP", "WATER", "POTASSIUM"]
    with_settings(service, base=2, profile={**care, "sections": ["WATER"]})
    assert service.get_summary(OK, P)["missing_limits"] == []


def test_alerts_do_not_depend_on_the_profile(service):
    save(service, "TARGETS", None, TARGETS)
    save(service, "LAB", None, lab("5,9"))
    save_day(service, {**HIGH, "symptoms": {"flags": ["BREATHLESSNESS"]}}, key=TODAY)

    def warnings():
        summary = service.get_summary(OK, P)
        (day,) = service.list_records(OK, P, "DAY", None, None)
        assert day["alerts"] == summary["today"]["alerts"]
        return summary["today"]["alerts"], summary["latest_labs"][0]["alerts"]

    expected = ([{"code": "CALL_NOW", "field": "symptoms"}, *CALL_FOR_PRESSURE],
                [{"code": "CALL_DOCTOR", "field": "POTASSIUM"}])
    assert warnings() == expected
    for base, profile in enumerate((
        {"kind": "STANDARD"}, {"kind": "PREGNANCY"}, {"kind": "CARE", "label": "x"},
        {"kind": "CARE", "label": "x", "sections": ["LIMITS"]},
    ), start=1):
        with_settings(service, base=base, profile=profile)
        assert warnings() == expected


def test_limits_the_doctor_recorded_are_checked_for_gaps_in_any_profile(service):
    save(service, "TARGETS", None, {**TARGETS, "water_ml": None})
    assert service.get_summary(OK, P)["profile"] == STANDARD
    assert service.get_summary(OK, P)["missing_limits"] == ["WATER"]


NO_LIMIT = {**TARGETS, "water_ml": None, "bp_call_above": None, "bp_call_below": None, "lab_call": []}


@pytest.mark.parametrize("recorded, missing", [
    ({}, []),
    ({"doctor_phone": "000 111 222", "emergency_phone": "000"}, []),
    ({"foods": {"allowed": ["a"], "limited": [], "avoid": []}}, []),
    ({"bp_call_above": {"systolic": 150, "diastolic": 95}}, ["WATER", "POTASSIUM"]),
    ({"bp_call_below": {"systolic": 90, "diastolic": 60}}, ["BP", "WATER", "POTASSIUM"]),
    ({"water_ml": 1500}, ["BP", "POTASSIUM"]),
    ({"lab_call": [{"test": "SODIUM", "unit": "mmol/L", "above": "150", "below": None}]},
     ["BP", "WATER", "POTASSIUM"]),
])
def test_only_a_limit_makes_the_others_missing(service, recorded, missing):
    # A phone number or a list of foods says nothing about limits.
    save(service, "TARGETS", None, {**NO_LIMIT, "foods": None, **recorded})
    assert service.get_summary(OK, P)["missing_limits"] == missing
    # Whoever follows limits has them checked also when there is none at all.
    with_settings(service, profile={"kind": "CARE", "label": "x", "sections": ["LIMITS"]})
    checked = service.get_summary(OK, P)["missing_limits"]
    assert checked == (missing or ["BP", "WATER", "POTASSIUM"])


def test_settings_saved_before_the_new_fields_can_be_saved_again_unchanged(service, clock):
    save_day(service, MISREAD, key=TODAY)
    clock.now = NOW + timedelta(minutes=1)
    proposed = service.propose(OK, P, "SETTINGS", None, 1, SETTINGS, "APP_FORM")
    assert proposed["changes"] == []
    assert service.confirm(OK, P, "SETTINGS", proposed["draft_id"])["version"] == 2
    assert service.get_day(OK, P, None)["urine"]["total"]["ml"] == 250


def test_a_new_profile_shows_only_what_was_said_as_changes(service):
    with_profile = {**SETTINGS, "profile": {"kind": "PREGNANCY", "due_date": "2027-05-07"},
                    "moment_times": {"BREAKFAST": "08:00"}}
    assert changes(service, "SETTINGS", None, with_profile, base=1) == [
        change("profile.kind", None, "PREGNANCY"),
        change("profile.due_date", None, "2027-05-07"),
        change("moment_times.BREAKFAST", None, "08:00")]
