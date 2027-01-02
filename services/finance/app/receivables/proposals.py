"""Proposals: turn tool input into a stored payload and the owner's echo. Nothing here writes.

Amounts enter only through ``parse_amount`` (a plain decimal string: "1.250,50" or "$275" is a
``validation_error`` naming the field) and leave through ``format_minor``. Names resolve
through ``find_by_alias``; zero or several matches raise ``Clarify`` with candidate labels.
Payloads hold ids and minor units (stored in the CONFIRM item, never shown) and every figure
the effect would otherwise resolve at "yes" (R42); echoes hold refs, labels, dates and
formatted amounts, never an id, an IBAN or a hash. Amounts are capped at ``MAX_MINOR``; dates
in the future are refused.
"""
from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

from ..domain import Account
from ..money import format_minor, parse_amount
from ..store.household_repo import HouseholdRepository
from ..store.receivables_repo import MAX_LINE_POSITION
from .commands import (
    CommandRefused, Ctx, answer_state, ignored_movements, item_ref, receipt_rule,
)
from .corrections import forgive_parts, forgive_preview
from .explain import answer_rule_target, incoming_key, sender_text
from .funding import refuse_kept
from .fx import implied_rate, rate_text
from .ledger import DEBT_CURRENCIES, LineInput, ValidationError, validate_lines
from .household_model import PotMoveKind
from .model import (
    CASH_ABROAD, HIGH_VALUE_USD_MINOR, OWNER, Counterparty, CounterpartyKind, EntryKind,
    MovementRoleKind, Opening, PendingKind, ReceiptKind,
)
from .other_debts import undo_preview
from .pots import pot_after, pot_holds
from .text import normalize_alias
from .trips import live_costs, named_trip

PAYERS = (CounterpartyKind.PERSON, CounterpartyKind.FUND)
ANY_KIND = tuple(CounterpartyKind)
OWNER_WORDS = frozenset({"owner", "mio", "mia", "yo", "tuyo", "dueno"})
PLAIN = {"expected": "a plain decimal such as 1250.50"}
MAX_MINOR = 10 ** 12  # minor units; anything larger is a typo, and SQLite holds 64 bits
LOCAL_TODAY_SLACK = timedelta(days=1)
EARLIEST_DAY = date(2000, 1, 1)  # an older day is a typo
_EXCHANGE_TARGET = re.compile(r"\s*(C\d{1,9})\s*:\s*(.+?)\s*", re.IGNORECASE | re.ASCII)
_FACT = re.compile(r"[CFREW]\d{1,9}|[DT]\d{1,9}(-\d{1,9})?", re.IGNORECASE | re.ASCII)
_PENDING = re.compile(r"P\d{1,9}", re.IGNORECASE | re.ASCII)
_UNDO = re.compile(r"U[0-9a-f]{10}", re.IGNORECASE | re.ASCII)


class Clarify(Exception):
    """A name matched no counterparty, or several: ask which one (``candidates`` = labels)."""

    def __init__(self, field: str, candidates: list[str]) -> None:
        super().__init__(field)
        self.field = field
        self.candidates = candidates


@dataclass(frozen=True)
class Proposal:
    command: str
    payload: dict
    echo: dict
    high_value: bool = False
    duplicate_of: str | None = None  # a natural duplicate (same VES reference, payout or debt)
    defaults: tuple[str, ...] = ()  # payload keys filled in with today's date (m1)


# --- small parsers -------------------------------------------------------------------
def text(value, field: str, *, required: bool = True) -> str | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            raise ValidationError(field)
        return None
    if not isinstance(value, str):
        raise ValidationError(field)
    return value.strip()


def money(value, currency: str, field: str) -> int:
    if not isinstance(value, str):  # a float is never read as money
        raise ValidationError(field, PLAIN)
    try:
        amount = parse_amount(value, currency)
    except ValueError:
        raise ValidationError(field, PLAIN) from None
    if abs(amount) > MAX_MINOR:
        raise ValidationError(field, {"max": format_minor(MAX_MINOR, currency)})
    return amount


def positive(value, currency: str, field: str) -> int:
    amount = money(value, currency, field)
    if amount <= 0:
        raise ValidationError(field, PLAIN)
    return amount


def currency(value, field: str = "currency", allowed=DEBT_CURRENCIES) -> str:
    code = value.strip().upper() if isinstance(value, str) else None
    if code not in allowed:
        raise ValidationError(field, {"allowed": ", ".join(allowed)})
    return code


def day(value, field: str) -> date | None:
    if value is None:
        return None
    try:
        return date.fromisoformat(value.strip())
    except (AttributeError, ValueError):
        raise ValidationError(field, {"expected": "YYYY-MM-DD"}) from None


def not_future(ctx: Ctx, value: date | None, field: str) -> date | None:
    """Refuses a date later than the UTC date + 1 day: the owner (Europe) and the family
    (Venezuela) live on both sides of UTC, so their "today" may be tomorrow in UTC (R48)."""
    if value is not None and value > ctx.now.date() + LOCAL_TODAY_SLACK:
        raise ValidationError(field, {"reason": "future"})
    return value


def past_day(ctx: Ctx, value, field: str) -> date | None:
    """The day the owner states for something that happened; ``None`` when they state none."""
    stated = not_future(ctx, day(value, field), field)
    if stated is not None and stated < EARLIEST_DAY:
        raise ValidationError(field, {"min": EARLIEST_DAY.isoformat()})
    return stated


def counterparty(ctx: Ctx, conn, name, field: str, kinds=PAYERS, *,
                 active: bool = True) -> Counterparty:
    """The one counterparty whose alias is ``name`` (case, accents and spaces ignored)."""
    query = name if isinstance(name, str) else ""
    allowed = [cp for cp in ctx.repo.list_counterparties(conn, ctx.ws)
               if cp.kind in kinds and (not active or cp.status == "ACTIVE")]
    found = [cp for cp in ctx.repo.find_by_alias(conn, ctx.ws, query) if cp in allowed]
    if len(found) == 1:
        return found[0]
    key, names = normalize_alias(query), ctx.repo.alias_names(conn, ctx.ws)
    partial = [cp for cp in allowed if key and (
        key in normalize_alias(cp.label) or any(key in a for a in names.get(cp.id, ())))]
    raise Clarify(field, [cp.label for cp in (found or partial or allowed)])


def _label(ctx: Ctx, conn, cp_id: str) -> str:
    if cp_id == OWNER:
        return "owner"
    cp = ctx.repo.get_counterparty(conn, ctx.ws, cp_id)
    return cp.label if cp else "?"


def usd_equivalent_is_high(ctx: Ctx, conn, amount_minor: int, cur: str, on: date) -> bool:
    """≥ HIGH_VALUE_USD_MINOR in USD, EUR converted at the ECB rate of that day (or the last
    one before it); with no rate it counts as high."""
    if cur == "USD":
        return amount_minor >= HIGH_VALUE_USD_MINOR
    rate = ctx.repo.usd_per_eur_on(conn, on)  # USD per EUR
    return rate is None or Decimal(amount_minor) * rate >= HIGH_VALUE_USD_MINOR


def known_keys(item: dict, allowed: tuple[str, ...], field: str) -> None:
    """Refuse a key the contract does not name (a misspelt key must never be ignored)."""
    for key in item:
        if key not in allowed:
            raise ValidationError(f"{field}.{key}", {"reason": "unknown_key"})


LINE_KEYS = ("payer", "usd", "debt_currency", "beneficiary", "eur")
EVIDENCE_KEYS = ("partner", "ves_amount", "ves_reference", "date")
ALLOCATION_KEYS = ("exchange", "amount")
DETAIL_KEYS = ("counterparty", "remember")


# --- exchanges -----------------------------------------------------------------------
def _line_inputs(ctx: Ctx, conn, lines) -> list[LineInput]:
    if not isinstance(lines, list) or not lines:
        raise ValidationError("lines")
    if len(lines) > MAX_LINE_POSITION + 1:
        raise ValidationError("lines", {"max": str(MAX_LINE_POSITION + 1)})
    out = []
    for i, ln in enumerate(lines):
        f = f"lines[{i}]"
        if not isinstance(ln, dict):
            raise ValidationError(f)
        known_keys(ln, LINE_KEYS, f)
        name = text(ln.get("payer"), f"{f}.payer")
        payer = OWNER if normalize_alias(name) in OWNER_WORDS else \
            counterparty(ctx, conn, name, f"{f}.payer").id
        usd = positive(ln.get("usd"), "USD", f"{f}.usd")
        debt = ln.get("debt_currency")
        eur = ln.get("eur")
        out.append(LineInput(
            payer, usd, None if debt is None else currency(debt, f"{f}.debt_currency"),
            text(ln.get("beneficiary"), f"{f}.beneficiary", required=False),
            None if eur is None else positive(eur, "EUR", f"{f}.eur")))
    return out


def _resolved_lines(ctx: Ctx, conn, lines) -> tuple[list[dict], list[dict]]:
    """(payload lines, echo lines) after ``validate_lines``; the payload keeps the resolved
    debt currency so the "yes" records exactly what the echo showed."""
    payload, echo = [], []
    for ln, cur in validate_lines(ctx.repo, conn, ctx.ws, _line_inputs(ctx, conn, lines)):
        owner = ln.payer_id == OWNER
        payload.append({"payer_id": ln.payer_id, "usd_minor": ln.usd_minor,
                        "debt_currency": None if owner else cur,
                        "beneficiary_note": ln.beneficiary_note,
                        "eur_override_minor": ln.eur_override_minor})
        echo.append(line_echo(ctx, conn, ln.payer_id, ln.usd_minor, None if owner else cur,
                              ln.eur_override_minor, ln.beneficiary_note))
    return payload, echo


def line_echo(ctx: Ctx, conn, payer_id: str, usd: int, cur: str | None, eur: int | None,
              note: str | None) -> dict:
    return {"payer": _label(ctx, conn, payer_id), "usd": format_minor(usd, "USD"),
            "debt_currency": cur, "eur": None if eur is None else format_minor(eur, "EUR"),
            "eur_pending": cur == "EUR" and eur is None, "note": note}


def _usd_total(lines: list[dict]) -> int:
    return sum(ln["usd_minor"] for ln in lines)


def exchange(ctx: Ctx, conn, total_usd, lines, evidence, delivered_on) -> Proposal:
    total = positive(total_usd, "USD", "total_usd")
    if evidence is not None and not isinstance(evidence, dict):
        raise ValidationError("evidence")
    ev = evidence or {}
    known_keys(ev, EVIDENCE_KEYS, "evidence")
    payload_lines, echo_lines = _resolved_lines(ctx, conn, lines)
    if _usd_total(payload_lines) != total:
        raise ValidationError("lines_total", {"total": format_minor(total, "USD"),
                                              "sum": format_minor(_usd_total(payload_lines),
                                                                  "USD")})
    partner = _partner(ctx, conn, ev.get("partner"))
    ves = ev.get("ves_amount")
    ves_minor = None if ves is None else positive(ves, "VES", "evidence.ves_amount")
    reference = text(ev.get("ves_reference"), "evidence.ves_reference", required=False)
    ves_hash = ctx.repo.hash_key(reference) if reference else None
    stated = not_future(ctx, day(delivered_on, "delivered_on"), "delivered_on")
    if stated is None:
        stated = not_future(ctx, day(ev.get("date"), "evidence.date"), "evidence.date")
    delivered = stated or ctx.now.date()
    same = ctx.repo.exchange_by_ves_hash(conn, ctx.ws, ves_hash) if ves_hash else None
    return Proposal("exchange", {
        "partner_id": partner.id, "total_usd_minor": total, "lines": payload_lines,
        "ves_amount_minor": ves_minor, "ves_reference_hash": ves_hash,
        "delivered_on": delivered.isoformat()}, {
        "type": "exchange", "total_usd": format_minor(total, "USD"),
        "delivered_on": delivered.isoformat(), "partner": partner.label,
        "ves": None if ves_minor is None else format_minor(ves_minor, "VES"),
        "lines": echo_lines}, duplicate_of=f"C{same.number}" if same else None,
        defaults=() if stated else ("delivered_on",))


def _partner(ctx: Ctx, conn, name) -> Counterparty:
    kinds = (CounterpartyKind.EXCHANGE_PARTNER,)
    if name is not None:
        return counterparty(ctx, conn, name, "evidence.partner", kinds)
    partners = [cp for cp in ctx.repo.list_counterparties(conn, ctx.ws)
                if cp.kind in kinds and cp.status == "ACTIVE"]
    if not partners:
        raise ValidationError("partner")
    if len(partners) > 1:
        raise Clarify("evidence.partner", [cp.label for cp in partners])
    return partners[0]


def correction(ctx: Ctx, conn, exchange_ref, lines, total_usd, reason) -> Proposal:
    ex = ctx.repo.exchange_by_ref(conn, ctx.ws, exchange_ref if isinstance(exchange_ref, str)
                                  else "")
    if ex is None:
        raise ValidationError("exchange")
    refuse_kept(ctx.repo, conn, ex.id)  # undo the pot move first (W<n>)
    why = text(reason, "reason")
    total = None if total_usd is None else positive(total_usd, "USD", "total_usd")
    payload_lines, echo_lines = _resolved_lines(ctx, conn, lines)
    new_total = _usd_total(payload_lines)
    if total is not None and total != new_total:
        raise ValidationError("lines_total", {"total": format_minor(total, "USD"),
                                              "sum": format_minor(new_total, "USD")})
    old = ctx.repo.current_lines(conn, ex.id)
    gifts = ctx.repo.effective_entries_for_refs(conn, ctx.ws, [ln.id for ln in old],
                                                (EntryKind.FORGIVE,))
    if gifts:  # reverse the forgiveness first (E<n>), then correct
        raise ValidationError("forgiven", {"entry": f"E{gifts[0].number}"})
    funding = ctx.repo.live_funding_for_exchange(conn, ex.id)
    before = [line_echo(ctx, conn, ln.payer_id, ln.usd_minor,
                        None if ln.payer_id == OWNER else ln.debt_currency,
                        ln.eur_override_minor, ln.beneficiary_note) for ln in old]
    return Proposal("correction", {  # "version"/"funding_id": what "before" shows (R42)
        "exchange_id": ex.id, "lines": payload_lines, "total_usd_minor": total, "reason": why,
        "version": max((ln.version for ln in old), default=0),
        "funding_id": funding.id if funding else None}, {
        "type": "correction", "exchange_ref": f"C{ex.number}",
        "delivered_on": ex.delivered_on.isoformat(),
        "funding_ref": f"F{funding.number}" if funding else None, "reason": why,
        "before": {"usd": format_minor(sum(ln.usd_minor for ln in old), "USD"), "lines": before},
        "after": {"usd": format_minor(new_total, "USD"), "lines": echo_lines}})


# --- receipts, held cash, forgiveness, openings ---------------------------------------
def receipt(ctx: Ctx, conn, payer, amount, cur, kind, received_on, description) -> Proposal:
    cur = currency(cur)
    minor = positive(amount, cur, "amount")
    name = kind.strip().upper().replace("-", "_").replace(" ", "_") \
        if isinstance(kind, str) else ""
    if name not in (ReceiptKind.CASH.value, ReceiptKind.IN_KIND.value):  # BANK: the matcher
        raise ValidationError("kind", {"allowed": "CASH, IN_KIND"})
    what = text(description, "description", required=name == ReceiptKind.IN_KIND.value) or ""
    cp = counterparty(ctx, conn, payer, "payer")
    stated = not_future(ctx, day(received_on, "received_on"), "received_on")
    on = stated or ctx.now.date()
    balance = ctx.repo.balance(conn, ctx.ws, cp.id, cur)
    person = cp.kind is CounterpartyKind.PERSON
    return Proposal("receipt", {
        "payer_id": cp.id, "amount_minor": minor, "currency": cur, "kind": name,
        "received_on": on.isoformat(), "description": what}, {
        "type": "receipt", "payer": cp.label, "amount": format_minor(minor, cur),
        "currency": cur, "kind": name, "received_on": on.isoformat(),
        "description": what or None,
        "balance": format_minor(balance, cur) if person else None,
        "balance_after": format_minor(balance - minor, cur) if person else None},
        high_value=usd_equivalent_is_high(ctx, conn, minor, cur, on),
        defaults=() if stated else ("received_on",))


def held_cash(ctx: Ctx, conn, name, amount, cur) -> dict:
    cur = currency(cur)
    minor = money(amount, cur, "amount")
    if minor < 0:
        raise ValidationError("amount", PLAIN)
    cp = counterparty(ctx, conn, name, "counterparty", (CounterpartyKind.PERSON,))
    return {"counterparty_id": cp.id, "currency": cur, "amount_minor": minor}


def forgive(ctx: Ctx, conn, target, amount, reason) -> Proposal:
    raw = text(target, "target")
    m = _EXCHANGE_TARGET.fullmatch(raw)
    name = m[2] if m else raw
    counterparty(ctx, conn, name, "target")  # an exact alias, or ask which one
    ref = f"{m[1].upper()}:{name}" if m else name
    why = text(reason, "reason")
    cur = forgive_preview(ctx.repo, conn, ctx.ws, ref, None)["currency"]
    minor = None if amount is None else positive(amount, cur, "amount")
    preview = forgive_preview(ctx.repo, conn, ctx.ws, ref, minor)
    total, parts = forgive_parts(ctx.repo, conn, ctx.ws, ref, minor)
    return Proposal("forgive", {  # "yes" forgives this amount over these items, or nothing
        "target_ref": ref, "amount_minor": total, "parts": [list(x) for x in parts],
        "reason": why}, {"type": "forgive", **preview, "reason": why})


def opening(ctx: Ctx, conn, name, amount, cur, basis, note) -> Proposal:
    cp = counterparty(ctx, conn, name, "counterparty")
    cur = currency(cur)
    minor = money(amount, cur, "amount")
    stated = basis.strip().upper() if isinstance(basis, str) else ""
    if stated not in (Opening.APPROXIMATE.value, Opening.CONFIRMED.value):
        raise ValidationError("basis", {"allowed": "APPROXIMATE, CONFIRMED"})
    why = text(note, "note")
    old = [e for e in ctx.repo.effective_entries_for_refs(
        conn, ctx.ws, [cp.id], (EntryKind.OPENING,)) if e.currency == cur]
    shown = "held" if cp.kind is CounterpartyKind.FUND else "amount"  # a fund: what you hold
    echo = {"type": "opening", "counterparty": cp.label, "currency": cur,
            shown: format_minor(minor, cur), "basis": stated, "note": why,
            "replaces": [f"E{e.number}" for e in old]}
    if cp.kind is CounterpartyKind.FUND:
        echo.update(_fund_flows(ctx, conn, cp, cur, minor, old))
    return Proposal("opening", {
        "counterparty_id": cp.id, "currency": cur, "amount_minor": minor, "basis": stated,
        "note": why, "replaces": [e.id for e in old]}, echo)


def _fund_flows(ctx: Ctx, conn, cp: Counterparty, cur: str, held: int, old) -> dict:
    """R62: a fund's opening is what it held before its flows, so the echo also says what
    went out and came in since (``since``: the first of them, ``None`` when there are none)
    and what it holds once they count (``held_after``, the debts view's figure)."""
    out, inn, since = ctx.repo.flows_since_creation(conn, ctx.ws, cp.id, cur)
    flows = ctx.repo.balance(conn, ctx.ws, cp.id, cur) - sum(e.amount_minor for e in old)
    return {"held_after": format_minor(held - flows, cur),
            "since": since.isoformat() if since and (out or inn) else None,
            "out_since": format_minor(out, cur), "in_since": format_minor(inn, cur)}


# --- counterparties ------------------------------------------------------------------
def taken_names(ctx: Ctx, conn) -> set[str]:
    """Every alias and label in use, normalised: names are unique in the workspace (R41)."""
    taken = {a for used in ctx.repo.alias_names(conn, ctx.ws).values() for a in used}
    return taken | {normalize_alias(cp.label)
                    for cp in ctx.repo.list_counterparties(conn, ctx.ws)}


def new_counterparty(ctx: Ctx, conn, label, kind, aliases, pay_currency, settles_to,
                     alert_below) -> Proposal:
    name = text(label, "label")
    try:
        cp_kind = CounterpartyKind(kind.strip().upper() if isinstance(kind, str) else "")
    except ValueError:
        raise ValidationError("kind", {"allowed": ", ".join(k.value for k in ANY_KIND)}) from None
    if aliases is not None and (not isinstance(aliases, list)
                                or not all(isinstance(a, str) for a in aliases)):
        raise ValidationError("aliases")
    names = list(dict.fromkeys([name, *(a.strip() for a in aliases or [])]))
    taken = taken_names(ctx, conn)
    for alias in names:  # the label is always an alias; aliases and labels are unique (R41)
        key = normalize_alias(alias)
        if not key or key in taken:
            raise ValidationError("aliases", {"alias": alias})
    person, fund = cp_kind is CounterpartyKind.PERSON, cp_kind is CounterpartyKind.FUND
    pay = None
    if pay_currency is not None:
        if not person:
            raise ValidationError("pay_currency")
        pay = currency(pay_currency, "pay_currency")
    where_id, where = _settles_to(ctx, conn, settles_to) if settles_to is not None else (None,
                                                                                         None)
    if where_id is not None and not (person or fund):
        raise ValidationError("settles_to")
    alert = None
    if alert_below is not None:
        if not fund:
            raise ValidationError("alert_below")
        alert = money(alert_below, "USD", "alert_below")
    return Proposal("counterparty", {
        "label": name, "kind": cp_kind.value, "aliases": names, "pay_currency": pay,
        "settles_to": where_id, "alert_below_minor": alert}, {
        "type": "counterparty", "label": name, "kind": cp_kind.value, "aliases": names,
        "pay_currency": pay, "settles_to": where,
        "alert_below": None if alert is None else format_minor(alert, "USD"),
        "opening": Opening.UNKNOWN.value if fund else None})


def account_labels(accounts: Sequence[Account]) -> dict[str, str]:
    """Account id -> its shown name, "Banco Uno EUR". Accounts that share institution and
    currency are shown with their type ("Banco Uno USD SAVINGS"), which names one of them."""
    names = [f"{a.institution} {a.currency}" for a in accounts]
    keys = [normalize_alias(name) for name in names]
    return {a.id: f"{name} {a.type.value}" if keys.count(key) > 1 else name
            for a, name, key in zip(accounts, names, keys)}


def place_names(accounts: Sequence[Account]) -> dict[str, str]:
    """Account id -> its name in the reads: the institution, or the shown name
    (``account_labels``) when another account has the same institution and currency."""
    labels = account_labels(accounts)
    return {a.id: a.institution if labels[a.id] == f"{a.institution} {a.currency}"
            else labels[a.id] for a in accounts}


def accounts_named(accounts: Sequence[Account], labels: dict[str, str], value) -> list[Account]:
    """The accounts ``value`` names: by institution, currency or both ("Banco Uno", "EUR",
    "Banco Uno EUR"), by institution and type ("Banco Uno SAVINGS"), or by shown name."""
    wanted = normalize_alias(value) if isinstance(value, str) else ""
    return [a for a in accounts if wanted and wanted in map(normalize_alias, (
        a.institution, a.currency, f"{a.institution} {a.currency}", labels[a.id],
        f"{a.institution} {a.type.value}"))]


def _settles_to(ctx: Ctx, conn, value, field: str = "settles_to") -> tuple[str, str]:
    """(stored value, shown name): ``CASH_ABROAD`` or the one workspace account that
    ``value`` names (``accounts_named``)."""
    wanted = normalize_alias(value) if isinstance(value, str) else ""
    if wanted.replace(" ", "_") == CASH_ABROAD.lower():
        return CASH_ABROAD, CASH_ABROAD
    accounts = ctx.repo.base.list_accounts(ctx.ws)
    labels = account_labels(accounts)
    found = accounts_named(accounts, labels, value)
    if len(found) == 1:
        return found[0].id, labels[found[0].id]
    raise Clarify(field, [*sorted(labels.values()), CASH_ABROAD])  # accounts come in id order


# --- reversal and reallocation ---------------------------------------------------------
def movement_echo(mv) -> dict:
    return {"date": (mv.booking_date or mv.value_date).isoformat(),
            "amount": format_minor(mv.amount_minor, mv.currency), "currency": mv.currency,
            "sender": sender_text(mv.counterparty_name, mv.remittance)}


def reversal(ctx: Ctx, conn, ref, reason) -> Proposal:
    raw, why = text(ref, "ref"), text(reason, "reason")
    if _PENDING.fullmatch(raw):
        return _reopen(ctx, conn, raw.upper(), why)
    if _UNDO.fullmatch(raw):
        return _unignore(ctx, conn, "U" + raw[1:].lower(), why)
    if _FACT.fullmatch(raw):
        return _fact(ctx, conn, raw.upper(), why)
    low = raw.lower()
    label = raw[5:] if low.startswith("rule:") else raw[:-5] if low.endswith(" rule") else None
    if label is None:
        raise ValidationError("ref")
    cp = counterparty(ctx, conn, label.strip(), "ref")
    rules = ctx.repo.live_rule_ids_for_counterparty(conn, ctx.ws, cp.id)
    if not rules:
        raise ValidationError("rule")
    return Proposal("reverse", {"target": "rules", "counterparty_id": cp.id, "rule_ids": rules,
                                "reason": why},
                    {"type": "reverse", "ref": f"{cp.label} rule", "what": "rule",
                     "counterparty": cp.label, "rules": len(rules), "reason": why},
                    high_value=True)


def _fact(ctx: Ctx, conn, ref: str, why: str) -> Proposal:
    repo, echo, high = ctx.repo, {"type": "reverse", "ref": ref, "reason": why}, False
    payload = {"target": "fact", "ref": ref, "reason": why}
    if ref[0] == "C":
        ex = repo.exchange_by_ref(conn, ctx.ws, ref)
        if ex is None:
            raise ValidationError("exchange")
        funding = repo.live_funding_for_exchange(conn, ex.id)
        if funding is not None:  # reverse the funding first
            raise ValidationError("funded", {"funding_ref": f"F{funding.number}"})
        refuse_kept(repo, conn, ex.id)
        usd = sum(ln.usd_minor for ln in repo.current_lines(conn, ex.id))
        echo.update(what="exchange", delivered_on=ex.delivered_on.isoformat(),
                    usd=format_minor(usd, "USD"))
    elif ref[0] == "F":
        f = repo.funding_by_ref(conn, ctx.ws, ref)
        if f is None:
            raise ValidationError("funding")
        exchanges = [repo.exchange_by_id(conn, ctx.ws, eid) for eid in f.exchange_ids]
        usd = sum(ln.usd_minor for eid in f.exchange_ids for ln in repo.current_lines(conn, eid))
        echo.update(what="funding", exchanges=[f"C{ex.number}" for ex in exchanges if ex],
                    eur=format_minor(f.eur_minor, "EUR"), usd=format_minor(usd, "USD"),
                    eur_per_usd=rate_text(implied_rate(f.eur_minor, usd)))
        # R60: the partner IBAN that an owner pick of its payments taught is forgotten too
        echo["forgets_partner_iban"] = bool(repo.identifiers_taught_by(conn, ctx.ws, f.id))
        high = True
    elif ref[0] == "R":
        rec = repo.receipt_by_ref(conn, ctx.ws, ref)
        if rec is None:
            raise ValidationError("receipt")
        payload["rule"] = receipt_rule(repo, conn, ctx.ws, ref) is not None
        echo.update(what="receipt", receipt_kind=rec.kind.value,
                    payer=_label(ctx, conn, rec.payer_id), currency=rec.currency,
                    amount=format_minor(rec.amount_minor, rec.currency),
                    received_on=rec.received_on.isoformat(), rule=payload["rule"])
        high = rec.kind is ReceiptKind.BANK
    elif ref[0] == "W":
        household = HouseholdRepository(repo)
        move = household.pot_move_by_ref(conn, ctx.ws, ref)
        if move is None:
            raise ValidationError("pot_move")
        ex = repo.exchange_by_id(conn, ctx.ws, move.exchange_id) if move.exchange_id else None
        echo.update(what="pot_move", move_kind=move.kind.value,
                    pot=_label(ctx, conn, move.pot_id), currency=move.currency,
                    amount=format_minor(move.amount_minor, move.currency),
                    moved_on=move.moved_on.isoformat(),
                    exchange_ref=f"C{ex.number}" if ex else None)
        payout = move.kind is PotMoveKind.PAYOUT
        if payout:
            echo.update(description=move.description,
                        frees_payments=len(household.link_ids(conn, ctx.ws, ref)))
        pot = repo.get_counterparty(conn, ctx.ws, move.pot_id)
        held = pot_holds(repo, conn, ctx.ws, pot, move.currency) if pot else None
        if held is not None:  # its opening is known: what it holds once this is undone
            echo.update(pot_after(held, move.amount_minor if payout else -move.amount_minor,
                                  move.currency))
        high = True
    elif ref[0] == "D":
        shown, payload["entries"] = undo_preview(repo, conn, ctx.ws, ref)
        echo.update(shown)
        high = True
    elif ref[0] == "T":  # only marks: nothing else changes, so never a high value
        trip, cost = named_trip(repo, conn, ctx.ws, ref)
        echo.update(what="trip_cost" if cost else "trip", trip=trip.name)
        if cost is not None:
            echo["word"] = cost.word
        else:
            payload["costs"] = live_costs(repo, conn, ctx.ws, ref)
            echo["frees_costs"] = len(payload["costs"])
    else:
        entry = repo.entry_by_ref(conn, ctx.ws, ref)
        if entry is None or entry.kind not in (EntryKind.OPENING, EntryKind.ADJUSTMENT,
                                               EntryKind.FORGIVE):
            raise ValidationError("entry", {"kind": entry.kind.value} if entry else {})
        cp = repo.get_counterparty(conn, ctx.ws, entry.counterparty_id)
        echo.update(what="entry", entry_kind=entry.kind.value,
                    counterparty=_label(ctx, conn, entry.counterparty_id),
                    currency=entry.currency)
        if entry.kind is EntryKind.OPENING and cp and cp.kind is CounterpartyKind.FUND:
            echo["held"] = format_minor(-entry.amount_minor, entry.currency)  # stored negative
        else:
            echo["amount"] = format_minor(entry.amount_minor, entry.currency)
    return Proposal("reverse", payload, echo, high_value=high)


def _reopen(ctx: Ctx, conn, code: str, why: str) -> Proposal:
    """Undo the owner's answer to ``P<n>``: an EXPLAIN_INCOMING (refusals as
    ``reopen_explain``), or a LINK_FUNDING / PREVIOUS_UNPAID answered "not an exchange"
    (R45). The payload keeps what the answer left, so "yes" undoes exactly that (R42)."""
    repo = ctx.repo
    item = repo.pending_by_code(conn, ctx.ws, code)
    if item is None or item.kind not in (PendingKind.EXPLAIN_INCOMING, PendingKind.LINK_FUNDING,
                                         PendingKind.PREVIOUS_UNPAID):
        raise CommandRefused({"ok": False, "error": "unknown_pending"})
    if item.resolved_at is None:
        raise CommandRefused({"ok": False, "error": "not_resolved"})
    if item.kind is not PendingKind.EXPLAIN_INCOMING:
        return _relink(ctx, conn, item, why)
    mv = repo.movement_current(conn, ctx.ws, item.payload.get("movement_id") or "")
    if mv is None or mv.amount_minor <= 0:
        raise CommandRefused({"ok": False, "error": "unknown_movement"})
    if (repo.live_funding_for_movement(conn, mv.id) is not None
            or repo.movement_link(conn, mv.id) is not None):  # tied to a W<n> or D<n>: undo it
        raise CommandRefused({"ok": False, "error": "already_linked"})
    rec = repo.live_receipt_for_movement(conn, mv.id)
    state = answer_state(repo, conn, ctx.ws, mv)
    return Proposal("reverse", {"target": "reopen", "code": item.code, "state": state,
                                "reason": why}, {
        "type": "reverse", "ref": item.code, "what": "answer", "movement": movement_echo(mv),
        "receipt_ref": f"R{rec.number}" if rec else None,
        "not_exchange": repo.movement_role(conn, mv.id) is MovementRoleKind.NOT_EXCHANGE,
        "rule": state["rule"], "reason": why}, high_value=rec is not None or state["rule"])


def _relink(ctx: Ctx, conn, item, why: str) -> Proposal:
    """A partner payment answered "not an exchange": "yes" revokes that role and links it
    again (asking LINK_FUNDING when needed)."""
    repo, answer = ctx.repo, item.resolution or ""
    if item.kind is PendingKind.LINK_FUNDING:
        mid = item.payload.get("movement_id") or ""
    else:  # PREVIOUS_UNPAID: the payment the owner picked
        mid = answer[2:] if answer.startswith("M:") else ""
    mv = repo.movement_current(conn, ctx.ws, mid) if mid else None
    if mv is not None and (repo.live_funding_for_movement(conn, mv.id) is not None
                           or repo.movement_link(conn, mv.id) is not None):
        raise CommandRefused({"ok": False, "error": "already_linked"})  # undo its F<n>, W<n>, D<n>
    if (answer != "NOT_EXCHANGE" or mv is None
            or repo.movement_role(conn, mv.id) is not MovementRoleKind.NOT_EXCHANGE):
        raise ValidationError("ref", {"reason": "nothing_to_undo"})
    root = repo.movement_root(conn, mv.id)
    return Proposal("reverse", {
        "target": "relink", "code": item.code, "movement_id": root,
        "role_ids": repo.live_role_ids_for_movement(conn, root), "reason": why}, {
        "type": "reverse", "ref": item.code, "what": "answer", "movement": movement_echo(mv),
        "not_exchange": True, "reason": why})


def _unignore(ctx: Ctx, conn, token: str, why: str) -> Proposal:
    match = next(((root, mv) for t, root, mv in ignored_movements(ctx.repo, conn, ctx.ws, ctx.now)
                  if t == token), None)
    if match is None:
        raise ValidationError("ref")
    root, mv = match
    key = incoming_key(ctx.repo, mv, True) if mv.amount_minor > 0 else None
    target = answer_rule_target(ctx.repo, conn, ctx.ws, key, None,
                                ctx.repo.movement_role(conn, root))
    rule = bool(target) and ctx.repo.rule_for(conn, ctx.ws, key) == target
    return Proposal("reverse", {
        "target": "unignore", "undo_ref": token,
        "role_ids": ctx.repo.live_role_ids_for_movement(conn, root), "rule": rule,
        "reason": why}, {
        "type": "reverse", "ref": token, "what": "not_exchange",
        "movement": movement_echo(mv), "rule": rule, "reason": why}, high_value=rule)


def reallocation(ctx: Ctx, conn, receipt_ref, allocations) -> Proposal:
    repo = ctx.repo
    rec = repo.receipt_by_ref(conn, ctx.ws, receipt_ref if isinstance(receipt_ref, str) else "")
    payer = repo.get_counterparty(conn, ctx.ws, rec.payer_id) if rec else None
    if rec is None or payer is None or payer.kind is not CounterpartyKind.PERSON:
        raise ValidationError("receipt")
    if not isinstance(allocations, list) or not allocations:
        raise ValidationError("allocations")
    cur = rec.currency
    current = repo.live_allocations_for_receipt(conn, ctx.ws, rec.id)
    free = {ol.line_id: ol.outstanding_minor
            for ol in repo.open_lines(conn, ctx.ws, payer.id, cur)}
    for a in current:  # what each item owes once this receipt's allocations are undone
        free[a.line_id] = free.get(a.line_id, 0) + a.amount_minor
    parts: list[list] = []
    after = []
    for i, item in enumerate(allocations):
        f = f"allocations[{i}]"
        if not isinstance(item, dict):
            raise ValidationError(f)
        known_keys(item, ALLOCATION_KEYS, f)
        name = text(item.get("exchange"), f"{f}.exchange")
        ids = _items(ctx, conn, rec, name)
        if not ids:
            raise ValidationError(f"{f}.exchange", {"item": name})
        amount = positive(item.get("amount"), cur, f"{f}.amount")
        shown = item_ref(repo, conn, ctx.ws, ids[0])
        room = sum(free.get(x, 0) for x in ids)
        if amount > room:
            raise ValidationError(f"{f}.amount", {"item": shown, "outstanding":
                                                  format_minor(room, cur),
                                                  "amount": format_minor(amount, cur)})
        left = amount
        for x in ids:  # a payer's several lines on one exchange fill in position order
            take = min(left, free.get(x, 0))
            if take > 0:
                parts.append([x, take])
                free[x] -= take
                left -= take
        after.append({"item": shown, "amount": format_minor(amount, cur)})
    total = sum(p[1] for p in parts)
    if total > rec.amount_minor:
        raise ValidationError("allocations", {"amount": format_minor(rec.amount_minor, cur),
                                              "total": format_minor(total, cur)})
    return Proposal("reallocate", {"receipt_id": rec.id, "parts": parts,
                                   "before": [a.id for a in current]}, {
        "type": "reallocate", "receipt_ref": f"R{rec.number}", "payer": payer.label,
        "currency": cur, "amount": format_minor(rec.amount_minor, cur),
        "before": [{"item": item_ref(repo, conn, ctx.ws, a.line_id),
                    "amount": format_minor(a.amount_minor, cur)} for a in current],
        "after": after, "credit": format_minor(rec.amount_minor - total, cur)})


def _items(ctx: Ctx, conn, rec, name: str) -> list[str]:
    """Open-item ids of the receipt's payer and currency named ``C<n>`` or ``opening``/``E<n>``."""
    repo = ctx.repo
    if normalize_alias(name) == "opening" or name.upper().startswith("E"):
        return [e.id for e in repo.effective_entries_for_refs(conn, ctx.ws, [rec.payer_id],
                                                              (EntryKind.OPENING,))
                if e.currency == rec.currency and e.amount_minor > 0
                and (name.upper() == f"E{e.number}" or normalize_alias(name) == "opening")]
    ex = repo.exchange_by_ref(conn, ctx.ws, name)
    if ex is None:
        return []
    return [ln.id for ln in repo.current_lines(conn, ex.id)
            if ln.payer_id == rec.payer_id and ln.debt_currency == rec.currency]
