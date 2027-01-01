"""The only module that issues SQL. Every read is scoped by ``workspace_id``."""
from __future__ import annotations

import hmac
import hashlib
import json
import sqlite3
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from contextlib import contextmanager
from datetime import date, datetime, timezone
from decimal import Decimal

from .. import domain
from ..overview import FxRates
from . import db


def _ts(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


def _dt(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value) if value else None


def _d(value: str | None) -> date | None:
    return date.fromisoformat(value) if value else None


@dataclass(frozen=True)
class WorkspaceScope:
    status: domain.WorkspaceStatus
    owner_person_ids: tuple[str, ...]


@dataclass(frozen=True)
class ReceivedCallback:
    workspace_id: str
    connection_id: str
    owner_person_id: str
    code: str | None = field(repr=False)  # None: the bank or the owner refused


@dataclass(frozen=True)
class StoredEbSession:
    session_id: str
    valid_until: datetime
    accounts: Mapping[str, str]  # stable identification_hash -> session-scoped uid


class IdempotencyConflict(Exception):
    """The idempotency key was already used with different content."""


class FinanceRepository:
    def __init__(self, path: str, *, pepper: bytes) -> None:
        if not pepper:
            raise ValueError("an IBAN-hash pepper is required")
        self.path = path
        self._pepper = pepper
        with self.connection() as conn:
            db.init_schema(conn)

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        conn = db.connect(self.path)
        try:
            yield conn
        finally:
            conn.close()

    # --- hashing -----------------------------------------------------------------
    def hash_iban(self, iban: str) -> str:
        """Keyed hash: a bare hash of an IBAN is brute-forceable."""
        normalised = "".join(iban.split()).upper().encode()
        return hmac.new(self._pepper, normalised, hashlib.sha256).hexdigest()

    # --- workspace ---------------------------------------------------------------
    def create_workspace_in_tx(self, conn: sqlite3.Connection, ws: domain.Workspace) -> None:
        conn.execute("INSERT INTO workspace(id,name,kind,status) VALUES(?,?,?,?)",
                     (ws.id, ws.name, ws.kind, ws.status.value))

    def create_workspace(self, ws: domain.Workspace) -> None:
        with self.connection() as conn, db.write_tx(conn):
            self.create_workspace_in_tx(conn, ws)

    def get_workspace(self, workspace_id: str) -> domain.Workspace | None:
        with self.connection() as conn:
            row = conn.execute("SELECT * FROM workspace WHERE id=?", (workspace_id,)).fetchone()
        if row is None:
            return None
        return domain.Workspace(row["id"], row["name"], row["kind"],
                                domain.WorkspaceStatus(row["status"]))

    def add_member_in_tx(self, conn: sqlite3.Connection, workspace_id: str, person_id: str,
                         role: str) -> None:
        conn.execute("INSERT INTO workspace_member(workspace_id,person_id,role) VALUES(?,?,?)",
                     (workspace_id, person_id, role))

    def add_member(self, workspace_id: str, person_id: str, role: str) -> None:
        with self.connection() as conn, db.write_tx(conn):
            self.add_member_in_tx(conn, workspace_id, person_id, role)

    def is_member(self, workspace_id: str, person_id: str) -> bool:
        with self.connection() as conn:
            row = conn.execute(
                "SELECT 1 FROM workspace_member WHERE workspace_id=? AND person_id=?",
                (workspace_id, person_id)).fetchone()
        return row is not None

    # --- connections -------------------------------------------------------------
    def add_connection_in_tx(self, conn: sqlite3.Connection, c: domain.Connection) -> None:
        conn.execute(
            "INSERT INTO connection(id,workspace_id,provider,owner_person_id,status,"
            "consent_expires_at,last_success_at) VALUES(?,?,?,?,?,?,?)",
            (c.id, c.workspace_id, c.provider.value, c.owner_person_id, c.status.value,
             _ts(c.consent_expires_at), _ts(c.last_success_at)))

    def add_connection(self, c: domain.Connection) -> None:
        with self.connection() as conn, db.write_tx(conn):
            self.add_connection_in_tx(conn, c)

    # --- accounts ----------------------------------------------------------------
    def add_account_in_tx(self, conn: sqlite3.Connection, a: domain.Account) -> None:
        conn.execute(
            "INSERT INTO account(id,workspace_id,institution,type,currency,liquidity,"
            "balance_authority,movement_authority,preferred_balance_kind,"
            "freshness_sla_hours,connection_id,provider_account_ref) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (a.id, a.workspace_id, a.institution, a.type.value, a.currency,
             a.liquidity.value, a.balance_authority.value, a.movement_authority.value,
             a.preferred_balance_kind.value, a.freshness_sla_hours, a.connection_id,
             a.provider_account_ref))
        for position, person in enumerate(a.owner_person_ids):
            conn.execute(
                "INSERT INTO account_owner(account_id,workspace_id,person_id,position) "
                "VALUES(?,?,?,?)", (a.id, a.workspace_id, person, position))

    def add_account(self, a: domain.Account) -> None:
        with self.connection() as conn, db.write_tx(conn):
            self.add_account_in_tx(conn, a)

    def list_accounts(self, workspace_id: str) -> list[domain.Account]:
        with self.connection() as conn:
            rows = conn.execute(
                "SELECT * FROM account WHERE workspace_id=? ORDER BY id", (workspace_id,)
            ).fetchall()
            owners: dict[str, list[str]] = {}
            for o in conn.execute(
                "SELECT account_id, person_id FROM account_owner WHERE workspace_id=? "
                "ORDER BY account_id, position", (workspace_id,)
            ):
                owners.setdefault(o["account_id"], []).append(o["person_id"])
        return [
            domain.Account(
                id=r["id"], workspace_id=r["workspace_id"],
                owner_person_ids=tuple(owners[r["id"]]), institution=r["institution"],
                type=domain.AccountType(r["type"]), currency=r["currency"],
                liquidity=domain.Liquidity(r["liquidity"]),
                balance_authority=domain.BalanceAuthority(r["balance_authority"]),
                movement_authority=domain.Provider(r["movement_authority"]),
                preferred_balance_kind=domain.BalanceKind(r["preferred_balance_kind"]),
                freshness_sla_hours=r["freshness_sla_hours"],
                connection_id=r["connection_id"],
                provider_account_ref=r["provider_account_ref"])
            for r in rows
        ]

    # --- balance observations (immutable facts) ----------------------------------
    def record_balance(self, o: domain.BalanceObservation) -> bool:
        """Insert a balance fact. Returns False when the same observation already exists."""
        with self.connection() as conn, db.write_tx(conn):
            cur = conn.execute(
                "INSERT OR IGNORE INTO balance_observation(id,workspace_id,account_id,"
                "amount_minor,currency,kind,as_of,observed_at,source_ref) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (o.id, o.workspace_id, o.account_id, o.amount_minor, o.currency,
                 o.kind.value, _ts(o.as_of), _ts(o.observed_at), o.source_ref))
            return cur.rowcount == 1

    def latest_balance(self, workspace_id: str, account_id: str,
                       kind: domain.BalanceKind) -> domain.BalanceObservation | None:
        with self.connection() as conn:
            r = conn.execute(
                "SELECT * FROM balance_observation WHERE workspace_id=? AND account_id=? "
                "AND kind=? ORDER BY as_of DESC, observed_at DESC, rowid DESC LIMIT 1",
                (workspace_id, account_id, kind.value)).fetchone()
        if r is None:
            return None
        return domain.BalanceObservation(
            r["id"], r["workspace_id"], r["account_id"], r["amount_minor"], r["currency"],
            domain.BalanceKind(r["kind"]), _dt(r["as_of"]), _dt(r["observed_at"]),
            r["source_ref"])

    def balance_days(self, workspace_id: str, account_id: str,
                     kind: domain.BalanceKind) -> list[tuple[date, int, datetime]]:
        """(UTC day of ``as_of``, amount, ``as_of``) of each day's last observation, the one
        ``latest_balance`` would have given at its end; oldest day first."""
        with self.connection() as conn:
            rows = conn.execute(
                "SELECT amount_minor, as_of FROM balance_observation WHERE workspace_id=? "
                "AND account_id=? AND kind=? ORDER BY as_of, observed_at, rowid",
                (workspace_id, account_id, kind.value)).fetchall()
        days: dict[date, tuple[date, int, datetime]] = {}
        for r in rows:
            as_of = _dt(r["as_of"])
            day = as_of.astimezone(timezone.utc).date()
            days[day] = (day, r["amount_minor"], as_of)
        return [days[day] for day in sorted(days)]

    # --- movements (immutable facts) ---------------------------------------------
    def insert_movement_in_tx(self, conn: sqlite3.Connection, m: domain.Movement) -> bool:
        cur = conn.execute(
            "INSERT OR IGNORE INTO movement(id,workspace_id,account_id,provider_tx_id,"
            "fingerprint,status,booking_date,value_date,amount_minor,currency,"
            "counterparty_name,counterparty_iban_hash,remittance,supersedes_id) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (m.id, m.workspace_id, m.account_id, m.provider_tx_id, m.fingerprint,
             m.status.value, m.booking_date.isoformat() if m.booking_date else None,
             m.value_date.isoformat() if m.value_date else None, m.amount_minor,
             m.currency, m.counterparty_name, m.counterparty_iban_hash, m.remittance,
             m.supersedes_id))
        return cur.rowcount == 1

    def insert_movement(self, m: domain.Movement) -> bool:
        """Insert a movement fact. Returns False when it is a duplicate (no effect)."""
        with self.connection() as conn, db.write_tx(conn):
            return self.insert_movement_in_tx(conn, m)

    def ingest_balances(self, balances: list[domain.BalanceObservation]) -> int:
        """Insert balance facts in ONE transaction; returns how many were new."""
        with self.connection() as conn, db.write_tx(conn):
            new = 0
            for o in balances:
                new += conn.execute(
                    "INSERT OR IGNORE INTO balance_observation(id,workspace_id,account_id,"
                    "amount_minor,currency,kind,as_of,observed_at,source_ref) "
                    "VALUES(?,?,?,?,?,?,?,?,?)",
                    (o.id, o.workspace_id, o.account_id, o.amount_minor, o.currency,
                     o.kind.value, _ts(o.as_of), _ts(o.observed_at), o.source_ref)).rowcount
            return new

    def ingest_movements(self, workspace_id: str, account_id: str,
                         movements: list[domain.Movement]) -> int:
        """Insert movements in ONE transaction, linking BOOKED rows to their PENDING row.

        A BOOKED movement supersedes (a) the PENDING row with the same provider id, else
        (b) the single current PENDING row with the same amount and currency. More than
        one candidate links nothing: the service never guesses.
        """
        with self.connection() as conn, db.write_tx(conn):
            new = 0
            for m in movements:
                if m.provider_tx_id and conn.execute(
                    "SELECT 1 FROM movement WHERE account_id=? AND provider_tx_id=? AND status=?",
                    (account_id, m.provider_tx_id, m.status.value)).fetchone():
                    continue
                if m.status is domain.MovementStatus.BOOKED and m.supersedes_id is None:
                    target = self._pending_to_supersede(conn, account_id, m)
                    if target:
                        m = replace(m, supersedes_id=target)
                new += self.insert_movement_in_tx(conn, m)
            return new

    @staticmethod
    def _pending_to_supersede(conn: sqlite3.Connection, account_id: str,
                              m: domain.Movement) -> str | None:
        open_pending = (
            "SELECT id FROM movement WHERE account_id=? AND status='PENDING' AND id NOT IN "
            "(SELECT supersedes_id FROM movement WHERE supersedes_id IS NOT NULL)")
        if m.provider_tx_id:
            row = conn.execute(open_pending + " AND provider_tx_id=?",
                               (account_id, m.provider_tx_id)).fetchone()
            if row:
                return row["id"]
        rows = conn.execute(open_pending + " AND amount_minor=? AND currency=?",
                            (account_id, m.amount_minor, m.currency)).fetchall()
        return rows[0]["id"] if len(rows) == 1 else None

    # --- connection state and sync audit -----------------------------------------
    def set_connection_status(self, workspace_id: str, connection_id: str,
                              status: domain.ConnectionStatus,
                              last_success_at: datetime | None = None) -> None:
        with self.connection() as conn, db.write_tx(conn):
            if last_success_at is not None:
                conn.execute(
                    "UPDATE connection SET status=?, last_success_at=? "
                    "WHERE id=? AND workspace_id=?",
                    (status.value, _ts(last_success_at), connection_id, workspace_id))
            else:
                conn.execute("UPDATE connection SET status=? WHERE id=? AND workspace_id=?",
                             (status.value, connection_id, workspace_id))

    def start_sync_run(self, run_id: str, workspace_id: str, connection_id: str,
                       started_at: datetime, machine_caller: str, channel: str) -> None:
        with self.connection() as conn, db.write_tx(conn):
            conn.execute(
                "INSERT INTO sync_run(id,workspace_id,connection_id,started_at,status,"
                "machine_caller,channel) VALUES(?,?,?,?,?,?,?)",
                (run_id, workspace_id, connection_id, _ts(started_at), "RUNNING",
                 machine_caller, channel))

    def finish_sync_run(self, run_id: str, finished_at: datetime, status: str,
                        detail: str = "") -> None:
        with self.connection() as conn, db.write_tx(conn):
            conn.execute("UPDATE sync_run SET finished_at=?, status=?, detail=? WHERE id=?",
                         (_ts(finished_at), status, detail, run_id))

    def current_movements(self, workspace_id: str, account_id: str) -> list[domain.Movement]:
        """Movements not superseded by a later fact (a BOOKED row hides its PENDING)."""
        with self.connection() as conn:
            rows = conn.execute(
                "SELECT * FROM movement WHERE workspace_id=? AND account_id=? AND id NOT IN "
                "(SELECT supersedes_id FROM movement WHERE supersedes_id IS NOT NULL) "
                "ORDER BY booking_date, rowid", (workspace_id, account_id)).fetchall()
        return [
            domain.Movement(
                r["id"], r["workspace_id"], r["account_id"], r["provider_tx_id"],
                r["fingerprint"], domain.MovementStatus(r["status"]), _d(r["booking_date"]),
                _d(r["value_date"]), r["amount_minor"], r["currency"],
                r["counterparty_name"], r["counterparty_iban_hash"], r["remittance"],
                r["supersedes_id"])
            for r in rows
        ]

    # --- scope, connections, reference rates -------------------------------------
    def workspace_scope(self, workspace_id: str) -> WorkspaceScope | None:
        """Status and distinct owner ids only: no balances, no names, no movements.

        This is the one read the service may do BEFORE Home authorizes, because it needs
        the owner ids to ask Home about them.
        """
        with self.connection() as conn:
            ws = conn.execute("SELECT status FROM workspace WHERE id=?",
                              (workspace_id,)).fetchone()
            if ws is None:
                return None
            owners = conn.execute(
                "SELECT DISTINCT person_id FROM account_owner WHERE workspace_id=? "
                "ORDER BY person_id", (workspace_id,)).fetchall()
        return WorkspaceScope(domain.WorkspaceStatus(ws["status"]),
                              tuple(o["person_id"] for o in owners))

    def list_connections(self, workspace_id: str) -> list[domain.Connection]:
        with self.connection() as conn:
            rows = conn.execute("SELECT * FROM connection WHERE workspace_id=? ORDER BY id",
                                (workspace_id,)).fetchall()
        return [
            domain.Connection(
                r["id"], r["workspace_id"], domain.Provider(r["provider"]),
                r["owner_person_id"], domain.ConnectionStatus(r["status"]),
                _dt(r["consent_expires_at"]), _dt(r["last_success_at"]))
            for r in rows
        ]

    def store_fx_rates(self, day: date, per_eur: Mapping[str, Decimal]) -> None:
        """Store one day of ECB rates. Same value again is a no-op; a different one fails."""
        with self.connection() as conn, db.write_tx(conn):
            for currency, rate in per_eur.items():
                existing = conn.execute(
                    "SELECT rate FROM fx_rate WHERE date=? AND currency=?",
                    (day.isoformat(), currency)).fetchone()
                if existing is None:
                    conn.execute("INSERT INTO fx_rate(date,currency,rate) VALUES(?,?,?)",
                                 (day.isoformat(), currency, str(rate)))
                elif Decimal(existing["rate"]) != rate:
                    raise ValueError(f"conflicting {currency} rate for {day}")

    def latest_fx_rates(self) -> FxRates | None:
        with self.connection() as conn:
            newest = conn.execute("SELECT MAX(date) AS d FROM fx_rate").fetchone()["d"]
            if newest is None:
                return None
            rows = conn.execute("SELECT currency, rate FROM fx_rate WHERE date=?",
                                (newest,)).fetchall()
        return FxRates(date.fromisoformat(newest),
                       {r["currency"]: Decimal(r["rate"]) for r in rows})

    def fx_rates(self, currency: str) -> list[tuple[date, Decimal]]:
        """Every stored ECB day of one currency, oldest first."""
        with self.connection() as conn:
            rows = conn.execute("SELECT date, rate FROM fx_rate WHERE currency=? ORDER BY date",
                                (currency,)).fetchall()
        return [(date.fromisoformat(r["date"]), Decimal(r["rate"])) for r in rows]

    def fx_days(self) -> set[date]:
        with self.connection() as conn:
            rows = conn.execute("SELECT DISTINCT date FROM fx_rate").fetchall()
        return {date.fromisoformat(r["date"]) for r in rows}

    def oldest_fx_date(self) -> date | None:
        with self.connection() as conn:
            return _d(conn.execute("SELECT MIN(date) AS d FROM fx_rate").fetchone()["d"])

    # --- market quotes ------------------------------------------------------------
    def store_market_rates(self, currency: str, source: str,
                           rows: Sequence[tuple[date, Decimal]]) -> int:
        """Add days; a stored day is never changed. Returns how many were added."""
        with self.connection() as conn, db.write_tx(conn):
            return sum(conn.execute(
                "INSERT OR IGNORE INTO market_rate(date,currency,source,rate) VALUES(?,?,?,?)",
                (day.isoformat(), currency, source, str(rate))).rowcount for day, rate in rows)

    def market_rates(self, currency: str, source: str) -> list[tuple[date, Decimal]]:
        with self.connection() as conn:
            rows = conn.execute("SELECT date, rate FROM market_rate WHERE currency=? AND source=?"
                                " ORDER BY date", (currency, source)).fetchall()
        return [(date.fromisoformat(r["date"]), Decimal(r["rate"])) for r in rows]

    # --- Enable Banking authorization state and session ---------------------------
    def create_oauth_state(self, state_hash: str, workspace_id: str, connection_id: str,
                           owner_person_id: str, expires_at: datetime) -> None:
        with self.connection() as conn, db.write_tx(conn):
            conn.execute("INSERT INTO oauth_state(state_hash,workspace_id,connection_id,"
                         "owner_person_id,expires_at) VALUES(?,?,?,?,?)",
                         (state_hash, workspace_id, connection_id, owner_person_id,
                          _ts(expires_at)))

    def record_callback(self, state_hash: str, code: str | None, now: datetime) -> bool:
        """Consume the state and keep the code for the operator's command, in ONE transaction.

        Single-use: unknown, expired and already-used states are indistinguishable.
        """
        with self.connection() as conn, db.write_tx(conn):
            claimed = conn.execute(
                "UPDATE oauth_state SET used_at=? WHERE state_hash=? AND used_at IS NULL "
                "AND expires_at>?", (_ts(now), state_hash, _ts(now))).rowcount
            if claimed != 1:
                return False
            conn.execute("INSERT INTO oauth_callback(state_hash,workspace_id,code,received_at) "
                         "SELECT state_hash, workspace_id, ?, ? FROM oauth_state "
                         "WHERE state_hash=?", (code, _ts(now), state_hash))
        return True

    def take_callback(self, state_hash: str) -> ReceivedCallback | None:
        """Hand the received code over once, deleting it in the same transaction."""
        with self.connection() as conn, db.write_tx(conn):
            row = conn.execute(
                "SELECT s.workspace_id, s.connection_id, s.owner_person_id, c.code "
                "FROM oauth_callback c JOIN oauth_state s ON s.state_hash=c.state_hash "
                "WHERE c.state_hash=?", (state_hash,)).fetchone()
            if row is None:
                return None
            conn.execute("DELETE FROM oauth_callback WHERE state_hash=?", (state_hash,))
        return ReceivedCallback(row["workspace_id"], row["connection_id"],
                                row["owner_person_id"], row["code"])

    def purge_callbacks(self, received_before: datetime) -> None:
        """Codes nobody collected are useless after a few minutes; do not keep them."""
        with self.connection() as conn, db.write_tx(conn):
            conn.execute("DELETE FROM oauth_callback WHERE received_at<?",
                         (_ts(received_before),))

    def activate_eb_session(self, workspace_id: str, connection_id: str, session_id: str,
                            valid_until: datetime, created_at: datetime,
                            accounts: Mapping[str, str]) -> None:
        """Replace the session map and reopen the connection in ONE transaction."""
        with self.connection() as conn, db.write_tx(conn):
            conn.execute("DELETE FROM eb_session_account WHERE connection_id=?", (connection_id,))
            conn.execute(
                "INSERT OR REPLACE INTO eb_session(connection_id,workspace_id,session_id,"
                "valid_until,created_at) VALUES(?,?,?,?,?)",
                (connection_id, workspace_id, session_id, _ts(valid_until), _ts(created_at)))
            for ref, uid in accounts.items():
                conn.execute("INSERT INTO eb_session_account(connection_id,workspace_id,ref,uid) "
                             "VALUES(?,?,?,?)", (connection_id, workspace_id, ref, uid))
            conn.execute("UPDATE connection SET status='OK', consent_expires_at=? "
                         "WHERE id=? AND workspace_id=?",
                         (_ts(valid_until), connection_id, workspace_id))

    def load_eb_session(self, connection_id: str) -> StoredEbSession | None:
        with self.connection() as conn:
            row = conn.execute("SELECT * FROM eb_session WHERE connection_id=?",
                               (connection_id,)).fetchone()
            if row is None:
                return None
            accounts = {r["ref"]: r["uid"] for r in conn.execute(
                "SELECT ref, uid FROM eb_session_account WHERE connection_id=?", (connection_id,))}
        return StoredEbSession(row["session_id"], _dt(row["valid_until"]), accounts)

    # --- PSD2 unattended-access log ----------------------------------------------
    def record_access(self, workspace_id: str, ref: str, at: datetime, kind: str) -> None:
        """``ref`` is the provider account reference (stable hash), not our account id."""
        with self.connection() as conn, db.write_tx(conn):
            conn.execute("INSERT INTO access_log(workspace_id,account_id,requested_at,kind) "
                         "VALUES(?,?,?,?)", (workspace_id, ref, _ts(at), kind))

    def count_accesses(self, ref: str, since: datetime, kind: str) -> int:
        with self.connection() as conn:
            return conn.execute(
                "SELECT COUNT(*) FROM access_log WHERE account_id=? AND kind=? "
                "AND requested_at>?", (ref, kind, _ts(since))).fetchone()[0]

    # --- idempotent commands -----------------------------------------------------
    def run_command(self, workspace_id: str, key: str, command_type: str, payload: dict,
                    effect: Callable[[sqlite3.Connection], dict], *,
                    human_actor: str | None, machine_caller: str, channel: str) -> dict:
        """Run ``effect`` at most once per (workspace, key).

        The effect and its log row commit in ONE transaction, so a crash leaves neither.
        Same key + same payload returns the stored result without running the effect;
        same key + different payload is rejected.
        """
        canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
        payload_hash = hashlib.sha256(f"{command_type}:{canonical}".encode()).hexdigest()
        with self.connection() as conn, db.write_tx(conn):
            row = conn.execute(
                "SELECT payload_hash, result_json FROM command_log "
                "WHERE workspace_id=? AND key=?", (workspace_id, key)).fetchone()
            if row is not None:
                if row["payload_hash"] != payload_hash:
                    raise IdempotencyConflict(key)
                return json.loads(row["result_json"])
            result = effect(conn)
            conn.execute(
                "INSERT INTO command_log(workspace_id,key,command_type,payload_hash,"
                "result_json,human_actor,machine_caller,channel,created_at) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (workspace_id, key, command_type, payload_hash, json.dumps(result),
                 human_actor, machine_caller, channel,
                 datetime.now(timezone.utc).isoformat()))
            return result
