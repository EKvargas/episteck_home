"""Bank payments tied to pots and debts: one movement, one use (synthetic data only)."""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from app import domain
from app.movements.interpret import interpret
from app.movements.model import Interpretation, Kind
from app.movements.service import MovementsService
from app.receivables.commands import Ctx
from app.receivables.explain import ask_explain_incoming
from app.receivables.funding import AlreadyLinked, ask_link_funding, create_funding, try_link
from app.receivables.household_model import (
    DebtDirection, DebtEntryKind, OtherDebt, OtherDebtEntry,
)
from app.receivables.ledger import LineInput, ValidationError
from app.receivables.links import find_payment, link, unlink_ref
from app.receivables.matcher import close_settled_questions, resolve_explain_incoming
from app.receivables.model import (
    EntryKind, MovementRoleKind, PendingKind, ReceiptKind, Verification,
)
from app.receivables.pots import pay_out
from app.receivables.receipts import record_receipt
from app.store.household_repo import HouseholdRepository
from tests.support import count_rows, make_account, raw_execute
from tests.test_movements_store import _Spy
from tests.test_pots import balance, matcher_env, refused, service, written
from tests.test_receivables_matcher import (
    EMPLOYER_IBAN, OWN_IBAN, PAYER_IBAN, ZELLE_1, counts,
)
from tests.test_receivables_matcher import Env as Matched
from tests.test_receivables_service import DELEG, NOW, PARTNER_IBAN, WS, Env, no_ids

D13, D14, D15, D16, D17 = (date(2026, 11, d) for d in (13, 14, 15, 16, 17))
PAID = {"date": "2026-11-15", "amount": "100"}
PENDING = domain.MovementStatus.PENDING


@pytest.fixture
def env(tmp_path):
    """Pote P holds 420.00 USD (W1); m1 is -100.00 USD on the owner's USD account."""
    env = Env(tmp_path)
    with env.repo.tx() as c:
        env.exchange(c, [LineInput("a", 42000)])  # C1
        usd(env, c, "m1", name="Tienda")
    env.yes(env.svc.propose_keep_in_pot(DELEG, "C1", "Pote P", new_pot=True))
    return env


def usd(env, c, mid, amount=-10000, day=D14, acc="acc-usd", name="X"):
    return env.move(c, mid, amount, day, "USD", acc, iban=None, name=name)


def row(mid, amount=-10000, day=D14, acc="acc-usd", cur="USD", text="transfer", name="X", tx=None,
        status=domain.MovementStatus.BOOKED):
    return domain.Movement(mid, WS, acc, tx or f"tx-{mid}", f"fp-{mid}", status, day, day, amount,
                           cur, name, None, text, None)


def pay(env, amount="100", what="Regalo", payment=PAID, cur="USD", **kw):
    return env.svc.propose_pay_from_pot(DELEG, "Pote P", amount, cur, what, payment=payment, **kw)


def interpretation(env, mid) -> Interpretation:
    with env.repo.read() as c:
        facts = env.repo.interpretation_facts(c, WS)
        mv = env.repo.movement_current(c, WS, mid)
    accounts = {a.id: a for a in env.repo.base.list_accounts(WS)}
    return interpret([(1, mv)], accounts, facts, lambda m: None, {}, NOW.date())[mv.id]


def tie(env, mid, ref="W1"):
    with env.repo.tx() as c:
        link(env.repo, c, WS, mid, ref, env.q)


def picked(env, out):
    """The root movement the proposal would tie: twins read the same in the echo."""
    return env.item(out["code"]).payload["payload"]["movement_id"]


def linked(env, mid):
    with env.repo.read() as c:
        return env.repo.movement_link(c, mid)


# --- a payout and its bank payment ----------------------------------------------------------
def test_payout_lowers_the_pot_and_is_not_the_owners_spending(env):
    assert interpretation(env, "m1").kind is Kind.OWN
    out = env.yes(pay(env))
    assert out == {"ok": True, "ref": "W2", "pot": "Pote P", "amount": "100.00",
                   "currency": "USD", "paid_on": "2026-11-14", "pot_balance": "320.00"}
    assert interpretation(env, "m1") == Interpretation(Kind.FUND, about="Pote P", ref="W2")
    summary = MovementsService(env.base, env.authz, WS, clock=lambda: NOW).summary(
        DELEG, "2026-11")
    [block] = [b for b in summary["currencies"] if b["currency"] == "USD"]
    assert block["spending"]["amount"] == "0.00"
    assert block["excluded"]["fund"]["out"]["amount"] == "100.00"


def test_the_echo_shows_the_real_payment_and_writes_nothing(env):
    env.base.insert_movement(row("m2", -25000, name="Tienda Uno",
                                 text="COMPRA XX00 1111 2222 REF# ZZTOP9 regalo"))
    before = written(env)
    out = pay(env, "250", payment={"date": "2026-11-16", "amount": "250.00",
                                   "account": "bank two", "text": "REGALO compra"})
    assert out["status"] == "confirmation_required" and out["high_value"] is False
    assert out["echo"] == {
        "type": "pay_from_pot", "pot": "Pote P", "amount": "250.00", "currency": "USD",
        "description": "Regalo", "paid_on": "2026-11-14", "pot_balance_after": "170.00",
        "advanced": None, "other_balances": [],
        "payment": {"date": "2026-11-14", "account": "Bank Two USD", "amount": "250.00",
                    "currency": "USD", "who": "TIENDA UNO", "text": "COMPRA regalo"}}
    assert no_ids(out) and written(env) == before and linked(env, "m2") is None


def test_the_payment_may_be_in_another_currency_and_the_stated_day_wins(env):
    env.base.insert_movement(row("e1", -9200, acc="acc-eur", cur="EUR"))
    out = pay(env, payment={"date": "2026-11-14", "amount": "92", "account": "Banco Uno"},
              paid_on="2026-11-13")
    assert (out["echo"]["amount"], out["echo"]["currency"]) == ("100.00", "USD")
    assert (out["echo"]["payment"]["amount"], out["echo"]["payment"]["currency"]) == (
        "92.00", "EUR")
    done = env.yes(out)
    assert (done["paid_on"], done["pot_balance"]) == ("2026-11-13", "320.00")
    assert interpretation(env, "e1").ref == "W2" and linked(env, "m1") is None


def test_a_payment_larger_than_the_payout_is_refused(env):
    before = written(env)
    out = pay(env, "99.99")  # tying 100.00 would hide 0.01 of the owner's own spending
    assert refused(out) == ("payment", {"reason": "larger", "max": "99.99"})
    assert written(env) == before and count_rows(env.base, "pending_item") == 1  # the keep only


@pytest.mark.parametrize("amount,cur,payment,shown", [
    ("150", "USD", PAID, ("100.00", "USD")),
    ("100", "USD", {"date": "2026-11-14", "amount": "120"}, ("120.00", "EUR")),
    ("100", "EUR", {"date": "2026-11-14", "amount": "100.01"}, ("100.01", "USD"))])
def test_a_smaller_payment_or_one_in_another_currency_is_shown_and_tied(
        env, amount, cur, payment, shown):
    env.base.insert_movement(row("e1", -12000, acc="acc-eur", cur="EUR"))
    env.base.insert_movement(row("m2", -10001))
    out = pay(env, amount, payment=payment, cur=cur)
    assert (out["echo"]["amount"], out["echo"]["currency"]) == (f"{amount}.00", cur)
    assert (out["echo"]["payment"]["amount"], out["echo"]["payment"]["currency"]) == shown
    mid = picked(env, out)
    assert env.yes(out)["ref"] == "W2" and linked(env, mid) == "W2"


# --- which movement -----------------------------------------------------------------------
def test_two_equal_payments_ask_which(env):
    env.base.add_account(make_account(aid="acc-sav", currency="USD", institution="Bank Two",
                                      type=domain.AccountType.SAVINGS))
    env.base.insert_movement(row("m2", day=D16, acc="acc-sav", name="Mercado"))
    out = pay(env)
    assert out == {"ok": False, "error": "clarification_needed", "field": "payment",
                   "candidates": ["2026-11-14 · Bank Two USD CURRENT · 100.00",
                                  "2026-11-16 · Bank Two USD SAVINGS · 100.00"]}
    assert no_ids(out) and count_rows(env.base, "movement_link") == 0
    assert pay(env, payment={**PAID, "account": "Bank Two"})["candidates"] == out["candidates"]
    for more, day in (({"account": "Bank Two USD SAVINGS"}, "2026-11-16"),
                      ({"account": "bank two current"}, "2026-11-14"),
                      ({"text": "mercado"}, "2026-11-16"), ({"text": "tienda"}, "2026-11-14")):
        assert pay(env, payment={**PAID, **more})["echo"]["payment"]["date"] == day


def test_the_exact_day_decides_and_answers_the_question(env):
    env.base.insert_movement(row("m2", day=D16))
    asked = pay(env)  # the 15th is the day of neither
    assert [line[:10] for line in asked["candidates"]] == ["2026-11-14", "2026-11-16"]
    for line, mid in zip(asked["candidates"], ("m1", "m2")):
        out = pay(env, payment={**PAID, "date": line[:10]})
        assert (picked(env, out), out["echo"]["payment"]["date"]) == (mid, line[:10])


def test_the_exact_day_goes_before_a_free_payment_of_another_day(env):
    env.base.insert_movement(row("m2", day=D16))
    tie(env, "m1")
    out = pay(env, payment={**PAID, "date": "2026-11-14"})
    assert refused(out) == ("payment", {"reason": "already_used", "ref": "W1"})


@pytest.mark.parametrize("day,stated", [(D16, "2026-11-15"), (D14, "2026-11-14")])
def test_a_free_payment_goes_before_a_used_one(env, day, stated):
    env.base.insert_movement(row("m2", day=day, name="Mercado"))
    tie(env, "m1")
    assert picked(env, pay(env, payment={**PAID, "date": stated})) == "m2"


def test_when_every_match_is_used_the_answer_names_its_ref(env):
    env.base.insert_movement(row("m2", day=D16))
    tie(env, "m1"), tie(env, "m2", "D1")
    assert [line[:10] for line in pay(env)["candidates"]] == ["2026-11-14", "2026-11-16"]
    out = pay(env, payment={**PAID, "date": "2026-11-16"})
    assert refused(out) == ("payment", {"reason": "already_used", "ref": "D1"})


def test_payments_that_read_the_same_are_interchangeable(env):
    env.base.insert_movement(row("m2", name="TIENDA", text="Transfer 4411 REF# ZZTOP9"))
    for what, mid, ref, answer in (("Regalo", "m1", "W2", "yes"), ("Otro", "m2", "W3", "other")):
        out = pay(env, what=what)
        assert picked(env, out) == mid
        assert env.yes(out, answer)["ref"] == linked(env, mid) == ref
    assert refused(pay(env, what="Tres")) == (
        "payment", {"reason": "already_used", "ref": "W2"})


def test_the_interchangeable_payment_taken_stays_the_same_when_it_posts(env):
    pending = domain.MovementStatus.PENDING
    env.base.insert_movement(row("p1", -8000, tx="tx-p", status=pending))
    env.base.insert_movement(row("p2", -8000, tx="tx-q", status=pending))
    payment = {"date": "2026-11-14", "amount": "80"}
    first = pay(env, "80", payment=payment)
    env.base.ingest_movements(WS, "acc-usd", [row("b1", -8000, tx="tx-p")])
    again = pay(env, "80", payment=payment)
    assert picked(env, first) == picked(env, again) == "p1" and again["code"] == first["code"]


def test_lines_that_read_the_same_show_payee_and_text_and_each_can_be_answered(env):
    for mid, day, name, text in (
            ("m0", D13, "Tienda", "transfer"), ("m2", D14, "Tienda", "transfer alquiler"),
            ("m3", D14, "Tienda", ""), ("m4", D14, "Mercado Uno", "transfer"),
            ("m5", D14, "Mercado Uno", "transfer XX00 1111 2222"), ("m6", D14, "", "")):
        env.base.insert_movement(row(mid, day=day, name=name, text=text))
    out, line = pay(env), "2026-11-14 · Bank Two USD · 100.00 · "
    assert out["candidates"] == [
        "2026-11-13 · Bank Two USD · 100.00", line + "TIENDA · transfer",
        line + "TIENDA · transfer alquiler", line + "TIENDA", line + "MERCADO UNO · transfer",
        line + "-"]
    assert out["field"] == "payment" and no_ids(out)
    for shown, mid in zip(out["candidates"], ("m0", "m1", "m2", "m3", "m4", "m6")):
        day, _, _, *more = shown.split(" · ", 3)
        for words in {" · ".join(more), " ".join(more).replace(" · ", " ")}:
            assert picked(env, pay(env, payment={"date": day, "amount": "100",
                                                 "text": words})) == mid
    assert picked(env, pay(env, payment={**PAID, "text": "alquiler"})) == "m2"


def test_the_text_does_not_beat_the_stated_day(env):
    env.base.insert_movement(row("m2", day=D16, name="Tienda", text=""))  # shows only "TIENDA"
    said = {"amount": "100", "text": "Tienda"}
    assert picked(env, pay(env, payment={"date": "2026-11-14", **said})) == "m1"
    assert picked(env, pay(env, payment={"date": "2026-11-16", **said})) == "m2"
    assert pay(env, payment={"date": "2026-11-15", **said})["candidates"] == [
        "2026-11-14 · Bank Two USD · 100.00", "2026-11-16 · Bank Two USD · 100.00"]


def test_the_text_does_not_beat_a_free_payment(env):
    env.base.insert_movement(row("m2", name="Tienda", text=""))
    payment = {"date": "2026-11-14", "amount": "100", "text": "Tienda"}
    assert picked(env, pay(env, payment=payment)) == "m2"  # both free: the whole line decides
    tie(env, "m2")
    assert picked(env, pay(env, payment=payment)) == "m1"


@pytest.mark.parametrize("field", ["name", "text"])
def test_a_long_payee_or_text_is_shown_far_enough_to_tell_the_lines_apart(env, field):
    long = "Comercializadora Internacional De Alimentos " * 2
    for mid, end in (("m2", "Norte"), ("m3", "Sur")):
        env.base.insert_movement(row(mid, -5000, **{"text": "", field: long + end}))
    payment = {"date": "2026-11-14", "amount": "50"}
    out = pay(env, "50", payment=payment)
    assert [line.rsplit(" ", 1)[1].upper() for line in out["candidates"]] == ["NORTE", "SUR"]
    assert picked(env, pay(env, "50", payment={**payment, "text": "sur"})) == "m3"


def test_equal_payments_of_two_accounts_are_never_interchangeable(env):
    env.base.add_account(make_account(aid="acc-3", currency="USD", institution="Bank Three"))
    env.base.insert_movement(row("m2", acc="acc-3", name="Tienda"))
    payment = {**PAID, "date": "2026-11-14"}
    assert pay(env, payment=payment)["candidates"] == [
        "2026-11-14 · Bank Two USD · 100.00", "2026-11-14 · Bank Three USD · 100.00"]
    assert picked(env, pay(env, payment={**payment, "account": "Bank Three USD"})) == "m2"


def test_an_account_whose_currency_cannot_hold_the_amount_is_skipped(env):
    for cur, bank in (("JPY", "Bank Four"), ("ZZZ", "Bank Five")):  # no decimals; not known
        env.base.add_account(make_account(aid=f"acc-{cur}", currency=cur, institution=bank))
    env.base.insert_movement(row("m2", -10050))
    env.base.insert_movement(row("j1", -9000, acc="acc-JPY", cur="JPY"))
    half = {"date": "2026-11-14", "amount": "100.50"}
    assert picked(env, pay(env, "100.50", payment=half)) == "m2"
    out = pay(env, "60", payment={"date": "2026-11-14", "amount": "9000"})
    assert (out["echo"]["payment"]["amount"], out["echo"]["payment"]["currency"]) == (
        "9000", "JPY")
    assert refused(pay(env, payment={**half, "account": "Bank Four"})) == (
        "payment", {"reason": "not_found"})
    assert refused(pay(env, payment={**half, "amount": "100.505"})) == (
        "payment.amount", {"expected": "a plain decimal such as 1250.50"})


@pytest.mark.parametrize("owners", [("PSN-2",), ("PSN-1", "PSN-2")])
def test_a_payment_of_another_persons_account_is_not_found(env, owners):
    env.base.add_account(make_account(aid="acc-other", currency="USD", institution="Bank Three",
                                      owner_person_ids=owners))
    env.base.insert_movement(row("x1", -7700, acc="acc-other"))
    for extra in ({}, {"account": "Bank Three"}):
        out = pay(env, "77", payment={"date": "2026-11-14", "amount": "77", **extra})
        assert refused(out) == ("payment", {"reason": "not_found"})


@pytest.mark.parametrize("payment,found", [
    ({"date": "2026-11-11", "amount": "100"}, True),
    ({"date": "2026-11-17", "amount": "100.00"}, True),
    ({"date": "2026-11-10", "amount": "100"}, False),
    ({"date": "2026-11-18", "amount": "100"}, False),
    ({"date": "2026-11-14", "amount": "100.01"}, False),
    ({"date": "2026-11-14", "amount": "100", "account": "Banco Uno"}, False),
    ({"date": "2026-11-14", "amount": "100", "account": "..."}, False),
    ({"date": "2026-11-14", "amount": "100", "text": "mercado"}, False),
    ({"date": "2026-11-14", "amount": "33"}, False)])  # 33.00 came in, it did not go out
def test_the_day_the_exact_amount_and_the_direction_decide(env, payment, found):
    env.base.insert_movement(row("in1", 3300))
    before, out = written(env), pay(env, payment=payment)
    if found:
        assert out["echo"]["payment"]["date"] == "2026-11-14"
    else:
        assert refused(out) == ("payment", {"reason": "not_found"})
    assert written(env) == before


@pytest.mark.parametrize("payment,field,detail", [
    ("ayer", "payment", {}),
    ({}, "payment.date", {"expected": "YYYY-MM-DD"}),
    ({"date": "14/11", "amount": "100"}, "payment.date", {"expected": "YYYY-MM-DD"}),
    ({"date": "2026-11-22", "amount": "100"}, "payment.date", {"reason": "future"}),
    ({"date": "9999-12-31", "amount": "100"}, "payment.date", {"reason": "future"}),
    ({"date": "0001-01-01", "amount": "100"}, "payment.date", {"min": "2000-01-01"}),
    ({"date": "1999-12-31", "amount": "100"}, "payment.date", {"min": "2000-01-01"}),
    ({"date": "2000-01-01", "amount": "100"}, "payment", {"reason": "not_found"}),
    ({"date": "2026-11-14"}, "payment.amount", {"expected": "a plain decimal such as 1250.50"}),
    ({"date": "2026-11-14", "amount": "-100"}, "payment.amount",
     {"expected": "a plain decimal such as 1250.50"}),
    ({"date": "2026-11-14", "amount": "100", "account": 3}, "payment.account", {}),
    ({"date": "2026-11-14", "amount": "100", "text": 3}, "payment.text", {}),
    ({"date": "2026-11-14", "amount": "100", "bank": "x"}, "payment.bank",
     {"reason": "unknown_key"})])
def test_a_payment_that_cannot_be_read_names_the_field(env, payment, field, detail):
    before = written(env)
    assert refused(pay(env, payment=payment)) == (field, detail)
    assert written(env) == before


# --- one movement, one use ------------------------------------------------------------------
@pytest.mark.parametrize("used_by,ref", [("funding", "F1"), ("receipt", "R1"), ("link", "W1")])
def test_a_movement_already_used_is_refused(env, used_by, ref):
    mid, sign = "m1", -1
    payment = dict(PAID)
    with env.repo.tx() as c:
        if used_by == "funding":
            mid, payment = "e1", {"date": "2026-11-14", "amount": "276"}
            env.move(c, mid, -27600)
            ex = env.exchange(c, [LineInput("a", 30000)])
            create_funding(env.repo, c, WS, [mid], [ex.id], env.q, NOW)
        elif used_by == "receipt":
            mid, sign, payment = "in1", 1, {"date": "2026-11-14", "amount": "50"}
            usd(env, c, mid, 5000)
            record_receipt(env.repo, c, WS, kind=ReceiptKind.BANK, payer_id="a", currency="USD",
                           amount_minor=5000, received_on=D14,
                           verification=Verification.BANK_POSTED, movement_id=mid, queue=env.q,
                           now=NOW)
        else:
            HouseholdRepository(env.repo).link_movement(c, WS, mid, "W1")
    before, detail = written(env), {"reason": "already_used", "ref": ref}
    if sign < 0:  # a payout looks for money that went out
        out = pay(env, payment=payment)
        assert refused(out) == ("payment", detail) and no_ids(out)
        assert out["detail"] == {"reason": "already_used", "ref": ref}
    ctx = Ctx(env.repo, WS, env.q, NOW, "PSN-1")
    for write in (lambda c: find_payment(ctx, c, "PSN-1", payment, sign),
                  lambda c: link(env.repo, c, WS, mid, "D1", env.q),
                  lambda c: pay_out(env.repo, c, WS, "f", "USD", 100, D14, "x", mid, env.q, NOW)):
        with env.repo.tx() as c, pytest.raises(ValidationError) as exc:
            write(c)  # refused before its first write: the transaction commits, not rolls back
        assert (exc.value.field, exc.value.detail) == ("payment", detail)
    assert written(env) == before


@pytest.mark.parametrize("used_by,ref", [("funding", "F1"), ("link", "W2")])
def test_a_payment_used_between_the_proposal_and_yes_writes_nothing(env, used_by, ref):
    env.base.insert_movement(row("e1", -27600, acc="acc-eur", cur="EUR"))
    payment = {"date": "2026-11-14", "amount": "276"}
    out = pay(env, "300", payment=payment)
    if used_by == "funding":
        with env.repo.tx() as c:
            ex = env.exchange(c, [LineInput("a", 30000)])
            create_funding(env.repo, c, WS, ["e1"], [ex.id], env.q, NOW)
    else:
        env.yes(pay(env, "310", "Otro", payment))  # another amount: not the same payout
    before, held = written(env), balance(env, pot_id(env))
    assert refused(env.yes(out)) == ("payment", {"reason": "already_used", "ref": ref})
    assert written(env) == before and balance(env, pot_id(env)) == held
    assert env.item(out["code"]).resolved_at is None


def pot_id(env):
    with env.repo.read() as c:
        return env.repo.find_by_alias(c, WS, "Pote P")[0].id


def test_an_unknown_movement_is_never_linked(env):
    before = written(env)
    with pytest.raises(ValidationError) as exc:
        tie(env, "nope")
    assert (exc.value.field, exc.value.detail) == ("payment", {"reason": "not_found"})
    assert written(env) == before


# --- the same payout twice --------------------------------------------------------------------
def marked(out):
    return out["status"], out["echo"].get("duplicate_of")


def test_a_repeated_payout_that_finds_another_payment_asks_if_it_is_another_one(env):
    assert env.yes(pay(env))["ref"] == "W2" and linked(env, "m1") == "W2"
    env.base.insert_movement(row("m2", day=D16, name="Mercado"))
    again = pay(env)
    assert picked(env, again) == "m2" and marked(again) == ("possible_duplicate", "W2")
    done = env.yes(again, "other")
    assert (done["ref"], done["pot_balance"], linked(env, "m2")) == ("W3", "220.00", "W3")


def test_a_payout_sent_again_with_its_payment_asks_if_it_is_another_one(env):
    env.yes(pay(env, payment=None, paid_on="2026-11-15"))
    again = pay(env, what="Regalo de Familiar A")
    assert picked(env, again) == "m1" and marked(again) == ("possible_duplicate", "W2")
    assert env.yes(again, "same")["ok"] and balance(env, pot_id(env)) == -32000
    assert linked(env, "m1") is None


@pytest.mark.parametrize("payment_first", [False, True])
def test_of_two_open_proposals_of_one_payout_the_second_yes_is_refused(env, payment_first):
    ways = [{"payment": None, "paid_on": "2026-11-15"}, {"payment": PAID}]
    first, second = ways[::-1] if payment_first else ways
    one, two = pay(env, **first), pay(env, **second)
    assert marked(one) == marked(two) == ("confirmation_required", None)
    done = env.yes(one)
    before, held, tied = written(env), balance(env, pot_id(env)), linked(env, "m1")
    assert done["ref"] == "W2" and tied == ("W2" if payment_first else None)
    for _ in range(2):  # the question is sent again and answered again
        assert env.yes(two) == {"ok": False, "error": "possible_duplicate", "duplicate_of": "W2"}
    assert (written(env), balance(env, pot_id(env)), linked(env, "m1")) == (before, held, tied)
    assert env.item(two["code"]).resolved_at is None
    assert env.yes(one) == done  # a retry of the yes that recorded it
    again = pay(env, **second)
    assert marked(again) == ("possible_duplicate", "W2") and again["code"] != two["code"]
    assert env.item(two["code"]).resolution == "superseded"  # only one of them can record
    assert pay(env, **second) == again
    other = env.yes(again, "other")
    assert (other["ref"], other["pot_balance"]) == ("W3", "220.00")
    assert env.yes(again, "other") == other and env.yes(one) == done
    assert linked(env, "m1") == ("W2" if payment_first else "W3")


# --- PENDING, then BOOKED --------------------------------------------------------------------
def test_the_link_follows_a_pending_payment_that_posts(env):
    pending = domain.MovementStatus.PENDING
    env.base.insert_movement(row("p1", -8000, D15, tx="tx-p", status=pending))
    env.base.insert_movement(row("p2", -9000, D15, tx="tx-q", status=pending))
    env.yes(pay(env, "80", payment={"date": "2026-11-15", "amount": "80"}))
    late = pay(env, "90", "Otro", {"date": "2026-11-15", "amount": "90"})
    env.base.ingest_movements(WS, "acc-usd", [row("b1", -8000, D17, tx="tx-p"),
                                              row("b2", -9000, D17, tx="tx-q")])
    assert interpretation(env, "p1") == Interpretation(Kind.FUND, about="Pote P", ref="W2")
    with env.repo.read() as c:
        assert env.repo.movement_current(c, WS, "p1").id == "b1"
    assert refused(pay(env, "80", "x", {"date": "2026-11-17", "amount": "80"})) == (
        "payment", {"reason": "already_used", "ref": "W2"})
    assert env.yes(late)["ref"] == "W3" and linked(env, "b2") == "W3"  # posted before "yes"


def test_a_payment_that_posts_with_another_amount_before_yes_is_asked_again(env):
    env.base.insert_movement(row("p1", -8000, D15, tx="tx-p", status=domain.MovementStatus.PENDING))
    out = pay(env, "80", payment={"date": "2026-11-15", "amount": "80"})
    env.base.ingest_movements(WS, "acc-usd", [row("b1", -8150, D16, tx="tx-p")])
    before = written(env)
    assert refused(env.yes(out)) == ("target", {"reason": "changed"})
    assert written(env) == before and linked(env, "p1") is None


# --- a tied payment that posts with another amount (as a sync does: store, then matcher) -------
def say_yes(svc, out, choice="yes"):
    assert out["ok"], out
    done = svc.resolve(DELEG, out["code"], choice)
    assert done["ok"], done
    return done


def undo(svc, ref):
    return say_yes(svc, svc.propose_reverse(DELEG, ref, "x"))


def post(env, *rows):
    env.repo.base.ingest_movements(WS, "acc-usd", list(rows))
    return env.run()


def tied_pending(tmp_path, ref):
    """A 100.00 USD payment tied to ``ref`` while the bank still has it as PENDING."""
    env = matcher_env(tmp_path)
    svc = service(env)
    env.repo.base.insert_movement(row("p1", -10000, D15, tx="tx-p", status=PENDING))
    assert env.run() == counts()
    if ref == "W1":
        out = svc.propose_pay_from_pot(DELEG, "Fondo F", "100", "USD", "Regalo", payment=PAID)
    elif ref == "D1":
        out = svc.propose_debt(DELEG, "Familiar B", "owed_to_me", "100", "USD", payments=[PAID])
    else:
        lent(svc)
        out = svc.propose_debt_entry(DELEG, "D1", "increase", "100", payment=PAID)
    assert say_yes(svc, out)["ref"] == ref
    return env, svc


def notices(env):
    """(details, resolution) of every notice about a payment that posted with another amount."""
    with env.repo.read() as c:
        found = env.repo.pending_by_prefix(c, WS, "INFO:booked_amount_changed")
    return [({k: v for k, v in i.payload.items() if k != "text_key"}, i.resolution)
            for i in found]


def told(ref, before="100.00", after="130.00"):
    return {"ref": ref, "currency": "USD", "amount_before": before, "amount_after": after}


@pytest.mark.parametrize("ref", ["W1", "D1", "D1-1"])
def test_a_tied_payment_that_posts_with_another_amount_is_told_once(tmp_path, ref):
    env, svc = tied_pending(tmp_path, ref)

    def books():
        view = svc.receivables(DELEG)
        return view["held_for_others"], view["other_debts"]
    before = books()
    assert post(env, row("b1", -13000, D16, tx="tx-p")) == counts()
    assert notices(env) == [(told(ref), None)]
    assert books() == before and linked(env, "b1") == ref  # as recorded: the owner decides
    [item] = svc.pending(DELEG, for_delivery=True)["items"]
    assert (item["kind"], item["notice"], item["details"], item["requires_answer"]) == (
        "INFO", "booked_amount_changed", told(ref), False)
    assert "p1" not in str(item) and "b1" not in str(item)
    assert post(env, row("m9", -500, D17)) == env.run() == counts()  # the matcher runs again
    undo(svc, ref)
    assert env.run() == counts() and notices(env) == [(told(ref), "delivered")]


@pytest.mark.parametrize("ref", ["W1", "D1", "D1-1"])
def test_undoing_the_ref_closes_its_notice_and_the_new_record_gets_none(tmp_path, ref):
    env, svc = tied_pending(tmp_path, ref)
    post(env, row("b1", -13000, D16, tx="tx-p"))
    undo(svc, ref)
    assert notices(env) == [(told(ref), "auto:settled")] and linked(env, "p1") is None
    assert svc.pending(DELEG, for_delivery=True)["items"] == []
    new = say_yes(svc, svc.propose_pay_from_pot(
        DELEG, "Fondo F", "130", "USD", "Regalo",
        payment={"date": "2026-11-16", "amount": "130"}))["ref"]
    assert linked(env, "p1") == new and env.run() == counts()
    assert notices(env) == [(told(ref), "auto:settled")]


def test_a_tied_payment_that_posts_as_it_was_or_once_undone_tells_nothing(tmp_path):
    env, svc = tied_pending(tmp_path, "W1")
    env.repo.base.insert_movement(row("p2", -9000, D15, tx="tx-q", status=PENDING))
    say_yes(svc, svc.propose_pay_from_pot(DELEG, "Fondo F", "90", "USD", "Otro",
                                          payment={"date": "2026-11-15", "amount": "90"}))
    undo(svc, "W2")
    assert post(env, row("b1", -10000, D16, tx="tx-p"),
                row("b2", -9500, D16, tx="tx-q")) == counts()
    assert notices(env) == [] and (linked(env, "b1"), linked(env, "b2")) == ("W1", None)


def test_each_payment_of_one_debt_that_posts_with_another_amount_is_told(tmp_path):
    env = matcher_env(tmp_path)
    svc = service(env)
    for mid, amount in (("p1", -10000), ("p2", -20000), ("p3", -30000)):
        env.repo.base.insert_movement(row(mid, amount, D15, tx=f"tx-{mid}", status=PENDING))
    say_yes(svc, svc.propose_debt(
        DELEG, "Familiar B", "owed_to_me", "600", "USD",
        payments=[{"date": "2026-11-15", "amount": a} for a in ("100", "200", "300")]))
    assert post(env, row("b1", -10100, D16, tx="tx-p1"), row("b2", -20000, D16, tx="tx-p2"),
                row("b3", -29900, D16, tx="tx-p3")) == counts()
    assert notices(env) == [(told("D1", "100.00", "101.00"), None),
                            (told("D1", "300.00", "299.00"), None)]


# --- money that comes in: tied once posted, asked about once freed ------------------------------
BACK = {"date": "2026-11-15", "amount": "70"}


def lent(svc):
    say_yes(svc, svc.propose_debt(DELEG, "Familiar B", "owed_to_me", "500", "USD", "2026-11-01"))


def paid_back(svc, **kw):
    return svc.propose_debt_entry(DELEG, "D1", "payment", "70", payment={**BACK, **kw})


def asked(env):
    """Codes of the open questions."""
    with env.repo.read() as c:
        return [q.code for q in env.questions(c)]


def test_an_incoming_payment_is_tied_only_once_it_posts(tmp_path):
    env = matcher_env(tmp_path)
    svc = service(env)
    lent(svc)
    env.repo.base.insert_movement(row("p1", 7000, D15, tx="tx-p", status=PENDING))
    waiting = ("payment", {"reason": "pending"})
    assert refused(paid_back(svc)) == waiting
    assert refused(svc.propose_debt(DELEG, "Familiar A", "i_owe", "70", "USD",
                                    payments=[BACK])) == ("payments[0]", waiting[1])
    with env.repo.tx() as c, pytest.raises(ValidationError) as exc:
        link(env.repo, c, WS, "p1", "D1", env.q)  # the writer checks for itself
    assert (exc.value.field, exc.value.detail) == waiting
    assert count_rows(env.repo.base, "movement_link") == 0
    assert count_rows(env.repo.base, "pending_item") == 1  # the debt only
    assert refused(paid_back(svc, amount="71")) == ("payment", {"reason": "not_found"})
    post(env, row("b1", 7000, D16, tx="tx-p"))
    assert say_yes(svc, paid_back(svc))["ref"] == "D1-1" and linked(env, "p1") == "D1-1"


def test_a_posted_payment_goes_before_a_pending_one(tmp_path):
    env = matcher_env(tmp_path)
    svc = service(env)
    lent(svc)
    env.repo.base.insert_movement(row("p1", 7000, D15, status=PENDING))
    env.repo.base.insert_movement(row("in1", 7000, D16))
    out = paid_back(svc)  # the 15th is the day of the pending one
    assert out["echo"]["payment"]["date"] == "2026-11-16"
    say_yes(svc, out)
    assert (linked(env, "p1"), linked(env, "in1")) == (None, "D1-1")
    assert refused(paid_back(svc)) == ("payment", {"reason": "already_used", "ref": "D1-1"})


def tied_unseen(tmp_path, acc="acc-usd", iban=None, rule=()):
    """70.00 posted and tied to D1-1 before the matcher ran: nobody has asked about it.
    ``rule`` holds the target of a payer rule for its sender (``None``: not an exchange)."""
    env = matcher_env(tmp_path)
    svc = service(env)
    lent(svc)
    with env.repo.tx() as c:
        for target in rule:
            env.repo.insert_payer_rule(c, WS, env.repo.hash_key(iban), target)
        env.move(c, "in1", 7000, D15, acc=acc, iban=iban, name="X")
    say_yes(svc, paid_back(svc))
    return env, svc


def test_freeing_an_incoming_payment_nobody_asked_about_asks_once(tmp_path):
    env, svc = tied_unseen(tmp_path)
    assert env.run() == counts() and asked(env) == []
    [code] = undo(svc, "D1-1")["questions"]
    assert asked(env) == [code]
    assert interpretation(env, "in1") == Interpretation(Kind.UNCLEAR, ref=code)
    assert env.run() == counts() and asked(env) == [code]
    say_yes(svc, paid_back(svc), "other")  # in use again: the question is closed
    assert env.run() == counts() and asked(env) == []
    [again] = undo(svc, "D1-2")["questions"]
    assert again != code and asked(env) == [again]
    say_yes(svc, {"ok": True, "code": again}, "NOT_EXCHANGE")
    say_yes(svc, paid_back(svc), "other")
    assert "questions" not in undo(svc, "D1-3") and asked(env) == []  # the owner answered it


@pytest.mark.parametrize("target", ["a", "p", None])  # a person, the partner, not an exchange
@pytest.mark.parametrize("seen", [True, False])
def test_a_freed_payment_is_asked_about_whatever_its_payer_rule_says(tmp_path, target, seen):
    env, svc = tied_unseen(tmp_path, iban=PAYER_IBAN, rule=[target])
    if seen:  # by the matcher, while it was tied
        assert env.run() == counts()
    [code] = undo(svc, "D1-1")["questions"]
    for _ in range(2):  # the open question wins over the rule
        assert env.run() == counts() and asked(env) == [code]
        assert count_rows(env.repo.base, "receipt") == 0
        assert count_rows(env.repo.base, "movement_role") == 0
    with env.repo.read() as c:
        choice = next(q for q in env.questions(c)).options[0]
    assert choice == "CP:a"
    assert say_yes(svc, {"ok": True, "code": code}, "Familiar A")["receipt_ref"] == "R1"
    assert env.run() == counts() and asked(env) == []
    assert count_rows(env.repo.base, "receipt") == 1


@pytest.mark.parametrize("kw", [{"acc": "acc-other"}, {"iban": OWN_IBAN}],
                         ids=["not watched", "own transfer"])
@pytest.mark.parametrize("seen", [True, False])
def test_a_freed_payment_the_matcher_never_asks_about_asks_nothing(tmp_path, kw, seen):
    env, svc = tied_unseen(tmp_path, **kw)
    if seen:
        assert env.run() == counts()
    assert "questions" not in undo(svc, "D1-1")
    env.run()
    assert asked(env) == []


@pytest.mark.parametrize("ran", [True, False])
def test_a_freed_payment_from_before_go_live_asks_nothing(tmp_path, ran):
    env = Matched(tmp_path)
    svc = service(env)
    lent(svc)
    env.repo.base.insert_movement(row("in1", 7000, D15))
    if ran:
        assert env.run() == counts()
    say_yes(svc, paid_back(svc))
    assert "questions" not in undo(svc, "D1-1")
    assert env.run() == counts() and asked(env) == []


# --- undo ----------------------------------------------------------------------------------
def test_undo_payout_returns_the_money_and_frees_the_movement(env):
    env.yes(pay(env))
    ask = env.svc.propose_reverse(DELEG, "W2", "x")
    assert ask["high_value"] is True and no_ids(ask)
    assert ask["echo"] == {
        "type": "reverse", "ref": "W2", "reason": "x", "what": "pot_move",
        "move_kind": "PAYOUT", "pot": "Pote P", "currency": "USD", "amount": "100.00",
        "moved_on": "2026-11-14", "exchange_ref": None, "description": "Regalo",
        "frees_payments": 1, "pot_balance_after": "420.00", "advanced": None}
    assert env.yes(ask) == {"ok": True, "status": "reversed", "ref": "W2", "exchange_ref": None}
    assert balance(env, pot_id(env)) == -42000 and linked(env, "m1") is None
    assert interpretation(env, "m1").kind is Kind.OWN
    with env.repo.read() as c:
        entries = env.repo.entries(c, WS, pot_id(env))
    assert [(e.kind, e.amount_minor) for e in entries] == [
        (EntryKind.PAYMENT, -42000), (EntryKind.CHARGE, 10000), (EntryKind.REVERSAL, -10000)]
    assert env.yes(pay(env, what="Otro"))["ref"] == "W3" and linked(env, "m1") == "W3"


def test_unlink_ref_frees_every_movement_of_that_ref_only(env):
    for mid in ("m2", "m3", "m4"):
        env.base.insert_movement(row(mid))
    for mid, ref in (("m1", "D1"), ("m2", "D1"), ("m3", "D1-1"), ("m4", "D11")):
        tie(env, mid, ref)
    with env.repo.tx() as c:
        assert unlink_ref(env.repo, c, WS, "d1", "x", NOW) == 2
        assert unlink_ref(env.repo, c, WS, "D1", "x", NOW) == 0
    assert [linked(env, m) for m in ("m1", "m2", "m3", "m4")] == [None, None, "D1-1", "D11"]


# --- interpretation --------------------------------------------------------------------------
def seed_debts(env, c):
    hh = HouseholdRepository(env.repo)
    for n, label in ((1, "Familiar B"), (12, "Banco Uno")):
        hh.insert_debt(c, OtherDebt(f"d{n}", WS, n, DebtDirection.OWED_TO_ME, label, None, "EUR",
                                    50000, D13, None, None, "", NOW))
        hh.insert_debt_entry(c, OtherDebtEntry(f"en{n}", WS, f"d{n}", 3, DebtEntryKind.PAYMENT,
                                               -100, D14, ""))


@pytest.mark.parametrize("ref,kind,label", [
    ("W1", Kind.FUND, "Pote P"), ("D1", Kind.OTHER_DEBT, "Familiar B"),
    ("D1-3", Kind.OTHER_DEBT, "Familiar B"), ("D12", Kind.OTHER_DEBT, "Banco Uno"),
    ("d12-3", Kind.OTHER_DEBT, "Banco Uno")])
def test_a_linked_movement_reads_as_what_it_is_tied_to(env, ref, kind, label):
    with env.repo.tx() as c:
        seed_debts(env, c)
        env.move(c, "e1", -5000)  # to the partner: the link says better what it was
        env.repo.insert_movement_role(c, WS, "e1", MovementRoleKind.NOT_EXCHANGE)
    assert interpretation(env, "e1").kind is Kind.EXCHANGE
    tie(env, "e1", ref)
    assert interpretation(env, "e1") == Interpretation(kind, about=label, ref=ref.upper())


def test_the_facts_loader_reads_links_with_a_fixed_number_of_queries(env):
    def queries():
        with env.repo.read() as c:
            spy = _Spy(c)
            facts = env.repo.interpretation_facts(spy, WS)
        return len(spy.sql), facts
    before, facts = queries()
    assert facts.links == {}
    for n in range(5):
        env.base.insert_movement(row(f"n{n}"))
        tie(env, f"n{n}", "W1")
    after, facts = queries()
    assert after == before and facts.links == {f"n{n}": "W1" for n in range(5)}
    with env.repo.tx() as c:
        unlink_ref(env.repo, c, WS, "W1", "x", NOW)
    assert queries()[1].links == {}


# --- the matcher ----------------------------------------------------------------------------
def test_the_matcher_leaves_linked_movements_alone(tmp_path):
    env = matcher_env(tmp_path)
    with env.repo.tx() as c:
        env.move(c, "in1", 12000, D14, acc="acc-usd", iban=None, text=ZELLE_1)
    tie(env, "in1", "D1-1")
    assert env.run() == counts()
    with env.repo.tx() as c:
        assert env.questions(c) == [] and count_rows(env.repo.base, "receipt") == 0
        env.move(c, "in2", 12000, D15, acc="acc-usd", iban=None, text=ZELLE_1)
        env.move(c, "in3", 9000, D15, acc="acc-usd", iban=None, text=ZELLE_1)
    assert env.run() == counts(asked=2)
    tie(env, "in2", "D1-2")  # linking answers the question
    with env.repo.tx() as c:
        assert env.item(c, "EXPLAIN_INCOMING:in2").resolution == "auto:settled"
        HouseholdRepository(env.repo).link_movement(c, WS, "in3", "D1-3")
        assert close_settled_questions(env.repo, c, WS, env.q) == 1
        assert env.item(c, "EXPLAIN_INCOMING:in3").resolution == "auto:settled"
        assert env.questions(c) == []
        assert env.repo.interventions_in_month(c, WS, 2026, 11) == 0  # the owner answered nothing
    assert env.run() == counts()


def test_a_linked_partner_payment_never_pays_an_exchange_by_itself(tmp_path):
    env = matcher_env(tmp_path)  # C1 = 300 USD: 276.00 EUR
    with env.repo.tx() as c:
        env.move(c, "m1", -27600, D14)
    tie(env, "m1")
    assert env.run() == counts()
    assert count_rows(env.repo.base, "funding") == 0


def test_a_linked_partner_payment_does_not_complete_another_one(tmp_path):
    env = matcher_env(tmp_path)
    with env.repo.tx() as c:
        env.move(c, "m1", -15000, D14)
    tie(env, "m1")
    with env.repo.tx() as c:
        env.move(c, "m2", -12600, D15)  # 276.00 EUR with m1, which is C1 exactly
    assert env.run() == counts(waiting=1)
    assert count_rows(env.repo.base, "funding") == 0
    assert env.run() == counts(asked=1)
    with env.repo.read() as c:
        assert [q.dedupe_key for q in env.questions(c)] == ["LINK_FUNDING:m2"]


def test_a_linked_payment_is_not_offered_nor_accepted_for_an_exchange(tmp_path):
    env = matcher_env(tmp_path)
    svc = service(env)
    with env.repo.tx() as c:
        env.exchange(c, day=D14, lines=[LineInput("a", 5000)])  # C2: C1 is asked about
        env.move(c, "x1", -5000, D15, iban=None, name="Tienda")
    env.now += timedelta(hours=1)
    env.run()
    with env.repo.read() as c:
        [asked] = env.questions(c)
    assert (asked.kind, asked.options) == (PendingKind.PREVIOUS_UNPAID, ("M:x1", "NOT_YET"))
    tie(env, "x1")
    out = svc.resolve(DELEG, asked.code, "M:x1")
    assert out["status"] == "asked_again"
    with env.repo.read() as c:
        [left] = env.questions(c)
        ids = [env.repo.exchange_by_ref(c, WS, "C1").id]
    assert (left.code, left.options) == (out["code"], ("NOT_YET",))
    with pytest.raises(AlreadyLinked), env.repo.tx() as c:
        create_funding(env.repo, c, WS, ["x1"], ids, env.q, env.now)
    with env.repo.tx() as c:
        mv = env.move(c, "m1", -27600, D15)  # exactly C1 at the ECB rate
        link(env.repo, c, WS, "m1", "W1", env.q)
        assert try_link(env.repo, c, WS, mv, env.q, env.now) == "ALREADY_LINKED"
    assert count_rows(env.repo.base, "funding") == 0


def test_linking_a_partner_payment_answers_its_question(tmp_path):
    env = matcher_env(tmp_path)
    with env.repo.tx() as c:
        env.move(c, "m1", -9999, D15)
        code = ask_link_funding(env.repo, c, WS, "m1", env.q).code
    out = service(env).propose_pay_from_pot(
        DELEG, "Fondo F", "100", "USD", "Regalo", payment={"date": "2026-11-15",
                                                           "amount": "99.99"})
    assert service(env).resolve(DELEG, out["code"], "yes")["ref"] == "W1"
    again = service(env).resolve(DELEG, code, "NOT_EXCHANGE")
    assert (again["error"], again["resolution"]) == ("already_resolved", "auto:settled")
    with env.repo.read() as c:
        assert env.repo.movement_role(c, "m1") is None


def test_a_late_answer_about_a_linked_payment_changes_nothing(tmp_path):
    env = matcher_env(tmp_path)
    with env.repo.tx() as c:
        env.move(c, "m1", -9999, D15)
        code = ask_link_funding(env.repo, c, WS, "m1", env.q).code
        HouseholdRepository(env.repo).link_movement(c, WS, "m1", "W1")  # the question stays
    out = service(env).resolve(DELEG, code, "NOT_EXCHANGE")
    assert (out["ok"], out["status"]) == (True, "already_settled")
    with env.repo.read() as c:
        assert env.questions(c) == [] and env.repo.movement_role(c, "m1") is None


def test_forgetting_a_rule_does_not_ask_about_a_linked_credit(tmp_path):
    env = matcher_env(tmp_path)
    with env.repo.tx() as c:
        env.move(c, "in1", 7000, D14, iban=EMPLOYER_IBAN)
    assert env.run() == counts(asked=1)
    with env.repo.read() as c:
        code = env.item(c, "EXPLAIN_INCOMING:in1").code
    service(env).resolve(DELEG, code, "NOT_EXCHANGE")  # writes the rule
    with env.repo.tx() as c:
        env.move(c, "in2", 7000, D15, iban=EMPLOYER_IBAN)
        env.move(c, "in3", 7000, D15, iban=EMPLOYER_IBAN)
    assert env.run() == counts(ignored=2)
    tie(env, "in2", "D1-1")
    svc = service(env)
    out = svc.resolve(DELEG, svc.propose_reverse(DELEG, code, "x")["code"], "yes")
    with env.repo.read() as c:
        assert out["also_asked"] == [env.item(c, "EXPLAIN_INCOMING:in3").code]
        assert env.item(c, "EXPLAIN_INCOMING:in2") is None


def test_a_linked_credit_is_not_recorded_as_a_receipt(tmp_path):
    env = matcher_env(tmp_path)
    with env.repo.tx() as c:
        mv = env.move(c, "in1", 12000, D14, acc="acc-usd", iban=None, text=ZELLE_1)
    tie(env, "in1", "D1-1")
    with env.repo.tx() as c:
        assert resolve_explain_incoming(env.repo, c, WS, "in1", "CP:a", env.q, env.now) == {
            "ok": False, "error": "already_classified"}
    with pytest.raises(ValidationError) as exc, env.repo.tx() as c:
        record_receipt(env.repo, c, WS, kind=ReceiptKind.BANK, payer_id="a", currency="USD",
                       amount_minor=mv.amount_minor, received_on=D14,
                       verification=Verification.BANK_POSTED, movement_id="in1", queue=env.q,
                       now=env.now)
    assert (exc.value.field, exc.value.detail) == ("movement", {"reason": "linked"})
    assert count_rows(env.repo.base, "receipt") == 0


@pytest.mark.parametrize("amount,cur,acc,iban", [(-5000, "EUR", "acc-eur", PARTNER_IBAN),
                                                 (5000, "USD", "acc-usd", None)])
def test_an_answer_about_a_movement_tied_since_is_not_undone(env, amount, cur, acc, iban):
    with env.repo.tx() as c:
        mv = env.move(c, "x1", amount, D14, cur, acc, iban=iban)
        code = (ask_link_funding(env.repo, c, WS, "x1", env.q) if amount < 0
                else ask_explain_incoming(env.repo, c, WS, mv, env.q)).code
    assert env.svc.resolve(DELEG, code, "NOT_EXCHANGE")["ok"]
    [ignored] = env.svc.explain(DELEG, "ignored")["movements"]
    early = [env.svc.propose_reverse(DELEG, code, "x"),
             env.svc.propose_reverse(DELEG, ignored["undo_ref"], "x")]
    tie(env, "x1")
    assert env.svc.explain(DELEG, "ignored")["movements"] == []
    before = written(env)
    assert env.svc.propose_reverse(DELEG, code, "x")["error"] == "already_linked"
    assert refused(env.svc.propose_reverse(DELEG, ignored["undo_ref"], "x")) == ("ref", {})
    for out in early:  # asked before it was tied
        assert env.yes(out)["ok"] is False
    assert written(env) == before and linked(env, "x1") == "W1"
    assert raw_execute(env.base, "SELECT COUNT(*) FROM pending_item WHERE resolved_at IS NULL "
                       "AND kind<>'CONFIRM'") == [(0,)]
