"""Receivables SQL. Every method takes an open connection first. Facts are never edited.

Scoping: reads that take ``ws`` are workspace-scoped. Reads keyed by a globally unique id
are id-scoped and take no workspace: ``current_lines``, ``exchange_lines``,
``live_funding_for_exchange``,
``live_funding_for_movement``, ``funding_shares``, ``live_receipt_for_movement``,
``movement_role``, ``live_role_ids_for_movement``, ``movement_root``, ``movement_rowid``,
``exchange_pot_ref``, ``movement_link`` and ``is_live``.
``usd_per_eur_on`` reads the global ECB table. Callers pass only ids they obtained from a
workspace-scoped read.

"Live" means no ``revocation`` row for ``(table_name, target_id)``. Readers of revocable
tables return live rows only, except ``entries`` (full history, by design) and the ref
lookups asked for history (``include_revoked=True`` / ``include_undone=True``). Human refs
``C<n>``/``F<n>``/``R<n>``/``E<n>`` match case-insensitively. An "effective" ledger entry
is live and not undone by a live ``REVERSAL`` (``_effective``). Movement ids in
``funding_movement``, ``receipt`` and ``movement_role`` are ROOT ids (``movement_root``), so
a PENDING movement and its BOOKED successor share one funding, receipt and role.
"""
from __future__ import annotations

import json
import sqlite3
import uuid
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from .. import domain
from ..movements.model import InterpretationFacts
from ..receivables.allocation import OPENING_ORDER, OpenLine
from ..receivables.model import (
    Allocation, AllocationMethod, Counterparty, CounterpartyKind, EntryKind, Exchange,
    ExchangeLine, Funding, LedgerEntry, MovementRoleKind, Opening, PendingItem, PendingKind,
    Receipt, ReceiptKind, Verification, options_digest,
)
from ..receivables.text import normalize_alias
from . import db
from .repo import FinanceRepository, _d, _dt, _ts

IGNORE: Literal["IGNORE"] = "IGNORE"

REVOCABLE_TABLES = frozenset({
    "exchange", "funding", "funding_share", "ledger_entry", "receipt", "allocation",
    "payer_rule", "movement_role", "partner_identifier",
    "pot_move", "other_debt", "other_debt_entry", "movement_link", "trip", "trip_cost",
})


# Entries sourced to a line that settle part of its charge: they reduce the line's
# outstanding (open_lines) and are reversed whenever the line is un-charged (R26, R28).
LINE_SETTLEMENTS = (EntryKind.ADJUSTMENT, EntryKind.FORGIVE)
_SETTLEMENT_SQL = ",".join(f"'{k.value}'" for k in LINE_SETTLEMENTS)

MAX_REF_DIGITS = 9  # "C<n>" refs; longer digit strings are not refs (and overflow SQLite)
MAX_LINE_POSITION = 99  # open-line order is exchange number * 100 + position


class DuplicateAlias(Exception):
    """An alias is already used by another counterparty in the workspace.

    The alias stays on ``.alias``; the message is generic so logs never carry it (§6.9).
    """

    def __init__(self, alias: str) -> None:
        super().__init__("alias already in use in this workspace")
        self.alias = alias


class DuplicateReceipt(Exception):
    """A live receipt already exists for this bank movement (root-aware)."""

    def __init__(self, movement_id: str, receipt_id: str) -> None:
        super().__init__("a live receipt already exists for this movement")
        self.movement_id = movement_id
        self.receipt_id = receipt_id


class AlreadyRevoked(Exception):
    """The target row already carries a revocation."""


def _live(table: str, alias: str, id_col: str = "id") -> str:
    return (f"NOT EXISTS (SELECT 1 FROM revocation rv WHERE rv.table_name='{table}' "
            f"AND rv.target_id={alias}.{id_col})")


def _reversed(alias: str) -> str:
    """The ledger entry ``alias`` is undone by a live ``REVERSAL``."""
    return (f"EXISTS (SELECT 1 FROM ledger_entry rx WHERE rx.reverses_id={alias}.id "
            f"AND rx.kind='REVERSAL' AND {_live('ledger_entry', 'rx')})")


def _effective(alias: str) -> str:
    """The ledger entry ``alias`` still counts: live and not undone by a live REVERSAL.

    The one definition of an effective entry; reuse it in every query that must not count
    an undone CHARGE/PAYMENT/OPENING (balances stay sums of live entries, reversals included).
    """
    return f"{_live('ledger_entry', alias)} AND NOT {_reversed(alias)}"


def _new_id() -> str:
    return uuid.uuid4().hex


def _ref_number(ref: str, prefix: str) -> int | None:
    """``"<prefix><n>"`` (case-insensitive, surrounding spaces ignored) -> n, else ``None``."""
    text = ref.strip()
    digits = text[1:]
    if (len(text) < 2 or text[0].upper() != prefix or not digits.isascii()
            or not digits.isdigit() or len(digits) > MAX_REF_DIGITS):
        return None
    return int(digits)


def _code(code: str) -> str:
    """Pending codes are matched case-insensitively: " p3" finds "P3"."""
    return code.strip().upper()


def _cp(r: sqlite3.Row) -> Counterparty:
    return Counterparty(
        r["id"], r["workspace_id"], CounterpartyKind(r["kind"]), r["label"], r["status"],
        r["pay_currency"], r["settles_to"], Opening(r["opening"]) if r["opening"] else None,
        r["alert_below_minor"])


def _exchange(r: sqlite3.Row) -> Exchange:
    return Exchange(
        r["id"], r["workspace_id"], r["number"], r["partner_id"], r["total_usd_minor"],
        _d(r["delivered_on"]), _dt(r["created_at"]), r["ves_amount_minor"],
        r["ves_reference_hash"])


def _line(r: sqlite3.Row) -> ExchangeLine:
    return ExchangeLine(
        r["id"], r["exchange_id"], r["version"], r["position"], r["payer_id"], r["usd_minor"],
        r["debt_currency"], r["beneficiary_note"], r["eur_override_minor"])


def _entry(r: sqlite3.Row) -> LedgerEntry:
    return LedgerEntry(
        r["id"], r["workspace_id"], r["number"], r["counterparty_id"], r["currency"],
        r["amount_minor"], EntryKind(r["kind"]), _d(r["effective_on"]), r["source_ref"],
        r["note"], r["basis"], r["reverses_id"])


def _receipt(r: sqlite3.Row) -> Receipt:
    return Receipt(
        r["id"], r["workspace_id"], r["number"], ReceiptKind(r["kind"]), r["payer_id"],
        r["currency"], r["amount_minor"], _d(r["received_on"]), Verification(r["verification"]),
        r["movement_id"], r["description"])


def _allocation(r: sqlite3.Row) -> Allocation:
    return Allocation(r["id"], r["workspace_id"], r["receipt_id"], r["line_id"],
                      r["amount_minor"], AllocationMethod(r["method"]))


def _pending(r: sqlite3.Row) -> PendingItem:
    return PendingItem(
        r["code"], r["workspace_id"], PendingKind(r["kind"]), bool(r["requires_answer"]),
        tuple(json.loads(r["options"])), json.loads(r["payload"]), r["dedupe_key"],
        _dt(r["created_at"]), _dt(r["delivered_at"]), _dt(r["resolved_at"]), r["resolution"],
        _dt(r["snooze_until"]), r["shown_digest"])


def _movement(r: sqlite3.Row) -> domain.Movement:
    return domain.Movement(
        r["id"], r["workspace_id"], r["account_id"], r["provider_tx_id"], r["fingerprint"],
        domain.MovementStatus(r["status"]), _d(r["booking_date"]), _d(r["value_date"]),
        r["amount_minor"], r["currency"], r["counterparty_name"], r["counterparty_iban_hash"],
        r["remittance"], r["supersedes_id"])


class ReceivablesRepository:
    def __init__(self, base: FinanceRepository) -> None:
        self.base = base  # constructing FinanceRepository already created the I2 schema

    # --- connections -------------------------------------------------------------
    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        with self.base.connection() as conn, db.write_tx(conn):
            yield conn

    @contextmanager
    def read(self) -> Iterator[sqlite3.Connection]:
        with self.base.connection() as conn:
            yield conn

    def hash_key(self, text: str) -> str:
        return self.base.hash_iban(text)

    def next_number(self, conn, ws: str, prefix: str) -> int:
        conn.execute(
            "INSERT INTO ref_counter(workspace_id,prefix,last) VALUES(?,?,1) "
            "ON CONFLICT(workspace_id,prefix) DO UPDATE SET last=last+1", (ws, prefix))
        return conn.execute("SELECT last FROM ref_counter WHERE workspace_id=? AND prefix=?",
                            (ws, prefix)).fetchone()["last"]

    # --- counterparties ----------------------------------------------------------
    def insert_counterparty(self, conn, cp: Counterparty, aliases: Sequence[str]) -> None:
        """The label is always one of the aliases, so labels are unique too (R41)."""
        keys = list(dict.fromkeys(normalize_alias(a) for a in (cp.label, *aliases)))
        if not all(keys):
            raise ValueError("an alias is empty once normalised")
        for key in keys:
            taken = conn.execute(
                "SELECT 1 FROM counterparty_alias WHERE workspace_id=? AND alias=?",
                (cp.workspace_id, key)).fetchone()
            if taken is not None:
                raise DuplicateAlias(key)
        conn.execute(
            "INSERT INTO counterparty(id,workspace_id,kind,label,status,pay_currency,settles_to,"
            "opening,alert_below_minor) VALUES(?,?,?,?,?,?,?,?,?)",
            (cp.id, cp.workspace_id, cp.kind.value, cp.label, cp.status, cp.pay_currency,
             cp.settles_to, cp.opening.value if cp.opening else None, cp.alert_below_minor))
        for key in dict.fromkeys(keys):
            conn.execute(
                "INSERT INTO counterparty_alias(workspace_id,alias,counterparty_id) VALUES(?,?,?)",
                (cp.workspace_id, key, cp.id))

    def find_by_alias(self, conn, ws: str, text: str) -> list[Counterparty]:
        key = normalize_alias(text)
        if not key:
            return []
        rows = conn.execute(
            "SELECT c.* FROM counterparty c JOIN counterparty_alias a "
            "ON a.counterparty_id=c.id AND a.workspace_id=c.workspace_id "
            "WHERE a.workspace_id=? AND a.alias=? ORDER BY c.rowid",
            (ws, key)).fetchall()
        return [_cp(r) for r in rows]

    def alias_names(self, conn, ws: str) -> dict[str, list[str]]:
        """Normalised aliases per counterparty id (for partial-name candidates)."""
        out: dict[str, list[str]] = {}
        for r in conn.execute("SELECT alias, counterparty_id FROM counterparty_alias "
                              "WHERE workspace_id=? ORDER BY rowid", (ws,)):
            out.setdefault(r["counterparty_id"], []).append(r["alias"])
        return out

    def get_counterparty(self, conn, ws: str, cp_id: str) -> Counterparty | None:
        r = conn.execute("SELECT * FROM counterparty WHERE workspace_id=? AND id=?",
                         (ws, cp_id)).fetchone()
        return _cp(r) if r else None

    def list_counterparties(self, conn, ws: str) -> list[Counterparty]:
        rows = conn.execute("SELECT * FROM counterparty WHERE workspace_id=? ORDER BY rowid",
                            (ws,)).fetchall()
        return [_cp(r) for r in rows]

    def set_opening(self, conn, ws: str, cp_id: str, opening: Opening | None) -> None:
        """``counterparty`` is working state (mutable); the OPENING entries are the facts."""
        conn.execute("UPDATE counterparty SET opening=? WHERE workspace_id=? AND id=?",
                     (opening.value if opening else None, ws, cp_id))

    def set_settles_to(self, conn, ws: str, cp_id: str, value: str) -> None:
        """Where a pot's money is: an account id or ``CASH_ABROAD`` (working state)."""
        conn.execute("UPDATE counterparty SET settles_to=? WHERE workspace_id=? AND id=?",
                     (value, ws, cp_id))

    # --- exchanges and fundings --------------------------------------------------
    def insert_exchange(self, conn, ex: Exchange, lines: Sequence[ExchangeLine]) -> None:
        self._check_lines(ex.id, lines)
        conn.execute(
            "INSERT INTO exchange(id,workspace_id,number,partner_id,total_usd_minor,delivered_on,"
            "created_at,ves_amount_minor,ves_reference_hash) VALUES(?,?,?,?,?,?,?,?,?)",
            (ex.id, ex.workspace_id, ex.number, ex.partner_id, ex.total_usd_minor,
             ex.delivered_on.isoformat(), _ts(ex.created_at), ex.ves_amount_minor,
             ex.ves_reference_hash))
        self.insert_lines(conn, ex.workspace_id, ex.id, lines)

    def insert_lines(self, conn, ws: str, exchange_id: str,
                     lines: Sequence[ExchangeLine]) -> None:
        """Lines of an exchange; a correction inserts a new ``version`` (§6.8)."""
        self._check_lines(exchange_id, lines)
        for ln in lines:
            conn.execute(
                "INSERT INTO exchange_line(id,workspace_id,exchange_id,version,position,payer_id,"
                "usd_minor,debt_currency,beneficiary_note,eur_override_minor) "
                "VALUES(?,?,?,?,?,?,?,?,?,?)",
                (ln.id, ws, ln.exchange_id, ln.version, ln.position, ln.payer_id,
                 ln.usd_minor, ln.debt_currency, ln.beneficiary_note, ln.eur_override_minor))

    @staticmethod
    def _check_lines(exchange_id: str, lines: Sequence[ExchangeLine]) -> None:
        for ln in lines:
            if ln.exchange_id != exchange_id:
                raise ValueError("every line must belong to the exchange being inserted")
            if not 0 <= ln.position <= MAX_LINE_POSITION:
                raise ValueError(f"line position must be between 0 and {MAX_LINE_POSITION}")

    def current_lines(self, conn, exchange_id: str) -> list[ExchangeLine]:
        rows = conn.execute(
            "SELECT * FROM exchange_line WHERE exchange_id=? AND version="
            "(SELECT MAX(version) FROM exchange_line WHERE exchange_id=?) ORDER BY position, rowid",
            (exchange_id, exchange_id)).fetchall()
        return [_line(r) for r in rows]

    def open_exchanges(self, conn, ws: str) -> list[Exchange]:
        """The live exchanges still owed to the partner: neither paid nor kept in a pot."""
        rows = conn.execute(
            f"SELECT e.* FROM exchange e WHERE e.workspace_id=? AND {_live('exchange', 'e')} "
            "AND NOT EXISTS (SELECT 1 FROM funding_exchange fe JOIN funding f ON f.id=fe.funding_id "
            f"WHERE fe.exchange_id=e.id AND {_live('funding', 'f')}) "
            "AND NOT EXISTS (SELECT 1 FROM pot_move p WHERE p.exchange_id=e.id "
            f"AND p.kind='KEEP' AND {_live('pot_move', 'p')}) ORDER BY e.number",
            (ws,)).fetchall()
        return [_exchange(r) for r in rows]

    def exchange_by_ref(self, conn, ws: str, ref: str, *,
                        include_revoked: bool = False) -> Exchange | None:
        """``C<n>`` -> the live exchange; ``include_revoked`` also finds a revoked one (history)."""
        number = _ref_number(ref, "C")
        if number is None:
            return None
        live = "" if include_revoked else f" AND {_live('exchange', 'e')}"
        r = conn.execute(f"SELECT e.* FROM exchange e WHERE e.workspace_id=? AND e.number=?{live}",
                         (ws, number)).fetchone()
        return _exchange(r) if r else None

    def exchange_by_id(self, conn, ws: str, exchange_id: str, *,
                       include_revoked: bool = False) -> Exchange | None:
        """The live exchange; ``None`` if unknown, of another workspace or revoked
        (``include_revoked`` also finds a revoked one: history)."""
        live = "" if include_revoked else f" AND {_live('exchange', 'e')}"
        r = conn.execute(f"SELECT e.* FROM exchange e WHERE e.workspace_id=? AND e.id=?{live}",
                         (ws, exchange_id)).fetchone()
        return _exchange(r) if r else None

    def exchange_lines(self, conn, exchange_id: str) -> list[ExchangeLine]:
        """Every version of an exchange's lines (history), by version then position."""
        rows = conn.execute("SELECT * FROM exchange_line WHERE exchange_id=? "
                            "ORDER BY version, position, rowid", (exchange_id,)).fetchall()
        return [_line(r) for r in rows]

    def fundings_for_exchange(self, conn, ws: str, exchange_id: str) -> list[Funding]:
        """Every funding (live or revoked) that included this exchange, oldest first."""
        rows = conn.execute(
            "SELECT f.* FROM funding f JOIN funding_exchange fe ON fe.funding_id=f.id "
            "WHERE f.workspace_id=? AND fe.exchange_id=? ORDER BY f.number",
            (ws, exchange_id)).fetchall()
        return [self._funding(conn, r) for r in rows]

    def exchange_by_ves_hash(self, conn, ws: str, h: str) -> Exchange | None:
        r = conn.execute(
            f"SELECT e.* FROM exchange e WHERE e.workspace_id=? AND e.ves_reference_hash=? "
            f"AND {_live('exchange', 'e')} ORDER BY e.number LIMIT 1", (ws, h)).fetchone()
        return _exchange(r) if r else None

    def insert_funding(self, conn, f: Funding, shares: Mapping[str, int]) -> None:
        """Stores ``f.movement_ids`` as ROOT ids (deduplicated); reads return the roots."""
        conn.execute(
            "INSERT INTO funding(id,workspace_id,number,eur_minor,usd_minor,created_at) "
            "VALUES(?,?,?,?,?,?)",
            (f.id, f.workspace_id, f.number, f.eur_minor, f.usd_minor, _ts(f.created_at)))
        for mid in dict.fromkeys(self.movement_root(conn, m) for m in f.movement_ids):
            conn.execute("INSERT INTO funding_movement(workspace_id,funding_id,movement_id) "
                         "VALUES(?,?,?)", (f.workspace_id, f.id, mid))
        for eid in f.exchange_ids:
            conn.execute("INSERT INTO funding_exchange(workspace_id,funding_id,exchange_id) "
                         "VALUES(?,?,?)", (f.workspace_id, f.id, eid))
        self._insert_shares(conn, f.workspace_id, f.id, shares)

    def _insert_shares(self, conn, ws: str, funding_id: str, shares: Mapping[str, int]) -> None:
        for payer, eur in shares.items():
            conn.execute(
                "INSERT INTO funding_share(id,workspace_id,funding_id,payer_id,eur_minor) "
                "VALUES(?,?,?,?,?)", (_new_id(), ws, funding_id, payer, eur))

    def _funding(self, conn, row: sqlite3.Row | None) -> Funding | None:
        """Read-back: ``movement_ids`` are ROOT movement ids, whatever ids were inserted."""
        if row is None:
            return None
        fid = row["id"]
        mids = tuple(r["movement_id"] for r in conn.execute(
            "SELECT movement_id FROM funding_movement WHERE funding_id=? ORDER BY rowid", (fid,)))
        eids = tuple(r["exchange_id"] for r in conn.execute(
            "SELECT exchange_id FROM funding_exchange WHERE funding_id=? ORDER BY rowid", (fid,)))
        return Funding(fid, row["workspace_id"], row["number"], mids, eids, row["eur_minor"],
                       row["usd_minor"], _dt(row["created_at"]))

    def live_funding_for_exchange(self, conn, exchange_id: str) -> Funding | None:
        """The live funding of an exchange; its ``movement_ids`` are ROOT ids."""
        r = conn.execute(
            "SELECT f.* FROM funding f JOIN funding_exchange fe ON fe.funding_id=f.id "
            f"WHERE fe.exchange_id=? AND {_live('funding', 'f')} ORDER BY f.rowid LIMIT 1",
            (exchange_id,)).fetchone()
        return self._funding(conn, r)

    def live_funding_for_movement(self, conn, movement_id: str) -> Funding | None:
        """Root-aware lookup; the returned ``movement_ids`` are ROOT ids."""
        root = self.movement_root(conn, movement_id)
        r = conn.execute(
            "SELECT f.* FROM funding f JOIN funding_movement fm ON fm.funding_id=f.id "
            f"WHERE fm.movement_id=? AND {_live('funding', 'f')} ORDER BY f.rowid LIMIT 1",
            (root,)).fetchone()
        return self._funding(conn, r)

    def funding_shares(self, conn, funding_id: str) -> dict[str, int]:
        """Live shares, in insertion order (the order the caller computed them in)."""
        rows = conn.execute(
            f"SELECT s.payer_id, s.eur_minor FROM funding_share s WHERE s.funding_id=? "
            f"AND {_live('funding_share', 's')} ORDER BY s.rowid", (funding_id,)).fetchall()
        return {r["payer_id"]: r["eur_minor"] for r in rows}

    def replace_funding_shares(self, conn, ws: str, funding_id: str, shares: Mapping[str, int],
                               reason: str, at: datetime) -> None:
        """Revokes the live shares of a live funding and inserts ``shares`` (E11)."""
        funding = conn.execute(
            f"SELECT 1 FROM funding f WHERE f.workspace_id=? AND f.id=? "
            f"AND {_live('funding', 'f')}", (ws, funding_id)).fetchone()
        if funding is None:
            raise ValueError("shares can only be replaced on a live funding")
        live = conn.execute(
            f"SELECT s.id FROM funding_share s WHERE s.workspace_id=? AND s.funding_id=? "
            f"AND {_live('funding_share', 's')} ORDER BY s.rowid", (ws, funding_id)).fetchall()
        for r in live:
            self.revoke(conn, ws, "funding_share", r["id"], reason, at)
        self._insert_shares(conn, ws, funding_id, shares)

    def funding_by_id(self, conn, ws: str, funding_id: str) -> Funding | None:
        """The live funding; ``None`` if unknown, of another workspace or revoked."""
        r = conn.execute(f"SELECT f.* FROM funding f WHERE f.workspace_id=? AND f.id=? "
                         f"AND {_live('funding', 'f')}", (ws, funding_id)).fetchone()
        return self._funding(conn, r)

    def funding_by_ref(self, conn, ws: str, ref: str, *,
                       include_revoked: bool = False) -> Funding | None:
        """``F<n>`` -> the live funding; ``include_revoked`` also finds a revoked one."""
        number = _ref_number(ref, "F")
        if number is None:
            return None
        live = "" if include_revoked else f" AND {_live('funding', 'f')}"
        r = conn.execute(f"SELECT f.* FROM funding f WHERE f.workspace_id=? AND f.number=?{live}",
                         (ws, number)).fetchone()
        return self._funding(conn, r)

    def latest_funded_exchange(self, conn, ws: str, day: date) -> Exchange | None:
        """The live exchange with a live funding delivered last on or before ``day``."""
        r = conn.execute(
            f"SELECT e.* FROM exchange e WHERE e.workspace_id=? AND e.delivered_on<=? "
            f"AND {_live('exchange', 'e')} AND EXISTS (SELECT 1 FROM funding_exchange fe "
            f"JOIN funding f ON f.id=fe.funding_id WHERE fe.exchange_id=e.id "
            f"AND {_live('funding', 'f')}) ORDER BY e.delivered_on DESC, e.number DESC LIMIT 1",
            (ws, day.isoformat())).fetchone()
        return _exchange(r) if r else None

    # --- ledger and receipts -----------------------------------------------------
    def insert_entry(self, conn, e: LedgerEntry) -> None:
        """A ``REVERSAL`` must undo exactly one effective, non-REVERSAL entry (no double undo)."""
        if e.kind is EntryKind.REVERSAL:
            self._check_reversal_target(conn, e)
        elif e.reverses_id is not None:
            raise ValueError("only a REVERSAL may reference another entry")
        conn.execute(
            "INSERT INTO ledger_entry(id,workspace_id,number,counterparty_id,currency,"
            "amount_minor,kind,effective_on,source_ref,note,basis,reverses_id) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (e.id, e.workspace_id, e.number, e.counterparty_id, e.currency, e.amount_minor,
             e.kind.value, e.effective_on.isoformat(), e.source_ref, e.note, e.basis,
             e.reverses_id))

    def _check_reversal_target(self, conn, e: LedgerEntry) -> None:
        if e.reverses_id is None:
            raise ValueError("a REVERSAL must reference the entry it undoes")
        target = conn.execute(
            f"SELECT l.kind, l.counterparty_id, l.currency, l.amount_minor FROM ledger_entry l "
            f"WHERE l.workspace_id=? AND l.id=? AND {_effective('l')}",
            (e.workspace_id, e.reverses_id)).fetchone()
        if target is None:
            raise ValueError("the reversed entry is unknown, revoked or already reversed")
        if target["kind"] == EntryKind.REVERSAL.value:
            raise ValueError("a REVERSAL cannot itself be reversed")
        if (target["counterparty_id"] != e.counterparty_id or target["currency"] != e.currency
                or e.amount_minor != -target["amount_minor"]):
            raise ValueError("a REVERSAL must negate its target for the same party and currency")

    def balance(self, conn, ws: str, cp_id: str, currency: str) -> int:
        return conn.execute(
            f"SELECT COALESCE(SUM(amount_minor),0) AS s FROM ledger_entry l WHERE l.workspace_id=? "
            f"AND l.counterparty_id=? AND l.currency=? AND {_live('ledger_entry', 'l')}",
            (ws, cp_id, currency)).fetchone()["s"]

    def balances(self, conn, ws: str) -> dict[tuple[str, str], int]:
        rows = conn.execute(
            f"SELECT counterparty_id, currency, SUM(amount_minor) AS s FROM ledger_entry l "
            f"WHERE l.workspace_id=? AND {_live('ledger_entry', 'l')} "
            "GROUP BY counterparty_id, currency", (ws,)).fetchall()
        return {(r["counterparty_id"], r["currency"]): r["s"] for r in rows}

    def entries(self, conn, ws: str, cp_id: str) -> list[LedgerEntry]:
        rows = conn.execute(
            "SELECT * FROM ledger_entry WHERE workspace_id=? AND counterparty_id=? "
            "ORDER BY number", (ws, cp_id)).fetchall()
        return [_entry(r) for r in rows]

    def recent_entries(self, conn, ws: str, cp_id: str, currency: str,
                       limit: int) -> list[LedgerEntry]:
        """The newest effective entries, newest first; a REVERSAL only undoes one."""
        rows = conn.execute(
            "SELECT l.* FROM ledger_entry l WHERE l.workspace_id=? AND l.counterparty_id=? "
            f"AND l.currency=? AND {_effective('l')} AND l.kind!='REVERSAL' "
            "ORDER BY l.effective_on DESC, l.number DESC LIMIT ?",
            (ws, cp_id, currency, limit)).fetchall()
        return [_entry(r) for r in rows]

    def forgive_history(self, conn, ws: str) -> list[LedgerEntry]:
        """Live FORGIVE entries and the live REVERSALs that undo one, oldest first."""
        rows = conn.execute(
            f"SELECT l.* FROM ledger_entry l WHERE l.workspace_id=? "
            f"AND {_live('ledger_entry', 'l')} AND (l.kind='FORGIVE' OR (l.kind='REVERSAL' "
            "AND EXISTS (SELECT 1 FROM ledger_entry f WHERE f.id=l.reverses_id "
            "AND f.kind='FORGIVE'))) ORDER BY l.number", (ws,)).fetchall()
        return [_entry(r) for r in rows]

    def entry_by_ref(self, conn, ws: str, ref: str, *,
                     include_undone: bool = False) -> LedgerEntry | None:
        """``E<n>`` -> the effective entry; ``include_undone`` also finds a revoked or
        reversed one (history)."""
        number = _ref_number(ref, "E")
        if number is None:
            return None
        effective = "" if include_undone else f" AND {_effective('l')}"
        r = conn.execute(f"SELECT l.* FROM ledger_entry l WHERE l.workspace_id=? "
                         f"AND l.number=?{effective}", (ws, number)).fetchone()
        return _entry(r) if r else None

    def entry_by_id(self, conn, ws: str, entry_id: str) -> LedgerEntry | None:
        """Any entry of the workspace by id (history: revoked and reversed ones included)."""
        r = conn.execute("SELECT * FROM ledger_entry WHERE workspace_id=? AND id=?",
                         (ws, entry_id)).fetchone()
        return _entry(r) if r else None

    def entries_by_sources(self, conn, ws: str, refs: Sequence[str]) -> list[LedgerEntry]:
        """Every entry (any kind, undone or not) whose ``source_ref`` is one of ``refs``."""
        ids = list(dict.fromkeys(refs))
        if not ids:
            return []
        rows = conn.execute(
            f"SELECT * FROM ledger_entry WHERE workspace_id=? "
            f"AND source_ref IN ({','.join('?' * len(ids))}) ORDER BY number",
            (ws, *ids)).fetchall()
        return [_entry(r) for r in rows]

    def receipt_by_ref(self, conn, ws: str, ref: str, *,
                       include_revoked: bool = False) -> Receipt | None:
        """``R<n>`` -> the live receipt; ``include_revoked`` also finds a revoked one."""
        number = _ref_number(ref, "R")
        if number is None:
            return None
        live = "" if include_revoked else f" AND {_live('receipt', 'r')}"
        r = conn.execute(f"SELECT r.* FROM receipt r WHERE r.workspace_id=? AND r.number=?{live}",
                         (ws, number)).fetchone()
        return _receipt(r) if r else None

    def receipt_by_id(self, conn, ws: str, receipt_id: str) -> Receipt | None:
        """The live receipt; ``None`` if unknown, of another workspace or revoked."""
        r = conn.execute(f"SELECT r.* FROM receipt r WHERE r.workspace_id=? AND r.id=? "
                         f"AND {_live('receipt', 'r')}", (ws, receipt_id)).fetchone()
        return _receipt(r) if r else None

    def insert_receipt(self, conn, r: Receipt) -> None:
        """Stores the ROOT movement id; raises ``DuplicateReceipt`` if that root already has a
        live receipt. A revoked receipt does not block re-recording the movement."""
        movement_id = None
        if r.movement_id is not None:
            movement_id = self.movement_root(conn, r.movement_id)
            existing = self.live_receipt_for_movement(conn, movement_id)
            if existing is not None:
                raise DuplicateReceipt(movement_id, existing.id)
        conn.execute(
            "INSERT INTO receipt(id,workspace_id,number,kind,payer_id,currency,amount_minor,"
            "received_on,verification,movement_id,description) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (r.id, r.workspace_id, r.number, r.kind.value, r.payer_id, r.currency,
             r.amount_minor, r.received_on.isoformat(), r.verification.value, movement_id,
             r.description))

    def live_receipt_for_movement(self, conn, movement_id: str) -> Receipt | None:
        """Root-aware: the live receipt of this movement or of its PENDING/BOOKED sibling."""
        row = conn.execute(
            f"SELECT r.* FROM receipt r WHERE r.movement_id=? AND {_live('receipt', 'r')} "
            "ORDER BY r.rowid LIMIT 1", (self.movement_root(conn, movement_id),)).fetchone()
        return _receipt(row) if row else None

    def insert_allocation(self, conn, a: Allocation) -> None:
        conn.execute(
            "INSERT INTO allocation(id,workspace_id,receipt_id,line_id,amount_minor,method) "
            "VALUES(?,?,?,?,?,?)",
            (a.id, a.workspace_id, a.receipt_id, a.line_id, a.amount_minor, a.method.value))

    def open_lines(self, conn, ws: str, payer_id: str, currency: str) -> list[OpenLine]:
        """One row per open item, kept when its outstanding is > 0, oldest first.

        An exchange line owes Σ effective CHARGEs − Σ live allocations + Σ effective
        ADJUSTMENT/FORGIVE entries sourced to the line. A CHARGE undone by a live REVERSAL no
        longer counts, so a re-charged line (funding re-created) or a corrected exchange (new
        line version) is never counted twice.

        A PERSON's positive effective OPENING is an item too (R29), computed the same way from
        its amount: ``line_id`` is the OPENING entry id and ``order`` is ``OPENING_ORDER``, so it
        comes before every exchange line (``OpenLine.is_opening``).
        """
        def outstanding(ref: str) -> str:
            return (
                f"- COALESCE((SELECT SUM(a.amount_minor) FROM allocation a WHERE "
                f"a.workspace_id=:ws AND a.line_id={ref} AND {_live('allocation', 'a')}), 0) "
                f"+ COALESCE((SELECT SUM(j.amount_minor) FROM ledger_entry j WHERE "
                f"j.workspace_id=:ws AND j.kind IN ({_SETTLEMENT_SQL}) AND j.source_ref={ref} "
                f"AND {_effective('j')}), 0)")

        rows = conn.execute(
            "SELECT line_id, outstanding, ord FROM ("
            f" SELECT c.line_id, c.ord, c.first_number, c.charged {outstanding('c.line_id')}"
            " AS outstanding"
            " FROM (SELECT l.source_ref AS line_id, x.number * 100 + el.position AS ord,"
            "  MIN(l.number) AS first_number, SUM(l.amount_minor) AS charged"
            "  FROM ledger_entry l JOIN exchange_line el ON el.id=l.source_ref"
            "  JOIN exchange x ON x.id=el.exchange_id"
            "  WHERE l.workspace_id=:ws AND l.counterparty_id=:cp AND l.currency=:cur"
            f"  AND l.kind='CHARGE' AND {_effective('l')} AND {_live('exchange', 'x')}"
            "  GROUP BY l.source_ref) c"
            f" UNION ALL SELECT o.id, {OPENING_ORDER}, o.number, o.amount_minor"
            f" {outstanding('o.id')} FROM ledger_entry o JOIN counterparty p"
            " ON p.id=o.counterparty_id AND p.workspace_id=o.workspace_id"
            " WHERE o.workspace_id=:ws AND o.counterparty_id=:cp AND o.currency=:cur"
            " AND o.kind='OPENING' AND o.amount_minor > 0 AND p.kind='PERSON'"
            f" AND {_effective('o')}"
            ") WHERE outstanding > 0 ORDER BY ord, first_number",
            {"ws": ws, "cp": payer_id, "cur": currency}).fetchall()
        return [OpenLine(r["line_id"], r["outstanding"], r["ord"]) for r in rows]

    def line_with_exchange(self, conn, ws: str,
                           line_id: str) -> tuple[ExchangeLine, Exchange] | None:
        """A line (any version) and its live exchange; ``None`` if unknown or revoked."""
        r = conn.execute(
            "SELECT el.* FROM exchange_line el JOIN exchange x ON x.id=el.exchange_id "
            f"WHERE el.workspace_id=? AND el.id=? AND {_live('exchange', 'x')}",
            (ws, line_id)).fetchone()
        if r is None:
            return None
        x = conn.execute("SELECT * FROM exchange WHERE id=?", (r["exchange_id"],)).fetchone()
        return _line(r), _exchange(x)

    def effective_adjustments_for_lines(self, conn, ws: str,
                                        line_ids: Sequence[str]) -> list[LedgerEntry]:
        """Effective ADJUSTMENTs whose ``source_ref`` is one of ``line_ids``, oldest first."""
        return self.effective_adjustments_for_refs(conn, ws, line_ids)

    def effective_settlements_for_lines(self, conn, ws: str,
                                        line_ids: Sequence[str]) -> list[LedgerEntry]:
        """Effective ``LINE_SETTLEMENTS`` (ADJUSTMENT, FORGIVE) sourced to these lines, oldest
        first: what goes with a line's charge when it is un-charged (R26, R28)."""
        return self.effective_entries_for_refs(conn, ws, line_ids, LINE_SETTLEMENTS)

    def effective_adjustments_for_receipts(self, conn, ws: str,
                                           receipt_ids: Sequence[str]) -> list[LedgerEntry]:
        """Effective ADJUSTMENTs whose ``source_ref`` is one of ``receipt_ids``."""
        return self.effective_adjustments_for_refs(conn, ws, receipt_ids)

    def effective_adjustments_for_refs(self, conn, ws: str,
                                       refs: Sequence[str]) -> list[LedgerEntry]:
        """Effective ADJUSTMENTs whose ``source_ref`` is one of ``refs`` (line or receipt ids,
        which are globally unique), oldest first."""
        return self.effective_entries_for_refs(conn, ws, refs, (EntryKind.ADJUSTMENT,))

    def effective_entries_for_refs(self, conn, ws: str, refs: Sequence[str],
                                   kinds: Sequence[EntryKind]) -> list[LedgerEntry]:
        """Effective entries of ``kinds`` whose ``source_ref`` is one of ``refs``, oldest first."""
        ids, names = list(dict.fromkeys(refs)), [k.value for k in dict.fromkeys(kinds)]
        if not ids or not names:
            return []
        rows = conn.execute(
            f"SELECT l.* FROM ledger_entry l WHERE l.workspace_id=? "
            f"AND l.kind IN ({','.join('?' * len(names))}) "
            f"AND l.source_ref IN ({','.join('?' * len(ids))}) AND {_effective('l')} "
            "ORDER BY l.number", (ws, *names, *ids)).fetchall()
        return [_entry(r) for r in rows]

    def effective_charges_for_exchange(self, conn, ws: str, exchange_id: str,
                                       currency: str) -> list[LedgerEntry]:
        """Effective CHARGEs in ``currency`` on any line version of one exchange, oldest first."""
        rows = conn.execute(
            "SELECT l.* FROM ledger_entry l JOIN exchange_line el ON el.id=l.source_ref "
            "WHERE l.workspace_id=? AND el.exchange_id=? AND l.currency=? AND l.kind='CHARGE' "
            f"AND {_effective('l')} ORDER BY l.number", (ws, exchange_id, currency)).fetchall()
        return [_entry(r) for r in rows]

    def live_allocation_ids_for_line(self, conn, ws: str, line_id: str) -> list[str]:
        return [a.id for a in self.live_allocations_for_lines(conn, ws, [line_id])]

    def live_allocations_for_lines(self, conn, ws: str,
                                   line_ids: Sequence[str]) -> list[Allocation]:
        """Live allocations on these lines, oldest first."""
        ids = list(dict.fromkeys(line_ids))
        if not ids:
            return []
        rows = conn.execute(
            f"SELECT a.* FROM allocation a WHERE a.workspace_id=? "
            f"AND a.line_id IN ({','.join('?' * len(ids))}) AND {_live('allocation', 'a')} "
            "ORDER BY a.rowid", (ws, *ids)).fetchall()
        return [_allocation(r) for r in rows]

    def live_allocations_for_receipt(self, conn, ws: str, receipt_id: str) -> list[Allocation]:
        """Live allocations of one receipt, oldest first."""
        rows = conn.execute(
            f"SELECT a.* FROM allocation a WHERE a.workspace_id=? AND a.receipt_id=? "
            f"AND {_live('allocation', 'a')} ORDER BY a.rowid", (ws, receipt_id)).fetchall()
        return [_allocation(r) for r in rows]

    def line_charged(self, conn, ws: str, line_id: str) -> int:
        """Σ effective CHARGEs booked against one exchange line."""
        return conn.execute(
            "SELECT COALESCE(SUM(l.amount_minor),0) AS s FROM ledger_entry l "
            "WHERE l.workspace_id=? AND l.source_ref=? AND l.kind='CHARGE' "
            f"AND {_effective('l')}", (ws, line_id)).fetchone()["s"]

    def flows_since_creation(self, conn, ws: str, cp_id: str,
                             currency: str) -> tuple[int, int, date | None]:
        """(Σ effective CHARGEs, Σ effective PAYMENTs as a positive figure, earliest date)."""
        r = conn.execute(
            "SELECT COALESCE(SUM(CASE WHEN l.kind='CHARGE' THEN l.amount_minor END),0) AS out_, "
            "COALESCE(SUM(CASE WHEN l.kind='PAYMENT' THEN -l.amount_minor END),0) AS in_, "
            "MIN(l.effective_on) AS since FROM ledger_entry l WHERE l.workspace_id=? "
            f"AND l.counterparty_id=? AND l.currency=? AND {_effective('l')} "
            "AND l.kind<>'REVERSAL'", (ws, cp_id, currency)).fetchone()
        return r["out_"], r["in_"], _d(r["since"]) if r["since"] else None

    def flows(self, conn, ws: str, cp_id: str, currency: str) -> list[tuple[date, int]]:
        """(day, signed Σ) of what moved on each day, oldest first: the effective entries. An
        OPENING states a balance and a REVERSAL undoes an entry, so neither is a movement."""
        rows = conn.execute(
            "SELECT l.effective_on, SUM(l.amount_minor) AS s FROM ledger_entry l "
            "WHERE l.workspace_id=? AND l.counterparty_id=? AND l.currency=? "
            f"AND {_effective('l')} AND l.kind NOT IN ('OPENING','REVERSAL') "
            "GROUP BY l.effective_on ORDER BY l.effective_on", (ws, cp_id, currency)).fetchall()
        return [(_d(r["effective_on"]), r["s"]) for r in rows]

    def receipt_remainders(self, conn, ws: str, payer_id: str,
                           currency: str) -> list[tuple[Receipt, int]]:
        rows = conn.execute(
            "SELECT r.*, r.amount_minor - COALESCE((SELECT SUM(a.amount_minor) FROM allocation a "
            f"WHERE a.receipt_id=r.id AND {_live('allocation', 'a')}),0) "
            f"- COALESCE((SELECT SUM(j.amount_minor) FROM ledger_entry j WHERE j.source_ref=r.id "
            f"AND j.kind='ADJUSTMENT' AND {_effective('j')}),0) AS remainder "
            f"FROM receipt r WHERE r.workspace_id=? AND r.payer_id=? AND r.currency=? "
            f"AND {_live('receipt', 'r')} AND remainder > 0 ORDER BY r.received_on, r.number",
            (ws, payer_id, currency)).fetchall()
        return [(_receipt(r), r["remainder"]) for r in rows]

    def credit_sources(self, conn, ws: str, payer_id: str,
                       currency: str) -> list[tuple[str, int]]:
        """What a PERSON has paid ahead, as ``(source id, remaining)`` with remaining > 0,
        oldest first: a negative effective OPENING (a credit the owner stated, R29; its entry id
        is the ``receipt_id`` of the allocations it makes), then ``receipt_remainders``.
        An opening's remaining is −amount − Σ live allocations − Σ effective ADJUSTMENTs
        sourced to it (a small credit written off)."""
        rows = conn.execute(
            "SELECT o.id, -o.amount_minor - COALESCE((SELECT SUM(a.amount_minor) FROM allocation a "
            "WHERE a.workspace_id=o.workspace_id AND a.receipt_id=o.id "
            f"AND {_live('allocation', 'a')}),0) "
            "- COALESCE((SELECT SUM(j.amount_minor) FROM ledger_entry j WHERE "
            "j.workspace_id=o.workspace_id AND j.source_ref=o.id AND j.kind='ADJUSTMENT' "
            f"AND {_effective('j')}),0) AS remainder FROM ledger_entry o JOIN counterparty p "
            "ON p.id=o.counterparty_id AND p.workspace_id=o.workspace_id WHERE o.workspace_id=? "
            "AND o.counterparty_id=? AND o.currency=? AND o.kind='OPENING' AND o.amount_minor<0 "
            f"AND p.kind='PERSON' AND {_effective('o')} AND remainder > 0 ORDER BY o.number",
            (ws, payer_id, currency)).fetchall()
        return ([(r["id"], r["remainder"]) for r in rows]
                + [(rec.id, left) for rec, left in self.receipt_remainders(conn, ws, payer_id,
                                                                           currency)])

    # --- revocation and rules ----------------------------------------------------
    def revoke(self, conn, ws: str, table: str, target_id: str, reason: str,
               at: datetime) -> None:
        if table not in REVOCABLE_TABLES:
            raise ValueError(f"table is not revocable: {table}")
        if table == "ledger_entry" and conn.execute(
                f"SELECT 1 FROM ledger_entry t WHERE t.id=? AND {_reversed('t')}",
                (target_id,)).fetchone() is not None:
            # Revoking it as well would subtract it twice; revoke the REVERSAL instead.
            raise ValueError("entry is already undone by a live REVERSAL")
        try:
            conn.execute(
                "INSERT INTO revocation(id,workspace_id,table_name,target_id,reason,at) "
                "VALUES(?,?,?,?,?,?)", (_new_id(), ws, table, target_id, reason, _ts(at)))
        except sqlite3.IntegrityError as exc:
            if exc.sqlite_errorname == "SQLITE_CONSTRAINT_UNIQUE":
                raise AlreadyRevoked(f"{table}:{target_id}") from exc
            raise

    def is_live(self, conn, table: str, target_id: str) -> bool:
        if table not in REVOCABLE_TABLES:
            raise ValueError(f"table is not revocable: {table}")
        return conn.execute("SELECT 1 FROM revocation WHERE table_name=? AND target_id=?",
                            (table, target_id)).fetchone() is None

    def insert_payer_rule(self, conn, ws: str, key_hash: str, counterparty_id: str | None) -> str:
        rule_id = _new_id()
        conn.execute("INSERT INTO payer_rule(id,workspace_id,key_hash,counterparty_id) "
                     "VALUES(?,?,?,?)", (rule_id, ws, key_hash, counterparty_id))
        return rule_id

    def live_rule_ids(self, conn, ws: str, key_hash: str) -> list[str]:
        """Live payer-rule ids for a key, oldest first (the last one wins in ``rule_for``)."""
        rows = conn.execute(
            f"SELECT p.id FROM payer_rule p WHERE p.workspace_id=? AND p.key_hash=? "
            f"AND {_live('payer_rule', 'p')} ORDER BY p.rowid", (ws, key_hash)).fetchall()
        return [r["id"] for r in rows]

    def live_rule_ids_for_counterparty(self, conn, ws: str, cp_id: str) -> list[str]:
        """Live payer-rule ids that send a key to this counterparty, oldest first."""
        rows = conn.execute(
            f"SELECT p.id FROM payer_rule p WHERE p.workspace_id=? AND p.counterparty_id=? "
            f"AND {_live('payer_rule', 'p')} ORDER BY p.rowid", (ws, cp_id)).fetchall()
        return [r["id"] for r in rows]

    def rule_for(self, conn, ws: str, key_hash: str) -> str | None:
        r = conn.execute(
            f"SELECT p.counterparty_id FROM payer_rule p WHERE p.workspace_id=? AND p.key_hash=? "
            f"AND {_live('payer_rule', 'p')} ORDER BY p.rowid DESC LIMIT 1",
            (ws, key_hash)).fetchone()
        if r is None:
            return None
        return r["counterparty_id"] if r["counterparty_id"] is not None else IGNORE

    def add_partner_identifier(self, conn, ws: str, iban_hash: str, cp_id: str, *,
                               funding_id: str | None = None) -> str:
        """``funding_id``: the funding whose owner pick taught this IBAN (R60)."""
        identifier_id = _new_id()
        conn.execute("INSERT INTO partner_identifier(id,workspace_id,iban_hash,counterparty_id,"
                     "funding_id) VALUES(?,?,?,?,?)",
                     (identifier_id, ws, iban_hash, cp_id, funding_id))
        return identifier_id

    def identifiers_taught_by(self, conn, ws: str, funding_id: str) -> list[str]:
        """Live partner identifiers taught by this funding or by an earlier one over the same
        payments (a funding redone with its payments keeps what they taught), oldest first."""
        rows = conn.execute(
            "SELECT p.id FROM partner_identifier p WHERE p.workspace_id=:ws "
            f"AND {_live('partner_identifier', 'p')} AND (p.funding_id=:f OR p.funding_id IN ("
            "SELECT b.funding_id FROM funding_movement a JOIN funding_movement b "
            "ON b.movement_id=a.movement_id AND b.workspace_id=a.workspace_id "
            "WHERE a.funding_id=:f AND a.workspace_id=:ws)) ORDER BY p.rowid",
            {"ws": ws, "f": funding_id}).fetchall()
        return [r["id"] for r in rows]

    def unlinked_by_owner(self, conn, movement_id: str, system_reasons: Sequence[str]) -> bool:
        """Root-aware: a funding of this movement was revoked for a reason other than
        ``system_reasons`` (the owner undid it, R57)."""
        reasons = list(dict.fromkeys(system_reasons)) or [""]
        r = conn.execute(
            "SELECT 1 FROM funding_movement fm JOIN revocation rv ON rv.table_name='funding' "
            f"AND rv.target_id=fm.funding_id WHERE fm.movement_id=? AND rv.reason NOT IN "
            f"({','.join('?' * len(reasons))}) LIMIT 1",
            (self.movement_root(conn, movement_id), *reasons)).fetchone()
        return r is not None

    def partner_hashes(self, conn, ws: str) -> dict[str, str]:
        rows = conn.execute(
            f"SELECT p.iban_hash, p.counterparty_id FROM partner_identifier p "
            f"WHERE p.workspace_id=? AND {_live('partner_identifier', 'p')} ORDER BY p.rowid",
            (ws,)).fetchall()
        return {r["iban_hash"]: r["counterparty_id"] for r in rows}

    def add_own_identifier(self, conn, ws: str, iban_hash: str) -> None:
        conn.execute("INSERT INTO own_identifier(id,workspace_id,iban_hash) VALUES(?,?,?)",
                     (_new_id(), ws, iban_hash))

    def own_hashes(self, conn, ws: str) -> set[str]:
        return {r["iban_hash"] for r in conn.execute(
            "SELECT iban_hash FROM own_identifier WHERE workspace_id=?", (ws,))}

    def set_watch(self, conn, ws: str, account_id: str, on: bool) -> None:
        if on:
            conn.execute("INSERT OR IGNORE INTO account_watch(workspace_id,account_id) "
                         "VALUES(?,?)", (ws, account_id))
        else:
            conn.execute("DELETE FROM account_watch WHERE workspace_id=? AND account_id=?",
                         (ws, account_id))

    def watched_accounts(self, conn, ws: str) -> set[str]:
        return {r["account_id"] for r in conn.execute(
            "SELECT account_id FROM account_watch WHERE workspace_id=?", (ws,))}

    # --- movements ---------------------------------------------------------------
    def insert_movement_role(self, conn, ws: str, movement_id: str,
                             role: MovementRoleKind) -> str:
        """Stores the role on the ROOT movement; returns the role id (for revocation)."""
        role_id = _new_id()
        conn.execute("INSERT INTO movement_role(id,workspace_id,movement_id,role) "
                     "VALUES(?,?,?,?)",
                     (role_id, ws, self.movement_root(conn, movement_id), role.value))
        return role_id

    def movement_role(self, conn, movement_id: str) -> MovementRoleKind | None:
        """Root-aware: the latest live role of this movement or its PENDING/BOOKED sibling."""
        r = conn.execute(
            f"SELECT m.role FROM movement_role m WHERE m.movement_id=? "
            f"AND {_live('movement_role', 'm')} ORDER BY m.rowid DESC LIMIT 1",
            (self.movement_root(conn, movement_id),)).fetchone()
        return MovementRoleKind(r["role"]) if r else None

    def roots_with_role(self, conn, ws: str, role: MovementRoleKind) -> list[str]:
        """Root movement ids whose latest live role is ``role``, oldest first."""
        rows = conn.execute(
            f"SELECT m.movement_id FROM movement_role m WHERE m.workspace_id=? AND m.role=? "
            f"AND {_live('movement_role', 'm')} ORDER BY m.rowid", (ws, role.value)).fetchall()
        return [mid for mid in dict.fromkeys(r["movement_id"] for r in rows)
                if self.movement_role(conn, mid) is role]

    def live_role_ids_for_movement(self, conn, movement_id: str) -> list[str]:
        """Root-aware: ids of the live roles, oldest first (what a reversal must revoke)."""
        rows = conn.execute(
            f"SELECT m.id FROM movement_role m WHERE m.movement_id=? "
            f"AND {_live('movement_role', 'm')} ORDER BY m.rowid",
            (self.movement_root(conn, movement_id),)).fetchall()
        return [r["id"] for r in rows]

    def movement_root(self, conn, movement_id: str) -> str:
        current, seen = movement_id, {movement_id}
        while True:
            r = conn.execute("SELECT supersedes_id FROM movement WHERE id=?",
                             (current,)).fetchone()
            nxt = r["supersedes_id"] if r else None
            if nxt is None or nxt in seen:
                return current
            seen.add(nxt)
            current = nxt

    # --- household facts read by the receivables side ----------------------------
    def exchange_pot_ref(self, conn, exchange_id: str) -> str | None:
        """``W<n>`` of the live KEEP that holds this exchange in a pot."""
        r = conn.execute(
            f"SELECT p.number FROM pot_move p WHERE p.exchange_id=? AND p.kind='KEEP' "
            f"AND {_live('pot_move', 'p')} ORDER BY p.rowid LIMIT 1", (exchange_id,)).fetchone()
        return f"W{r['number']}" if r else None

    def movement_link(self, conn, movement_id: str) -> str | None:
        """Root-aware: the ref this movement (or its PENDING/BOOKED sibling) is tied to."""
        r = conn.execute(
            f"SELECT m.ref FROM movement_link m WHERE m.movement_id=? "
            f"AND {_live('movement_link', 'm')} ORDER BY m.rowid LIMIT 1",
            (self.movement_root(conn, movement_id),)).fetchone()
        return r["ref"] if r else None

    def movement_by_id(self, conn, ws: str, movement_id: str) -> domain.Movement | None:
        """That row itself (no successor followed); ``None`` if unknown."""
        r = conn.execute("SELECT * FROM movement WHERE workspace_id=? AND id=?",
                         (ws, movement_id)).fetchone()
        return _movement(r) if r else None

    def movement_current(self, conn, ws: str, movement_id: str) -> domain.Movement | None:
        """The latest version of a movement (follows BOOKED successors); ``None`` if unknown."""
        r = conn.execute("SELECT * FROM movement WHERE workspace_id=? AND id=?",
                         (ws, movement_id)).fetchone()
        seen = set()
        while r is not None and r["id"] not in seen:
            seen.add(r["id"])
            nxt = conn.execute("SELECT * FROM movement WHERE workspace_id=? AND supersedes_id=? "
                               "ORDER BY rowid LIMIT 1", (ws, r["id"])).fetchone()
            if nxt is None:
                return _movement(r)
            r = nxt
        return _movement(r) if r is not None else None

    def unlinked_partner_payments(self, conn, ws: str) -> list[domain.Movement]:
        """Current outgoing EUR movements to a live partner IBAN whose root has no live role,
        funding or link, oldest first. A superseded PENDING row shows as its successor."""
        rows = conn.execute(
            "SELECT m.* FROM movement m WHERE m.workspace_id=? AND m.currency='EUR' "
            "AND m.amount_minor<0 AND m.id NOT IN (SELECT supersedes_id FROM movement "
            "WHERE supersedes_id IS NOT NULL) AND EXISTS (SELECT 1 FROM partner_identifier p "
            "WHERE p.workspace_id=m.workspace_id AND p.iban_hash=m.counterparty_iban_hash "
            f"AND {_live('partner_identifier', 'p')}) ORDER BY m.booking_date, m.rowid",
            (ws,)).fetchall()
        return [m for m in map(_movement, rows)
                if self.movement_role(conn, m.id) is None
                and self.live_funding_for_movement(conn, m.id) is None
                and self.movement_link(conn, m.id) is None]

    def movements_after(self, conn, ws: str, rowid: int) -> list[tuple[int, domain.Movement]]:
        rows = conn.execute("SELECT rowid AS rid, * FROM movement WHERE workspace_id=? "
                            "AND rowid>? ORDER BY rowid", (ws, rowid)).fetchall()
        return [(r["rid"], _movement(r)) for r in rows]

    def get_cursor(self, conn, ws: str) -> int:
        r = conn.execute("SELECT movement_rowid FROM matcher_cursor WHERE workspace_id=?",
                         (ws,)).fetchone()
        return r["movement_rowid"] if r else 0

    def set_cursor(self, conn, ws: str, rowid: int) -> None:
        conn.execute(
            "INSERT INTO matcher_cursor(workspace_id,movement_rowid) VALUES(?,?) "
            "ON CONFLICT(workspace_id) DO UPDATE SET movement_rowid=excluded.movement_rowid",
            (ws, rowid))

    def cursor_state(self, conn, ws: str) -> tuple[int, int] | None:
        """``(cursor, start)``: ``start`` is the cursor the first matcher run set (go-live);
        movements at or below it are history. ``None`` before the first run."""
        r = conn.execute("SELECT movement_rowid, start_rowid FROM matcher_cursor "
                         "WHERE workspace_id=?", (ws,)).fetchone()
        if r is None:
            return None
        start = r["start_rowid"]  # NULL never reads as 0: that would make history new (R37)
        return r["movement_rowid"], r["movement_rowid"] if start is None else start

    def go_live_rowid(self, conn, ws: str) -> int:
        """The go-live mark (R59): movements at or below it are history (a later BOOKED row of
        such a PENDING only when it posted it: ``funding.is_history``, R65). 0 before the first
        matcher run (then nothing has been matched yet)."""
        state = self.cursor_state(conn, ws)
        return 0 if state is None else state[1]

    def init_cursor(self, conn, ws: str, rowid: int) -> None:
        conn.execute("INSERT INTO matcher_cursor(workspace_id,movement_rowid,start_rowid) "
                     "VALUES(?,?,?)", (ws, rowid, rowid))

    def max_movement_rowid(self, conn, ws: str) -> int:
        return conn.execute("SELECT COALESCE(MAX(rowid),0) AS r FROM movement "
                            "WHERE workspace_id=?", (ws,)).fetchone()["r"]

    def movement_rowid(self, conn, movement_id: str) -> int | None:
        r = conn.execute("SELECT rowid AS r FROM movement WHERE id=?", (movement_id,)).fetchone()
        return r["r"] if r else None

    def recent_outgoing(self, conn, ws: str, currency: str, since: date) -> list[domain.Movement]:
        """Current (never superseded) outgoing movements in ``currency`` booked on or after
        ``since``, newest first."""
        rows = conn.execute(
            "SELECT m.* FROM movement m WHERE m.workspace_id=? AND m.currency=? "
            "AND m.amount_minor<0 AND COALESCE(m.booking_date, m.value_date)>=? "
            "AND m.id NOT IN (SELECT supersedes_id FROM movement WHERE supersedes_id IS NOT NULL) "
            "ORDER BY COALESCE(m.booking_date, m.value_date) DESC, m.rowid DESC",
            (ws, currency, since.isoformat())).fetchall()
        return [_movement(r) for r in rows]

    def posted_credits(self, conn, ws: str, account_id: str, day: date,
                       amount_minor: int) -> list[domain.Movement]:
        """BOOKED movements that brought exactly ``amount_minor`` into the account that day."""
        rows = conn.execute(
            "SELECT * FROM movement WHERE workspace_id=? AND account_id=? AND status='BOOKED' "
            "AND amount_minor>0 AND amount_minor=? AND COALESCE(booking_date, value_date)=? "
            "ORDER BY rowid", (ws, account_id, amount_minor, day.isoformat())).fetchall()
        return [_movement(r) for r in rows]

    # ---- movement interpretation: bulk reads (a fixed number of queries) ----

    def interpretation_facts(self, conn, ws: str) -> InterpretationFacts:
        """Everything ``interpret`` needs, each map built with the same "live" conditions as the
        single-row method it mirrors (``live_funding_for_movement``, ``live_receipt_for_movement``,
        ``movement_role``, ``pending_by_dedupe``, ``rule_for``, ``movement_root``,
        ``movement_link``)."""
        supersedes = {r["id"]: r["supersedes_id"] for r in conn.execute(
            "SELECT id, supersedes_id FROM movement WHERE workspace_id=? "
            "AND supersedes_id IS NOT NULL", (ws,))}
        movement_ids: dict[str, list[str]] = {}
        for r in conn.execute(
                "SELECT fm.funding_id, fm.movement_id FROM funding_movement fm "
                "JOIN funding f ON f.id=fm.funding_id WHERE f.workspace_id=? ORDER BY fm.rowid",
                (ws,)):
            movement_ids.setdefault(r["funding_id"], []).append(r["movement_id"])
        exchange_ids: dict[str, list[str]] = {}
        for r in conn.execute(
                "SELECT fe.funding_id, fe.exchange_id FROM funding_exchange fe "
                "JOIN funding f ON f.id=fe.funding_id WHERE f.workspace_id=? ORDER BY fe.rowid",
                (ws,)):
            exchange_ids.setdefault(r["funding_id"], []).append(r["exchange_id"])
        fundings: dict[str, Funding] = {}
        for r in conn.execute(  # oldest first: the first live funding of a root wins
                f"SELECT f.* FROM funding f WHERE f.workspace_id=? AND {_live('funding', 'f')} "
                "ORDER BY f.rowid", (ws,)):
            mids = tuple(movement_ids.get(r["id"], ()))
            funding = Funding(r["id"], r["workspace_id"], r["number"], mids,
                              tuple(exchange_ids.get(r["id"], ())), r["eur_minor"],
                              r["usd_minor"], _dt(r["created_at"]))
            for mid in mids:
                fundings.setdefault(mid, funding)
        receipts: dict[str, Receipt] = {}
        for r in conn.execute(
                f"SELECT r.* FROM receipt r WHERE r.workspace_id=? AND r.kind='BANK' "
                f"AND r.movement_id IS NOT NULL AND {_live('receipt', 'r')} ORDER BY r.rowid",
                (ws,)):
            receipts.setdefault(r["movement_id"], _receipt(r))
        roles: dict[str, MovementRoleKind] = {}
        for r in conn.execute(  # newest live role wins
                f"SELECT m.movement_id, m.role FROM movement_role m WHERE m.workspace_id=? "
                f"AND {_live('movement_role', 'm')} ORDER BY m.rowid", (ws,)):
            roles[r["movement_id"]] = MovementRoleKind(r["role"])
        questions: dict[str, str] = {}
        for r in conn.execute(  # newest open item wins, as in pending_by_dedupe
                "SELECT code, kind, dedupe_key FROM pending_item WHERE workspace_id=? "
                "AND resolved_at IS NULL AND kind IN (?,?) ORDER BY rowid",
                (ws, PendingKind.LINK_FUNDING.value, PendingKind.EXPLAIN_INCOMING.value)):
            prefix = f"{r['kind']}:"
            if r["dedupe_key"].startswith(prefix):
                questions[r["dedupe_key"][len(prefix):]] = r["code"]
        rules: dict[str, str] = {}
        for r in conn.execute(
                f"SELECT p.key_hash, p.counterparty_id FROM payer_rule p WHERE p.workspace_id=? "
                f"AND {_live('payer_rule', 'p')} ORDER BY p.rowid", (ws,)):
            cp_id = r["counterparty_id"]
            rules[r["key_hash"]] = cp_id if cp_id is not None else IGNORE
        counterparties = {cp.id: cp for cp in self.list_counterparties(conn, ws)}
        person_names = {r["alias"]: r["counterparty_id"] for r in conn.execute(
            "SELECT a.alias, a.counterparty_id FROM counterparty_alias a JOIN counterparty c "
            "ON c.id=a.counterparty_id AND c.workspace_id=a.workspace_id "
            "WHERE a.workspace_id=? AND c.kind=? ORDER BY a.rowid",
            (ws, CounterpartyKind.PERSON.value))}
        links: dict[str, str] = {}
        link_labels: dict[str, str] = {}
        for r in conn.execute(  # oldest live link wins; D<n>-<k> carries the label of D<n>
                "SELECT m.movement_id, m.ref, COALESCE(c.label, d.label) AS label "
                "FROM movement_link m "
                "LEFT JOIN pot_move p ON p.workspace_id=m.workspace_id AND m.ref='W'||p.number "
                "LEFT JOIN counterparty c ON c.id=p.pot_id "
                "LEFT JOIN other_debt d ON d.workspace_id=m.workspace_id "
                "AND (m.ref='D'||d.number OR m.ref LIKE 'D'||d.number||'-%') "
                f"WHERE m.workspace_id=? AND {_live('movement_link', 'm')} ORDER BY m.rowid",
                (ws,)):
            links.setdefault(r["movement_id"], r["ref"])
            link_labels[r["ref"]] = r["label"]
        return InterpretationFacts(
            supersedes, fundings, receipts, roles, questions, self.partner_hashes(conn, ws),
            frozenset(self.own_hashes(conn, ws)), rules, counterparties, person_names, links,
            link_labels)

    def current_movements_between(self, conn, ws: str, account_ids: Sequence[str], since: date,
                                  until: date) -> list[tuple[int, domain.Movement]]:
        """``(rowid, movement)`` of current (never superseded) movements dated within
        [since, until] (booking date, else value date), oldest first, then by rowid."""
        if not account_ids:
            return []
        marks = ",".join("?" * len(account_ids))
        rows = conn.execute(
            f"SELECT m.rowid AS rid, m.* FROM movement m WHERE m.workspace_id=? "
            f"AND m.account_id IN ({marks}) AND COALESCE(m.booking_date, m.value_date) "
            f"BETWEEN ? AND ? AND m.id NOT IN (SELECT supersedes_id FROM movement WHERE supersedes_id IS NOT NULL) "
            f"ORDER BY COALESCE(m.booking_date, m.value_date), m.rowid",
            (ws, *account_ids, since.isoformat(), until.isoformat())).fetchall()
        return [(r["rid"], _movement(r)) for r in rows]

    def current_incoming(self, conn, ws: str,
                         account_ids: Sequence[str]) -> list[domain.Movement]:
        """Every current dated movement with a positive amount, oldest first."""
        if not account_ids:
            return []
        marks = ",".join("?" * len(account_ids))
        rows = conn.execute(
            f"SELECT m.* FROM movement m WHERE m.workspace_id=? AND m.account_id IN ({marks}) "
            f"AND m.amount_minor>0 AND COALESCE(m.booking_date, m.value_date) IS NOT NULL "
            f"AND m.id NOT IN (SELECT supersedes_id FROM movement WHERE supersedes_id IS NOT NULL) "
            f"ORDER BY COALESCE(m.booking_date, m.value_date), m.rowid",
            (ws, *account_ids)).fetchall()
        return [_movement(r) for r in rows]

    def history_from(self, conn, ws: str) -> dict[str, date]:
        """The earliest dated current movement per account."""
        rows = conn.execute(
            "SELECT m.account_id, MIN(COALESCE(m.booking_date, m.value_date)) AS first_day "
            "FROM movement m WHERE m.workspace_id=? "
            "AND COALESCE(m.booking_date, m.value_date) IS NOT NULL "
            "AND m.id NOT IN (SELECT supersedes_id FROM movement WHERE supersedes_id IS NOT NULL) "
            "GROUP BY m.account_id", (ws,)).fetchall()
        return {r["account_id"]: date.fromisoformat(r["first_day"]) for r in rows}

    def live_exchanges(self, conn, ws: str) -> list[Exchange]:
        rows = conn.execute(f"SELECT e.* FROM exchange e WHERE e.workspace_id=? "
                            f"AND {_live('exchange', 'e')} ORDER BY e.number", (ws,)).fetchall()
        return [_exchange(r) for r in rows]

    # --- other -------------------------------------------------------------------
    def insert_held_cash(self, conn, ws: str, cp_id: str, currency: str, amount_minor: int,
                         stated_on: date) -> None:
        conn.execute(
            "INSERT INTO held_cash_statement(id,workspace_id,counterparty_id,currency,"
            "amount_minor,stated_on) VALUES(?,?,?,?,?,?)",
            (_new_id(), ws, cp_id, currency, amount_minor, stated_on.isoformat()))

    def latest_held_cash(self, conn, ws: str, cp_id: str,
                         currency: str) -> tuple[int, date] | None:
        r = conn.execute(
            "SELECT amount_minor, stated_on FROM held_cash_statement WHERE workspace_id=? "
            "AND counterparty_id=? AND currency=? ORDER BY stated_on DESC, rowid DESC LIMIT 1",
            (ws, cp_id, currency)).fetchone()
        return (r["amount_minor"], _d(r["stated_on"])) if r else None

    def usd_per_eur_on(self, conn, day: date) -> Decimal | None:
        r = conn.execute("SELECT rate FROM fx_rate WHERE currency='USD' AND date<=? "
                         "ORDER BY date DESC LIMIT 1", (day.isoformat(),)).fetchone()
        return Decimal(r["rate"]) if r else None

    def log_intervention(self, conn, ws: str, kind: str, at: datetime) -> None:
        conn.execute("INSERT INTO intervention_log(id,workspace_id,kind,at) VALUES(?,?,?,?)",
                     (_new_id(), ws, kind, _ts(at)))

    def interventions_in_month(self, conn, ws: str, year: int, month: int) -> int:
        return conn.execute(
            "SELECT COUNT(*) AS n FROM intervention_log WHERE workspace_id=? "
            "AND substr(at,1,7)=?", (ws, f"{year:04d}-{month:02d}")).fetchone()["n"]

    def command_result(self, conn, ws: str, key: str) -> dict | None:
        """The stored result of a completed command (I1 ``command_log``, read only)."""
        r = conn.execute("SELECT result_json FROM command_log WHERE workspace_id=? AND key=?",
                         (ws, key)).fetchone()
        return json.loads(r["result_json"]) if r else None

    def member_role(self, conn, ws: str, person_id: str) -> str | None:
        r = conn.execute("SELECT role FROM workspace_member WHERE workspace_id=? AND person_id=?",
                         (ws, person_id)).fetchone()
        return r["role"] if r else None

    # --- pending queue (mutable table) ----------------------------------------------
    def insert_pending(self, conn, p: PendingItem) -> None:
        conn.execute(
            "INSERT INTO pending_item(workspace_id,code,kind,requires_answer,options,payload,"
            "dedupe_key,created_at) VALUES(?,?,?,?,?,?,?,?)",
            (p.workspace_id, p.code, p.kind.value, int(p.requires_answer),
             json.dumps(list(p.options)), json.dumps(p.payload), p.dedupe_key,
             _ts(p.created_at)))

    def pending_by_code(self, conn, ws: str, code: str) -> PendingItem | None:
        r = conn.execute("SELECT * FROM pending_item WHERE workspace_id=? AND code=?",
                         (ws, _code(code))).fetchone()
        return _pending(r) if r else None

    def pending_by_dedupe(self, conn, ws: str, key: str, *,
                          include_resolved: bool = False) -> PendingItem | None:
        """The open item for ``key``; with ``include_resolved``, else the latest resolved one."""
        open_only = "" if include_resolved else "AND resolved_at IS NULL "
        r = conn.execute(
            f"SELECT * FROM pending_item WHERE workspace_id=? AND dedupe_key=? {open_only}"
            "ORDER BY resolved_at IS NULL DESC, rowid DESC LIMIT 1", (ws, key)).fetchone()
        return _pending(r) if r else None

    def pending_by_prefix(self, conn, ws: str, prefix: str) -> list[PendingItem]:
        """Every item (open or resolved) whose dedupe key starts with ``prefix``, oldest first."""
        rows = conn.execute(
            "SELECT * FROM pending_item WHERE workspace_id=? AND substr(dedupe_key,1,?)=? "
            "ORDER BY rowid", (ws, len(prefix), prefix)).fetchall()
        return [_pending(r) for r in rows]

    def pending_open(self, conn, ws: str) -> list[PendingItem]:
        rows = conn.execute("SELECT * FROM pending_item WHERE workspace_id=? "
                            "AND resolved_at IS NULL", (ws,)).fetchall()
        return sorted((_pending(r) for r in rows), key=lambda p: int(p.code[1:]))

    def mark_pending_delivered(self, conn, ws: str, code: str, at: datetime,
                               resolve: bool) -> None:
        """Also stores the digest of the options delivered: a numbered answer is refused once
        they are replaced (R44)."""
        row = conn.execute("SELECT options FROM pending_item WHERE workspace_id=? AND code=?",
                           (ws, _code(code))).fetchone()
        shown = options_digest(json.loads(row["options"])) if row else None
        if resolve:
            conn.execute(
                "UPDATE pending_item SET delivered_at=?, shown_digest=?, resolved_at=?, "
                "resolution='delivered' WHERE workspace_id=? AND code=? AND resolved_at IS NULL",
                (_ts(at), shown, _ts(at), ws, _code(code)))
        else:
            conn.execute("UPDATE pending_item SET delivered_at=?, shown_digest=? "
                         "WHERE workspace_id=? AND code=?", (_ts(at), shown, ws, _code(code)))

    def bind_shown(self, conn, ws: str, code: str) -> None:
        """Records that the owner is being shown this open item's current options (R49): a
        numbered answer then means them until they change. Any read that returns private
        options calls it inside the transaction that read them."""
        row = conn.execute("SELECT options FROM pending_item WHERE workspace_id=? AND code=? "
                           "AND resolved_at IS NULL", (ws, _code(code))).fetchone()
        if row:
            conn.execute("UPDATE pending_item SET shown_digest=? WHERE workspace_id=? "
                         "AND code=?", (options_digest(json.loads(row["options"])), ws,
                                        _code(code)))

    def mark_pending_resolved(self, conn, ws: str, code: str, resolution: str,
                              at: datetime) -> bool:
        """True if this call resolved the item; an earlier resolution is never overwritten."""
        cur = conn.execute("UPDATE pending_item SET resolved_at=?, resolution=? "
                           "WHERE workspace_id=? AND code=? AND resolved_at IS NULL",
                           (_ts(at), resolution, ws, _code(code)))
        return cur.rowcount == 1

    def refresh_pending(self, conn, ws: str, code: str, options: Sequence[str],
                        payload: dict) -> None:
        """Replaces the options and payload of an OPEN item (its facts changed); a resolved
        item is never touched."""
        conn.execute("UPDATE pending_item SET options=?, payload=? WHERE workspace_id=? "
                     "AND code=? AND resolved_at IS NULL",
                     (json.dumps(list(options)), json.dumps(payload), ws, _code(code)))

    def set_pending_snooze(self, conn, ws: str, code: str, until: datetime) -> None:
        conn.execute("UPDATE pending_item SET snooze_until=? WHERE workspace_id=? AND code=?",
                     (_ts(until), ws, _code(code)))
