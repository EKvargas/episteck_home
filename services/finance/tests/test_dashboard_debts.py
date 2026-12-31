"""Debts per person, pots, the rate comparison and the open items (synthetic data only).

Rates: 1.0870 USD per EUR, so 620.00 USD = 570.38 EUR.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from app import domain
from app.dashboard.convert import RateBook
from app.dashboard import debts as debts_module
from app.dashboard.debts import (
    debts_block, open_items_block, partner_rows, pots_block,
)
from app.dashboard.have import account_names, have_block, held_rows
from app.dashboard.rates import rates_block
from app.overview import REAUTH_WARNING
from app.receivables.corrections import record_opening
from app.receivables.explain import ask_explain_incoming
from app.receivables.funding import ask_link_funding
from app.receivables.ledger import Evidence, LineInput, record_exchange
from app.receivables.matcher import ask_previous_unpaid
from app.receivables.model import (
    OWNER, Counterparty, CounterpartyKind, Opening, PendingKind, ReceiptKind, Verification,
)
from app.receivables.other_debts import other_debts_view
from app.receivables.pots import keep_exchange, pay_out
from app.receivables.receipts import record_receipt
from app.service import FinanceService
from app.store.household_repo import HouseholdRepository
from tests.support import make_account, make_balance, raw_execute
from tests.test_receivables_service import DELEG, ECB, NOW, WS, Env, no_ids

TODAY = date(2026, 11, 20)
D10, D11, D13, D14, D15, D18 = (date(2026, 11, d) for d in (10, 11, 13, 14, 15, 18))
BOOK = RateBook({"USD": [(D13, ECB)]})


@pytest.fixture
def env(tmp_path):
    env = Env(tmp_path)
    env.finance = FinanceService(env.base, env.authz, WS, clock=lambda: NOW)
    env.n = 0
    return env


def balance(env, aid, amount, day=TODAY, currency="EUR"):
    env.n += 1
    at = datetime(day.year, day.month, day.day, 8, tzinfo=timezone.utc)
    env.base.record_balance(make_balance(f"o{env.n}", aid=aid, amount=amount,
                                         currency=currency, as_of=at, observed_at=at))


def exchange(env, lines, day=D13, ves=None):
    with env.repo.tx() as c:
        return record_exchange(
            env.repo, c, WS, partner_id="p", total_usd_minor=sum(x.usd_minor for x in lines),
            lines=lines, evidence=Evidence(ves, None, day), now=env.now)


def opening(env, amount, cp="f", place=None, currency="USD"):
    with env.repo.tx() as c:
        record_opening(env.repo, c, WS, cp, currency, amount, Opening.CONFIRMED, "n", env.now)
        if place:
            env.repo.set_settles_to(c, WS, cp, place)


def keep(env, ex, day=D14, pot="f"):
    with env.repo.tx() as c:
        return keep_exchange(env.repo, c, WS, ex.id, pot, day, env.q, env.now)


def payout(env, usd, day=D15, what="Gasto P", cur="USD"):
    with env.repo.tx() as c:
        return pay_out(env.repo, c, WS, "f", cur, usd, day, what, None, env.q, env.now)


def lend(env, who, direction, amount, cur="USD", on="2026-11-01", **kw):
    env.yes(env.svc.propose_debt(DELEG, who, direction, amount, cur, on, **kw))


def debts(env, book=BOOK, today=TODAY):
    view = env.svc.receivables(DELEG)
    with env.repo.read() as c:
        partner = partner_rows(env.repo, c, WS, view)
        other = other_debts_view(env.repo, c, WS)
    return debts_block(view, other, partner, book, today)


def pots(env):
    overview = env.finance.overview(DELEG, "EUR")
    with env.repo.read() as c:
        return pots_block(env.repo, HouseholdRepository(env.repo), c, WS,
                          held_rows(env.repo, c, WS), account_names(overview))


def one_pot(env, currency="USD"):
    [row] = [p for p in pots(env) if (p["label"], p["currency"]) == ("Fondo F", currency)]
    return row


def by_label(rows, label):
    [row] = [r for r in rows if r["label"] == label]
    return row


def moves(env, currency="USD"):
    return [(m["kind"], m["amount"], m["ref"]) for m in one_pot(env, currency)["moves"]]


# --- debts --------------------------------------------------------------------------------
def test_one_row_per_person_adds_both_debts_and_keeps_the_split(env):
    exchange(env, [LineInput("a", 12000)])
    lend(env, "Familiar A", "owed_to_me", "500", monthly_amount="50",
         ends_on="2027-12-01", note="Cuota")
    out = debts(env)
    row = by_label(out["owed_to_me"], "Familiar A")
    assert row == {
        "label": "Familiar A", "currency": "USD", "total_minor": 62000, "total": "620.00",
        "eur_minor": 57038,  # 620 / 1.0870 = 570.377
        "exchanges": {"amount_minor": 12000, "amount": "120.00", "count": 1,
                      "oldest_on": "2026-11-13"},
        "other": [{"ref": "D1", "left_minor": 50000, "left": "500.00",
                   "started_on": "2026-11-01", "monthly": "50.00", "ends_on": "2027-12-01",
                   "note": "Cuota"}]}
    assert out["totals"] == {"owed_to_me": [{
        "currency": "USD", "total_minor": 62000, "total": "620.00", "exchanges_minor": 12000,
        "other_minor": 50000}], "i_owe": [{
        "currency": "USD", "total_minor": 12000, "total": "120.00", "exchanges_minor": 12000,
        "other_minor": 0}]}
    assert no_ids(out)


def test_both_directions_are_never_netted(env):
    exchange(env, [LineInput("a", 12000)])
    lend(env, "Familiar A", "i_owe", "50")
    lend(env, "Socio", "i_owe", "30")
    out = debts(env)
    assert [(r["label"], r["total"]) for r in out["owed_to_me"]] == [("Familiar A", "120.00")]
    socio = by_label(out["i_owe"], "Socio")
    assert (socio["total"], socio["exchanges"]["amount"], len(socio["other"])) == (
        "150.00", "120.00", 1)
    assert by_label(out["i_owe"], "Familiar A")["total"] == "50.00"


def test_rows_go_by_eur_value_and_those_without_one_last(env):
    lend(env, "Banco Uno", "i_owe", "10", "EUR")
    lend(env, "Familiar B", "i_owe", "900")
    lend(env, "Familiar A", "i_owe", "900")
    lend(env, "Banco Dos", "i_owe", "2000", "EUR")
    assert [r["label"] for r in debts(env)["i_owe"]] == [
        "Banco Dos", "Familiar A", "Familiar B", "Banco Uno"]  # 2000, 827.97 twice, 10
    out = debts(env, RateBook({}))["i_owe"]
    assert [(r["label"], r["eur_minor"]) for r in out] == [
        ("Banco Dos", 200000), ("Banco Uno", 1000),
        ("Familiar A", None), ("Familiar B", None)]


def test_an_opening_is_owed_but_is_not_an_exchange(env):
    opening(env, 7000, cp="a")
    row = by_label(debts(env)["owed_to_me"], "Familiar A")
    assert (row["total"], row["exchanges"]["count"], row["exchanges"]["oldest_on"]) == (
        "70.00", 0, "2026-11-20")


def test_a_eur_line_is_listed_to_fix_once(env):
    exchange(env, [LineInput("b", 5000, "EUR"), LineInput("b", 3000, "EUR")])
    out = debts(env)
    assert out["to_fix"] == [{"exchange_ref": "C1", "counterparty": "Familiar B"}]
    assert out["owed_to_me"] == []


def test_figures_equal_the_chat(env):
    exchange(env, [LineInput("a", 12000), LineInput("b", 8000, "USD"), LineInput("f", 6000)])
    exchange(env, [LineInput(OWNER, 4000)], D14)
    keep(env, exchange(env, [LineInput(OWNER, 7000)]))
    opening(env, -1500, cp="b", currency="EUR")  # a credit: held, not owed
    lend(env, "Familiar A", "owed_to_me", "500")
    lend(env, "Banco Uno", "i_owe", "2400", "EUR")
    chat = env.svc.receivables(DELEG)
    out, funds = debts(env), pots(env)

    assert {(r["label"], r["currency"], r["exchanges"]["amount"]) for r in out["owed_to_me"]
            if r["exchanges"]["amount_minor"]} == {
        (r["counterparty"], r["currency"], r["amount"]) for r in chat["owed_to_you"]}
    [socio] = [r for r in out["i_owe"] if r["exchanges"]["count"]]
    assert (socio["exchanges"]["amount"], socio["exchanges"]["count"]) == (
        chat["owed_to_partner"]["amount"], 2) == ("300.00", 2)
    assert sorted((o["ref"], o["left"]) for side in ("owed_to_me", "i_owe")
                  for r in out[side] for o in r["other"]) == sorted(
        (d["ref"], d["left"]) for d in chat["other_debts"])
    held = chat["held_for_others"]
    assert [(p["label"], p["currency"], p["balance"]) for p in funds] == [
        (r["counterparty"], r["currency"], r["amount"]) for r in held if r["kind"] == "FUND"]
    with env.repo.read() as c:
        have = have_block(env.finance.overview(DELEG, "EUR"), held_rows(env.repo, c, WS),
                          BOOK, TODAY)
    assert [(h["label"], h["amount"]) for h in have["held"] if h["kind"] == "PREPAYMENT"] == [
        (r["counterparty"], r["amount"]) for r in held if r["kind"] == "PREPAYMENT"
    ] == [("Familiar B", "15.00")]
    assert "Familiar B" not in [r["label"] for r in out["i_owe"]]
    assert "Familiar B" not in [p["label"] for p in funds]
    assert no_ids(out) and no_ids(funds)


def test_a_kept_exchange_is_in_the_pot_and_nowhere_else(env):
    keep(env, exchange(env, [LineInput(OWNER, 42000)]))
    out = debts(env)
    assert (out["i_owe"], out["owed_to_me"]) == ([], [])
    assert moves(env) == [("IN", "420.00", "W1")]
    assert "Fondo F" not in str(out)


# --- pots ---------------------------------------------------------------------------------
def test_pot_moves_newest_first_with_public_refs(env):
    keep(env, exchange(env, [LineInput(OWNER, 42000)]))
    payout(env, 10000)
    assert moves(env) == [("OUT", "100.00", "W2"), ("IN", "420.00", "W1")]
    assert one_pot(env)["moves"][0] == {
        "on": "2026-11-15", "kind": "OUT", "amount_minor": 10000, "amount": "100.00",
        "what": "Gasto P", "ref": "W2"}
    assert no_ids(pots(env))


def test_an_opening_a_line_and_a_deposit_are_moves_and_an_undone_one_is_not(env):
    opening(env, 50000)  # dated today
    exchange(env, [LineInput("f", 6000, beneficiary_note="Nota P")])
    with env.repo.tx() as c:
        record_receipt(env.repo, c, WS, kind=ReceiptKind.CASH, payer_id="f", currency="USD",
                       amount_minor=2000, received_on=D15,
                       verification=Verification.OWNER_CONFIRMED, queue=env.q, now=env.now)
    move = payout(env, 100, D18)
    env.yes(env.svc.propose_reverse(DELEG, f"W{move.number}", "x"))
    assert [(m["kind"], m["amount"], m["ref"], m["what"]) for m in one_pot(env)["moves"]] == [
        ("START", "500.00", "E1", None), ("IN", "20.00", "E3", None),
        ("OUT", "60.00", "C1", "Nota P")]


def test_a_pot_shows_its_last_ten_moves(env):
    opening(env, 100000)
    for day in range(1, 13):
        payout(env, day * 100, date(2026, 11, day))
    got = one_pot(env)["moves"]
    assert [m["on"] for m in got[:2]] == ["2026-11-20", "2026-11-12"]
    assert (len(got), got[-1]["on"]) == (10, "2026-11-04")


def test_an_advanced_pot_keeps_the_sign(env):
    opening(env, 0)
    payout(env, 1000)
    row = one_pot(env)
    assert (row["balance_minor"], row["balance"], row["advanced"]) == (-1000, "-10.00", True)
    assert ("OUT", "10.00", "W1") in moves(env)


def test_a_pot_opened_already_advanced_keeps_the_sign_of_its_start(env):
    opening(env, -1000)
    assert [(m["kind"], m["amount"], m["amount_minor"]) for m in one_pot(env)["moves"]] == [
        ("START", "-10.00", -1000)]
    assert one_pot(env)["advanced"] is True


def test_an_active_fund_shows_even_when_empty(env):
    assert one_pot(env) == {"label": "Fondo F", "currency": "USD", "balance_minor": None,
                            "balance": None, "place": None, "advanced": False, "moves": []}
    opening(env, 0)
    assert (one_pot(env)["balance"], one_pot(env)["balance_minor"]) == ("0.00", 0)
    with env.repo.tx() as c:  # as a new pot is made: known, no entry
        env.repo.insert_counterparty(c, Counterparty(
            "g", WS, CounterpartyKind.FUND, "Pote P", "ACTIVE", opening=Opening.CONFIRMED),
            ["Pote P"])
    new = by_label(pots(env), "Pote P")
    assert (new["balance"], new["balance_minor"], new["moves"]) == ("0.00", 0, [])


@pytest.mark.parametrize("place,shown", [
    ("acc-usd", "Bank Two"), ("CASH_ABROAD", "CASH_ABROAD"), ("acc-hid", None), (None, None)])
def test_the_place_is_named_as_on_the_page_and_a_hidden_one_is_not(env, place, shown):
    env.base.add_account(make_account(aid="acc-hid", currency="USD", institution="Bank Two",
                                      owner_person_ids=("PSN-2",)))
    balance(env, "acc-usd", 108700, currency="USD")
    opening(env, 1000, place=place)
    assert one_pot(env)["place"] == shown


# --- rates --------------------------------------------------------------------------------
def rates(env, market, today=TODAY):
    with env.repo.read() as c:
        return rates_block(env.repo, c, WS, market, today)


def at_rate(env, own, day=D14):
    """An exchange of 10.00 USD for ``own`` x 10.00 VES."""
    return exchange(env, [LineInput(OWNER, 1000)], day, ves=int(own * 1000))


@pytest.mark.parametrize("quoted,on", [(D14, "2026-11-14"), (D11, "2026-11-11"),
                                       (D10, None)])
def test_rate_uses_a_quote_up_to_three_days_before(env, quoted, on):
    at_rate(env, 98)
    market = [(quoted, Decimal("100")), (D15, Decimal("500"))]
    [row] = rates(env, market)["exchanges"]
    assert row == {"ref": "C1", "on": "2026-11-14", "own": "98.00",
                   "market": None if on is None else "100.00", "market_on": on,
                   "diff_pct": None if on is None else "-2.0"}


def test_difference_sign_and_month_average(env):
    at_rate(env, 98)
    at_rate(env, 103)
    at_rate(env, 150, date(2026, 10, 30))  # last month: listed, not averaged
    at_rate(env, 101, date(2026, 11, 3))  # four days after a quote: not averaged
    out = rates(env, [(date(2026, 10, 30), Decimal("100")), (D14, Decimal("100"))])
    assert [(r["ref"], r["diff_pct"]) for r in out["exchanges"]] == [
        ("C3", "50.0"), ("C4", None), ("C1", "-2.0"), ("C2", "3.0")]  # oldest first
    assert (out["source"], out["month"], out["average_diff_pct"]) == (
        "dolarapi:paralelo", "2026-11", "0.5")


def test_the_average_is_of_unrounded_differences_and_zero_has_no_sign(env):
    at_rate(env, Decimal("99.96"))
    out = rates(env, [(D14, Decimal("100"))])
    assert (out["exchanges"][0]["diff_pct"], out["average_diff_pct"]) == ("0.0", "0.0")
    # (-0.04 + 0.14 + 0.14 + 0.04 + 0.04) / 5 = 0.064 -> 0.1; rounded first, 0.2 / 5 -> 0.0
    for own in ("100.14", "100.14", "100.04", "100.04"):
        at_rate(env, Decimal(own))
    assert rates(env, [(D14, Decimal("100"))])["average_diff_pct"] == "0.1"


def test_rates_read_live_exchanges_with_ves_and_their_current_lines(env):
    exchange(env, [LineInput(OWNER, 1000)])  # C1: no VES amount
    exchange(env, [LineInput("a", 1000)], D14, ves=1200000)  # C2: corrected to 12.00 USD
    gone = exchange(env, [LineInput(OWNER, 1000)], D14, ves=1000000)
    with env.repo.tx() as c:
        env.repo.revoke(c, WS, "exchange", gone.id, "x", env.now)
    env.yes(env.svc.propose_correction(DELEG, "C2", [{"payer": "Familiar A", "usd": "12"}],
                                       "12", "x"))
    out = rates(env, [])
    assert [(r["ref"], r["own"]) for r in out["exchanges"]] == [("C2", "1000.00")]
    assert out["average_diff_pct"] is None


def test_rates_keeps_the_last_twelve(env):
    for day in range(1, 15):
        at_rate(env, 100, date(2026, 11, day))
    out = rates(env, [])["exchanges"]
    assert (len(out), out[0]["on"], out[-1]["on"]) == (12, "2026-11-03", "2026-11-14")


# --- open items ---------------------------------------------------------------------------
def connection(**kw):
    kw = {"status": domain.ConnectionStatus.OK, "cid": "conn-1", **kw}
    return domain.Connection(kw.pop("cid"), WS, domain.Provider.SIMPLEFIN, "PSN-1", **kw)


def open_items(env, *connections):
    overview = env.finance.overview(DELEG, "EUR")
    with env.repo.read() as c:
        return open_items_block(
            env.repo, c, WS, {x.id: x for x in connections}, env.base.list_accounts(WS), NOW,
            overview=overview)


def pending_rows(env):
    return raw_execute(env.base, "SELECT * FROM pending_item ORDER BY code")


def test_open_items_have_facts_but_no_options_or_ids(env):
    env.base.insert_movement(domain.Movement(
        "in-1", WS, "acc-usd", "tx-in", "fp-in", domain.MovementStatus.BOOKED, D14, D14,
        5000, "USD", "Familiar A", None, "transfer"))
    ex = exchange(env, [LineInput("a", 12000)])
    with env.repo.tx() as c:
        mv = env.repo.movement_current(c, WS, "in-1")
        ask_explain_incoming(env.repo, c, WS, mv, env.q)
        env.move(c, "out-1", -11000, D14)
        ask_link_funding(env.repo, c, WS, "out-1", env.q)
        ask_previous_unpaid(env.repo, c, WS, ex, "C2", env.q, env.now)
        env.q.add(c, WS, PendingKind.REVIEW_OPENING, ["CONFIRM", "LATER"],
                  {"counterparty": "Pote P", "kind": "FUND"}, "REVIEW_OPENING:x")
        env.q.notice(c, WS, "note:1", {})
    env.svc.propose_receipt(DELEG, "Familiar A", "50", "USD", "CASH")
    before = pending_rows(env)

    out = open_items(env, connection())

    assert out == [
        {"code": "P1", "kind": "EXPLAIN_INCOMING", "facts": {
            "on": "2026-11-14", "currency": "USD", "amount": "50.00", "sender": "FAMILIAR A"}},
        {"code": "P2", "kind": "LINK_FUNDING", "facts": {
            "on": "2026-11-14", "amount": "110.00"}},
        {"code": "P3", "kind": "PREVIOUS_UNPAID", "facts": {
            "exchange_ref": "C1", "on": "2026-11-13", "usd": "120.00"}},
        {"code": "P4", "kind": "REVIEW_OPENING", "facts": {
            "counterparty": "Pote P", "is_pot": True}},
        {"code": "P6", "kind": "CONFIRM", "facts": {"command": "receipt"}}]
    assert pending_rows(env) == before
    assert no_ids(out)


def test_a_missing_value_is_null_and_info_never_appears(env):
    with env.repo.tx() as c:
        env.q.add(c, WS, PendingKind.REVIEW_OPENING, [], {}, "k1")
        env.q.add(c, WS, PendingKind.INFO, [], {"movement_id": "m"}, "k2")
    assert [(i["kind"], i["facts"]) for i in open_items(env)] == [
        ("REVIEW_OPENING", {"counterparty": None, "is_pot": None})]


def test_an_unknown_kind_has_no_facts(env, monkeypatch):
    monkeypatch.delitem(debts_module._FACTS, PendingKind.REVIEW_OPENING)
    with env.repo.tx() as c:
        env.q.add(c, WS, PendingKind.REVIEW_OPENING, [], {"counterparty": "Pote P"}, "k1")
    assert [i["facts"] for i in open_items(env)] == [{}]


@pytest.mark.parametrize("kw,status", [
    ({"status": domain.ConnectionStatus.FAILING}, "FAILING"),
    ({"status": domain.ConnectionStatus.REAUTH_REQUIRED}, "REAUTH_REQUIRED"),
    ({"status": domain.ConnectionStatus.FAILING, "consent_expires_at": NOW},
     "REAUTH_REQUIRED"),
    ({"status": domain.ConnectionStatus.FAILING,
      "consent_expires_at": NOW + REAUTH_WARNING}, "FAILING"),
    ({"status": domain.ConnectionStatus.REAUTH_DUE}, "REAUTH_DUE"),
    ({"consent_expires_at": NOW + REAUTH_WARNING}, "REAUTH_DUE")])
def test_a_failing_connection_is_an_open_item(env, kw, status):
    balance(env, "acc-eur", 100)
    env.base.add_account(make_account(aid="acc-two", institution="Banco Uno"))
    seen = datetime(2026, 11, 18, 23, 30, tzinfo=timezone.utc)
    out = open_items(env, connection(last_success_at=seen, **kw))
    assert out == [{"code": None, "kind": "CONNECTION", "facts": {
        "name": "Banco Uno, Bank Two", "status": status, "last_success_on": "2026-11-18"}}]
    assert no_ids(out)


def test_a_stale_bank_behind_a_healthy_connection_is_an_open_item(env):
    env.base.add_account(make_account(aid="acc-two", institution="Banco Dos"))
    balance(env, "acc-eur", 100, D15)
    balance(env, "acc-two", 100, D10)
    balance(env, "acc-usd", 100, currency="USD")  # fresh: not named
    [item] = open_items(env, connection(last_success_at=NOW))
    assert item["facts"] == {"name": "Banco Uno, Banco Dos", "status": "STALE",
                             "last_success_on": "2026-11-10"}


def test_a_healthy_or_hidden_connection_is_not_an_item(env):
    balance(env, "acc-eur", 100)
    later = NOW + REAUTH_WARNING + timedelta(days=1)
    assert open_items(env, connection(consent_expires_at=later)) == []
    env.base.add_connection(connection(cid="conn-2"))
    env.base.add_account(make_account(aid="acc-hid", institution="Banco Dos",
                                      connection_id="conn-2", owner_person_ids=("PSN-2",)))
    failing = connection(cid="conn-2", status=domain.ConnectionStatus.FAILING)
    assert open_items(env, connection(), failing) == []
