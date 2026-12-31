"""Spending per month and family help per person, in approximate EUR (synthetic data only)."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from app import domain
from app.dashboard.convert import RateBook
from app.dashboard.spending import SpendItem, help_year_block, month_block, month_spans, spend_items
from app.movements.load import load_movements
from app.movements.model import HelpItem, Period
from app.movements.service import MovementsService
from app.receivables.funding import create_funding
from app.receivables.ledger import LineInput
from app.receivables.model import OWNER, CounterpartyKind, EntryKind, LedgerEntry
from tests.support import make_account
from tests.test_receivables_matcher import D13, D14, D15, D16, ECB, PARTNER_IBAN, WS
from tests.test_receivables_service import DELEG, NOW
from tests.test_receivables_service import Env as ServiceEnv

TODAY = date(2026, 11, 20)
ECB_16 = Decimal("1.1000")
FAMILY_IBAN = "XX00 SYNTHETIC PAYER 0005"
BOOK = RateBook({"USD": [(D13, ECB), (D16, ECB_16)]})
NOVEMBER = Period(date(2026, 11, 1), date(2026, 11, 30), "2026-11")
DECEMBER = Period(date(2026, 12, 1), date(2026, 12, 31), "2026-12")
JANUARY = Period(date(2027, 1, 1), date(2027, 1, 31), "2027-01")


class Env(ServiceEnv):
    """acc-eur and acc-usd of the receivables service, with a second ECB day."""

    def __init__(self, tmp_path):
        super().__init__(tmp_path)
        self.base.store_fx_rates(D16, {"USD": ECB_16})
        self.movements = MovementsService(self.base, self.authz, WS, clock=lambda: NOW)
        self.n = 0

    def add(self, c, amount, day, acc="acc-eur", name="Shop", text="card", iban=None,
            status=domain.MovementStatus.BOOKED):
        self.n += 1
        cur = {"acc-usd": "USD", "acc-ves": "VES"}.get(acc, "EUR")
        self.base.insert_movement_in_tx(c, domain.Movement(
            f"x{self.n}", WS, acc, f"tx-x{self.n}", f"fp-x{self.n}", status, day, day, amount,
            cur, name, self.repo.hash_key(iban) if iban else None, text, None))

    def forgive(self, c, eid, minor, day, cp="b"):
        self.repo.insert_entry(c, LedgerEntry(eid, WS, 90 + int(eid[1:]), cp, "EUR", -minor,
                                              EntryKind.FORGIVE, day, "C1"))

    def items(self, span=NOVEMBER, today=TODAY):
        """One span loaded as the chat loads it."""
        visible = self.base.list_accounts(WS)
        with self.repo.read() as c:
            interp, rows, helps, _history = load_movements(
                self.base, self.repo, c, WS, visible, span.start, span.end, today,
                description_rules=False, default_help=None)
            facts = self.repo.interpretation_facts(c, WS)
        labels = {cp.label for cp in facts.counterparties.values()}
        return spend_items(rows, interp, helps, labels)


@pytest.fixture
def env(tmp_path):
    return Env(tmp_path)


def _november(env):
    """Every kind of spending once, and things that are not spending."""
    with env.repo.tx() as c:
        env.add(c, 200000, D13, name="Empresa", text="salary")  # income
        env.add(c, -2000, D14)
        env.add(c, -3000, D16)
        env.add(c, -1087, D13, acc="acc-usd")
        env.add(c, -1087, D16, acc="acc-usd")
        env.add(c, -999, D16, status=domain.MovementStatus.PENDING)
        # family: money from Familiar A, then a Zelle to them (help)
        env.add(c, 5000, D15, acc="acc-usd", name="", text="ZELLE FROM FAMILIAR A",
                iban=FAMILY_IBAN)
        env.repo.insert_payer_rule(c, WS, env.repo.hash_key(FAMILY_IBAN), "a")
        env.add(c, -2200, D16, acc="acc-usd", name="",
                text="ZELLE PAYMENT TO FAMILIAR A CONF# AB1")
        # an exchange paid in EUR: of the owner's 20.00 USD, half for Familiar B, half own
        ex = env.exchange(c, lines=[LineInput(OWNER, 1000, beneficiary_note="Familiar B"),
                                    LineInput(OWNER, 1000), LineInput("a", 1000)])
        env.add(c, -2700, D14, iban=PARTNER_IBAN, name="Socio", text="transfer")
        create_funding(env.repo, c, WS, ["x9"], [ex.id], env.q, env.now)
        env.forgive(c, "e1", 500, D15)


def _month(env, span=NOVEMBER, today=TODAY, reasons=()):
    return month_block(env.items(span, today), span, today, BOOK, list(reasons))


def test_month_figures_equal_the_chat_summary_per_currency(env):
    _november(env)
    month = _month(env, reasons=["in_progress"])
    chat = {c["currency"]: c for c in env.movements.summary(DELEG, "2026-11")["currencies"]}
    assert [r["currency"] for r in month["by_currency"]] == ["EUR", "USD"]
    for row in month["by_currency"]:
        block = chat[row["currency"]]
        assert row["income"]["amount_minor"] == block["income"]["amount_minor"]
        assert row["help"]["amount_minor"] == block["family_help"]["amount_minor"]
        assert row["own"]["amount_minor"] + row["help"]["amount_minor"] \
            == block["spending"]["amount_minor"]
    eur, usd = month["by_currency"]
    assert eur["own"] == {"amount_minor": 5900, "amount": "59.00"}
    assert eur["help"] == {"amount_minor": 1400, "amount": "14.00"}
    assert eur["income"] == {"amount_minor": 200000, "amount": "2000.00"}
    assert (usd["own"]["amount_minor"], usd["help"]["amount_minor"],
            usd["income"]["amount_minor"]) == (2174, 2200, 0)
    # EUR: 50.00 bank + 9.00 own exchange part + USD 10.00 + 9.88
    assert month["own_eur_minor"] == 5000 + 900 + 1000 + 988
    # Zelle USD 22.00 at 1.1000 + exchange help + forgiven
    assert month["help_eur_minor"] == 2000 + 900 + 500
    assert month["total_eur_minor"] == 11288
    assert month["income_eur_minor"] == 200000
    assert month["net_eur_minor"] == 200000 - 11288
    assert (month["month"], month["from"], month["to"]) == ("2026-11", "2026-11-01",
                                                           "2026-11-30")
    assert month["unvalued"] == [] and month["incomplete_reasons"] == ["in_progress"]


def test_daily_is_cumulative_and_ends_at_the_total(env):
    _november(env)
    month = _month(env)
    days = month["daily"]
    assert [p["day"] for p in days] == [f"2026-11-{d:02d}" for d in range(1, 21)]
    assert [p["total_eur_minor"] for p in days] \
        == [0] * 12 + [1000, 4800, 5300] + [11288] * 5
    assert days[-1]["total_eur_minor"] == month["total_eur_minor"]


def test_a_past_month_runs_to_its_last_day():
    month = month_block([SpendItem(date(2026, 11, 30), "EUR", 100, "own", None, False)],
                        NOVEMBER, date(2026, 12, 5), BOOK, [])
    assert len(month["daily"]) == 30
    assert month["daily"][-1] == {"day": "2026-11-30", "total_eur_minor": 100}


def test_an_item_dated_tomorrow_is_in_the_last_point():
    month = month_block([SpendItem(TODAY + timedelta(days=1), "EUR", 100, "own", None, False)],
                        NOVEMBER, TODAY, BOOK, [])
    assert month["total_eur_minor"] == 100
    assert month["daily"][-1] == {"day": "2026-11-20", "total_eur_minor": 100}


def test_each_movement_uses_the_rate_of_its_day(env):
    with env.repo.tx() as c:
        env.add(c, -1087, D13, acc="acc-usd")  # 10.00 EUR at 1.0870
        env.add(c, -1087, D16, acc="acc-usd")  # 9.88 EUR at 1.1000
    daily = {p["day"]: p["total_eur_minor"] for p in _month(env)["daily"]}
    assert (daily["2026-11-13"], daily["2026-11-15"], daily["2026-11-16"]) == (1000, 1000, 1988)


def test_days_before_the_first_rate_use_the_earliest_one():
    assert BOOK.per_eur("USD", date(2026, 1, 5)) == ECB
    assert BOOK.per_eur("USD", D15) == ECB  # no rate that day: the last one before it
    assert BOOK.per_eur("USD", date(2027, 1, 1)) == ECB_16
    assert BOOK.to_eur(1087, "USD", date(2026, 1, 5)) == 1000


def test_rate_book_values_only_what_it_can():
    book = RateBook({"USD": [(D13, Decimal(2))], "JPY": [(D13, Decimal(163))],
                     "VES": [(D13, Decimal(40))], "IDR": [(D13, Decimal(17000))], "GBP": []})
    assert book.per_eur("EUR", D13) == 1 and book.to_eur(-123, "EUR", D13) == -123
    assert (book.to_eur(5, "USD", D13), book.to_eur(15, "USD", D13)) == (2, 8)  # half even
    assert book.to_eur(163, "JPY", D13) == 100  # yen has no cents
    for currency in ("VES", "GBP", "CHF", "IDR"):  # IDR: a rate but unknown minor units
        assert book.to_eur(100, currency, D13) is None
    assert book.per_eur("VES", D13) is None


def test_ves_is_listed_as_unvalued_and_never_converted(env):
    env.base.add_account(make_account(aid="acc-ves", currency="VES", institution="Banco Uno"))
    with env.repo.tx() as c:
        env.add(c, -500000, D14, acc="acc-ves")
        env.add(c, -2000, D14)
    month = _month(env)
    assert month["unvalued"] == ["VES"]
    assert month["total_eur_minor"] == month["own_eur_minor"] == 2000
    assert month["daily"][-1]["total_eur_minor"] == 2000
    ves = month["by_currency"][1]
    assert (ves["currency"], ves["own"]["amount_minor"]) == ("VES", 500000)


def test_first_of_january(env):
    today = date(2027, 1, 1)
    with env.repo.tx() as c:
        env.add(c, -100, date(2026, 11, 30))
        env.add(c, -200, date(2026, 12, 31))
        env.add(c, -300, today)
        env.forgive(c, "e1", 400, date(2026, 12, 15))
        env.forgive(c, "e2", 70, today)
    spans = month_spans(today)
    assert spans == [JANUARY, DECEMBER, NOVEMBER]
    months = [_month(env, span, today) for span in spans]
    assert [(m["month"], m["total_eur_minor"], len(m["daily"])) for m in months] == [
        ("2027-01", 370, 1), ("2026-12", 600, 31), ("2026-11", 100, 30)]
    whole_year = Period(date(2027, 1, 1), date(2027, 12, 31), "2027")
    year = help_year_block(env.items(whole_year, today), today.year, today, BOOK)
    assert (year["year"], year["from"], year["total_eur_minor"]) == (2027, "2027-01-01", 70)
    assert [(p["label"], p["eur_minor"]) for p in year["people"]] == [("Familiar B", 70)]


def test_month_spans_from_the_last_day_of_a_long_month():
    assert month_spans(date(2026, 12, 31)) == [
        DECEMBER, NOVEMBER, Period(date(2026, 10, 1), date(2026, 10, 31), "2026-10")]
    assert month_spans(date(2026, 12, 31), 1) == [DECEMBER]


def test_a_forgiven_debt_of_a_fund_or_the_partner_keeps_its_name(env):
    with env.repo.tx() as c:
        env.forgive(c, "e1", 300, D14, cp="f")
        env.forgive(c, "e2", 200, D14, cp="p")
    year = help_year_block(env.items(), 2026, date(2026, 1, 1), BOOK)
    assert [(p["label"], p["eur_minor"]) for p in year["people"]] == [
        ("Fondo F", 300), ("Socio", 200)]


def _help(amount, about, day=D14, source="exchange_help", currency="EUR"):
    return HelpItem(source, currency, amount, day, about, None)


def test_unknown_notes_are_grouped_under_otros():
    helps = [_help(100, "Familiar A"), _help(1087, "Familiar A", currency="USD"),
             _help(900, "Familiar B", source="forgiven"),
             _help(5000, "Regalo de prueba"), _help(4000, "Otra nota"),
             _help(50, "Otros"),  # a real person with that label stays apart
             _help(300, "Fondo F", source="forgiven"),
             _help(-300, "Fondo F", source="forgiven"),
             _help(700, None, source="exchange_own")]
    items = spend_items([], {}, helps, {"Familiar A", "Familiar B", "Otros"})
    year = help_year_block(items, 2026, date(2026, 1, 1), BOOK)
    assert [(p["label"], p["eur_minor"]) for p in year["people"]] == [
        ("Familiar A", 1100), ("Familiar B", 900), ("Otros", 50), ("Otros", 9000)]
    assert year["people"][0]["by_currency"] == [
        {"currency": "EUR", "amount_minor": 100, "amount": "1.00"},
        {"currency": "USD", "amount_minor": 1087, "amount": "10.87"}]
    assert year["total_eur_minor"] == 11050


def test_help_that_nets_to_zero_is_dropped_and_unvalued_help_is_kept():
    helps = [_help(2500, "Familiar A", source="forgiven"),
             _help(-2500, "Familiar A", source="forgiven"),
             _help(900, "Familiar B", currency="VES")]
    year = help_year_block(spend_items([], {}, helps, {"Familiar A", "Familiar B"}), 2026,
                           date(2026, 1, 1), BOOK)
    assert year["total_eur_minor"] == 0
    assert year["people"] == [{"label": "Familiar B", "eur_minor": 0, "by_currency": [
        {"currency": "VES", "amount_minor": 900, "amount": "9.00"}]}]


def test_help_year_starts_at_from_and_stays_in_its_year():
    helps = [_help(1, "Familiar A", day=date(2025, 12, 31)),
             _help(2, "Familiar A", day=date(2026, 7, 31)),
             _help(4, "Familiar A", day=date(2026, 8, 1)),
             _help(8, "Familiar A", day=date(2027, 1, 1))]
    year = help_year_block(spend_items([], {}, helps, {"Familiar A"}), 2026,
                           date(2026, 8, 1), BOOK)
    assert (year["from"], year["total_eur_minor"]) == ("2026-08-01", 4)


def test_a_month_pairs_transfers_as_the_chat_does(env):
    """A movement outside the chat's window must not take an edge movement's partner."""
    today = date(2026, 12, 31)
    env.base.add_account(make_account(aid="acc-two", institution="Banco Uno"))
    with env.repo.tx() as c:
        env.add(c, -300, date(2026, 11, 10))
        env.add(c, -100, date(2026, 11, 30))                 # A
        env.add(c, 100, date(2026, 12, 5), acc="acc-two")    # B, 5 days after A
        env.add(c, -100, date(2026, 12, 6))                  # C, past November's window
        env.add(c, -700, date(2026, 12, 10))
    chat = MovementsService(env.base, env.authz, WS,
                            clock=lambda: datetime(2026, 12, 31, 10, tzinfo=timezone.utc))
    # November: A pairs with B. December: B pairs with C.
    for span, spent in ((NOVEMBER, 300), (DECEMBER, 700)):
        month = _month(env, span, today)
        block = chat.summary(DELEG, span.label)["currencies"][0]
        assert block["spending"]["amount_minor"] == spent
        assert month["by_currency"][0]["own"]["amount_minor"] == spent
        assert month["total_eur_minor"] == spent
        assert month["income_eur_minor"] == block["income"]["amount_minor"] == 0
