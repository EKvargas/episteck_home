"""Effects of the receivables commands: one per command type (spec §8.1).

An effect runs inside ``FinanceRepository.run_command``, so its writes and the ``command_log``
row commit in ONE transaction and an exception leaves neither (E14). Payloads hold ids and
minor units that ``proposals`` validated; the domain functions validate again because the
data may have changed between the proposal and the owner's "yes". Where an effect would
resolve something at "yes" (what to forgive, which rules, roles or receipt to undo), the
payload holds what the owner was shown, and a different state now refuses with
``changed()``: "yes" executes exactly what the echo showed (R42). A refusal that must leave
no trace raises ``CommandRefused``. Results carry refs, labels and formatted amounts only.
"""
from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, timedelta

from .. import domain
from ..dashboard.convert import rate_book
from ..money import format_minor
from ..movements.views import trip_line
from ..store.household_repo import HouseholdRepository
from ..store.receivables_repo import DuplicateAlias, ReceivablesRepository
from .corrections import correct_exchange, forgive_all, record_opening, reverse
from .explain import answer_rule_target, ask_explain_incoming, incoming_key
from .funding import ask_link_funding, try_link
from .household_model import DebtDirection, DebtEntryKind, OtherDebt, TripCostKind
from .ledger import Evidence, LineInput, ValidationError, record_exchange
from .links import own_accounts
from .matcher import close_settled_questions, reopen_explain, unhide
from .model import (
    Counterparty, CounterpartyKind, EntryKind, MovementRoleKind, Opening, Receipt, ReceiptKind,
    Verification,
)
from .other_debts import add_entry, live_entries, record_debt
from .pending import PendingQueue
from .pots import check_keep, keep_exchange, pay_out, pot_holds
from .receipts import held_cash_shown, mark_held_cash, reallocate, record_receipt
from .trips import add_costs, live_costs

IGNORED_LOOKBACK = timedelta(days=60)


def changed() -> ValidationError:
    """What the owner was shown no longer holds; nothing is written (R42)."""
    return ValidationError("target", {"reason": "changed"})


class CommandRefused(Exception):
    """A refusal to return as is; raising it rolls the transaction back (nothing logged)."""

    def __init__(self, result: dict) -> None:
        super().__init__(result.get("error", "refused"))
        self.result = result


@dataclass(frozen=True)
class Ctx:
    repo: ReceivablesRepository
    ws: str
    queue: PendingQueue
    now: datetime
    actor: str  # who asks, proposes or says "yes": without it no account is their own
    description_rules: bool = False
    default_help: str | None = None


# --- refs instead of ids -------------------------------------------------------------
def item_ref(repo: ReceivablesRepository, conn, ws: str, item_id: str) -> str | None:
    """An open item's public name: ``C<n>`` for an exchange line, ``E<n>`` for an opening."""
    found = repo.line_with_exchange(conn, ws, item_id)
    if found is not None:
        return f"C{found[1].number}"
    entry = repo.entry_by_id(conn, ws, item_id)
    return f"E{entry.number}" if entry else None


def allocation_rows(repo: ReceivablesRepository, conn, ws: str, rec: Receipt) -> list[dict]:
    return [{"item": item_ref(repo, conn, ws, a.line_id),
             "amount": format_minor(a.amount_minor, rec.currency), "method": a.method.value}
            for a in repo.live_allocations_for_receipt(conn, ws, rec.id)]


def undo_token(repo: ReceivablesRepository, root: str) -> str:
    """Opaque, stable handle of a movement the owner may un-ignore (never its id)."""
    return "U" + repo.hash_key(f"undo:{root}")[:10]


def ignored_movements(repo: ReceivablesRepository, conn, ws: str,
                      now: datetime) -> list[tuple[str, str, domain.Movement]]:
    """Movements with a live NOT_EXCHANGE role (incoming ones also PARTNER_SIDE) from the
    last 60 days, newest first, as
    ``(undo token, root id, current movement)``: incoming ones, and outgoing EUR payments to
    a partner IBAN (a LINK_FUNDING answered "not an exchange", R45). One tied to a pot payout
    or another debt since is no longer ignored."""
    since, partners = now.date() - IGNORED_LOOKBACK, repo.partner_hashes(conn, ws)
    found = []
    roots = [*repo.roots_with_role(conn, ws, MovementRoleKind.NOT_EXCHANGE),
             *repo.roots_with_role(conn, ws, MovementRoleKind.PARTNER_SIDE)]
    for root in roots:
        mv = repo.movement_current(conn, ws, root)
        day = (mv.booking_date or mv.value_date) if mv else None
        if (mv is None or day is None or day < since
                or repo.movement_link(conn, root) is not None):
            continue
        if mv.amount_minor > 0 or (mv.currency == "EUR" and mv.amount_minor < 0
                                   and mv.counterparty_iban_hash in partners):
            found.append((undo_token(repo, root), root, mv))
    return sorted(found, key=lambda t: t[2].booking_date or t[2].value_date, reverse=True)


def answer_state(repo: ReceivablesRepository, conn, ws: str, mv: domain.Movement) -> dict:
    """What undoing the answer about ``mv`` would undo: its live receipt, its live roles, and
    whether the live payer rule for its key still says what the answer said."""
    rec = repo.live_receipt_for_movement(conn, mv.id)
    key = incoming_key(repo, mv, True) if mv.amount_minor > 0 else None
    target = answer_rule_target(repo, conn, ws, key, rec.payer_id if rec else None,
                                repo.movement_role(conn, mv.id))
    rule = bool(target) and repo.rule_for(conn, ws, key) == target
    return {"receipt_id": rec.id if rec else None,
            "role_ids": repo.live_role_ids_for_movement(conn, mv.id), "rule": rule}


def receipt_rule(repo: ReceivablesRepository, conn, ws: str, ref: str) -> str | None:
    """The payer-rule key behind a live BANK receipt ``R<n>``: the live rule for its movement
    still names its payer. ``None`` otherwise."""
    rec = repo.receipt_by_ref(conn, ws, ref)
    if rec is None or rec.kind is not ReceiptKind.BANK or rec.movement_id is None:
        return None
    mv = repo.movement_current(conn, ws, rec.movement_id)
    key = incoming_key(repo, mv, True) if mv else None  # True: as reopen_explain does
    return key if key and repo.rule_for(conn, ws, key) == rec.payer_id else None


def _revoke_rules(ctx: Ctx, conn, key: str, target: str, reason: str) -> int:
    """Revokes the newest live rules for ``key`` while they still say ``target``."""
    count = 0
    while ctx.repo.rule_for(conn, ctx.ws, key) == target:
        ctx.repo.revoke(conn, ctx.ws, "payer_rule", ctx.repo.live_rule_ids(conn, ctx.ws, key)[-1],
                        reason, ctx.now)
        count += 1
    return count


# --- effects -------------------------------------------------------------------------
def _lines(raw: list[dict]) -> list[LineInput]:
    return [LineInput(ln["payer_id"], ln["usd_minor"], ln["debt_currency"],
                      ln["beneficiary_note"], ln["eur_override_minor"]) for ln in raw]


def _exchange(ctx: Ctx, conn, p: dict) -> dict:
    ev = Evidence(p["ves_amount_minor"], None, date.fromisoformat(p["delivered_on"]),
                  ves_reference_hash=p["ves_reference_hash"])
    ex = record_exchange(ctx.repo, conn, ctx.ws, partner_id=p["partner_id"],
                         total_usd_minor=p["total_usd_minor"], lines=_lines(p["lines"]),
                         evidence=ev, now=ctx.now)
    return {"ok": True, "status": "recorded", "exchange_ref": f"C{ex.number}",
            "delivered_on": ex.delivered_on.isoformat(),
            "usd": format_minor(ex.total_usd_minor, "USD")}


def _receipt(ctx: Ctx, conn, p: dict) -> dict:
    rec = record_receipt(ctx.repo, conn, ctx.ws, kind=ReceiptKind(p["kind"]),
                         payer_id=p["payer_id"], currency=p["currency"],
                         amount_minor=p["amount_minor"],
                         received_on=date.fromisoformat(p["received_on"]),
                         verification=Verification.OWNER_CONFIRMED,
                         description=p["description"], queue=ctx.queue, now=ctx.now)
    return {"ok": True, "status": "recorded", "receipt_ref": f"R{rec.number}",
            "currency": rec.currency, "amount": format_minor(rec.amount_minor, rec.currency)}


def _correction(ctx: Ctx, conn, p: dict) -> dict:
    lines = ctx.repo.current_lines(conn, p["exchange_id"])
    funding = ctx.repo.live_funding_for_exchange(conn, p["exchange_id"])
    if (max((ln.version for ln in lines), default=0), funding.id if funding else None) != (
            p["version"], p["funding_id"]):  # corrected or paid since the echo
        raise changed()
    if ctx.repo.exchange_pot_ref(conn, p["exchange_id"]) is not None:  # or kept in a pot
        raise changed()
    ex = correct_exchange(ctx.repo, conn, ctx.ws, p["exchange_id"], _lines(p["lines"]),
                          p["total_usd_minor"], p["reason"], ctx.now, queue=ctx.queue)
    usd = sum(ln.usd_minor for ln in ctx.repo.current_lines(conn, ex.id))
    return {"ok": True, "status": "corrected", "exchange_ref": f"C{ex.number}",
            "usd": format_minor(usd, "USD")}


def _forgive(ctx: Ctx, conn, p: dict) -> dict:
    written = forgive_all(ctx.repo, conn, ctx.ws, p["target_ref"], p["amount_minor"],
                          p["reason"], ctx.now, expect=p["parts"])
    cur = written[0].currency
    return {"ok": True, "status": "forgiven", "currency": cur,
            "amount": format_minor(-sum(e.amount_minor for e in written), cur),
            "entries": [f"E{e.number}" for e in written]}


def _opening(ctx: Ctx, conn, p: dict) -> dict:
    stated = [e.id for e in ctx.repo.effective_entries_for_refs(
        conn, ctx.ws, [p["counterparty_id"]], (EntryKind.OPENING,)) if e.currency == p["currency"]]
    if stated != p["replaces"]:  # the echo named the openings this one replaces
        raise changed()
    entry = record_opening(ctx.repo, conn, ctx.ws, p["counterparty_id"], p["currency"],
                           p["amount_minor"], Opening(p["basis"]), p["note"], ctx.now,
                           queue=ctx.queue)
    return {"ok": True, "status": "recorded", "entry_ref": f"E{entry.number}"}


def _counterparty(ctx: Ctx, conn, p: dict) -> dict:
    kind = CounterpartyKind(p["kind"])
    cp = Counterparty(uuid.uuid4().hex, ctx.ws, kind, p["label"], "ACTIVE", p["pay_currency"],
                      p["settles_to"], Opening.UNKNOWN if kind is CounterpartyKind.FUND else None,
                      p["alert_below_minor"])
    ctx.repo.insert_counterparty(conn, cp, p["aliases"])
    return {"ok": True, "status": "created", "counterparty": cp.label, "kind": kind.value}


def _reverse(ctx: Ctx, conn, p: dict) -> dict:
    repo, target, reason = ctx.repo, p["target"], p["reason"]
    if target == "reopen":  # undo the answer to an EXPLAIN_INCOMING
        item = repo.pending_by_code(conn, ctx.ws, p["code"])
        mv = repo.movement_current(conn, ctx.ws, (item.payload.get("movement_id") or "")
                                   if item else "")
        if mv is not None and answer_state(repo, conn, ctx.ws, mv) != p["state"]:
            raise changed()
        out = reopen_explain(repo, conn, ctx.ws, p["code"], ctx.queue, ctx.now)
        if not out["ok"]:
            raise CommandRefused(out)
        return {**out, "ref": p["code"]}
    if target == "relink":  # undo "not an exchange" answered to a LINK_FUNDING
        return {**_relink(ctx, conn, p["movement_id"], p["role_ids"], reason), "ref": p["code"]}
    if target == "unignore":
        return _unignore(ctx, conn, p, reason)
    if target == "rules":
        return _reverse_rules(ctx, conn, p["counterparty_id"], p["rule_ids"], reason)
    if "entries" in p and live_entries(repo, conn, ctx.ws, p["ref"]) != p["entries"]:
        raise changed()  # the echo showed what is left of that debt and what goes with it
    if "costs" in p and live_costs(repo, conn, ctx.ws, p["ref"]) != p["costs"]:
        raise changed()  # the echo said how many costs of that trip it frees
    key = receipt_rule(repo, conn, ctx.ws, p["ref"])
    if "rule" in p and bool(key) != p["rule"]:  # the echo said whether a rule goes too
        raise changed()
    payer = repo.receipt_by_ref(conn, ctx.ws, p["ref"]).payer_id if key else None
    out = reverse(repo, conn, ctx.ws, p["ref"], reason, ctx.queue, ctx.now)
    if key:  # the rule that recorded it would record the next one the same way
        out["rules_revoked"] = _revoke_rules(ctx, conn, key, payer, reason)
    return out


def _reverse_rules(ctx: Ctx, conn, cp_id: str, rule_ids: list[str], reason: str) -> dict:
    """Revokes exactly the payer rules the owner was shown for that counterparty."""
    if ctx.repo.live_rule_ids_for_counterparty(conn, ctx.ws, cp_id) != rule_ids:
        raise changed()
    for rule_id in rule_ids:
        ctx.repo.revoke(conn, ctx.ws, "payer_rule", rule_id, reason, ctx.now)
    return {"ok": True, "status": "reversed", "rules": len(rule_ids)}


def _relink(ctx: Ctx, conn, root: str, role_ids: list[str], reason: str) -> dict:
    """Undoes "not an exchange" on a partner payment (R45): revokes the roles the owner was
    shown and links the payment again (``try_link``); when it fits several exchanges or none,
    LINK_FUNDING asks again."""
    repo = ctx.repo
    if (not role_ids or repo.live_role_ids_for_movement(conn, root) != role_ids
            or repo.movement_link(conn, root) is not None):  # tied to a payout or debt since
        raise changed()
    for role_id in role_ids:
        repo.revoke(conn, ctx.ws, "movement_role", role_id, reason, ctx.now)
    mv = repo.movement_current(conn, ctx.ws, root)
    if mv is None:
        raise ValidationError("movement")
    question = None
    if try_link(repo, conn, ctx.ws, mv, ctx.queue, ctx.now) in ("AMBIGUOUS", "WAITING"):
        question = ask_link_funding(repo, conn, ctx.ws, root, ctx.queue).code
    funding = repo.live_funding_for_movement(conn, root)
    return {"ok": True, "status": "reopened", "question": question, "also_asked": [],
            "funding_ref": f"F{funding.number}" if funding else None}


def _unignore(ctx: Ctx, conn, p: dict, reason: str) -> dict:
    """Undoes a NOT_EXCHANGE (or PARTNER_SIDE) role from the ignored list. An incoming payment:
    with the IGNORE (or partner) rule that wrote it and the other roles that rule wrote on
    its own (R36), then EXPLAIN_INCOMING asks again. An outgoing partner payment: ``_relink`` (R45)."""
    repo = ctx.repo
    match = next(((root, mv) for t, root, mv in ignored_movements(repo, conn, ctx.ws, ctx.now)
                  if t == p["undo_ref"]), None)
    if match is None:
        raise changed()
    root, mv = match
    if mv.amount_minor < 0:
        return {**_relink(ctx, conn, root, p["role_ids"], reason), "rules_revoked": 0}
    key = incoming_key(repo, mv, True)
    role = repo.movement_role(conn, root)
    target = answer_rule_target(repo, conn, ctx.ws, key, None, role)
    rule = bool(target) and repo.rule_for(conn, ctx.ws, key) == target
    if repo.live_role_ids_for_movement(conn, root) != p["role_ids"] or rule != p["rule"]:
        raise changed()
    for role_id in p["role_ids"]:
        repo.revoke(conn, ctx.ws, "movement_role", role_id, reason, ctx.now)
    revoked = _revoke_rules(ctx, conn, key, target, reason) if target else 0
    question = ask_explain_incoming(repo, conn, ctx.ws, mv, ctx.queue).code
    also = (unhide(repo, conn, ctx.ws, key, mv.id, ctx.queue, ctx.now, role)
            if revoked else [])
    return {"ok": True, "status": "reopened", "question": question, "also_asked": also,
            "rules_revoked": revoked}


def _reallocate(ctx: Ctx, conn, p: dict) -> dict:
    repo = ctx.repo
    if [a.id for a in repo.live_allocations_for_receipt(conn, ctx.ws, p["receipt_id"])] != \
            p["before"]:  # the echo showed what is moved away
        raise changed()
    try:
        reallocate(repo, conn, ctx.ws, p["receipt_id"], [tuple(x) for x in p["parts"]], ctx.now)
    except ValidationError as exc:  # name the item, never the line id
        detail = dict(exc.detail)
        if "line" in detail:
            detail["item"] = item_ref(repo, conn, ctx.ws, detail.pop("line"))
        field = "allocations" if exc.field == "parts" else exc.field
        raise ValidationError(field, detail) from None
    rec = repo.receipt_by_id(conn, ctx.ws, p["receipt_id"])
    return {"ok": True, "status": "reallocated", "receipt_ref": f"R{rec.number}",
            "allocations": allocation_rows(repo, conn, ctx.ws, rec)}


def _held_cash(ctx: Ctx, conn, p: dict) -> dict:
    cur = p["currency"]
    mark_held_cash(ctx.repo, conn, ctx.ws, p["counterparty_id"], cur, p["amount_minor"], ctx.now)
    shown = held_cash_shown(ctx.repo, conn, ctx.ws, p["counterparty_id"], cur)
    cp = ctx.repo.get_counterparty(conn, ctx.ws, p["counterparty_id"])
    return {"ok": True, "status": "recorded", "counterparty": cp.label, "currency": cur,
            "amount": format_minor(p["amount_minor"], cur),
            "shown": None if shown is None else format_minor(shown, cur)}


def _keep_in_pot(ctx: Ctx, conn, p: dict) -> dict:
    repo = ctx.repo
    ex = repo.exchange_by_id(conn, ctx.ws, p["exchange_id"])
    if ex is None or check_keep(repo, conn, ctx.ws, ex) != p["usd_minor"]:
        raise changed()  # reversed or corrected since the echo
    pot_id = p["pot_id"] or _new_pot(ctx, conn, p["new_label"], p["settles_to"])
    move = keep_exchange(repo, conn, ctx.ws, ex.id, pot_id, date.fromisoformat(p["moved_on"]),
                         ctx.queue, ctx.now)
    pot = repo.get_counterparty(conn, ctx.ws, pot_id)
    held = pot_holds(repo, conn, ctx.ws, pot, move.currency)
    return {"ok": True, "ref": f"W{move.number}", "exchange_ref": f"C{ex.number}",
            "pot": pot.label, "amount": format_minor(move.amount_minor, move.currency),
            "currency": move.currency,
            "pot_balance": None if held is None else format_minor(held, move.currency)}


def _as_shown(ctx: Ctx, conn, root: str | None, minor: int | None) -> None:
    """Refuses a bank payment that posted with another amount since the echo."""
    if root is not None:
        mv = ctx.repo.movement_current(conn, ctx.ws, root)
        if mv is None or mv.amount_minor != minor:
            raise changed()


def _pay_from_pot(ctx: Ctx, conn, p: dict) -> dict:
    repo, root, cur = ctx.repo, p["movement_id"], p["currency"]
    _as_shown(ctx, conn, root, p["movement_minor"])
    move = pay_out(repo, conn, ctx.ws, p["pot_id"], cur, p["amount_minor"],
                   date.fromisoformat(p["moved_on"]), p["description"], root, ctx.queue, ctx.now)
    pot = repo.get_counterparty(conn, ctx.ws, move.pot_id)
    held = pot_holds(repo, conn, ctx.ws, pot, cur)
    return {"ok": True, "ref": f"W{move.number}", "pot": pot.label,
            "amount": format_minor(move.amount_minor, cur), "currency": cur,
            "paid_on": move.moved_on.isoformat(),
            "pot_balance": None if held is None else format_minor(held, cur)}


def _other_debt(ctx: Ctx, conn, p: dict) -> dict:
    for root, minor in p["payments"]:
        _as_shown(ctx, conn, root, minor)
    debt = record_debt(ctx.repo, conn, ctx.ws, OtherDebt(
        uuid.uuid4().hex, ctx.ws, 0, DebtDirection(p["direction"]), p["label"],
        p["counterparty_id"], p["currency"], p["amount_minor"],
        date.fromisoformat(p["started_on"]), p["monthly_minor"],
        date.fromisoformat(p["ends_on"]) if p["ends_on"] else None, p["note"], ctx.now),
        [root for root, _ in p["payments"]], ctx.queue)
    return {"ok": True, "status": "recorded", "ref": f"D{debt.number}",
            "counterparty": debt.label, "direction": debt.direction.value,
            "amount": format_minor(debt.amount_minor, debt.currency), "currency": debt.currency}


def _other_debt_entry(ctx: Ctx, conn, p: dict) -> dict:
    household = HouseholdRepository(ctx.repo)
    debt = household.debt_by_id(conn, ctx.ws, p["debt_id"])
    if debt is None:  # undone since the echo
        raise changed()
    if p["left_minor"] is not None and household.debt_left(conn, debt) != p["left_minor"]:
        raise changed()  # a correction is a difference with what was left then
    _as_shown(ctx, conn, p["movement_id"], p["movement_minor"])
    entry = add_entry(ctx.repo, conn, ctx.ws, debt.id, DebtEntryKind(p["kind"]),
                      p["change_minor"], date.fromisoformat(p["on"]), p["note"],
                      p["movement_id"], ctx.queue, ctx.now)
    return {"ok": True, "status": "recorded", "ref": f"D{debt.number}-{entry.number}",
            "debt_ref": f"D{debt.number}", "counterparty": debt.label,
            "currency": debt.currency,
            "left": format_minor(household.debt_left(conn, debt), debt.currency)}


def _trip_costs(ctx: Ctx, conn, p: dict) -> dict:
    # lazy: both import ``proposals``, which imports this module
    from ..movements.trips import trip_views
    from .trip_proposals import free_name, own_part, own_payment

    repo = ctx.repo
    if p["trip_id"] is None:
        free_name(ctx, conn, p["name"])
    elif HouseholdRepository(repo).trip_by_id(conn, ctx.ws, p["trip_id"]) is None:
        raise changed()  # undone since the echo
    for root, minor, _word in p["payments"]:
        _as_shown(ctx, conn, root, minor)
        own_payment(ctx, conn, root)
    for exchange_id, usd in p["exchanges"]:
        if own_part(ctx, conn, exchange_id) != usd:
            raise changed()
    trip, costs = add_costs(repo, conn, ctx.ws, p["trip_id"], p["name"], [
        *((TripCostKind.PAYMENT, root, word) for root, _minor, word in p["payments"]),
        *((TripCostKind.EXCHANGE, exchange_id, "") for exchange_id, _usd in p["exchanges"])],
        ctx.now)
    views = trip_views(repo, conn, ctx.ws,
                       own_accounts(repo.base.list_accounts(ctx.ws), ctx.actor), ctx.now.date(),
                       rate_book(repo.base.fx_rates), description_rules=ctx.description_rules,
                       default_help=ctx.default_help)
    line = next(trip_line(view) for view in views if view.trip.id == trip.id)
    return {"ok": True, "status": "recorded", "ref": line["ref"], "trip": line["name"],
            "costs": [f"{line['ref']}-{cost.number}" for cost in costs],
            "total_eur": line["total_eur"], "missing": line["missing"]}


def _pot_place(ctx: Ctx, conn, p: dict) -> dict:
    pot = ctx.repo.get_counterparty(conn, ctx.ws, p["pot_id"])
    if pot is None or pot.settles_to != p["replaces"]:  # the echo said where it was
        raise changed()
    ctx.repo.set_settles_to(conn, ctx.ws, pot.id, p["settles_to"])
    return {"ok": True, "status": "updated", "pot": pot.label, "place": p["place"]}


def _new_pot(ctx: Ctx, conn, label: str, settles_to: str | None) -> str:
    """A fund that starts empty and known: no OPENING entry, its balance is its moves."""
    pot = Counterparty(uuid.uuid4().hex, ctx.ws, CounterpartyKind.FUND, label, "ACTIVE",
                       settles_to=settles_to, opening=Opening.CONFIRMED)
    try:
        ctx.repo.insert_counterparty(conn, pot, [label])
    except DuplicateAlias:  # the name was taken since the echo
        raise ValidationError("pot", {"reason": "exists"}) from None
    return pot.id


EFFECTS: dict[str, Callable[[Ctx, object, dict], dict]] = {
    "exchange": _exchange, "receipt": _receipt, "correction": _correction,
    "forgive": _forgive, "opening": _opening, "counterparty": _counterparty,
    "reverse": _reverse, "reallocate": _reallocate, "held_cash": _held_cash,
    "keep_in_pot": _keep_in_pot, "pay_from_pot": _pay_from_pot, "pot_place": _pot_place,
    "other_debt": _other_debt, "other_debt_entry": _other_debt_entry, "trip_costs": _trip_costs,
}


def execute(ctx: Ctx, conn, command: str, payload: dict) -> dict:
    """Runs one command's effect, then closes the questions it may have answered (R32)."""
    result = EFFECTS[command](ctx, conn, payload)
    close_settled_questions(ctx.repo, conn, ctx.ws, ctx.queue)
    return result
