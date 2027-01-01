"""The versioned store: drafts, confirmation and immutable versions. Synthetic data only."""
from __future__ import annotations

import sqlite3
import threading
from datetime import datetime, timedelta, timezone

import pytest

from app.domain.validate import HealthInvalid
from app.store.repo import DraftExpired, DraftNotFound, HealthRepository, VersionConflict

P = "person-a"
OTHER = "person-b"
DAY_KEY = "2027-01-01"
NOW = datetime(2027, 1, 1, 12, 0, tzinfo=timezone.utc)
PAYLOAD = {"bp": {"systolic": 121, "diastolic": 79}}


@pytest.fixture
def repo(tmp_path):
    return HealthRepository(str(tmp_path / "health.db"))


def save(repo, kind, key, payload, base=0, actor="A", person=P, source="APP_FORM", now=NOW):
    return repo.save_draft(person, kind, key, base, payload, actor, source, now)


def draft_day(repo, base, actor="A", person=P, key=DAY_KEY, payload=PAYLOAD, now=NOW,
              plan_version=None):
    return repo.save_draft(person, "DAY", key, base, payload, actor, "APP_FORM", now,
                           plan_version=plan_version)


def put(repo, kind, key, payload, base=0, person=P, now=NOW):
    draft = save(repo, kind, key, payload, base=base, person=person, now=now)
    return repo.confirm(draft, "A", now)


def save_plan(repo, version, person=P):
    return put(repo, "PLAN", "current", {"items": []}, base=version - 1, person=person)


def count(repo, table):
    return repo.conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]


def test_a_draft_is_not_a_record(repo):
    draft_day(repo, base=0)
    assert repo.latest(P, "DAY", "2027-01-01") is None


def test_second_writer_is_refused(repo):
    a, b = draft_day(repo, base=0, actor="A"), draft_day(repo, base=0, actor="B")
    repo.confirm(a, "A", NOW)
    with pytest.raises(VersionConflict):
        repo.confirm(b, "B", NOW)
    assert repo.latest(P, "DAY", "2027-01-01")["actor"] == "A"


def test_confirming_twice_writes_once(repo):
    d = draft_day(repo, base=0)
    assert repo.confirm(d, "A", NOW) == repo.confirm(d, "A", NOW)
    assert len(repo.history(P, "DAY", "2027-01-01")) == 1


def test_only_the_proposer_confirms(repo):
    with pytest.raises(DraftNotFound):
        repo.confirm(draft_day(repo, base=0, actor="A"), "B", NOW)


def test_expired_draft(repo):
    with pytest.raises(DraftExpired):
        repo.confirm(draft_day(repo, base=0), "A", NOW + timedelta(minutes=31))


def test_a_correction_keeps_the_old_version_and_its_plan(repo):
    repo.confirm(draft_day(repo, base=0, plan_version=1), "A", NOW)
    repo.confirm(draft_day(repo, base=1, plan_version=2), "A", NOW)
    assert [(r["version"], r["plan_version"]) for r in repo.history(P, "DAY", "2027-01-01")] == [
        (1, 1), (2, 2)]


def test_versions_cannot_be_edited(repo):
    repo.confirm(draft_day(repo, base=0), "A", NOW)
    with pytest.raises(sqlite3.IntegrityError):
        repo.conn.execute("UPDATE record_version SET actor='B'")


def test_versions_cannot_be_deleted(repo):
    repo.confirm(draft_day(repo, base=0), "A", NOW)
    with pytest.raises(sqlite3.IntegrityError):
        repo.conn.execute("DELETE FROM record_version")
    assert count(repo, "record_version") == 1


def test_a_stored_version_carries_the_parsed_payload_and_who_wrote_it(repo):
    draft = save(repo, "DAY", DAY_KEY, PAYLOAD, source="AGENT_PHOTO")
    confirmed_at = NOW + timedelta(minutes=5)
    row = repo.confirm(draft, "A", confirmed_at)
    assert row == {
        "person_id": P, "kind": "DAY", "key": DAY_KEY, "version": 1,
        "payload": PAYLOAD, "plan_version": None, "actor": "A",
        "source": "AGENT_PHOTO", "created_at": "2027-01-01T12:05:00.000000+00:00",
    }
    assert repo.latest(P, "DAY", DAY_KEY) == row
    assert repo.version(P, "DAY", DAY_KEY, 1) == row
    assert repo.version(P, "DAY", DAY_KEY, 2) is None


def test_a_draft_can_be_read_back(repo):
    draft = draft_day(repo, base=0, plan_version=1)
    assert repo.get_draft(draft, NOW) == {
        "id": draft, "person_id": P, "kind": "DAY", "key": DAY_KEY, "base_version": 0,
        "payload": PAYLOAD, "plan_version": 1, "actor": "A", "source": "APP_FORM",
        "created_at": "2027-01-01T12:00:00.000000+00:00",
        "expires_at": "2027-01-01T12:30:00.000000+00:00",
    }


def test_an_unknown_draft(repo):
    with pytest.raises(DraftNotFound):
        repo.get_draft("missing", NOW)
    with pytest.raises(DraftNotFound):
        repo.confirm("missing", "A", NOW)


def test_a_draft_lasts_until_just_before_thirty_minutes(repo):
    draft = draft_day(repo, base=0)
    last = NOW + timedelta(minutes=30, microseconds=-1)
    end = NOW + timedelta(minutes=30)
    assert repo.get_draft(draft, last)["id"] == draft
    with pytest.raises(DraftExpired):
        repo.get_draft(draft, end)
    with pytest.raises(DraftExpired):
        repo.confirm(draft, "A", end)
    assert repo.confirm(draft, "A", last)["version"] == 1


EXPIRED = NOW + timedelta(minutes=30)


@pytest.mark.parametrize("since, error", [
    (timedelta(days=6), DraftExpired),
    (timedelta(days=7), DraftExpired),
    (timedelta(days=7, minutes=1), DraftNotFound),
])
def test_a_draft_nobody_confirmed_goes_seven_days_after_it_expired(repo, since, error):
    rejected = draft_day(repo, base=0)
    now = EXPIRED + since
    # Saving a draft of anybody clears the old ones of everybody.
    kept = draft_day(repo, base=0, actor="B", person=OTHER, now=now)
    with pytest.raises(error):
        repo.confirm(rejected, "A", now)
    assert count(repo, "draft") == (1 if error is DraftNotFound else 2)
    assert repo.confirm(kept, "B", now)["version"] == 1


def test_a_confirmed_draft_stays_and_answers_its_version(repo):
    confirmed = draft_day(repo, base=0)
    first = repo.confirm(confirmed, "A", NOW)
    later = EXPIRED + timedelta(days=400)
    draft_day(repo, base=1, now=later)
    assert repo.confirm(confirmed, "A", later) == first


def test_a_refused_draft_deletes_nothing(repo):
    """One transaction: what fails to be saved clears nothing either."""
    draft_day(repo, base=0)
    with pytest.raises(VersionConflict):
        draft_day(repo, base=5, now=EXPIRED + timedelta(days=8))
    assert count(repo, "draft") == 1


def test_times_in_another_zone_are_stored_as_utc(repo):
    bogota = timezone(timedelta(hours=-5))
    draft = draft_day(repo, base=0, now=NOW.astimezone(bogota))
    row = repo.confirm(draft, "A", (NOW + timedelta(minutes=29)).astimezone(bogota))
    assert row["created_at"] == "2027-01-01T12:29:00.000000+00:00"


def test_a_time_without_a_zone_is_refused(repo):
    with pytest.raises(ValueError, match="NAIVE_DATETIME"):
        draft_day(repo, base=0, now=datetime(2027, 1, 1, 12, 0))


def test_a_confirmed_draft_answers_the_same_after_expiry_and_later_versions(repo):
    draft = draft_day(repo, base=0)
    first = repo.confirm(draft, "A", NOW)
    repo.confirm(draft_day(repo, base=1), "A", NOW)
    later = NOW + timedelta(days=1)
    assert repo.confirm(draft, "A", later) == first
    assert repo.get_draft(draft, later)["id"] == draft
    assert count(repo, "record_version") == 2
    with pytest.raises(DraftNotFound):
        repo.confirm(draft, "B", later)


@pytest.mark.parametrize("existing, base", [
    (0, 1),  # ahead, no record yet
    (1, 2),  # ahead of the record
    (1, 0),  # behind
    (2, 1),  # behind
])
def test_a_draft_on_a_wrong_base_version_is_not_saved(repo, existing, base):
    for version in range(existing):
        repo.confirm(draft_day(repo, base=version), "A", NOW)
    drafts = count(repo, "draft")
    with pytest.raises(VersionConflict):
        draft_day(repo, base=base)
    assert count(repo, "draft") == drafts


def test_another_record_does_not_move_the_base_version(repo):
    repo.confirm(draft_day(repo, base=0), "A", NOW)
    draft_day(repo, base=0, person=OTHER)
    draft_day(repo, base=0, key="2027-01-02")
    assert count(repo, "draft") == 3


def test_a_failed_confirm_writes_nothing(repo):
    draft = draft_day(repo, base=0)
    repo.conn.execute(
        "CREATE TEMP TRIGGER fail_draft BEFORE UPDATE ON draft"
        " BEGIN SELECT RAISE(ABORT, 'forced'); END"
    )
    with pytest.raises(sqlite3.IntegrityError):
        repo.confirm(draft, "A", NOW)
    assert count(repo, "record_version") == 0
    repo.conn.execute("DROP TRIGGER fail_draft")
    assert repo.confirm(draft, "A", NOW)["version"] == 1


@pytest.mark.parametrize("plan_version", [1, None])
def test_the_plan_version_is_the_one_the_draft_was_saved_with(repo, plan_version):
    save_plan(repo, version=1)
    draft = draft_day(repo, base=0, plan_version=plan_version)
    save_plan(repo, version=2)
    assert repo.confirm(draft, "A", NOW)["plan_version"] == plan_version


@pytest.mark.parametrize("kind", [
    "PLAN", "TARGETS", "SETTINGS", "LAB", "APPOINTMENT", "NOTE", "STORY", "QUESTION", "EMERGENCY"])
def test_only_a_day_has_a_plan_version(repo, kind):
    save_plan(repo, version=1)
    base = 1 if kind == "PLAN" else 0
    draft = save(repo, kind, "current", {"items": []}, base=base)
    assert repo.get_draft(draft, NOW)["plan_version"] is None
    assert repo.confirm(draft, "A", NOW)["plan_version"] is None


@pytest.mark.parametrize("source", ["AGENT_PHOTO", "AGENT_CHAT", "APP_FORM"])
def test_the_allowed_sources(repo, source):
    assert repo.get_draft(save(repo, "NOTE", "n", {}, source=source), NOW)["source"] == source


@pytest.mark.parametrize("field, values", [
    ("kind", {"kind": "OTHER"}),
    ("source", {"source": "IMPORT"}),
])
def test_an_unknown_kind_or_source_is_refused(repo, field, values):
    args = {"kind": "DAY", "source": "APP_FORM", **values}
    with pytest.raises(HealthInvalid) as refused:
        save(repo, args["kind"], DAY_KEY, PAYLOAD, source=args["source"])
    assert (refused.value.field, str(refused.value)) == (field, "INVALID_CHOICE")
    assert count(repo, "draft") == 0


def test_two_people_with_the_same_key_stay_apart(repo):
    save_plan(repo, version=1)
    mine = draft_day(repo, base=0)
    theirs = draft_day(repo, base=0, person=OTHER)
    repo.confirm(mine, "A", NOW)
    row = repo.confirm(theirs, "A", NOW)
    assert (row["person_id"], row["version"], row["plan_version"]) == (OTHER, 1, None)
    assert [r["person_id"] for r in repo.history(P, "DAY", DAY_KEY)] == [P]
    assert [r["person_id"] for r in repo.list_latest(P, "DAY", None, None)] == [P]
    assert repo.latest("person-c", "DAY", DAY_KEY) is None
    assert repo.version("person-c", "DAY", DAY_KEY, 1) is None


def test_days_are_listed_by_key_latest_version_only_in_date_order(repo):
    for key in ("2027-01-03", "2027-01-01", "2027-01-02", "2027-01-04"):
        put(repo, "DAY", key, PAYLOAD)
    put(repo, "DAY", "2027-01-02", {}, base=1)
    rows = repo.list_latest(P, "DAY", "2027-01-02", "2027-01-03")
    assert [(r["key"], r["version"]) for r in rows] == [("2027-01-02", 2), ("2027-01-03", 1)]
    assert rows[0]["payload"] == {}
    assert [r["key"][-1] for r in repo.list_latest(P, "DAY", None, "2027-01-02")] == ["1", "2"]
    assert [r["key"][-1] for r in repo.list_latest(P, "DAY", "2027-01-03", None)] == ["3", "4"]


@pytest.mark.parametrize("kind, field", [
    ("LAB", "taken_on"), ("APPOINTMENT", "on"), ("NOTE", "on"),
])
def test_dated_records_are_listed_by_the_date_of_their_latest_version(repo, kind, field):
    # Keys sort against the dates, so the order cannot come from the key.
    put(repo, kind, "z", {field: "2027-01-01"})
    put(repo, kind, "y", {field: "2027-01-02"})
    put(repo, kind, "x", {field: "2027-01-03"})
    put(repo, kind, "w", {field: "2027-01-02"})
    put(repo, kind, "w", {field: "2027-02-01"}, base=1)
    put(repo, kind, "v", {field: "2027-01-02"}, person=OTHER)

    def keys(start, end):
        return [r["key"] for r in repo.list_latest(P, kind, start, end)]

    assert keys(None, None) == ["z", "y", "x", "w"]
    assert keys("2027-01-02", "2027-01-03") == ["y", "x"]
    assert keys("2027-02-01", None) == ["w"]


def test_questions_are_listed_by_when_they_were_first_asked(repo):
    # Keys sort against the times, except for the two that were asked at the same one.
    for key, hours in (("z", 0), ("a", 1), ("m", 2), ("b", 2)):
        put(repo, "QUESTION", key, {}, now=NOW + timedelta(hours=hours))
    put(repo, "QUESTION", "a", {}, base=1, now=NOW + timedelta(hours=3))
    put(repo, "QUESTION", "z", {}, base=1, now=NOW + timedelta(hours=4))
    rows = repo.list_latest(P, "QUESTION", None, None)
    assert [(r["key"], r["version"]) for r in rows] == [("z", 2), ("a", 2), ("b", 1), ("m", 1)]


def test_a_deleted_draft_is_wiped_from_the_database_file(tmp_path):
    path = tmp_path / "health.db"
    repo = HealthRepository(str(path))
    assert repo.conn.execute("PRAGMA secure_delete").fetchone()[0] == 1

    def in_the_file():
        repo.conn.execute("PRAGMA wal_checkpoint(FULL)")
        return b"typed and rejected" in path.read_bytes()

    save(repo, "NOTE", "a", {"text": "typed and rejected"})
    assert in_the_file()
    save(repo, "NOTE", "b", {}, now=NOW + timedelta(days=8))
    assert not in_the_file()


def test_data_is_still_there_after_reopening(tmp_path):
    path = str(tmp_path / "health.db")
    first = HealthRepository(path)
    row = put(first, "DAY", DAY_KEY, PAYLOAD)
    draft = draft_day(first, base=1)
    first.conn.close()
    again = HealthRepository(path)
    assert again.latest(P, "DAY", DAY_KEY) == row
    assert again.confirm(draft, "A", NOW)["version"] == 2


def test_the_repository_works_from_another_thread(repo):
    draft = draft_day(repo, base=0)
    rows = []
    worker = threading.Thread(target=lambda: rows.append(repo.confirm(draft, "A", NOW)))
    worker.start()
    worker.join()
    assert rows == [repo.latest(P, "DAY", DAY_KEY)]


@pytest.mark.parametrize("actor", [None, "B"])
@pytest.mark.parametrize("state", ["open", "confirmed", "expired"])
def test_nobody_but_the_proposer_learns_anything_from_confirm(repo, actor, state):
    draft = draft_day(repo, base=0, actor="A")
    if state == "confirmed":
        repo.confirm(draft, "A", NOW)
    now = NOW + timedelta(minutes=31) if state != "open" else NOW
    with pytest.raises(DraftNotFound):
        repo.confirm(draft, actor, now)
    assert count(repo, "record_version") == (1 if state == "confirmed" else 0)


@pytest.mark.parametrize("kind", [
    "PLAN", "TARGETS", "SETTINGS", "STORY", "QUESTION", "EMERGENCY"])
def test_undated_records_ignore_the_date_range(repo, kind):
    put(repo, kind, "current", {"items": []})
    for start, end in (("2999-01-01", None), (None, "1999-01-01"), ("2999-01-01", "1999-01-01")):
        assert [r["key"] for r in repo.list_latest(P, kind, start, end)] == ["current"]


def test_a_second_connection_waits_and_then_loses(tmp_path):
    path = str(tmp_path / "health.db")
    first, second = HealthRepository(path), HealthRepository(path)
    a, b = draft_day(first, base=0, actor="A"), draft_day(first, base=0, actor="B")
    checked, release, done = threading.Event(), threading.Event(), threading.Event()
    check_base = first._check_base
    outcomes = {}

    def check_then_wait(*args):
        check_base(*args)
        checked.set()
        assert release.wait(5)

    first._check_base = check_then_wait

    def confirm(name, repository, draft, actor):
        try:
            outcomes[name] = repository.confirm(draft, actor, NOW)["version"]
        except Exception as error:
            outcomes[name] = type(error)
        finally:
            if name == "loser":
                done.set()

    winner = threading.Thread(target=confirm, args=("winner", first, a, "A"))
    loser = threading.Thread(target=confirm, args=("loser", second, b, "B"))
    winner.start()
    assert checked.wait(5)
    loser.start()
    # Held at BEGIN IMMEDIATE: it cannot finish while the first is between check and write.
    finished_early = done.wait(0.5)
    release.set()
    winner.join(15)
    loser.join(15)
    assert not finished_early
    assert outcomes == {"winner": 1, "loser": VersionConflict}


# --- when a pill was last taken ----------------------------------------------------
TAKEN = {"state": "TAKEN", "time": None}
SKIPPED = {"state": "SKIPPED", "time": None}


def put_doses(repo, key, doses, base=0, person=P):
    put(repo, "DAY", key, {"doses": doses}, base=base, person=person)


def test_the_last_day_a_pill_was_taken(repo):
    for key in ("2027-01-01", "2027-01-08"):
        put_doses(repo, key, {"x": TAKEN, "y": TAKEN})
    put_doses(repo, "2027-01-09", {"x": SKIPPED})
    put(repo, "DAY", "2027-01-10", {"meals": {"LUNCH": "rice"}})
    put_doses(repo, "2027-01-11", {"x": TAKEN}, person=OTHER)
    assert repo.last_taken(P, ["x"], "2027-01-15") == "2027-01-08"
    assert repo.last_taken(P, ["x"], "2027-01-08") == "2027-01-08"
    assert repo.last_taken(P, ["x"], "2027-01-07") == "2027-01-01"
    assert repo.last_taken(P, ["x"], "2026-12-31") is None
    assert repo.last_taken(P, ["z"], "2027-01-15") is None


def test_the_last_day_any_of_several_pills_was_taken(repo):
    put_doses(repo, "2027-01-02", {"new": TAKEN})
    put_doses(repo, "2027-01-08", {"old": TAKEN, "new": SKIPPED})
    put_doses(repo, "2027-01-09", {"other": TAKEN})
    assert repo.last_taken(P, ["new", "old"], "2027-01-15") == "2027-01-08"
    assert repo.last_taken(P, ["new", "old"], "2027-01-07") == "2027-01-02"
    assert repo.last_taken(P, [], "2027-01-15") is None


def test_a_corrected_mark_no_longer_counts_as_taken(repo):
    put_doses(repo, "2027-01-08", {"x": TAKEN})
    put_doses(repo, "2027-01-08", {"x": SKIPPED}, base=1)
    assert repo.last_taken(P, ["x"], "2027-01-15") is None


@pytest.mark.parametrize("item_id", ['a"b', "a.b", "$[0]", "a\\b", "ñ", "a'b"])
def test_any_pill_id_can_be_looked_up(repo, item_id):
    put_doses(repo, "2027-01-08", {item_id: TAKEN})
    assert repo.last_taken(P, ["x", item_id], "2027-01-15") == "2027-01-08"
