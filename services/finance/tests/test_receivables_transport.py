"""Receivables over a REAL FastMCP HTTP server and over REST: thin adapters, same answers.

Synthetic data only.
"""
from __future__ import annotations

import asyncio
import logging
import socket
import threading
import time
from datetime import date

import pytest
from fastapi.testclient import TestClient

from app.api import create_app
from app.mcp.server import create_mcp
from app.movements.service import MovementsService
from tests.support import FakeAuthorizer, count_rows, raw_execute, seeded_service
from tests.test_receivables_service import DELEG, E1, EVIDENCE, NOW, WS, Env

HEADER = "X-Episteck-Delegation"
FORBIDDEN = {"actor", "workspace", "workspace_id", "account", "token", "sql", "delegation"}
TOOLS = {
    "finance_receivables": {"counterparty"},
    "finance_exchanges": {"status", "since"},
    "finance_pending": {"for_delivery"},
    "finance_explain": {"ref"},
    "finance_record_exchange": {"total_usd", "lines", "evidence", "delivered_on"},
    "finance_record_receipt": {"payer", "amount", "currency", "kind", "received_on",
                               "description"},
    "finance_resolve_pending": {"code", "choice", "details"},
    "finance_mark_held_cash": {"counterparty", "amount", "currency"},
    "finance_correct_exchange": {"exchange_ref", "lines", "reason"},
    "finance_reallocate": {"receipt_ref", "allocations"},
    "finance_forgive": {"target", "amount", "reason"},
    "finance_setup_counterparty": {"label", "kind", "aliases", "pay_currency", "settles_to"},
    "finance_record_opening": {"counterparty", "amount", "currency", "basis", "note"},
    "finance_reverse": {"ref", "reason"},
    "finance_keep_in_pot": {"exchange_ref", "pot", "new_pot", "place", "kept_on"},
    "finance_pay_from_pot": {"pot", "amount", "currency", "description", "paid_on", "payment"},
    "finance_set_pot_place": {"pot", "place"},
    "finance_record_debt": {"who", "direction", "amount", "currency", "started_on",
                            "monthly_amount", "ends_on", "note", "payments"},
    "finance_debt_entry": {"debt_ref", "kind", "amount", "on", "note", "payment"},
    "finance_mark_trip": {"trip", "new_trip", "payments", "exchanges"},
}


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _serve(mcp):
    port = _free_port()
    threading.Thread(
        target=lambda: mcp.run(transport="http", host="127.0.0.1", port=port), daemon=True
    ).start()
    for _ in range(80):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                break
        except OSError:
            time.sleep(0.1)
    else:  # pragma: no cover
        pytest.fail("FastMCP server did not start")
    return f"http://127.0.0.1:{port}/mcp"


def _call(url, headers, tool, args=None):
    from fastmcp import Client
    from fastmcp.client.transports import StreamableHttpTransport

    async def run():
        async with Client(StreamableHttpTransport(url, headers=headers)) as client:
            result = await client.call_tool(tool, args or {}, raise_on_error=False)
            return result.data

    return asyncio.run(run())


def _overview(tmp_path, authorizer=None):
    d = tmp_path / f"ov{len(list(tmp_path.glob('ov*')))}"
    d.mkdir()
    return seeded_service(d, authorizer)[0]


def _mcp(env, tmp_path, authorizer=None):
    return create_mcp(_overview(tmp_path, authorizer), env.svc)


def _rest(tmp_path, env):
    return TestClient(create_app(_overview(tmp_path), receivables=env.svc))


def _env_with_debts(tmp_path):
    env = Env(tmp_path)
    env.yes(env.svc.propose_exchange(DELEG, "300", E1, EVIDENCE))
    return env


def test_every_tool_is_registered_with_no_forbidden_parameter(tmp_path):
    env = Env(tmp_path)
    mcp = _mcp(env, tmp_path)
    for name, params in TOOLS.items():
        tool = asyncio.run(mcp.get_tool(name))
        props = set(tool.parameters.get("properties", {}))
        assert props == params, name
        assert FORBIDDEN.isdisjoint(props)
        assert tool.description and len(tool.description) < 600
    for name in ("finance_record_exchange", "finance_record_receipt",
                 "finance_resolve_pending"):
        assert "owner" in asyncio.run(mcp.get_tool(name)).description


def test_the_server_offers_24_tools(tmp_path):
    """The installer of the agent's skill expects this count."""
    env = Env(tmp_path)
    mcp = create_mcp(_overview(tmp_path), env.svc, MovementsService(env.base, env.authz, WS))
    names = {tool.name for tool in asyncio.run(mcp.list_tools())}
    assert names == {*TOOLS, "finance_overview", "finance_movements", "finance_summary",
                     "finance_trips"}
    assert len(names) == 24


def test_mcp_and_rest_return_identical_receivables(tmp_path):
    env = _env_with_debts(tmp_path)
    url = _serve(_mcp(env, tmp_path))
    rest = _rest(tmp_path, env)
    h = {HEADER: DELEG}
    for tool, path, args in (
            ("finance_receivables", "/receivables", {}),
            ("finance_receivables", "/receivables?counterparty=Familiar%20A",
             {"counterparty": "Familiar A"}),
            ("finance_exchanges", "/exchanges", {}),
            ("finance_pending", "/pending", {})):
        got = rest.get(path, headers=h)
        assert got.status_code == 200
        assert _call(url, h, tool, args) == got.json()


def test_mcp_two_phase_exchange_over_http_with_header_delegation(tmp_path):
    env = Env(tmp_path)
    url = _serve(_mcp(env, tmp_path))
    h = {HEADER: DELEG}
    out = _call(url, h, "finance_record_exchange",
                {"total_usd": "300", "lines": E1, "evidence": EVIDENCE})
    assert out["status"] == "confirmation_required" and out["code"] == "P1"
    assert count_rows(env.base, "exchange") == 0
    done = _call(url, h, "finance_resolve_pending", {"code": "P1", "choice": "yes"})
    assert done["ok"] is True and done["exchange_ref"] == "C1"
    assert count_rows(env.base, "exchange") == 1
    assert env.authz.calls[0][0] == DELEG


def test_rest_resolve_requires_delegation_header(tmp_path):
    env = Env(tmp_path)
    out = env.svc.propose_receipt(DELEG, "Familiar A", "50", "USD", "CASH")
    client = _rest(tmp_path, env)
    before = len(env.authz.calls)
    r = client.post(f"/pending/{out['code']}/resolve", json={"choice": "yes"})
    assert r.status_code == 401 and r.json() == {"detail": "SESSION_INVALID"}
    assert len(env.authz.calls) == before
    ok = client.post(f"/pending/{out['code']}/resolve", json={"choice": "yes"},
                     headers={HEADER: DELEG})
    assert ok.status_code == 200 and ok.json()["receipt_ref"] == "R1"


ARGS = {
    "finance_receivables": {}, "finance_exchanges": {}, "finance_pending": {},
    "finance_explain": {"ref": "C1"},
    "finance_record_exchange": {"total_usd": "10",
                                "lines": [{"payer": "Familiar A", "usd": "10"}]},
    "finance_record_receipt": {"payer": "Familiar A", "amount": "5", "currency": "USD",
                               "kind": "CASH"},
    "finance_resolve_pending": {"code": "P1", "choice": "yes"},
    "finance_mark_held_cash": {"counterparty": "Familiar A", "amount": "5", "currency": "USD"},
    "finance_correct_exchange": {"exchange_ref": "C1",
                                 "lines": [{"payer": "Familiar A", "usd": "10"}],
                                 "reason": "x"},
    "finance_reallocate": {"receipt_ref": "R1", "allocations": []},
    "finance_forgive": {"target": "Familiar A", "reason": "x"},
    "finance_setup_counterparty": {"label": "Familiar Z", "kind": "PERSON"},
    "finance_record_opening": {"counterparty": "Familiar A", "amount": "5", "currency": "USD",
                               "basis": "APPROXIMATE", "note": "n"},
    "finance_reverse": {"ref": "R1", "reason": "x"},
    "finance_keep_in_pot": {"exchange_ref": "C1", "pot": "Fondo F"},
    "finance_pay_from_pot": {"pot": "Fondo F", "amount": "5", "currency": "USD",
                             "description": "x"},
    "finance_set_pot_place": {"pot": "Fondo F", "place": "CASH_ABROAD"},
    "finance_record_debt": {"who": "Familiar A", "direction": "owed_to_me", "amount": "5",
                            "currency": "USD"},
    "finance_debt_entry": {"debt_ref": "D1", "kind": "payment", "amount": "5"},
    "finance_mark_trip": {"trip": "Viaje A", "exchanges": ["C1"]},
}
SCENARIOS = {
    "no_header": (lambda: FakeAuthorizer(), False, False),
    "session_invalid": (lambda: FakeAuthorizer(mode="session_invalid"), True, False),
    "unavailable": (lambda: FakeAuthorizer(mode="unavailable"), True, False),
    "denied": (lambda: FakeAuthorizer(allow={"SELF": False}), True, False),
    "non_member": (lambda: FakeAuthorizer(actor="PSN-9"), True, False),
    "feature_off": (lambda: FakeAuthorizer(), True, True),
}


@pytest.mark.parametrize("scenario", list(SCENARIOS))
def test_refusal_codes_match_overview_tool_for_every_tool(tmp_path, scenario):
    mk, header, paused = SCENARIOS[scenario]
    env = Env(tmp_path, authorizer=mk())
    overview = _overview(tmp_path, mk())
    if paused:
        raw_execute(env.base, "UPDATE workspace SET status='PAUSED'")
        raw_execute(overview._repo, "UPDATE workspace SET status='PAUSED'")
    url = _serve(create_mcp(overview, env.svc))
    h = {HEADER: DELEG} if header else {}
    expected = _call(url, h, "finance_overview")
    assert expected["ok"] is False
    assert set(ARGS) == set(TOOLS)
    for tool, args in ARGS.items():
        assert _call(url, h, tool, args) == expected, tool
    assert count_rows(env.base, "pending_item") == 0


def test_unexpected_error_is_internal_error_without_details(tmp_path, monkeypatch):
    env = Env(tmp_path)

    def boom(*a, **k):
        raise RuntimeError("Familiar A owes 99")
    monkeypatch.setattr(env.svc, "exchanges", boom)
    url = _serve(_mcp(env, tmp_path))
    assert _call(url, {HEADER: DELEG}, "finance_exchanges") == {
        "ok": False, "error": "internal_error"}
    r = _rest(tmp_path, env).get("/exchanges", headers={HEADER: DELEG})
    assert r.status_code == 500 and r.json() == {"ok": False, "error": "internal_error"}


def test_rest_commands_idempotency_key_and_status_mapping(tmp_path):
    env = Env(tmp_path)
    client = _rest(tmp_path, env)
    h = {HEADER: DELEG}
    body = {"payer": "Familiar A", "amount": "50", "currency": "USD", "kind": "CASH"}
    first = client.post("/commands/receipt", json=body, headers={**h, "Idempotency-Key": "k1"})
    assert first.status_code == 200 and first.json()["status"] == "confirmation_required"
    again = client.post("/commands/receipt", json=body, headers={**h, "Idempotency-Key": "k1"})
    assert again.json() == first.json()
    clash = client.post("/commands/receipt", json={**body, "amount": "60"},
                        headers={**h, "Idempotency-Key": "k1"})
    assert clash.status_code == 409 and clash.json()["error"] == "idempotency_conflict"
    bad = client.post("/commands/receipt", json={**body, "amount": "1e3"}, headers=h)
    assert bad.status_code == 400 and bad.json()["error"] == "validation_error"
    amb = client.post("/commands/receipt", json={**body, "payer": "Nadie"}, headers=h)
    assert amb.status_code == 400 and amb.json()["ok"] is False
    assert client.post("/commands/receipt", json={"payer": "Familiar A"},
                       headers=h).status_code == 400
    assert client.post("/commands/receipt", json={**body, "actor": "x"},
                       headers=h).status_code == 400
    assert client.post("/commands/nonsense", json={}, headers=h).status_code == 404
    assert client.post("/commands/receipt", content=b"[1]",
                       headers={**h, "Content-Type": "application/json"}).status_code == 400
    code = first.json()["code"]
    assert client.post(f"/pending/{code}/resolve", json={"choice": "yes"},
                       headers=h).status_code == 200
    stale = client.post(f"/pending/{code}/resolve", json={"choice": "cancel"}, headers=h)
    assert stale.status_code == 409 and stale.json()["error"] == "already_resolved"
    unknown = client.post("/pending/P99/resolve", json={"choice": "yes"}, headers=h)
    assert unknown.status_code == 400 and unknown.json()["error"] == "unknown_pending"
    dup = client.post("/commands/receipt", json=body, headers=h)
    assert dup.status_code == 200 and dup.json()["status"] == "possible_duplicate"
    assert dup.json()["options"] == ["other", "same"]


def test_rest_remaining_command_types_and_refusal_statuses(tmp_path):
    env = _env_with_debts(tmp_path)
    client = _rest(tmp_path, env)
    h = {HEADER: DELEG}
    cases = {
        "exchange": {"total_usd": "10", "lines": [{"payer": "Familiar A", "usd": "10"}]},
        "correction": {"exchange_ref": "C1", "lines": E1, "reason": "x"},
        "forgive": {"target": "Familiar A", "reason": "x"},
        "opening": {"counterparty": "Familiar A", "amount": "10", "currency": "USD",
                    "basis": "APPROXIMATE", "note": "n"},
        "counterparty": {"label": "Familiar Z", "kind": "PERSON", "aliases": []},
    }
    for kind, body in cases.items():
        r = client.post(f"/commands/{kind}", json=body, headers=h)
        assert r.status_code == 200, (kind, r.status_code, r.json())
        assert r.json()["status"] == "confirmation_required", (kind, r.json())
        done = client.post(f"/pending/{r.json()['code']}/resolve", json={"choice": "yes"},
                           headers=h)
        assert done.status_code == 200 and done.json()["ok"] is True, (kind, done.json())
    held = client.post("/commands/held_cash",
                       json={"counterparty": "Familiar A", "amount": "10", "currency": "USD"},
                       headers={**h, "Idempotency-Key": "h1"})
    assert held.status_code == 200 and held.json()["ok"] is True
    (tmp_path / "d").mkdir()
    denied_env = Env(tmp_path / "d", authorizer=FakeAuthorizer(allow={"SELF": False}))
    denied = _rest(tmp_path / "d", denied_env)
    assert denied.get("/pending", headers=h).status_code == 403
    assert denied.post("/commands/receipt", json={"payer": "Familiar A", "amount": "5", "currency": "USD", "kind": "CASH"}, headers=h).status_code == 403


class _Capture(logging.Handler):
    def __init__(self):
        super().__init__(logging.DEBUG)
        self.lines: list[str] = []

    def emit(self, record):
        self.lines.append(record.getMessage())


def test_rejected_tool_arguments_never_reach_the_log(tmp_path):
    env = Env(tmp_path)
    mcp = _mcp(env, tmp_path)
    cap = _Capture()
    logger = logging.getLogger("fastmcp.server.server")
    logger.addHandler(cap)
    old = logger.level
    logger.setLevel(logging.DEBUG)
    try:
        url = _serve(mcp)
        h = {HEADER: DELEG}
        _call(url, h, "finance_record_exchange",
              {"total_usd": "120", "lines": [["Familiar A", "120"]]})
        _call(url, h, "finance_record_receipt", {"payer": "Familiar B", "amount": 77.5,
                                                 "currency": "USD", "kind": "CASH"})
    finally:
        logger.removeHandler(cap)
        logger.setLevel(old)
    text = "\n".join(cap.lines)
    assert "finance_record_exchange" in text and "finance_record_receipt" in text
    for secret in ("Familiar A", "Familiar B", "120", "77.5"):
        assert secret not in text


def test_receipt_docstring_never_offers_bank_and_schemas_name_nested_keys(tmp_path):
    env = Env(tmp_path)
    mcp = _mcp(env, tmp_path)
    desc = asyncio.run(mcp.get_tool("finance_record_receipt")).description
    assert "BANK" not in desc and "bank sync" in desc
    forgive = asyncio.run(mcp.get_tool("finance_forgive")).parameters
    assert "reason" in forgive["required"]
    blob = {name: str(asyncio.run(mcp.get_tool(name)).parameters)
            for name in ("finance_record_exchange", "finance_reallocate",
                         "finance_resolve_pending", "finance_correct_exchange")}
    for key in ("ves_reference", "ves_amount", "partner", "date"):
        assert key in blob["finance_record_exchange"]
    for key in ("payer", "usd", "debt_currency", "beneficiary", "eur"):
        assert key in blob["finance_record_exchange"]
        assert key in blob["finance_correct_exchange"]
    assert "exchange" in blob["finance_reallocate"] and "amount" in blob["finance_reallocate"]
    assert "remember" in blob["finance_resolve_pending"]


def test_unknown_nested_key_is_refused_over_mcp_and_rest(tmp_path):
    env = Env(tmp_path)
    url = _serve(_mcp(env, tmp_path))
    h = {HEADER: DELEG}
    bad_ev = {"reference": "REF-SYNTH-0001"}
    out = _call(url, h, "finance_record_exchange",
                {"total_usd": "300", "lines": E1, "evidence": bad_ev})
    assert (out["ok"], out["error"], out["field"]) == (False, "validation_error",
                                                       "evidence.reference")
    assert count_rows(env.base, "pending_item") == 0
    rest = _rest(tmp_path, env)
    r = rest.post("/commands/exchange", json={"total_usd": "300", "lines": E1,
                                              "evidence": bad_ev}, headers=h)
    assert r.status_code == 400 and r.json()["error"] == "validation_error"
    assert r.json()["field"] == "evidence.reference"
    r = rest.post("/commands/exchange", json={"total_usd": "10", "lines": [
        {"payer": "Familiar A", "usd": "10", "amunt": "1"}]}, headers=h)
    assert r.json()["field"] == "lines[0].amunt"
    code = env.svc.propose_receipt(DELEG, "Familiar A", "5", "USD", "CASH")["code"]
    r = rest.post(f"/pending/{code}/resolve",
                  json={"choice": "yes", "details": {"conterparty": "x"}}, headers=h)
    assert r.status_code == 400 and r.json()["field"] == "details.conterparty"
    assert count_rows(env.base, "exchange") == 0


def test_unknown_allocation_key_is_a_validation_error_in_the_service(tmp_path):
    env = Env(tmp_path)
    out = env.svc.propose_exchange(DELEG, "300", E1, {"reference": "x"})
    assert (out["error"], out["field"]) == ("validation_error", "evidence.reference")
    assert out["detail"] == {"reason": "unknown_key"}


def test_rest_shape_errors_carry_detail_and_pending_hides_for_delivery(tmp_path):
    env = Env(tmp_path)
    client = _rest(tmp_path, env)
    h = {HEADER: DELEG}
    r = client.post("/commands/receipt", json={"payer": "x"}, headers=h)
    assert r.status_code == 400 and "detail" in r.json()
    env.svc.propose_receipt(DELEG, "Familiar A", "5", "USD", "CASH")
    shown = client.get("/pending", headers=h).json()
    assert client.get("/pending?for_delivery=true", headers=h).json() == shown
    names = [p.name for route in client.app.routes if getattr(route, "path", "") == "/pending"
             for p in route.dependant.query_params]
    assert "for_delivery" not in names


def test_tool_typeddicts_come_from_typing_extensions():
    # The image runs Python 3.11, where pydantic refuses typing.TypedDict as a tool argument
    # type and the MCP server never starts. Tests on Python 3.12+ would not notice that.
    import re
    from pathlib import Path

    import app

    root = Path(app.__file__).parent
    offenders = [str(p.relative_to(root)) for p in root.rglob("*.py")
                 if re.search(r"^from typing import [^\n]*\bTypedDict\b",
                              p.read_text(encoding="utf-8"), re.M)]
    assert offenders == []


# --- pots and other debts ----------------------------------------------------------------
KEEP = {"exchange_ref": "C1", "pot": "Pote P", "new_pot": True, "place": "CASH_ABROAD",
        "kept_on": "2026-11-15"}
PAY = {"pot": "Pote P", "amount": "50", "currency": "USD", "description": "Regalo",
       "paid_on": "2026-11-17",
       "payment": {"date": "2026-11-16", "amount": "40", "account": "Bank Two",
                   "text": "transfer"}}
PLACE = {"pot": "Pote P", "place": "Banco Uno"}
DEBT = {"who": "Familiar A", "direction": "owed_to_me", "amount": "500", "currency": "USD",
        "started_on": "2026-11-10", "monthly_amount": "50", "ends_on": "2027-11-10",
        "note": "nota", "payments": [{"date": "2026-11-13", "amount": "500",
                                      "account": "Bank Two", "text": "transfer"}]}
ENTRY = {"debt_ref": "D1", "kind": "payment", "amount": "120", "on": "2026-11-19",
         "note": "parte", "payment": {"date": "2026-11-18", "amount": "120",
                                      "account": "Bank Two", "text": "transfer"}}
# (MCP tool, REST command type, arguments, ref of the recorded fact), in the order they apply
HOUSEHOLD = (("finance_keep_in_pot", "keep_in_pot", KEEP, "W1"),
             ("finance_pay_from_pot", "pay_from_pot", PAY, "W2"),
             ("finance_set_pot_place", "pot_place", PLACE, None),
             ("finance_record_debt", "other_debt", DEBT, "D1"),
             ("finance_debt_entry", "other_debt_entry", ENTRY, "D1-1"))


def _household_env(tmp_path):
    """One open exchange C1, in USD only so that it can be kept, and the three bank payments
    that the arguments above name."""
    env = Env(tmp_path)
    env.yes(env.svc.propose_exchange(DELEG, "300", [{"payer": "Familiar A", "usd": "300"}],
                                     EVIDENCE))
    with env.repo.tx() as c:
        for mid, amount, day in (("gift", -4000, 16), ("lent", -50000, 13), ("back", 12000, 18)):
            env.move(c, mid, amount, date(2026, 11, day), "USD", "acc-usd", iban=None)
    return env


def _check_echo(tool, echo):
    """Every argument of the request reached the service: the echo shows it."""
    if tool == "finance_keep_in_pot":
        assert (echo["exchange_ref"], echo["pot"], echo["new_pot"], echo["place"],
                echo["kept_on"]) == ("C1", "Pote P", True, "CASH_ABROAD", "2026-11-15")
    elif tool == "finance_pay_from_pot":
        assert (echo["amount"], echo["currency"], echo["description"], echo["paid_on"]) == (
            "50.00", "USD", "Regalo", "2026-11-17")
        assert (echo["payment"]["date"], echo["payment"]["amount"]) == ("2026-11-16", "40.00")
        assert echo["other_balances"] == []
    elif tool == "finance_set_pot_place":
        assert (echo["pot"], echo["place_before"]) == ("Pote P", "CASH_ABROAD")
        assert "Banco Uno" in echo["place"]
    elif tool == "finance_record_debt":
        assert (echo["counterparty"], echo["direction"], echo["amount"], echo["currency"],
                echo["started_on"], echo["monthly"], echo["ends_on"], echo["note"]) == (
            "Familiar A", "OWED_TO_ME", "500.00", "USD", "2026-11-10", "50.00", "2027-11-10",
            "nota")
        assert [p["date"] for p in echo["payments"]] == ["2026-11-13"]
    else:
        assert (echo["debt_ref"], echo["kind"], echo["amount"], echo["on"], echo["note"],
                echo["left_after"]) == ("D1", "PAYMENT", "120.00", "2026-11-19", "parte",
                                        "380.00")
        assert echo["payment"]["date"] == "2026-11-18"


def _check_recorded(tool, read):
    """The fact read back through the reads: ``read(tool, args)``."""
    if tool == "finance_keep_in_pot":
        [row] = read("finance_exchanges", {"status": "POT"})["exchanges"]
        assert (row["exchange_ref"], row["status"], row["pot_ref"], row["pot"]) == (
            "C1", "POT", "W1", "Pote P")
    elif tool == "finance_pay_from_pot":
        move = read("finance_explain", {"ref": "W2"})
        assert (move["move_kind"], move["amount"], move["description"], move["live"]) == (
            "PAYOUT", "50.00", "Regalo", True)
    elif tool == "finance_set_pot_place":
        [held] = [r for r in read("finance_receivables", {})["held_for_others"]
                  if r["counterparty"] == "Pote P"]
        assert held["account"] == "Banco Uno"
    else:
        [row] = read("finance_receivables", {})["other_debts"]
        left = "500.00" if tool == "finance_record_debt" else "380.00"
        assert (row["ref"], row["counterparty"], row["left"]) == ("D1", "Familiar A", left)


def test_pots_and_other_debts_round_trip_over_mcp(tmp_path):
    env = _household_env(tmp_path)
    url = _serve(_mcp(env, tmp_path))
    h = {HEADER: DELEG}

    def read(tool, args):
        return _call(url, h, tool, args)

    for tool, _, args, ref in HOUSEHOLD:
        out = _call(url, h, tool, args)
        assert out.get("status") == "confirmation_required", (tool, out)
        _check_echo(tool, out["echo"])
        done = _call(url, h, "finance_resolve_pending", {"code": out["code"], "choice": "yes"})
        assert done["ok"] is True and done.get("ref") == ref, (tool, done)
        _check_recorded(tool, read)
    for root, ref in (("gift", "W2"), ("lent", "D1"), ("back", "D1-1")):
        with env.repo.read() as c:
            assert env.repo.movement_link(c, root) == ref


def test_rest_commands_map_pots_and_other_debts(tmp_path):
    env = _household_env(tmp_path)
    client = _rest(tmp_path, env)
    h = {HEADER: DELEG}
    paths = {"finance_exchanges": "/exchanges", "finance_receivables": "/receivables"}

    def read(tool, args):
        if tool == "finance_explain":  # no REST route: the service is what both adapt
            return env.svc.explain(DELEG, args["ref"])
        return client.get(paths[tool], params=args, headers=h).json()

    for tool, kind, args, ref in HOUSEHOLD:
        keyed = {**h, "Idempotency-Key": f"key-{kind}"}
        r = client.post(f"/commands/{kind}", json=args, headers=keyed)
        out = r.json()
        assert r.status_code == 200 and out["status"] == "confirmation_required", (kind, out)
        _check_echo(tool, out["echo"])
        assert client.post(f"/commands/{kind}", json=args, headers=keyed).json() == out
        done = client.post(f"/pending/{out['code']}/resolve", json={"choice": "yes"},
                           headers=h).json()
        assert done["ok"] is True and done.get("ref") == ref, (kind, done)
        _check_recorded(tool, read)


TRIP = {"trip": "Viaje A", "new_trip": True, "exchanges": ["C1"],
        "payments": [{"date": "2026-11-14", "amount": "25", "account": "Banco Uno",
                      "text": "transfer", "word": "Comida"}]}


def test_trips_round_trip_over_mcp_and_rest(tmp_path):
    env = Env(tmp_path)
    env.yes(env.svc.propose_exchange(DELEG, "300", E1, EVIDENCE))  # 40.00 USD the owner's
    with env.repo.tx() as c:
        env.move(c, "m1", -2500, date(2026, 11, 14), iban=None)
    movements = MovementsService(env.base, env.authz, WS, clock=lambda: NOW)
    url = _serve(create_mcp(_overview(tmp_path), env.svc, movements))
    client = TestClient(create_app(_overview(tmp_path), receivables=env.svc, movements=movements))
    h = {HEADER: DELEG}
    unnamed = {**TRIP, "payments": [{"date": "2026-11-14", "amount": "25"}]}
    out = _call(url, h, "finance_mark_trip", unnamed)
    assert (out["error"], out["field"]) == ("validation_error", "payments[0].word")

    out = _call(url, h, "finance_mark_trip", TRIP)
    assert client.post("/commands/trip_costs", json=TRIP, headers=h).json() == out
    assert (out["echo"]["trip"], out["echo"]["new_trip"]) == ("Viaje A", True)
    assert [(k["word"], k["amount"], k["currency"]) for k in out["echo"]["costs"]] == [
        ("Comida", "25.00", "EUR"), ("Bolívares", "40.00", "USD")]
    done = _call(url, h, "finance_resolve_pending", {"code": out["code"], "choice": "yes"})
    assert (done["ok"], done["ref"], done["total_eur"]) == (True, "T1", "25.00")
    for args, costs in (({}, None), ({"trip": "viaje a"}, ["T1-1", "T1-2"])):
        read = _call(url, h, "finance_trips", args)
        assert client.get("/trips", params=args, headers=h).json() == read
        [trip] = read["trips"]
        assert (trip["ref"], trip["total_eur"]) == ("T1", "25.00")
        assert [k["ref"] for k in trip["costs"]] == costs if costs else "costs" not in trip


@pytest.mark.parametrize("kind, args", [*((kind, args) for _, kind, args, _ in HOUSEHOLD),
                                        ("trip_costs", TRIP)])
def test_rest_shape_errors_of_pot_and_debt_commands_are_named(tmp_path, kind, args):
    env = Env(tmp_path)
    client = _rest(tmp_path, env)
    h = {HEADER: DELEG}
    r = client.post(f"/commands/{kind}", json={**args, "actor": "x"}, headers=h)
    assert (r.status_code, r.json()["field"], r.json()["detail"]) == (
        400, "actor", {"reason": "unknown_key"})
    first = next(iter(args))
    r = client.post(f"/commands/{kind}", json={k: v for k, v in args.items() if k != first},
                    headers=h)
    assert (r.status_code, r.json()["field"], r.json()["detail"]) == (
        400, first, {"reason": "required"})
    assert count_rows(env.base, "pending_item") == 0


@pytest.mark.parametrize("kind, args, field", [
    ("keep_in_pot", {**KEEP, "new_pot": "yes"}, "new_pot"),
    ("keep_in_pot", {**KEEP, "exchange_ref": 1}, "exchange_ref"),
    ("pay_from_pot", {**PAY, "pot": "Fondo F", "amount": 50}, "amount"),
    ("pay_from_pot", {**PAY, "pot": "Fondo F", "payment": "x"}, "payment"),
    ("other_debt", {**DEBT, "payments": {}}, "payments"),
    ("other_debt", {**DEBT, "payments": ["x"]}, "payments[0]"),
    ("other_debt_entry", {**ENTRY, "debt_ref": 1}, "debt_ref"),
    ("trip_costs", {**TRIP, "trip": 1}, "trip"),
    ("trip_costs", {**TRIP, "new_trip": "yes"}, "new_trip"),
    ("trip_costs", {**TRIP, "payments": {}}, "payments"),
    ("trip_costs", {**TRIP, "exchanges": "C1"}, "exchanges"),
])
def test_rest_wrong_types_of_pot_and_debt_commands_are_named(tmp_path, kind, args, field):
    env = _env_with_debts(tmp_path)
    before = env.facts()
    r = _rest(tmp_path, env).post(f"/commands/{kind}", json=args, headers={HEADER: DELEG})
    assert (r.status_code, r.json()["error"], r.json()["field"]) == (
        400, "validation_error", field), r.json()
    assert env.facts() == before


@pytest.mark.parametrize("tool, args, field", [
    ("finance_pay_from_pot", {**PAY, "pot": "Fondo F", "payment": {"dat": "x"}}, "payment.dat"),
    ("finance_record_debt", {**DEBT, "payments": [{"dat": "x"}]}, "payments[0].dat"),
    ("finance_debt_entry", {**ENTRY, "payment": {"dat": "x"}}, "payment.dat"),
    ("finance_mark_trip", {**TRIP, "payments": [{"dat": "x", "word": "Hotel"}]},
     "payments[0].dat"),
])
def test_unknown_payment_key_is_refused_by_name(tmp_path, tool, args, field):
    env = Env(tmp_path)
    env.yes(env.svc.propose_debt(DELEG, "Familiar A", "owed_to_me", "500", "USD", "2026-11-10"))
    before = env.facts()
    url = _serve(_mcp(env, tmp_path))
    out = _call(url, {HEADER: DELEG}, tool, args)
    assert (out["ok"], out["error"], out.get("field"), out.get("detail")) == (
        False, "validation_error", field, {"reason": "unknown_key"}), out
    assert env.facts() == before


def test_docstrings_tell_what_pots_debts_and_trips_changed(tmp_path):
    env = Env(tmp_path)
    mcp = _mcp(env, tmp_path)
    tools = {name: asyncio.run(mcp.get_tool(name)) for name in TOOLS}
    doc = {name: " ".join(t.description.split()) for name, t in tools.items()}
    for name, words in {
            "finance_receivables": ("other_debts", "D<n>"),
            "finance_exchanges": ("POT", "pot_ref"),
            "finance_explain": ("W<n>", "D<n>", "D<n>-<k>"),
            "finance_reverse": ("W<n>", "D<n>", "D<n>-<k>", "T<n>", "T<n>-<k>", "questions"),
            "finance_resolve_pending": ("'other'", "'same'", "possible_duplicate",
                                        "duplicate_of"),
            "finance_record_receipt": ("finance_debt_entry",),
            "finance_record_opening": ("finance_record_debt",),
            "finance_keep_in_pot": ("Not ", "today"),
            "finance_pay_from_pot": ("Not ", "today", "bank payment"),
            "finance_set_pot_place": ("Not ",),
            "finance_record_debt": ("Never for an exchange", "today", "bank payment"),
            "finance_debt_entry": ("Not ", "today", "bank payment"),
            "finance_mark_trip": ("Not ", "new_trip only if the owner", "T<n>", "C<n>",
                                  "finance_trips", "finance_reverse", "Show the echo; then "
                                  "finance_resolve_pending with the owner's answer.")}.items():
        for word in words:
            assert word in doc[name], (name, word)
    for name in ("finance_pay_from_pot", "finance_record_debt", "finance_debt_entry",
                 "finance_mark_trip"):
        blob = str(tools[name].parameters)
        for key in ("date", "amount", "account", "text"):
            assert f"'{key}'" in blob, (name, key)
    assert "'word'" in str(tools["finance_mark_trip"].parameters)
    assert tools["finance_keep_in_pot"].parameters["properties"]["new_pot"]["default"] is False
    # an exchange debt and a debt D<n> are written off by different tools, and a loan whose
    # bank payment left the owner's spending goes back to it when nothing was paid back
    for words in ("Exchange debts and starting balances only.",
                  "nothing paid back, finance_reverse of D<n>, so that its payment counts as "
                  "spending again",
                  "part paid back, finance_debt_entry CORRECTION 0, and the gift is in no summary",
                  "One the owner owes: CORRECTION 0."):
        assert words in doc["finance_forgive"], words
    for name in ("finance_record_debt", "finance_debt_entry"):
        assert "money that came in, only once posted" in doc[name], name
    assert all(len(text) < 600 for text in doc.values()), {n: len(t) for n, t in doc.items()}
    # the comments of Payment do not reach the schema: the text says what it takes
    for name in ("finance_pay_from_pot", "finance_record_debt", "finance_debt_entry",
                 "finance_mark_trip"):
        assert "date and amount (required, no sign)" in doc[name], name
        assert "account and text only narrow the search" in doc[name], name
    assert "lines[].payer in finance_record_exchange" in doc["finance_pay_from_pot"]
