"""What the owner has, without other people's money, and its trend (synthetic data only).

Accounts: 1000.00 EUR in "Banco Uno" and 1087.00 USD in "Bank Two" at 1.0870 = 2000.00 EUR.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pytest

from app.dashboard.convert import RateBook
from app.dashboard.have import have_block, held_flows, held_rows, history_block
from app.overview import observation_kind
from app.receivables.corrections import record_opening
from app.receivables.ledger import LineInput
from app.receivables.model import OWNER, Opening
from app.receivables.pots import keep_exchange, pay_out
from app.service import FinanceService
from tests.support import make_account, make_balance
from tests.test_receivables_matcher import D13, ECB
from tests.test_receivables_service import DELEG, NOW, WS, Env, no_ids

TODAY = date(2026, 11, 20)
D10, D14, D15, D18, D19 = (date(2026, 11, d) for d in (10, 14, 15, 18, 19))


@pytest.fixture
def env(tmp_path):
    env = Env(tmp_path)
    env.finance = FinanceService(env.base, env.authz, WS, clock=lambda: NOW)
    env.n = 0
    return env


def balance(env, aid, amount, day=TODAY, currency="EUR", hour=8):
    env.n += 1
    at = datetime(day.year, day.month, day.day, hour, tzinfo=timezone.utc)
    env.base.record_balance(make_balance(f"o{env.n}", aid=aid, amount=amount,
                                         currency=currency, as_of=at, observed_at=at))


def money(env, day=TODAY):
    """2000.00 EUR: 1000.00 EUR and 1087.00 USD."""
    balance(env, "acc-eur", 100000, day)
    balance(env, "acc-usd", 108700, day, "USD")


def opening(env, cp="f", amount=43480, place="acc-usd", currency="USD"):
    """A pot holds ``amount`` (for a person, a negative amount is a credit), stated today."""
    with env.repo.tx() as c:
        record_opening(env.repo, c, WS, cp, currency, amount, Opening.CONFIRMED, "n", env.now)
        if place:
            env.repo.set_settles_to(c, WS, cp, place)


def deposit(env, usd, day):
    with env.repo.tx() as c:
        ex = env.exchange(c, [LineInput(OWNER, usd)], day=D13)
        keep_exchange(env.repo, c, WS, ex.id, "f", day, env.q, env.now)


def payout(env, usd, day):
    with env.repo.tx() as c:
        pay_out(env.repo, c, WS, "f", "USD", usd, day, "cash", None, env.q, env.now)


def blocks(env, today=TODAY):
    """``have`` and ``history``, composed as the dashboard will compose them."""
    overview = env.finance.overview(DELEG, "EUR")
    shown = {row["id"] for row in overview["accounts"]}
    accounts = [a for a in env.base.list_accounts(WS) if a.id in shown]
    book = RateBook({"USD": env.base.fx_rates("USD")})
    balances = {a.id: env.base.balance_days(WS, a.id, observation_kind(a)) for a in accounts}
    with env.repo.read() as c:
        held = held_rows(env.repo, c, WS)
        have = have_block(overview, held, shown, book, today)
        history = history_block(accounts, balances, held, held_flows(env.repo, c, WS), book,
                                today)
    return have, history


def pot(have, label="Fondo F", currency="USD"):
    [row] = [r for r in have["held"] if (r["label"], r["currency"]) == (label, currency)]
    return row


def by_day(history):
    return {date.fromisoformat(p["day"]): p["eur_minor"] for p in history}


# --- reads --------------------------------------------------------------------------------
def test_balance_days_keeps_the_last_of_each_utc_day_oldest_first(env):
    balance(env, "acc-eur", 300, D15)
    balance(env, "acc-eur", 200, D14, hour=20)
    balance(env, "acc-eur", 100, D14, hour=7)
    env.base.record_balance(make_balance(
        "west", aid="acc-eur", amount=400,
        as_of=datetime(2026, 11, 15, 23, tzinfo=timezone(timedelta(hours=-5))),
        observed_at=NOW))  # the 16th in UTC
    days = env.base.balance_days(WS, "acc-eur", observation_kind(make_account()))
    assert [(d, amount) for d, amount, _ in days] == [
        (D14, 200), (D15, 300), (date(2026, 11, 16), 400)]
    assert days[0][2] == datetime(2026, 11, 14, 20, tzinfo=timezone.utc)
    assert env.base.balance_days("other", "acc-eur", observation_kind(make_account())) == []


def test_flows_are_positive_for_money_held(env):
    opening(env, amount=10000)
    deposit(env, 42000, D15)
    payout(env, 5000, D18)
    with env.repo.read() as c:
        [row] = held_rows(env.repo, c, WS)
        flows = held_flows(env.repo, c, WS)
        # the opening, stated today, is not a flow
        assert [flows(row, day) for day in (D14, D15, D18, TODAY)] == [37000, -5000, 0, 0]
        assert env.repo.flows_after(c, WS, "f", "USD", D14) == -37000  # the ledger's sign
    assert (row.cp_id, row.label, row.kind, row.currency, row.amount_minor, row.place,
            row.place_account_id, row.opening) == (
        "f", "Fondo F", "POT", "USD", 47000, "Bank Two", "acc-usd", "CONFIRMED")


def test_a_reversed_entry_is_not_a_flow(env):
    opening(env, amount=10000)
    payout(env, 5000, D18)
    env.yes(env.svc.propose_reverse(DELEG, "W1", "mistake"))
    with env.repo.read() as c:
        assert env.repo.flows_after(c, WS, "f", "USD", D14) == 0


# --- what you have ------------------------------------------------------------------------
def test_accounts_total_is_the_chat_valuation(env):
    env.base.add_account(make_account(aid="acc-two", currency="USD", institution="Banco Uno"))
    balance(env, "acc-usd", 104, currency="USD")
    balance(env, "acc-two", 104, currency="USD")
    have, _ = blocks(env)
    chat = env.finance.overview(DELEG, "EUR")["valuation"]
    # 208 / 1.0870 = 191.35, not twice the rounded 96
    assert have["in_accounts_eur_minor"] == chat["amount_minor"] == 191
    assert [r["eur_minor"] for r in have["accounts"]] == [None, 96, 96]
    assert (have["rate_date"], have["stale_rates"], have["unvalued"]) == (
        "2026-11-13", True, [])


def test_account_rows(env):
    money(env)
    have, _ = blocks(env)
    assert have["accounts"][0] == {
        "name": "Banco Uno", "currency": "EUR", "type": "CURRENT", "amount_minor": 100000,
        "amount": "1000.00", "eur_minor": 100000, "as_of": "2026-11-20T08:00:00+00:00",
        "status": "FRESH", "stale": False}
    assert [r["name"] for r in have["accounts"]] == ["Banco Uno", "Bank Two"]
    assert have["total_eur_minor"] == have["in_accounts_eur_minor"] == 200000
    assert no_ids(have)


def test_with_no_valued_account_there_is_no_total(env):
    env.base.add_account(make_account(aid="acc-ves", currency="VES", institution="Banco Uno"))
    balance(env, "acc-ves", 500000, currency="VES")
    opening(env)
    have, history = blocks(env)
    assert (have["total_eur_minor"], have["in_accounts_eur_minor"], have["unvalued"]) == (
        None, None, ["VES"])
    assert history == []


def test_a_known_pot_in_a_connected_account_is_subtracted(env):
    money(env)
    opening(env)  # 434.80 USD = 400.00
    have, _ = blocks(env)
    assert pot(have) == {
        "label": "Fondo F", "kind": "POT", "currency": "USD", "amount_minor": 43480,
        "amount": "434.80", "eur_minor": 40000, "place": "Bank Two", "subtracted": True,
        "reason": None}
    assert (have["total_eur_minor"], have["in_accounts_eur_minor"]) == (160000, 200000)
    assert no_ids(have)


@pytest.mark.parametrize("setup,reason,place,amount", [
    ("no_opening", "unknown_balance", "Bank Two", None),
    ("no_place", "unknown_place", None, 43480),
    ("cash_abroad", "cash_abroad", "CASH_ABROAD", 43480),
    ("negative", "advanced", "Bank Two", -1000),
    ("hidden_account", "unknown_place", None, 43480),
    ("no_rate", "no_rate", "Bank Two", 43480)])
def test_otherwise_it_stays_in_the_total_and_says_why(env, setup, reason, place, amount):
    money(env)
    env.base.add_account(make_account(aid="acc-hid", institution="Banco Dos",
                                      owner_person_ids=("PSN-2",)))
    balance(env, "acc-hid", 70000)
    if setup == "no_opening":
        with env.repo.tx() as c:
            env.repo.set_settles_to(c, WS, "f", "acc-usd")
        deposit(env, 42000, D15)
    elif setup == "no_place":
        opening(env, place=None)
    elif setup == "cash_abroad":
        opening(env, place="CASH_ABROAD")
    elif setup == "negative":
        opening(env, amount=0)
        payout(env, 1000, D15)
    elif setup == "hidden_account":
        opening(env, place="acc-hid")
    else:
        opening(env)
    overview = env.finance.overview(DELEG, "EUR")
    book = RateBook({} if setup == "no_rate" else {"USD": [(D13, ECB)]})
    with env.repo.read() as c:
        have = have_block(overview, held_rows(env.repo, c, WS),
                          {r["id"] for r in overview["accounts"]}, book, TODAY)
    row = pot(have)
    assert (row["subtracted"], row["reason"], row["place"], row["amount_minor"]) == (
        False, reason, place, amount)
    assert have["total_eur_minor"] == have["in_accounts_eur_minor"] == 200000


def test_a_credit_balance_of_a_person_is_held_money(env):
    money(env)
    opening(env, cp="a", amount=-10870, place="acc-eur")  # they paid 108.70 USD ahead
    have, history = blocks(env)
    assert pot(have, "Familiar A") == {
        "label": "Familiar A", "kind": "PREPAYMENT", "currency": "USD", "amount_minor": 10870,
        "amount": "108.70", "eur_minor": 10000, "place": "Banco Uno", "subtracted": True,
        "reason": None}
    assert have["total_eur_minor"] == 190000
    assert history[-1]["eur_minor"] == 190000


def test_debts_never_change_what_you_have(env):
    money(env, D14)
    money(env)
    opening(env)
    before = blocks(env)
    env.yes(env.svc.propose_debt(DELEG, "Familiar A", "owed_to_me", "500", "USD", "2026-11-15"))
    env.yes(env.svc.propose_debt(DELEG, "Banco Dos", "i_owe", "2400", "EUR", "2026-11-15"))
    assert len(env.svc.receivables(DELEG)["other_debts"]) == 2
    assert blocks(env) == before
    assert before[0]["total_eur_minor"] == 160000


# --- the trend ----------------------------------------------------------------------------
def test_last_history_point_equals_the_total(env):
    money(env, D14)
    balance(env, "acc-eur", 100000, TODAY + timedelta(days=1))  # past UTC midnight
    opening(env)
    payout(env, 10870, TODAY + timedelta(days=1))  # dated tomorrow: not taken off today
    have, history = blocks(env)
    assert have["total_eur_minor"] == 200000 - 30000
    assert history[-1]["eur_minor"] == have["total_eur_minor"]
    assert history[-1]["day"] == "2026-11-20"
    assert by_day(history)[D19] == 200000 - 40000  # before that payout


def test_history_starts_when_every_account_has_a_balance(env):
    balance(env, "acc-eur", 100000, D10)
    balance(env, "acc-usd", 108700, D18, "USD")
    balance(env, "acc-eur", 90000, D19)
    _, history = blocks(env)
    assert history == [
        {"day": "2026-11-18", "eur_minor": 200000, "complete": False},  # acc-eur is old
        {"day": "2026-11-19", "eur_minor": 190000, "complete": False},  # acc-usd is old
        {"day": "2026-11-20", "eur_minor": 190000, "complete": False}]


def test_history_is_at_most_400_days(env):
    money(env, date(2025, 1, 1))
    _, history = blocks(env)
    assert len(history) == 400
    assert history[0]["day"] == (TODAY - timedelta(days=399)).isoformat()
    assert history[-1]["day"] == TODAY.isoformat()


def test_an_account_without_any_balance_does_not_hide_the_trend(env):
    env.base.add_account(make_account(aid="acc-new", institution="Banco Dos"))
    money(env, D19)
    have, history = blocks(env)
    assert [p["day"] for p in history] == ["2026-11-19", "2026-11-20"]
    assert have["total_eur_minor"] == 200000
    assert have["accounts"][1]["amount_minor"] is None


def test_without_any_balance_there_is_no_trend(env):
    assert blocks(env)[1] == []


def test_stating_a_pot_balance_today_does_not_look_like_a_loss(env):
    money(env, D19)
    opening(env)  # entered today
    have, history = blocks(env)
    assert by_day(history) == {D19: 160000, TODAY: 160000}


def test_money_put_in_a_pot_yesterday_is_not_subtracted_the_day_before(env):
    money(env, D18)
    opening(env, amount=10870)
    deposit(env, 32610, D19)  # today 434.80 USD
    _, history = blocks(env)
    assert by_day(history) == {D18: 190000, D19: 160000, TODAY: 160000}


def test_money_taken_out_of_a_pot_yesterday_was_still_in_it_the_day_before(env):
    money(env, D18)
    opening(env)
    payout(env, 10870, D19)  # today 326.10 USD
    _, history = blocks(env)
    assert by_day(history) == {D18: 160000, D19: 170000, TODAY: 170000}


def test_a_past_day_never_subtracts_less_than_nothing(env):
    money(env, D18)
    opening(env, amount=0)
    payout(env, 10870, D14)
    deposit(env, 21740, D19)  # today 108.70 USD; on the 18th the pot was below zero
    _, history = blocks(env)
    assert by_day(history) == {D18: 200000, D19: 190000, TODAY: 190000}


def test_a_stale_account_marks_its_days_incomplete(env):
    money(env, D18)
    balance(env, "acc-eur", 100000)
    balance(env, "acc-usd", 108700, currency="USD")
    env.base.add_account(make_account(aid="acc-slow", institution="Banco Dos",
                                      freshness_sla_hours=200))
    balance(env, "acc-slow", 0, D18)
    _, history = blocks(env)
    # at the end of the 18th its balance is 16 h old, at the end of the 19th 40 h (SLA 36)
    assert [p["complete"] for p in history] == [True, False, True]
