"""Pot, other-debt and movement-link tables and repository (synthetic data only)."""
from __future__ import annotations

import sqlite3
from datetime import date

import pytest

from app import domain
from app.receivables.household_model import (
    DebtDirection, DebtEntryKind, OtherDebt, OtherDebtEntry, PotMove, PotMoveKind,
)
from app.store.household_repo import HouseholdRepository
from app.store.household_schema import HOUSEHOLD_TABLES
from app.store.receivables_repo import ReceivablesRepository
from tests.support import (
    T0, make_account, make_movement, make_repo, raw_execute, seed_connection, seed_workspace,
    table_names,
)

WS = "ws-1"
D = date(2026, 10, 9)


@pytest.fixture
def rx(tmp_path):
    base = make_repo(tmp_path)
    seed_workspace(base)
    return ReceivablesRepository(base)


@pytest.fixture
def hh(rx):
    return HouseholdRepository(rx)


def pot_move(mid="pm1", number=1, kind=PotMoveKind.KEEP, exchange_id="x1", ws=WS):
    return PotMove(mid, ws, number, kind, "pot-p", "USD", 20000, D, exchange_id, "Pote P")


def debt(did="d1", number=1, amount=50000, ws=WS):
    return OtherDebt(did, ws, number, DebtDirection.I_OWE, "Banco Uno", None, "EUR", amount, D,
                     10000, date(2027, 3, 9), "", T0)


def debt_entry(eid, number, amount, kind=DebtEntryKind.PAYMENT, debt_id="d1"):
    return OtherDebtEntry(eid, WS, debt_id, number, kind, amount, D, "")


def seed_debt(hh, c):
    """500.00, payment -120.00, increase +20.00, a revoked payment -50.00."""
    hh.insert_debt(c, debt())
    hh.insert_debt_entry(c, debt_entry("en1", 1, -12000))
    hh.insert_debt_entry(c, debt_entry("en3", 3, 2000, DebtEntryKind.INCREASE))
    hh.insert_debt_entry(c, debt_entry("en2", 2, -5000))
    hh.rx.revoke(c, WS, "other_debt_entry", "en2", "mistake", T0)


def test_schema_is_additive_and_facts_are_immutable(tmp_path):
    base = make_repo(tmp_path)
    assert set(HOUSEHOLD_TABLES) == {"pot_move", "other_debt", "other_debt_entry",
                                     "movement_link", "trip", "trip_cost"}
    assert set(HOUSEHOLD_TABLES) <= set(table_names(base))
    make_repo(tmp_path)  # opening an existing database again is a no-op


SAMPLES = {
    "pot_move": "INSERT INTO pot_move VALUES('p',?,1,'KEEP','pot','USD',1,'2026-10-09','x','')",
    "other_debt": "INSERT INTO other_debt VALUES('d',?,1,'I_OWE','Banco Uno',NULL,'EUR',1,"
                  "'2026-10-09',NULL,NULL,'','t')",
    "other_debt_entry": "INSERT INTO other_debt_entry VALUES('e',?,'d',1,'PAYMENT',-1,"
                        "'2026-10-09','')",
    "movement_link": "INSERT INTO movement_link VALUES('l',?,'m','W1','t')",
    "trip": "INSERT INTO trip VALUES('t',?,1,'Viaje A','t')",
    "trip_cost": "INSERT INTO trip_cost VALUES('k',?,'t',1,'PAYMENT','m','Vuelos','t')",
}


@pytest.mark.parametrize("table", HOUSEHOLD_TABLES)
def test_rows_cannot_be_updated_or_deleted(tmp_path, table):
    base = make_repo(tmp_path)
    raw_execute(base, SAMPLES[table], (WS,))
    with pytest.raises(sqlite3.IntegrityError, match="facts are immutable"):
        raw_execute(base, f"UPDATE {table} SET workspace_id='x'")
    with pytest.raises(sqlite3.IntegrityError, match="facts are immutable"):
        raw_execute(base, f"DELETE FROM {table}")


def test_pot_moves_round_trip_and_revocation(rx, hh):
    keep, payout = pot_move(), pot_move("pm2", 2, PotMoveKind.PAYOUT, None)
    with rx.tx() as c:
        hh.insert_pot_move(c, payout)
        hh.insert_pot_move(c, keep)
        assert hh.live_pot_moves(c, WS) == [keep, payout]
        assert hh.live_pot_moves(c, "ws-2") == []
        assert hh.pot_move_by_ref(c, WS, " w2 ") == payout
        assert hh.pot_move_by_ref(c, "ws-2", "W2") is None
        assert hh.pot_move_by_ref(c, WS, "D2") is None
        assert rx.exchange_pot_ref(c, "x1") == "W1"
        rx.revoke(c, WS, "pot_move", keep.id, "mistake", T0)
        assert rx.exchange_pot_ref(c, "x1") is None
        assert hh.live_pot_moves(c, WS) == [payout]
        assert hh.pot_move_by_ref(c, WS, "W1") is None
        assert hh.pot_move_by_ref(c, WS, "W1", include_revoked=True) == keep


def test_debts_round_trip_and_revocation(rx, hh):
    first, second = debt(), debt("d2", 2)
    with rx.tx() as c:
        hh.insert_debt(c, second)
        hh.insert_debt(c, first)
        assert hh.live_debts(c, WS) == [first, second]
        assert hh.live_debts(c, "ws-2") == []
        rx.revoke(c, WS, "other_debt", "d1", "mistake", T0)
        assert hh.live_debts(c, WS) == [second]
        assert hh.debt_by_ref(c, WS, "D1") is None
        assert hh.debt_by_ref(c, WS, "D1", include_revoked=True) == first
        assert hh.debt_entry_by_ref(c, WS, "D1-1") is None


def test_debt_left_is_start_plus_live_entries(rx, hh):
    with rx.tx() as c:
        seed_debt(hh, c)
        assert hh.debt_left(c, debt()) == 40000
        assert [e.number for e in hh.debt_entries(c, "d1")] == [1, 3]


def test_entry_numbers_are_never_reused_after_a_revocation(rx, hh):
    with rx.tx() as c:
        hh.insert_debt(c, debt())
        assert hh.next_entry_number(c, "d1") == 1
        hh.insert_debt_entry(c, debt_entry("en1", 1, -100))
        hh.insert_debt_entry(c, debt_entry("en2", 2, -100))
        rx.revoke(c, WS, "other_debt_entry", "en2", "mistake", T0)
        assert hh.next_entry_number(c, "d1") == 3


def test_refs_resolve_and_reject_garbage(rx, hh):
    with rx.tx() as c:
        seed_debt(hh, c)
        assert hh.debt_by_ref(c, WS, " d1 ").number == 1
        assert hh.debt_entry_by_ref(c, WS, " d1-1 ") == (debt(), debt_entry("en1", 1, -12000))
        bad = ("D1", "D1-", "D1-x", "D9-1", "D1-2", "D1-1-1", "D1--1", "W1-1", "")
        assert [hh.debt_entry_by_ref(c, WS, r) for r in bad] == [None] * len(bad)


def test_links_of_a_ref_are_live_and_oldest_first(rx, hh):
    with rx.tx() as c:
        hh.link_movement(c, WS, "m9", "D1-1")
        hh.link_movement(c, WS, "m3", " d1-1 ")
        hh.link_movement(c, WS, "m5", "W1")
        first, second = hh.link_ids(c, WS, "d1-1")
        assert rx.movement_link(c, "m9") == "D1-1"
        assert hh.link_ids(c, "ws-2", "D1-1") == []
        rx.revoke(c, WS, "movement_link", first, "mistake", T0)
        assert hh.link_ids(c, WS, "D1-1") == [second]
        assert rx.movement_link(c, "m9") is None
        assert rx.movement_link(c, "m3") == "D1-1"


def test_movement_link_follows_the_booked_successor(rx, hh):
    seed_connection(rx.base)
    rx.base.add_account(make_account())
    rx.base.insert_movement(make_movement("m1", tx="t1", fp="f1",
                                          status=domain.MovementStatus.PENDING))
    rx.base.insert_movement(make_movement("m2", tx="t2", fp="f2", supersedes="m1"))
    with rx.tx() as c:
        hh.link_movement(c, WS, "m1", "W1")
        assert rx.movement_link(c, "m2") == "W1"
        hh.link_movement(c, WS, "m2", "W2")  # stored on the root, whichever row is given
        assert len(hh.link_ids(c, WS, "W2")) == 1
        assert raw_links(c) == [("m1", "W1"), ("m1", "W2")]


def raw_links(c):
    rows = c.execute("SELECT movement_id, ref FROM movement_link ORDER BY rowid")
    return [tuple(r) for r in rows]
