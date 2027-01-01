"""The only module that issues SQL. Every record read is scoped by ``person_id``.

A record is a chain of immutable versions under (person_id, kind, key). A write is
proposed as a draft, then confirmed by the same actor. The caller passes ``now``, an
aware datetime; this module never reads the clock. Errors carry static codes only.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone

from app.domain.records import KINDS
from app.domain.validate import choice

from . import db

SOURCES = ("AGENT_PHOTO", "AGENT_CHAT", "APP_FORM")
DRAFT_LIFETIME = timedelta(minutes=30)
# How long an expired draft that nobody confirmed is kept: long enough to say that it expired.
REJECTED_KEPT = timedelta(days=7)

# The payload field that dates a record. A DAY is dated by its key; the rest are undated.
_DATE_FIELDS = {"LAB": "taken_on", "APPOINTMENT": "on", "NOTE": "on"}


class DraftNotFound(Exception):
    """No such draft for this actor."""

    def __init__(self) -> None:
        super().__init__("DRAFT_NOT_FOUND")


class DraftExpired(Exception):
    """The draft was not confirmed in time."""

    def __init__(self) -> None:
        super().__init__("DRAFT_EXPIRED")


class VersionConflict(Exception):
    """The draft is not built on the record's latest version."""

    def __init__(self) -> None:
        super().__init__("VERSION_CONFLICT")


def _ts(value: datetime) -> str:
    """UTC text of one fixed width, so that it sorts as time does."""
    if value.utcoffset() is None:
        raise ValueError("NAIVE_DATETIME")
    return value.astimezone(timezone.utc).isoformat(timespec="microseconds")


def _parsed(row: sqlite3.Row) -> dict:
    result = dict(row)
    result["payload"] = json.loads(result.pop("payload_json"))
    return result


class HealthRepository:
    def __init__(self, path: str) -> None:
        self.path = path
        self._local = threading.local()
        db.init_schema(self.conn)

    @property
    def conn(self) -> sqlite3.Connection:
        """This thread's connection: SQLite connections must not cross threads."""
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = self._local.conn = db.connect(self.path)
        return conn

    # --- drafts ------------------------------------------------------------------
    def save_draft(
        self,
        person_id: str,
        kind: str,
        key: str,
        base_version: int,
        payload: dict,
        actor: str,
        source: str,
        now: datetime,
        plan_version: int | None = None,
    ) -> str:
        """Keep a proposal and return its id. It can be confirmed before ``now`` + 30 min.

        ``base_version`` must be the record's latest version (0 = no record yet).
        ``plan_version`` is the plan a day was checked and shown with. It is fixed here:
        what the person sees is what gets stored, whatever happens to the plan later.

        Old drafts that nobody confirmed are deleted here, of every person: they hold values
        that somebody typed and then rejected. Confirmed ones stay, for a repeated confirm.
        """
        choice(kind, "kind", KINDS)
        choice(source, "source", SOURCES)
        draft_id = uuid.uuid4().hex
        payload_json = json.dumps(payload, ensure_ascii=False, allow_nan=False)
        with db.write_tx(self.conn) as conn:
            conn.execute(
                "DELETE FROM draft WHERE confirmed_version IS NULL AND expires_at < ?",
                (_ts(now - REJECTED_KEPT),),
            )
            self._check_base(person_id, kind, key, base_version)
            conn.execute(
                "INSERT INTO draft(id, person_id, kind, key, base_version, payload_json,"
                " plan_version, actor, source, created_at, expires_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (draft_id, person_id, kind, key, base_version, payload_json,
                 plan_version, actor, source, _ts(now), _ts(now + DRAFT_LIFETIME)),
            )
        return draft_id

    def get_draft(self, draft_id: str, now: datetime) -> dict:
        """The draft, whoever proposed it: the caller checks who may see it."""
        draft = self._draft(draft_id, now)
        del draft["confirmed_version"]
        return draft

    def draft_scope(self, draft_id: str) -> tuple[str, str, str] | None:
        """(actor, person_id, kind) of a draft, expired or not, and nothing of its content."""
        row = self.conn.execute(
            "SELECT actor, person_id, kind FROM draft WHERE id = ?", (draft_id,)
        ).fetchone()
        return tuple(row) if row else None

    def confirm(self, draft_id: str, actor: str, now: datetime) -> dict:
        """Write the draft as the next version. Repeating it returns that same version."""
        with db.write_tx(self.conn) as conn:
            # The owner comes first: a stranger learns neither confirmed nor expired.
            owner = conn.execute(
                "SELECT actor FROM draft WHERE id = ?", (draft_id,)
            ).fetchone()
            if owner is None or owner["actor"] != actor:
                raise DraftNotFound
            draft = self._draft(draft_id, now)
            record = (draft["person_id"], draft["kind"], draft["key"])
            if draft["confirmed_version"] is not None:
                return self.version(*record, draft["confirmed_version"])
            self._check_base(*record, draft["base_version"])
            number = draft["base_version"] + 1
            conn.execute(
                "INSERT INTO record_version(person_id, kind, key, version, payload_json,"
                " plan_version, actor, source, created_at)"
                " SELECT person_id, kind, key, ?, payload_json, plan_version, actor,"
                " source, ? FROM draft WHERE id = ?",
                (number, _ts(now), draft_id),
            )
            conn.execute(
                "UPDATE draft SET confirmed_version = ? WHERE id = ?", (number, draft_id)
            )
            return self.version(*record, number)

    def _draft(self, draft_id: str, now: datetime) -> dict:
        """A usable draft: confirmed ones never expire, the others do at ``expires_at``."""
        row = self.conn.execute("SELECT * FROM draft WHERE id = ?", (draft_id,)).fetchone()
        if row is None:
            raise DraftNotFound
        if row["confirmed_version"] is None and _ts(now) >= row["expires_at"]:
            raise DraftExpired
        return _parsed(row)

    def _check_base(self, person_id: str, kind: str, key: str, base_version: int) -> None:
        """Call inside the write transaction that relies on the answer."""
        latest = self.latest(person_id, kind, key)
        if base_version != (latest["version"] if latest else 0):
            raise VersionConflict

    # --- versions ----------------------------------------------------------------
    def latest(self, person_id: str, kind: str, key: str) -> dict | None:
        history = self.history(person_id, kind, key)
        return history[-1] if history else None

    def version(self, person_id: str, kind: str, key: str, version: int) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM record_version"
            " WHERE person_id = ? AND kind = ? AND key = ? AND version = ?",
            (person_id, kind, key, version),
        ).fetchone()
        return _parsed(row) if row else None

    def history(self, person_id: str, kind: str, key: str) -> list[dict]:
        """Every version, oldest first."""
        rows = self.conn.execute(
            "SELECT * FROM record_version"
            " WHERE person_id = ? AND kind = ? AND key = ? ORDER BY version",
            (person_id, kind, key),
        ).fetchall()
        return [_parsed(row) for row in rows]

    def last_taken(self, person_id: str, item_ids: list[str], until: str) -> str | None:
        """The last day up to and including ``until`` whose latest version has any of the
        pills taken. It reads backwards from ``until`` and stops at the first one."""
        marks = ", ".join("?" * len(item_ids))
        row = self.conn.execute(
            "SELECT key FROM record_version AS r"
            " WHERE person_id = ? AND kind = 'DAY' AND key <= ?"
            " AND version = (SELECT MAX(version) FROM record_version"
            "  WHERE person_id = r.person_id AND kind = r.kind AND key = r.key)"
            " AND EXISTS (SELECT 1 FROM json_each(r.payload_json, '$.doses') AS dose"
            f"  WHERE dose.key IN ({marks})"
            "  AND json_extract(dose.value, '$.state') = 'TAKEN')"
            " ORDER BY key DESC LIMIT 1",
            (person_id, until, *item_ids),
        ).fetchone()
        return row["key"] if row else None

    def list_latest(
        self, person_id: str, kind: str, start: str | None, end: str | None
    ) -> list[dict]:
        """The latest version of each record, in date order, and when its first was saved.

        ``start`` and ``end`` are inclusive ISO dates and None is open. They apply to the
        date of the latest version. A kind without one ignores them: a QUESTION comes in the
        order of ``first_saved_at``, which an answer does not change, and the rest by key.
        """
        rows = self.conn.execute(
            "SELECT r.*, first.created_at AS first_saved_at FROM record_version AS r"
            " JOIN record_version AS first ON first.person_id = r.person_id"
            "  AND first.kind = r.kind AND first.key = r.key AND first.version = 1"
            " WHERE r.person_id = ? AND r.kind = ?"
            " AND r.version = (SELECT MAX(version) FROM record_version"
            "  WHERE person_id = r.person_id AND kind = r.kind AND key = r.key)"
            " ORDER BY r.key",
            (person_id, kind),
        ).fetchall()
        records = [_parsed(row) for row in rows]
        if kind == "DAY":
            dated = [(record["key"], record) for record in records]
        elif kind in _DATE_FIELDS:
            dated = [(record["payload"][_DATE_FIELDS[kind]], record) for record in records]
        elif kind == "QUESTION":
            return sorted(records, key=lambda record: record["first_saved_at"])
        else:
            return records
        dated.sort(key=lambda pair: pair[0])
        return [
            record
            for on, record in dated
            if (start is None or on >= start) and (end is None or on <= end)
        ]
