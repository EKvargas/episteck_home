"""SQLite connection profile, schema and immutability triggers.

Durability profile (same as Finance): WAL, synchronous=FULL, foreign keys on, a busy
timeout, and ``BEGIN IMMEDIATE`` for every write so two processes (API, MCP) sharing the
file serialise cleanly.

``secure_delete`` overwrites with zeros what a DELETE frees, so a rejected draft does not stay
readable in the database file. Older backups, and the write-ahead log until SQLite writes over
it, still hold what they held.

A confirmed version is immutable at the database level: a trigger rejects UPDATE and
DELETE, so immutability does not depend on callers behaving. A draft is only a proposal.
"""
from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager

BUSY_TIMEOUT_MS = 10_000

SCHEMA = """
CREATE TABLE IF NOT EXISTS draft(
    id TEXT PRIMARY KEY, person_id TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
    base_version INTEGER NOT NULL, payload_json TEXT NOT NULL, plan_version INTEGER,
    actor TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    confirmed_version INTEGER);  -- NULL until confirmed

CREATE TABLE IF NOT EXISTS record_version(
    person_id TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
    version INTEGER NOT NULL, payload_json TEXT NOT NULL, plan_version INTEGER,
    actor TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(person_id, kind, key, version));

CREATE TRIGGER IF NOT EXISTS record_version_no_update BEFORE UPDATE ON record_version
BEGIN SELECT RAISE(ABORT, 'versions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS record_version_no_delete BEFORE DELETE ON record_version
BEGIN SELECT RAISE(ABORT, 'versions are immutable'); END;
"""


def connect(path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(path, timeout=BUSY_TIMEOUT_MS / 1000, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=FULL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA secure_delete=ON")
    conn.execute(f"PRAGMA busy_timeout={BUSY_TIMEOUT_MS}")
    return conn


def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA)


@contextmanager
def write_tx(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """One IMMEDIATE transaction: commit on success, roll back on any exception."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    conn.execute("COMMIT")
