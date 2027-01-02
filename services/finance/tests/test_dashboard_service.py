"""The Hub page's one read, end to end (synthetic data only).

The household of ``tests/fixtures/dashboard.json``, the payload the page's contract test
copies. ``UPDATE_FIXTURE=1`` rewrites it.
"""
from __future__ import annotations

import json
import logging
import os
import re
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import domain
from app.api import create_app
from app.connectors.dolarapi import CURRENCY, SOURCE
from app.dashboard import service as dashboard_service
from app.dashboard.service import DashboardService
from app.money import format_minor
from app.movements import trips as trips_module
from app.movements.service import MovementsService
from app.receivables.corrections import record_opening
from app.receivables.funding import ask_link_funding, create_funding
from app.receivables.household_model import TripCostKind
from app.receivables.ledger import Evidence, LineInput, record_exchange
from app.receivables.model import (
    OWNER, Counterparty, CounterpartyKind, EntryKind, LedgerEntry, Opening,
)
from app.receivables.pots import keep_exchange, pay_out
from app.receivables.trips import add_costs
from app.service import AccessDenied, FinanceService
from app.store.receivables_repo import ReceivablesRepository
from tests.support import (
    FakeAuthorizer, make_account, make_balance, make_repo, raw_execute, seed_workspace,
    table_names,
)
from tests.test_receivables_service import (
    DELEG, HEX, NOW, PARTNER_IBAN, PAYER_IBAN, WS, Env,
)
from tests.test_receivables_transport import HEADER

FIXTURE = Path(__file__).parent / "fixtures" / "dashboard.json"
IBAN = re.compile(r"\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b")
SYNCED = datetime(2026, 11, 20, 6, 20, tzinfo=timezone.utc)
ECB_16 = Decimal("1.1000")
MONTHS = ("2026-11", "2026-10", "2026-09")


class Household(Env):
    def __init__(self, tmp_path, authorizer=None, now=NOW):
        super().__init__(tmp_path, authorizer)
        self.now = now
        self.n = 0
        self.base.store_fx_rates(date(2026, 11, 16), {"USD": ECB_16})
        self.dash = DashboardService(self.base, self.authz, WS, clock=lambda: self.now)
        self.chat = MovementsService(self.base, self.authz, WS, clock=lambda: self.now)
        self.finance = FinanceService(self.base, self.authz, WS, clock=lambda: self.now)

    def balance(self, aid, amount, on, currency="EUR"):
        self.n += 1
        at = datetime(on.year, on.month, on.day, 6, tzinfo=timezone.utc)
        self.base.record_balance(make_balance(f"o{self.n}", aid=aid, amount=amount,
                                              currency=currency, as_of=at, observed_at=at))

    def add(self, c, amount, on, acc="acc-eur", name="Shop", text="card", iban=None,
            status=domain.MovementStatus.BOOKED):
        self.n += 1
        mid = f"m{self.n}"
        self.base.insert_movement_in_tx(c, domain.Movement(
            mid, WS, acc, f"tx-{mid}", f"fp-{mid}", status, on, on, amount,
            "USD" if acc == "acc-usd" else "EUR", name,
            self.repo.hash_key(iban) if iban else None, text, None))
        return mid

    def change(self, c, lines, on, ves=None):
        return record_exchange(
            self.repo, c, WS, partner_id="p",
            total_usd_minor=sum(x.usd_minor for x in lines), lines=lines,
            evidence=Evidence(ves, None, on), now=self.now)

    def opening(self, c, cp, currency, minor, place=None):
        record_opening(self.repo, c, WS, cp, currency, minor, Opening.CONFIRMED, "n", self.now)
        if place:
            self.repo.set_settles_to(c, WS, cp, place)

    def trip(self, c, name, *payments, exchanges=()):
        """``payments`` are (movement id, word)."""
        add_costs(self.repo, c, WS, None, name, [
            *((TripCostKind.PAYMENT, mid, word) for mid, word in payments),
            *((TripCostKind.EXCHANGE, ex.id, "") for ex in exchanges)], self.now)


def _day(month, day, year=2026):
    return date(year, month, day)


def _populate(env):
    """Every block once. Two people owe (one also apart, one also from an opening alone), the
    owner owes the partner and one debt apart, a line is to fix, an account is stale. Of the
    pots one is held, one advanced, one has no known place and one no known balance. Two trips:
    in the newer one an exchange counts and another does not."""
    env.base.add_account(make_account(
        aid="acc-old", institution="Banco Uno", type=domain.AccountType.SAVINGS))
    env.base.add_account(make_account(aid="acc-ves", institution="Banco Uno", currency="VES"))
    raw_execute(env.base, "UPDATE connection SET last_success_at=?", (SYNCED.isoformat(),))
    for on, eur, usd in ((10, 400000, 250000), (15, 420000, 240000), (20, 431000, 236000)):
        env.balance("acc-eur", eur, _day(11, on))
        env.balance("acc-usd", usd, _day(11, on), "USD")
        env.balance("acc-ves", 900000, _day(11, on), "VES")
    env.balance("acc-old", 150000, _day(11, 10))  # stale
    env.base.store_market_rates(CURRENCY, SOURCE, [(_day(11, 12), Decimal("52.00"))])

    with env.repo.tx() as c:
        env.repo.insert_counterparty(c, Counterparty(
            "g", WS, CounterpartyKind.FUND, "Pote P", "ACTIVE", opening=Opening.CONFIRMED),
            ["Pote P"])
        env.repo.insert_counterparty(c, Counterparty(
            "h", WS, CounterpartyKind.FUND, "Pote Q", "ACTIVE", opening=Opening.UNKNOWN),
            ["Pote Q"])
        env.opening(c, "g", "EUR", 4000)  # held, in no known place
        env.opening(c, "a", "EUR", 2500)  # owed from before any exchange
        env.opening(c, "f", "USD", 80000, "acc-usd")  # held, in a connected account
        env.opening(c, "b", "USD", -5000, "acc-usd")  # paid ahead: held too
        pay_out(env.repo, c, WS, "g", "USD", 3000, _day(11, 18), "Gasto P", None, env.q,
                env.now)  # advanced
        pay_out(env.repo, c, WS, "f", "USD", 2500, _day(11, 17), "Gasto F", None, env.q,
                env.now)

        # income and spending of three months
        for month in (9, 10, 11):
            env.add(c, 320000, _day(month, 1), name="Empresa", text="salary")
            env.add(c, -90000, _day(month, 3), name="Casa", text="rent")
            shop = env.add(c, -12500, _day(month, 12))
            card = env.add(c, -4500, _day(month, 14), acc="acc-usd")
            if month == 10:
                env.trip(c, "Viaje B", (shop, "Hotel"))
        env.add(c, -1999, _day(11, 19), status=domain.MovementStatus.PENDING)

        # help by Zelle, to a person Finance knows by their own payment
        env.add(c, 5000, _day(10, 6), acc="acc-usd", name="", text="ZELLE FROM FAMILIAR A",
                iban=PAYER_IBAN)
        env.repo.insert_payer_rule(c, WS, env.repo.hash_key(PAYER_IBAN), "a")
        env.add(c, -3300, _day(10, 20), acc="acc-usd", name="",
                text="ZELLE PAYMENT TO FAMILIAR A CONF# AB1")

        # C1: paid in EUR; the owner's lines are help (a person, a free note) and own
        first = env.change(c, [
            LineInput("a", 12000), LineInput("b", 6000, "EUR"),
            LineInput(OWNER, 2000, beneficiary_note="Familiar B"),
            LineInput(OWNER, 1500, beneficiary_note="Nota P"), LineInput(OWNER, 1000)],
            _day(10, 8), ves=858000)  # no market quote that day
        paid = env.add(c, -21000, _day(10, 9), name="Socio", text="transfer", iban=PARTNER_IBAN)
        create_funding(env.repo, c, WS, [paid], [first.id], env.q, env.now)
        # C2: still owed to the partner
        env.change(c, [LineInput("a", 9000), LineInput("b", 2000, "EUR")],  # EUR: to fix
                   _day(11, 13), ves=561000)
        # C3: kept in the pot
        kept = env.change(c, [LineInput(OWNER, 7000, beneficiary_note="Familiar A")],
                          _day(11, 16), ves=380000)
        keep_exchange(env.repo, c, WS, kept.id, "f", _day(11, 16), env.q, env.now)
        env.repo.insert_entry(c, LedgerEntry(
            "forgive-1", WS, 90, "b", "EUR", -1000, EntryKind.FORGIVE, _day(11, 17), "C1"))

        unknown = env.add(c, -6000, _day(11, 19), name="Socio", text="transfer",
                          iban=PARTNER_IBAN)
        ask_link_funding(env.repo, c, WS, unknown, env.q)  # an open question
        env.trip(c, "Viaje A", (shop, "Vuelos"), (card, "Comida"), exchanges=(first, kept))

    env.yes(env.svc.propose_debt(DELEG, "Familiar A", "owed_to_me", "500", "USD", "2026-09-01",
                                 monthly_amount="50", ends_on="2027-07-01", note="Cuota"))
    env.yes(env.svc.propose_debt(DELEG, "Familiar B", "i_owe", "300", "EUR", "2026-10-15"))
    return env


@pytest.fixture
def empty(tmp_path):
    return Household(tmp_path)


@pytest.fixture
def env(empty):
    return _populate(empty)


def _page(env) -> dict:
    return env.dash.dashboard(DELEG)


def _rows(env) -> dict:
    return {t: raw_execute(env.base, f"SELECT * FROM {t}") for t in table_names(env.base)}


# --- access -------------------------------------------------------------------------------
def test_one_authorization_and_no_write(env):
    before, calls = _rows(env), len(env.authz.calls)
    _page(env)
    assert len(env.authz.calls) == calls + 1 and _rows(env) == before


def test_opening_the_page_does_not_bind_pending_items(env):  # Review Focus 5
    with env.repo.read() as c:  # read before the page is ever opened
        [seen] = [p for p in env.repo.pending_open(c, WS) if p.requires_answer]
    assert _page(env)["open_items"][0]["code"] == seen.code
    after = env.item(seen.code)
    assert (after.shown_digest, after.delivered_at) == (seen.shown_digest, seen.delivered_at)


@pytest.mark.parametrize("authz", [FakeAuthorizer(actor="PSN-2"),
                                   FakeAuthorizer(allow={"SELF": False})])
def test_anyone_but_the_owner_is_refused(env, authz):
    env.base.add_member(WS, "PSN-2", "MEMBER")
    service = DashboardService(env.base, authz, WS, clock=lambda: NOW)
    with pytest.raises(AccessDenied):
        service.dashboard(DELEG)
    refused = _client(env, service).get("/dashboard", headers={HEADER: DELEG})
    assert refused.status_code == 403 and refused.headers["cache-control"] == "no-store"


def test_a_hidden_account_reaches_no_block(env):
    before = _page(env)
    env.base.add_account(make_account(aid="acc-hid", institution="Banco Uno",
                                      owner_person_ids=("PSN-2",)))
    env.balance("acc-hid", 77700, _day(11, 20))
    with env.repo.tx() as c:
        env.add(c, -55500, _day(11, 11), acc="acc-hid")
    page = _page(env)
    for month in page["spending"]:  # the one thing the page says about it
        month["incomplete_reasons"].remove("hidden_accounts")
    assert page == before


# --- one page, the chat's figures -----------------------------------------------------------
def test_no_ids_ibans_or_hashes(env):
    text = json.dumps(_page(env))
    assert not HEX.search(text) and not IBAN.search(text)
    assert "acc-" not in text and "conn-1" not in text


def test_the_payload_matches_the_fixture(env):
    got = json.dumps(_page(env), indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    if os.environ.get("UPDATE_FIXTURE") == "1":
        FIXTURE.parent.mkdir(exist_ok=True)
        FIXTURE.write_text(got, encoding="utf-8", newline="\n")
    assert got == FIXTURE.read_text(encoding="utf-8")


def test_the_household_exercises_every_block(env):
    page = _page(env)
    have = page["have"]
    assert have["unvalued"] == ["VES"] and any(a["stale"] for a in have["accounts"])
    assert {(h["kind"], h["reason"]) for h in have["held"]} >= {
        ("POT", None), ("POT", "advanced"), ("PREPAYMENT", None), ("POT", "unknown_place"),
        ("POT", "unknown_balance")}
    assert len(page["history"]) == 11
    debts = page["debts"]
    assert [(r["label"], r["currency"], r["exchanges"]["count"]) for r in debts["owed_to_me"]
            ] == [("Familiar A", "USD", 2), ("Familiar B", "EUR", 1), ("Familiar A", "EUR", 0)]
    assert debts["to_fix"] == [{"exchange_ref": "C2", "counterparty": "Familiar B"}]
    assert debts["owed_to_me"][0]["other"] and {r["label"] for r in debts["i_owe"]} == {
        "Socio", "Familiar B"}
    assert [(p["label"], p["currency"], p["advanced"]) for p in page["pots"]] == [
        ("Fondo F", "USD", False), ("Pote P", "EUR", False), ("Pote P", "USD", True),
        ("Pote Q", "USD", False)]
    quotes = {r["market"] is None for r in page["rates"]["exchanges"]}
    assert quotes == {True, False}
    assert [m["month"] for m in page["spending"]] == list(MONTHS)
    assert all(m["help_eur_minor"] for m in page["spending"][:2])
    assert [p["label"] for p in page["help_year"]["people"]][-1] == "Otros"
    assert page["help_year"]["from"] == "2026-09-01"  # where the movements start
    assert [(t["name"], [g["word"] for g in t["groups"]], [m["reason"] for m in t["missing"]])
            for t in page["trips"]] == [
        ("Viaje A", ["Vuelos", "Comida", "Bolívares"], ["not_own"]), ("Viaje B", ["Hotel"], [])]
    assert [i["kind"] for i in page["open_items"]] == ["LINK_FUNDING", "CONNECTION"]
    assert page["last_sync_at"] == SYNCED.isoformat()


def test_the_total_is_the_chat_valuation(env):
    chat = env.finance.overview(DELEG, "EUR")["valuation"]["amount_minor"]
    assert _page(env)["have"]["in_accounts_eur_minor"] == chat


def _matches_the_chat(env, month):
    chat = env.chat.summary(DELEG, month["month"])
    assert month["incomplete_reasons"] == chat["incomplete_reasons"], month["month"]
    rows = {r["currency"]: r for r in month["by_currency"]}
    assert set(rows) <= {b["currency"] for b in chat["currencies"]}
    for block in chat["currencies"]:
        row = rows.get(block["currency"])
        got = (0, 0, 0) if row is None else (
            row["income"]["amount_minor"], row["help"]["amount_minor"],
            row["own"]["amount_minor"] + row["help"]["amount_minor"])
        assert got == (block["income"]["amount_minor"], block["family_help"]["amount_minor"],
                       block["spending"]["amount_minor"]), (month["month"], block["currency"])


def test_every_month_and_the_year_of_help_are_the_chat_figures(env):
    page = _page(env)
    for month in page["spending"]:
        _matches_the_chat(env, month)
    helped: dict[str, int] = {}
    for person in page["help_year"]["people"]:
        for row in person["by_currency"]:
            helped[row["currency"]] = helped.get(row["currency"], 0) + row["amount_minor"]
    chat = env.chat.summary(DELEG, "2026")["currencies"]
    assert helped == {b["currency"]: b["family_help"]["amount_minor"] for b in chat
                      if b["family_help"]["amount_minor"]}


def test_the_default_help_person_counts_as_in_the_chat(env):
    with env.repo.tx() as c:
        ex = env.change(c, [LineInput(OWNER, 1000)], _day(11, 2))
        paid = env.add(c, -900, _day(11, 2), name="Socio", text="transfer", iban=PARTNER_IBAN)
        create_funding(env.repo, c, WS, [paid], [ex.id], env.q, env.now)
    env.dash = DashboardService(env.base, env.authz, WS, default_help="Familiar A",
                                clock=lambda: NOW)
    env.chat = MovementsService(env.base, env.authz, WS, default_help="Familiar A",
                                clock=lambda: NOW)
    _matches_the_chat(env, _page(env)["spending"][0])


def test_the_trips_are_the_chat_figures(env):
    with env.repo.tx() as c:  # a line without a note: help, once there is a person for those
        ex = env.change(c, [LineInput(OWNER, 1000)], _day(11, 2))
        paid = env.add(c, -900, _day(11, 2), name="Socio", text="transfer", iban=PARTNER_IBAN)
        create_funding(env.repo, c, WS, [paid], [ex.id], env.q, env.now)
        env.trip(c, "Viaje C", exchanges=(ex,))
    totals = {}
    for person in (None, "Familiar A"):
        env.dash = DashboardService(env.base, env.authz, WS, default_help=person,
                                    clock=lambda: NOW)
        env.chat = MovementsService(env.base, env.authz, WS, default_help=person,
                                    clock=lambda: NOW)
        totals[person] = [(t["ref"], t["total_eur_minor"]) for t in _page(env)["trips"]]
        assert [(ref, format_minor(eur, "EUR")) for ref, eur in totals[person]] == [
            (t["ref"], t["total_eur"]) for t in env.chat.trips(DELEG)["trips"]]
    assert dict(totals[None])["T3"] == 900 and dict(totals["Familiar A"])["T3"] == 0


def test_a_month_of_a_trip_is_loaded_once(env, monkeypatch):
    with env.repo.tx() as c:  # two in a month that no other block reads
        old = [(env.add(c, -700, _day(6, on)), "Taxi") for on in (4, 5)]
        env.trip(c, "Viaje C", *old)
    loaded = []
    for module in (dashboard_service, trips_module):
        def spy(rx, conn, ws, visible, lo, hi, today, load=module.load_movements, **kw):
            loaded.append((lo, hi))
            return load(rx, conn, ws, visible, lo, hi, today, **kw)

        monkeypatch.setattr(module, "load_movements", spy)
    assert _page(env)["trips"][-1]["total_eur_minor"] == 1400
    assert loaded == [(_day(11, 1), _day(11, 30)), (_day(10, 1), _day(10, 31)),
                      (_day(9, 1), _day(9, 30)), (_day(1, 1), _day(12, 31)),
                      (_day(6, 1), _day(6, 30))]


def test_in_january_the_two_months_before_are_of_last_year(env):
    env.now = datetime(2027, 1, 1, 10, tzinfo=timezone.utc)
    with env.repo.tx() as c:
        env.add(c, -700, _day(12, 30))
        env.add(c, -300, _day(1, 1, 2027))
    page = _page(env)
    assert [m["month"] for m in page["spending"]] == ["2027-01", "2026-12", "2026-11"]
    assert [m["own_eur_minor"] for m in page["spending"][:2]] == [300, 700]
    for month in page["spending"]:
        _matches_the_chat(env, month)
    assert (page["help_year"]["year"], page["help_year"]["from"],
            page["help_year"]["people"]) == (2027, "2027-01-01", [])


def test_a_credit_used_up_today_is_still_off_the_earlier_days(env):
    before = {p["day"]: p["eur_minor"] for p in _page(env)["history"]}
    with env.repo.tx() as c:  # Familiar B's 50.00 USD paid ahead goes to today's exchange
        env.change(c, [LineInput("b", 5000, "USD")], _day(11, 20))
    page = _page(env)
    assert [h for h in page["have"]["held"] if h["kind"] == "PREPAYMENT"] == []
    history = {p["day"]: p["eur_minor"] for p in page["history"]}
    assert history["2026-11-19"] == before["2026-11-19"]  # still taken off then
    assert history["2026-11-20"] == page["have"]["total_eur_minor"]
    assert history["2026-11-20"] == before["2026-11-20"] + 4545  # 50.00 / 1.1000


def test_the_page_shows_one_state(env, monkeypatch):
    before = _page(env)
    held_rows = dashboard_service.held_rows

    def and_a_sync_writes(rx, conn, ws):
        with env.repo.tx() as c:
            env.add(c, -12345, _day(11, 5))
        return held_rows(rx, conn, ws)

    monkeypatch.setattr(dashboard_service, "held_rows", and_a_sync_writes)
    assert _page(env) == before


def test_an_empty_workspace_answers(tmp_path):
    base = make_repo(tmp_path)
    seed_workspace(base)
    ReceivablesRepository(base)
    page = DashboardService(base, FakeAuthorizer(), WS, clock=lambda: NOW).dashboard(DELEG)
    assert page["ok"] is True and page["last_sync_at"] is None
    assert (page["have"]["total_eur_minor"], page["have"]["in_accounts_eur_minor"]) == (
        None, None)
    for empty_list in (page["have"]["accounts"], page["have"]["held"], page["history"],
                       page["debts"]["owed_to_me"], page["debts"]["i_owe"], page["pots"],
                       page["rates"]["exchanges"], page["help_year"]["people"],
                       page["open_items"], page["trips"]):
        assert empty_list == []
    assert [m["total_eur_minor"] for m in page["spending"]] == [0, 0, 0]


def test_help_before_the_first_movement_is_in_the_years_total(empty):
    env = empty
    with env.repo.tx() as c:
        env.repo.insert_entry(c, LedgerEntry(
            "forgive-1", WS, 90, "b", "USD", -2000, EntryKind.FORGIVE, _day(3, 5), "C1"))
        env.add(c, -700, _day(11, 2))
    year = _page(env)["help_year"]
    chat = env.chat.summary(DELEG, "2026")["currencies"]
    assert {b["currency"]: b["family_help"]["amount_minor"] for b in chat
            if b["family_help"]["amount_minor"]} == {"USD": 2000}
    assert [(p["label"], p["by_currency"]) for p in year["people"]] == [
        ("Familiar B", [{"currency": "USD", "amount_minor": 2000, "amount": "20.00"}])]
    assert (year["from"], year["total_eur_minor"]) == ("2026-03-05", 1840)


# --- the route ------------------------------------------------------------------------------
def _client(env, service=None):
    return TestClient(create_app(env.finance, dashboard=service or env.dash))


def test_response_is_not_cached(env):
    answer = _client(env).get("/dashboard", headers={HEADER: DELEG})
    assert answer.status_code == 200 and answer.json() == _page(env)
    assert answer.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("authorizer,headers,status", [
    (None, {}, 401),
    (FakeAuthorizer(mode="session_invalid"), {HEADER: DELEG}, 401),
    (FakeAuthorizer(mode="unavailable"), {HEADER: DELEG}, 503)])
def test_a_refusal_is_typed_and_not_cached(tmp_path, authorizer, headers, status):
    env = Household(tmp_path, authorizer)
    answer = _client(env).get("/dashboard", headers=headers)
    assert answer.status_code == status and answer.headers["cache-control"] == "no-store"


def test_a_failure_is_500_without_detail(env, monkeypatch, caplog):
    def boom(delegation):
        raise RuntimeError("secret 12.34")

    monkeypatch.setattr(env.dash, "dashboard", boom)
    with caplog.at_level(logging.DEBUG):
        answer = _client(env).get("/dashboard", headers={HEADER: DELEG})
    assert answer.status_code == 500
    assert answer.json() == {"ok": False, "error": "internal_error"}
    assert answer.headers["cache-control"] == "no-store"
    assert "RuntimeError" in caplog.text
    assert "secret" not in caplog.text and "12.34" not in caplog.text


def test_a_result_that_cannot_be_sent_is_the_same_clean_500(env, monkeypatch):
    monkeypatch.setattr(env.dash, "dashboard", lambda delegation: {"ok": True, "x": float("nan")})
    answer = _client(env).get("/dashboard", headers={HEADER: DELEG})
    assert answer.status_code == 500
    assert answer.json() == {"ok": False, "error": "internal_error"}
    assert answer.headers["cache-control"] == "no-store"
