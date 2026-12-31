"""Proposals about pots and other debts: the stored payload and the owner's echo. Nothing
here writes.

Same rules as ``proposals``: payloads hold ids and minor units and every figure the effect
would otherwise resolve at "yes" (R42); echoes hold refs, labels, dates and formatted amounts.
"""
from __future__ import annotations

from collections.abc import Callable
from datetime import date
from enum import Enum

from ..domain import Movement
from ..money import format_minor
from ..movements.model import movement_day
from ..movements.text import display_text, display_who
from ..store.household_repo import HouseholdRepository
from .commands import Ctx
from .household_model import DebtDirection, DebtEntryKind, PotMoveKind
from .ledger import ValidationError
from .links import DAY_WINDOW, find_payment, refuse_larger
from .model import CASH_ABROAD, Counterparty, CounterpartyKind
from .other_debts import check_change, check_ends_on, check_on
from .pots import check_keep, check_kept_on, other_balances, pot_after, pot_holds
from .proposals import (
    PLAIN, Clarify, Proposal, _label, _settles_to, account_labels, counterparty,
    currency as currency_code, day, money, not_future, past_day, positive, taken_names, text,
    usd_equivalent_is_high,
)
from .text import normalize_alias

MAX_PAYMENTS = 10  # bank payments that one debt may name


def _new_pot(ctx: Ctx, conn, name) -> str:
    """The label of a pot to create; its name must be free (R41)."""
    label = text(name, "pot")
    key = normalize_alias(label)
    if not key:
        raise ValidationError("pot")
    if key in taken_names(ctx, conn):
        raise ValidationError("pot", {"reason": "exists"})
    return label


def keep_in_pot(ctx: Ctx, conn, exchange_ref, pot, new_pot=False, place=None,
                kept_on=None) -> Proposal:
    """Keep an exchange's whole USD total in a pot instead of paying the partner.

    ``pot`` names an active fund, or with ``new_pot`` the one to create at "yes" (never
    silently: an unknown name asks). ``place`` is where a new pot is held; an existing pot
    keeps its own."""
    if not isinstance(new_pot, bool):
        raise ValidationError("new_pot", {"expected": "true or false"})
    ex = ctx.repo.exchange_by_ref(conn, ctx.ws, exchange_ref if isinstance(exchange_ref, str)
                                  else "")
    if ex is None:
        raise ValidationError("exchange_ref")
    usd = check_keep(ctx.repo, conn, ctx.ws, ex)
    fund: Counterparty | None = None
    where_id = where = None
    if new_pot:
        label = _new_pot(ctx, conn, pot)
        if place is not None:
            where_id, where = _settles_to(ctx, conn, place, "place")
        held: int | None = 0
    else:
        fund = counterparty(ctx, conn, pot, "pot", (CounterpartyKind.FUND,))
        if place is not None:  # never ignored: the owner would think the pot had moved
            raise ValidationError("place", {"reason": "existing_pot"})
        label, held = fund.label, pot_holds(ctx.repo, conn, ctx.ws, fund, "USD")
    stated = not_future(ctx, day(kept_on, "kept_on"), "kept_on")
    # an exchange may be delivered "tomorrow" in UTC (R48): that is the owner's today
    on = stated or max(ctx.now.date(), ex.delivered_on)
    check_kept_on(ex, on)
    echo = {"type": "keep_in_pot", "exchange_ref": f"C{ex.number}",
            "delivered_on": ex.delivered_on.isoformat(),
            "partner": _label(ctx, conn, ex.partner_id), "pot": label, "new_pot": new_pot,
            "amount": format_minor(usd, "USD"), "currency": "USD", "kept_on": on.isoformat(),
            "pot_balance_after": None if held is None else format_minor(held + usd, "USD")}
    if new_pot:
        echo["place"] = where
    return Proposal("keep_in_pot", {
        "exchange_id": ex.id, "pot_id": fund.id if fund else None,
        "new_label": label if new_pot else None, "settles_to": where_id,
        "moved_on": on.isoformat(), "usd_minor": usd}, echo,
        high_value=usd_equivalent_is_high(ctx, conn, usd, "USD", on),
        defaults=() if stated else ("moved_on",))


def payment_echo(ctx: Ctx, mv: Movement) -> dict:
    """The bank movement as the bank has it: digit-bearing words dropped, so never an IBAN."""
    labels = account_labels(ctx.repo.base.list_accounts(ctx.ws))
    return {"date": movement_day(mv).isoformat(), "account": labels[mv.account_id],
            "amount": format_minor(abs(mv.amount_minor), mv.currency), "currency": mv.currency,
            "who": display_who(mv.counterparty_name, mv.remittance) or None,
            "text": display_text(mv.remittance) or None}


def same_payout(ctx: Ctx, conn, p: dict) -> str | None:
    """``W<n>`` of a live payout that may be the one of this ``pay_from_pot`` payload: same pot,
    currency and amount, at most ``DAY_WINDOW`` apart. Asked at the proposal and again at "yes".
    The payment does not count: it may be named only the second time. Of several, the nearest
    day, then the same description, then the oldest."""
    on, what = date.fromisoformat(p["moved_on"]), (p["pot_id"], p["currency"], p["amount_minor"])
    found = [(abs(m.moved_on - on), m.description != p["description"], m.number)
             for m in HouseholdRepository(ctx.repo).live_pot_moves(conn, ctx.ws)
             if m.kind is PotMoveKind.PAYOUT and (m.pot_id, m.currency, m.amount_minor) == what
             and abs(m.moved_on - on) <= DAY_WINDOW]
    return f"W{min(found)[2]}" if found else None


def pay_from_pot(ctx: Ctx, conn, actor: str, pot, amount, currency, description, paid_on=None,
                 payment=None) -> Proposal:
    """Take money out of a pot, optionally naming the bank payment it was (``find_payment``),
    which then stops counting as the owner's spending.

    The pot may go below zero: the echo says how much the owner advances, and what the pot
    holds in other currencies. The day is the stated one, else the bank's, else today. A
    payment larger than the payout, in its currency, is refused: tying it would hide the
    owner's own part of the spending."""
    fund = counterparty(ctx, conn, pot, "pot", (CounterpartyKind.FUND,))
    cur = currency_code(currency)
    minor = positive(amount, cur, "amount")
    what = text(description, "description")
    stated = past_day(ctx, paid_on, "paid_on")
    root = mv = None
    if payment is not None:
        root = find_payment(ctx, conn, actor, payment, -1)
        mv = ctx.repo.movement_current(conn, ctx.ws, root)
        refuse_larger(mv, cur, minor)
    on = stated or (movement_day(mv) if mv else ctx.now.date())
    payload = {
        "pot_id": fund.id, "currency": cur, "amount_minor": minor, "moved_on": on.isoformat(),
        "description": what, "movement_id": root,
        "movement_minor": mv.amount_minor if mv else None}
    return Proposal("pay_from_pot", payload, {
        "type": "pay_from_pot", "pot": fund.label, "amount": format_minor(minor, cur),
        "currency": cur, "description": what, "paid_on": on.isoformat(),
        **pot_after(pot_holds(ctx.repo, conn, ctx.ws, fund, cur), -minor, cur),
        "other_balances": other_balances(ctx.repo, conn, ctx.ws, fund, cur),
        "payment": payment_echo(ctx, mv) if mv else None},
        high_value=usd_equivalent_is_high(ctx, conn, minor, cur, on),
        duplicate_of=same_payout(ctx, conn, payload),
        defaults=() if stated or mv else ("moved_on",))


def pot_place(ctx: Ctx, conn, pot, place) -> Proposal:
    """Say where an existing pot's money is: one workspace account or ``CASH_ABROAD``."""
    fund = counterparty(ctx, conn, pot, "pot", (CounterpartyKind.FUND,))
    where_id, where = _settles_to(ctx, conn, place, "place")
    before = fund.settles_to
    if before not in (None, CASH_ABROAD):
        before = account_labels(ctx.repo.base.list_accounts(ctx.ws)).get(before)
    return Proposal("pot_place", {
        "pot_id": fund.id, "settles_to": where_id, "replaces": fund.settles_to,
        "place": where}, {
        "type": "pot_place", "pot": fund.label, "place": where, "place_before": before})


# --- other debts ---------------------------------------------------------------------
def _one_of(value, field: str, kinds: type[Enum]) -> Enum:
    """The member that ``value`` names, whatever its case ("owed to me", "I-OWE")."""
    name = value.strip().upper().replace("-", "_").replace(" ", "_") \
        if isinstance(value, str) else ""
    allowed = [k.value for k in kinds]
    if name not in allowed:
        raise ValidationError(field, {"allowed": ", ".join(allowed)})
    return kinds(name)


def _sign(direction: DebtDirection, *, back: bool = False) -> int:
    """The way the money went in the bank when the debt was made or grew: out (-1) for what is
    owed to the owner, in (+1) for what the owner owes; the other way when it comes ``back``."""
    made = -1 if direction is DebtDirection.OWED_TO_ME else 1
    return -made if back else made


def _payments(ctx: Ctx, conn, actor: str, payments, sign: int) -> list[str]:
    """The root ids of the bank payments that created a debt, each a different movement. A
    refusal or a question names which one: ``payments[1].date``."""
    if payments is None:
        return []
    if not isinstance(payments, list):
        raise ValidationError("payments")
    if len(payments) > MAX_PAYMENTS:
        raise ValidationError("payments", {"max": str(MAX_PAYMENTS)})
    roots: list[str] = []
    for i, payment in enumerate(payments):
        try:
            roots.append(find_payment(ctx, conn, actor, payment, sign, roots))
        except (ValidationError, Clarify) as exc:
            exc.field = exc.field.replace("payment", f"payments[{i}]", 1)
            raise
    return roots


def same_debt(ctx: Ctx, conn, p: dict) -> str | None:
    """``D<n>`` of a live debt that may be the one of this ``other_debt`` payload: same person
    or name, direction, currency and starting amount, started at most ``DAY_WINDOW`` apart. Of
    several, the nearest day, then the oldest. Its bank payments do not count."""
    on, name = date.fromisoformat(p["started_on"]), normalize_alias(p["label"])
    what = (p["direction"], p["currency"], p["amount_minor"])
    found = [(abs(d.started_on - on), d.number)
             for d in HouseholdRepository(ctx.repo).live_debts(conn, ctx.ws)
             if (d.direction.value, d.currency, d.amount_minor) == what
             and abs(d.started_on - on) <= DAY_WINDOW
             and (normalize_alias(d.label) == name
                  or (d.counterparty_id is not None and d.counterparty_id == p["counterparty_id"]))]
    return f"D{min(found)[1]}" if found else None


def record_debt(ctx: Ctx, conn, actor: str, who, direction, amount, currency, started_on=None,
                monthly_amount=None, ends_on=None, note=None, payments=None) -> Proposal:
    """Record a debt that has nothing to do with the exchanges, optionally naming the bank
    payments that created it, which then stop counting as the owner's income or spending.

    ``who`` is a counterparty when it is one of their names, else the text is kept as written
    (a bank). The amount is not compared with the payments: the echo shows both. It starts on
    the stated day, else the earliest one of its payments in the bank, else today."""
    name = text(who, "who")
    if not normalize_alias(name):
        raise ValidationError("who")
    known = ctx.repo.find_by_alias(conn, ctx.ws, name)
    person = known[0] if len(known) == 1 else None
    way = _one_of(direction, "direction", DebtDirection)
    cur = currency_code(currency)
    minor = positive(amount, cur, "amount")
    stated = past_day(ctx, started_on, "started_on")
    monthly = None if monthly_amount is None else positive(monthly_amount, cur, "monthly_amount")
    until = day(ends_on, "ends_on")
    words = text(note, "note", required=False) or ""
    roots = _payments(ctx, conn, actor, payments, _sign(way))
    moves = [ctx.repo.movement_current(conn, ctx.ws, root) for root in roots]
    on = stated or min((movement_day(mv) for mv in moves), default=ctx.now.date())
    check_ends_on(on, until)
    label = person.label if person else name
    payload = {
        "direction": way.value, "label": label, "counterparty_id": person.id if person else None,
        "currency": cur, "amount_minor": minor, "started_on": on.isoformat(),
        "monthly_minor": monthly, "ends_on": until.isoformat() if until else None, "note": words,
        "payments": [[root, mv.amount_minor] for root, mv in zip(roots, moves)]}
    return Proposal("other_debt", payload, {
        "type": "other_debt", "counterparty": label, "known_person": person is not None,
        "direction": way.value, "amount": format_minor(minor, cur), "currency": cur,
        "started_on": on.isoformat(),
        "monthly": None if monthly is None else format_minor(monthly, cur),
        "ends_on": until.isoformat() if until else None, "note": words or None,
        "payments": [payment_echo(ctx, mv) for mv in moves]},
        high_value=usd_equivalent_is_high(ctx, conn, minor, cur, on),
        duplicate_of=same_debt(ctx, conn, payload),
        defaults=() if stated or moves else ("started_on",))


def same_debt_entry(ctx: Ctx, conn, p: dict) -> str | None:
    """``D<n>-<k>`` of a live entry that may be the one of this ``other_debt_entry`` payload:
    same debt, kind and amount, at most ``DAY_WINDOW`` apart. Of several, the nearest day, then
    the oldest. Its bank payment does not count. A correction says what is left now, so it is
    never a repeated one."""
    household = HouseholdRepository(ctx.repo)
    debt = household.debt_by_id(conn, ctx.ws, p["debt_id"])
    if debt is None or p["kind"] == DebtEntryKind.CORRECTION.value:
        return None
    on = date.fromisoformat(p["on"])
    found = [(abs(e.effective_on - on), e.number) for e in household.debt_entries(conn, debt.id)
             if (e.kind.value, e.amount_minor) == (p["kind"], p["change_minor"])
             and abs(e.effective_on - on) <= DAY_WINDOW]
    return f"D{debt.number}-{min(found)[1]}" if found else None


def debt_entry(ctx: Ctx, conn, actor: str, debt_ref, kind, amount, on=None, note=None,
               payment=None) -> Proposal:
    """A payment or an increase of a live debt, optionally naming the bank payment it was, or a
    correction: ``amount`` is then what is left now (zero settles the debt), and "yes" is
    refused once what is left moved. An increase is more money handed over, so its bank payment
    went the same way as those that created the debt; the one of a payment, the other way.

    The day is the stated one, never before the debt starts; else the bank's, else today, and
    then no earlier than that start."""
    household = HouseholdRepository(ctx.repo)
    debt = household.debt_by_ref(conn, ctx.ws, debt_ref if isinstance(debt_ref, str) else "")
    if debt is None:
        raise ValidationError("debt_ref")
    what, cur = _one_of(kind, "kind", DebtEntryKind), debt.currency
    left = household.debt_left(conn, debt)
    correction = what is DebtEntryKind.CORRECTION
    minor = money(amount, cur, "amount") if correction else positive(amount, cur, "amount")
    if minor < 0:
        raise ValidationError("amount", PLAIN)
    change = minor - left if correction else -minor if what is DebtEntryKind.PAYMENT else minor
    check_change(debt, left, what, change)
    stated = past_day(ctx, on, "on")
    check_on(debt, stated)
    words = text(note, "note", required=False) or ""
    root = mv = None
    if payment is not None:
        if correction:  # never ignored: the owner would think it was tied
            raise ValidationError("payment", {"reason": "correction"})
        root = find_payment(ctx, conn, actor, payment,
                            _sign(debt.direction, back=what is DebtEntryKind.PAYMENT))
        mv = ctx.repo.movement_current(conn, ctx.ws, root)
        refuse_larger(mv, cur, minor)
    when = stated or max(debt.started_on, movement_day(mv) if mv else ctx.now.date())
    payload = {
        "debt_id": debt.id, "kind": what.value, "change_minor": change,
        "left_minor": left if correction else None,
        # the next number, so the same correction told later has other content: never a repeat
        "number": household.next_entry_number(conn, debt.id) if correction else None,
        "on": when.isoformat(), "note": words,
        "movement_id": root, "movement_minor": mv.amount_minor if mv else None}
    return Proposal("other_debt_entry", payload, {
        "type": "other_debt_entry", "debt_ref": f"D{debt.number}", "counterparty": debt.label,
        "direction": debt.direction.value, "kind": what.value,
        "amount": format_minor(minor, cur), "currency": cur,
        "change": format_minor(change, cur), "left": format_minor(left, cur),
        "left_after": format_minor(left + change, cur), "on": when.isoformat(),
        "note": words or None, "payment": payment_echo(ctx, mv) if mv else None},
        high_value=usd_equivalent_is_high(ctx, conn, abs(change), cur, when),
        duplicate_of=same_debt_entry(ctx, conn, payload),
        defaults=() if stated or mv else ("on",))


# --- told twice ----------------------------------------------------------------------
_SAME: dict[str, Callable[[Ctx, object, dict], str | None]] = {
    "pay_from_pot": same_payout, "other_debt": same_debt, "other_debt_entry": same_debt_entry}


def recorded(ctx: Ctx, conn, command: str, payload: dict) -> str | None:
    """The ref of a live fact that this payload may record a second time, else ``None``."""
    rule = _SAME.get(command)
    return rule(ctx, conn, payload) if rule else None
