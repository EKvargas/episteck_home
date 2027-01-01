"""Household ledger schema: pot moves, debts outside the exchanges, movement links, trips.

Only adds tables. All of them hold facts (immutability triggers); undo is a ``revocation`` row.
"""
from __future__ import annotations

HOUSEHOLD_TABLES = ("pot_move", "other_debt", "other_debt_entry", "movement_link", "trip",
                    "trip_cost")

_TABLES = """
CREATE TABLE IF NOT EXISTS pot_move(
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, number INTEGER NOT NULL,
    kind TEXT NOT NULL, pot_id TEXT NOT NULL, currency TEXT NOT NULL,
    amount_minor INTEGER NOT NULL, moved_on TEXT NOT NULL, exchange_id TEXT,
    description TEXT NOT NULL,
    UNIQUE(workspace_id, number));
CREATE INDEX IF NOT EXISTS ix_pot_move_exchange ON pot_move(exchange_id);

CREATE TABLE IF NOT EXISTS other_debt(
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, number INTEGER NOT NULL,
    direction TEXT NOT NULL, label TEXT NOT NULL, counterparty_id TEXT, currency TEXT NOT NULL,
    amount_minor INTEGER NOT NULL, started_on TEXT NOT NULL, monthly_minor INTEGER,
    ends_on TEXT, note TEXT NOT NULL, created_at TEXT NOT NULL,
    UNIQUE(workspace_id, number));
CREATE TABLE IF NOT EXISTS other_debt_entry(
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, debt_id TEXT NOT NULL,
    number INTEGER NOT NULL, kind TEXT NOT NULL, amount_minor INTEGER NOT NULL,
    effective_on TEXT NOT NULL, note TEXT NOT NULL,
    UNIQUE(debt_id, number));
CREATE INDEX IF NOT EXISTS ix_other_debt_entry ON other_debt_entry(debt_id);

-- movement_id is the ROOT movement. One LIVE link per root is enforced by the caller:
-- links are revocable.
CREATE TABLE IF NOT EXISTS movement_link(
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, movement_id TEXT NOT NULL,
    ref TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_movement_link ON movement_link(movement_id);

CREATE TABLE IF NOT EXISTS trip(
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, number INTEGER NOT NULL,
    name TEXT NOT NULL, created_at TEXT NOT NULL,
    UNIQUE(workspace_id, number));
-- target_id is the ROOT movement or the exchange. One LIVE cost per target is enforced by
-- the caller: costs are revocable.
CREATE TABLE IF NOT EXISTS trip_cost(
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, trip_id TEXT NOT NULL,
    number INTEGER NOT NULL, kind TEXT NOT NULL, target_id TEXT NOT NULL, word TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(trip_id, number));
CREATE INDEX IF NOT EXISTS ix_trip_cost_target ON trip_cost(target_id);
"""

_TRIGGERS = "\n".join(
    f"CREATE TRIGGER IF NOT EXISTS {t}_no_update BEFORE UPDATE ON {t}\n"
    f"BEGIN SELECT RAISE(ABORT, 'facts are immutable'); END;\n"
    f"CREATE TRIGGER IF NOT EXISTS {t}_no_delete BEFORE DELETE ON {t}\n"
    f"BEGIN SELECT RAISE(ABORT, 'facts are immutable'); END;"
    for t in HOUSEHOLD_TABLES
)

SCHEMA_HOUSEHOLD = _TABLES + _TRIGGERS + "\n"
