"""Household ledger SQL. Every method takes an open connection first. Facts are never edited.

Reads that take ``ws`` are workspace-scoped; ``debt_entries``, ``next_entry_number``,
``debt_left``, ``trip_costs`` and ``next_trip_cost_number`` are keyed by a debt or trip id
obtained from such a read. "Live", revocation and the root movement id are those of
``receivables_repo``. Refs ``W<n>`` (pot move), ``D<n>`` (debt), ``D<n>-<k>`` (debt entry),
``T<n>`` (trip) and ``T<n>-<k>`` (trip cost) match case-insensitively.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime, timezone

from ..receivables.household_model import (
    DebtDirection, DebtEntryKind, OtherDebt, OtherDebtEntry, PotMove, PotMoveKind, Trip,
    TripCost, TripCostKind,
)
from ..receivables.text import normalize_alias
from .receivables_repo import (
    MAX_REF_DIGITS, ReceivablesRepository, _live, _new_id, _ref_number,
)
from .repo import _d, _dt, _ts


def _link_ref(ref: str) -> str:
    """The stored form of a linked ref, so lookups ignore case and surrounding spaces."""
    return ref.strip().upper()


def _split_ref(ref: str) -> tuple[str, int] | None:
    """``X<n>-<k>`` -> (``X<n>``, k); ``None`` when there is no number after the dash."""
    head, _, tail = ref.strip().partition("-")
    if not (tail.isascii() and tail.isdigit() and len(tail) <= MAX_REF_DIGITS):
        return None
    return head, int(tail)


def _pot_move(r: sqlite3.Row) -> PotMove:
    return PotMove(
        r["id"], r["workspace_id"], r["number"], PotMoveKind(r["kind"]), r["pot_id"],
        r["currency"], r["amount_minor"], _d(r["moved_on"]), r["exchange_id"], r["description"])


def _debt(r: sqlite3.Row) -> OtherDebt:
    return OtherDebt(
        r["id"], r["workspace_id"], r["number"], DebtDirection(r["direction"]), r["label"],
        r["counterparty_id"], r["currency"], r["amount_minor"], _d(r["started_on"]),
        r["monthly_minor"], _d(r["ends_on"]), r["note"], _dt(r["created_at"]))


def _debt_entry(r: sqlite3.Row) -> OtherDebtEntry:
    return OtherDebtEntry(
        r["id"], r["workspace_id"], r["debt_id"], r["number"], DebtEntryKind(r["kind"]),
        r["amount_minor"], _d(r["effective_on"]), r["note"])


def _trip(r: sqlite3.Row) -> Trip:
    return Trip(r["id"], r["workspace_id"], r["number"], r["name"], _dt(r["created_at"]))


def _trip_cost(r: sqlite3.Row) -> TripCost:
    return TripCost(r["id"], r["workspace_id"], r["trip_id"], r["number"],
                    TripCostKind(r["kind"]), r["target_id"], r["word"], _dt(r["created_at"]))


class HouseholdRepository:
    def __init__(self, rx: ReceivablesRepository) -> None:
        self.rx = rx

    # --- pot moves ---------------------------------------------------------------
    def insert_pot_move(self, conn, m: PotMove) -> None:
        conn.execute(
            "INSERT INTO pot_move(id,workspace_id,number,kind,pot_id,currency,amount_minor,"
            "moved_on,exchange_id,description) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (m.id, m.workspace_id, m.number, m.kind.value, m.pot_id, m.currency,
             m.amount_minor, m.moved_on.isoformat(), m.exchange_id, m.description))

    def pot_move_by_ref(self, conn, ws: str, ref: str, *,
                        include_revoked: bool = False) -> PotMove | None:
        """``W<n>`` -> the live pot move; ``include_revoked`` also finds a revoked one."""
        number = _ref_number(ref, "W")
        if number is None:
            return None
        live = "" if include_revoked else f" AND {_live('pot_move', 'p')}"
        r = conn.execute(f"SELECT p.* FROM pot_move p WHERE p.workspace_id=? AND p.number=?{live}",
                         (ws, number)).fetchone()
        return _pot_move(r) if r else None

    def live_pot_moves(self, conn, ws: str) -> list[PotMove]:
        rows = conn.execute(
            f"SELECT p.* FROM pot_move p WHERE p.workspace_id=? AND {_live('pot_move', 'p')} "
            "ORDER BY p.number", (ws,)).fetchall()
        return [_pot_move(r) for r in rows]

    # --- other debts -------------------------------------------------------------
    def insert_debt(self, conn, d: OtherDebt) -> None:
        conn.execute(
            "INSERT INTO other_debt(id,workspace_id,number,direction,label,counterparty_id,"
            "currency,amount_minor,started_on,monthly_minor,ends_on,note,created_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (d.id, d.workspace_id, d.number, d.direction.value, d.label, d.counterparty_id,
             d.currency, d.amount_minor, d.started_on.isoformat(), d.monthly_minor,
             d.ends_on.isoformat() if d.ends_on else None, d.note, _ts(d.created_at)))

    def debt_by_ref(self, conn, ws: str, ref: str, *,
                    include_revoked: bool = False) -> OtherDebt | None:
        """``D<n>`` -> the live debt; ``include_revoked`` also finds a revoked one."""
        number = _ref_number(ref, "D")
        if number is None:
            return None
        live = "" if include_revoked else f" AND {_live('other_debt', 'd')}"
        r = conn.execute(
            f"SELECT d.* FROM other_debt d WHERE d.workspace_id=? AND d.number=?{live}",
            (ws, number)).fetchone()
        return _debt(r) if r else None

    def debt_by_id(self, conn, ws: str, debt_id: str) -> OtherDebt | None:
        """The live debt with this id."""
        r = conn.execute(f"SELECT d.* FROM other_debt d WHERE d.workspace_id=? AND d.id=? "
                         f"AND {_live('other_debt', 'd')}", (ws, debt_id)).fetchone()
        return _debt(r) if r else None

    def live_debts(self, conn, ws: str) -> list[OtherDebt]:
        rows = conn.execute(
            f"SELECT d.* FROM other_debt d WHERE d.workspace_id=? AND {_live('other_debt', 'd')} "
            "ORDER BY d.number", (ws,)).fetchall()
        return [_debt(r) for r in rows]

    # --- debt entries ------------------------------------------------------------
    def insert_debt_entry(self, conn, e: OtherDebtEntry) -> None:
        conn.execute(
            "INSERT INTO other_debt_entry(id,workspace_id,debt_id,number,kind,amount_minor,"
            "effective_on,note) VALUES(?,?,?,?,?,?,?,?)",
            (e.id, e.workspace_id, e.debt_id, e.number, e.kind.value, e.amount_minor,
             e.effective_on.isoformat(), e.note))

    def debt_entry_by_ref(self, conn, ws: str,
                          ref: str) -> tuple[OtherDebt, OtherDebtEntry] | None:
        """``D<n>-<k>`` -> the live entry ``k`` of the live debt ``D<n>``, with that debt."""
        parts = _split_ref(ref)
        debt = self.debt_by_ref(conn, ws, parts[0]) if parts else None
        if debt is None:
            return None
        r = conn.execute(
            f"SELECT e.* FROM other_debt_entry e WHERE e.debt_id=? AND e.number=? "
            f"AND {_live('other_debt_entry', 'e')}", (debt.id, parts[1])).fetchone()
        return (debt, _debt_entry(r)) if r else None

    def debt_entries(self, conn, debt_id: str) -> list[OtherDebtEntry]:
        """Live entries only, by number."""
        rows = conn.execute(
            f"SELECT e.* FROM other_debt_entry e WHERE e.debt_id=? "
            f"AND {_live('other_debt_entry', 'e')} ORDER BY e.number", (debt_id,)).fetchall()
        return [_debt_entry(r) for r in rows]

    def next_entry_number(self, conn, debt_id: str) -> int:
        """Counts revoked entries too: an entry ref is never reused."""
        return conn.execute("SELECT COALESCE(MAX(number),0)+1 FROM other_debt_entry "
                            "WHERE debt_id=?", (debt_id,)).fetchone()[0]

    def debt_left(self, conn, debt: OtherDebt) -> int:
        return debt.amount_minor + sum(e.amount_minor for e in self.debt_entries(conn, debt.id))

    # --- movement links ----------------------------------------------------------
    def link_movement(self, conn, ws: str, root_id: str, ref: str) -> None:
        """Ties a bank movement to a fact; stored on the root movement."""
        conn.execute(
            "INSERT INTO movement_link(id,workspace_id,movement_id,ref,created_at) "
            "VALUES(?,?,?,?,?)",
            (_new_id(), ws, self.rx.movement_root(conn, root_id), _link_ref(ref),
             _ts(datetime.now(timezone.utc))))

    def link_ids(self, conn, ws: str, ref: str) -> list[str]:
        """Ids of the live links of one ref, oldest first."""
        rows = conn.execute(
            f"SELECT m.id FROM movement_link m WHERE m.workspace_id=? AND m.ref=? "
            f"AND {_live('movement_link', 'm')} ORDER BY m.rowid", (ws, _link_ref(ref))).fetchall()
        return [r["id"] for r in rows]

    def linked_roots(self, conn, ws: str, ref: str) -> list[str]:
        """Root ids of the movements tied to one ref, oldest link first."""
        rows = conn.execute(
            f"SELECT m.movement_id FROM movement_link m WHERE m.workspace_id=? AND m.ref=? "
            f"AND {_live('movement_link', 'm')} ORDER BY m.rowid", (ws, _link_ref(ref))).fetchall()
        return [r["movement_id"] for r in rows]

    # --- trips -------------------------------------------------------------------
    def insert_trip(self, conn, t: Trip) -> None:
        conn.execute("INSERT INTO trip(id,workspace_id,number,name,created_at) VALUES(?,?,?,?,?)",
                     (t.id, t.workspace_id, t.number, t.name, _ts(t.created_at)))

    def insert_trip_cost(self, conn, k: TripCost) -> None:
        conn.execute(
            "INSERT INTO trip_cost(id,workspace_id,trip_id,number,kind,target_id,word,"
            "created_at) VALUES(?,?,?,?,?,?,?,?)",
            (k.id, k.workspace_id, k.trip_id, k.number, k.kind.value, k.target_id, k.word,
             _ts(k.created_at)))

    def trip_by_ref(self, conn, ws: str, ref: str) -> Trip | None:
        """``T<n>`` -> the live trip."""
        number = _ref_number(ref, "T")
        if number is None:
            return None
        r = conn.execute(f"SELECT t.* FROM trip t WHERE t.workspace_id=? AND t.number=? "
                         f"AND {_live('trip', 't')}", (ws, number)).fetchone()
        return _trip(r) if r else None

    def trip_by_id(self, conn, ws: str, trip_id: str) -> Trip | None:
        """The live trip with this id."""
        r = conn.execute(f"SELECT t.* FROM trip t WHERE t.workspace_id=? AND t.id=? "
                         f"AND {_live('trip', 't')}", (ws, trip_id)).fetchone()
        return _trip(r) if r else None

    def trip_by_name(self, conn, ws: str, name: str) -> Trip | None:
        """The live trip with this name (case and accents ignored); the oldest of several."""
        wanted = normalize_alias(name)
        return next((t for t in self.live_trips(conn, ws) if normalize_alias(t.name) == wanted),
                    None)

    def live_trips(self, conn, ws: str) -> list[Trip]:
        rows = conn.execute(f"SELECT t.* FROM trip t WHERE t.workspace_id=? "
                            f"AND {_live('trip', 't')} ORDER BY t.number", (ws,)).fetchall()
        return [_trip(r) for r in rows]

    def trip_costs(self, conn, trip_id: str) -> list[TripCost]:
        """Live costs only, by number."""
        rows = conn.execute(f"SELECT k.* FROM trip_cost k WHERE k.trip_id=? "
                            f"AND {_live('trip_cost', 'k')} ORDER BY k.number",
                            (trip_id,)).fetchall()
        return [_trip_cost(r) for r in rows]

    def trip_cost_by_ref(self, conn, ws: str, ref: str) -> tuple[Trip, TripCost] | None:
        """``T<n>-<k>`` -> the live cost ``k`` of the live trip ``T<n>``, with that trip."""
        parts = _split_ref(ref)
        trip = self.trip_by_ref(conn, ws, parts[0]) if parts else None
        if trip is None:
            return None
        return next(((trip, k) for k in self.trip_costs(conn, trip.id) if k.number == parts[1]),
                    None)

    def next_trip_cost_number(self, conn, trip_id: str) -> int:
        """Counts undone costs too: a cost ref is never reused."""
        return conn.execute("SELECT COALESCE(MAX(number),0)+1 FROM trip_cost WHERE trip_id=?",
                            (trip_id,)).fetchone()[0]

    def trip_cost_ref(self, conn, ws: str, kind: TripCostKind, target_id: str) -> str | None:
        """``T<n>-<k>`` of the live cost of a live trip that holds this exchange, or this
        payment (root-aware)."""
        if kind is TripCostKind.PAYMENT:
            target_id = self.rx.movement_root(conn, target_id)
        r = conn.execute(
            "SELECT t.number AS trip, k.number AS cost FROM trip_cost k "
            "JOIN trip t ON t.id=k.trip_id WHERE k.workspace_id=? AND k.kind=? AND k.target_id=? "
            f"AND {_live('trip_cost', 'k')} AND {_live('trip', 't')} ORDER BY k.rowid LIMIT 1",
            (ws, kind.value, target_id)).fetchone()
        return f"T{r['trip']}-{r['cost']}" if r else None
