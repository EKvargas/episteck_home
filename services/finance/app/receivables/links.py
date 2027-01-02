"""Bank movements tied to a fact of the household ledger: a payout ``W<n>``, a debt ``D<n>`` or
an entry of it ``D<n>-<k>``.

A tied movement no longer counts as the owner's own income or spending. A movement has one
use: it backs a funding, or a receipt, or it is tied to one ref. The database does not enforce
that, so every writer goes through ``link``. The caller owns the transaction.

A payment that went out may be tied while PENDING; if it posts with another amount, a notice
says so and what was recorded stays (``tell_changed``). One that came in is tied only once
BOOKED, as the matcher counts it (R58).
"""
from __future__ import annotations

from collections.abc import Sequence
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING

from ..domain import Account, Movement, MovementStatus
from ..money import format_minor
from ..movements.model import movement_day
from ..movements.text import display_text, fold, matches, sender_key
from ..store.household_repo import HouseholdRepository
from ..store.receivables_repo import ReceivablesRepository
from .explain import (
    ask_explain_incoming, is_own_transfer, is_unsettled, is_watched_credit,
)
from .funding import ask_link_funding
from .ledger import ValidationError
from .model import PendingKind
from .pending import AUTO_RESOLUTION, PendingQueue

if TYPE_CHECKING:
    from .commands import Ctx

DAY_WINDOW = timedelta(days=3)  # the day the owner states against the bank's
PAYMENT_KEYS = ("date", "amount", "account", "text")
QUESTIONS = (PendingKind.LINK_FUNDING, PendingKind.EXPLAIN_INCOMING)  # what a movement was


def _used_by(repo: ReceivablesRepository, conn, movement_id: str) -> str | None:
    """The one use of a movement (root-aware): ``F<n>``, ``R<n>`` or the ref it is tied to."""
    funding = repo.live_funding_for_movement(conn, movement_id)
    receipt = repo.live_receipt_for_movement(conn, movement_id)
    return (f"F{funding.number}" if funding else f"R{receipt.number}" if receipt
            else repo.movement_link(conn, movement_id))


def _awaits_posting(mv: Movement) -> bool:
    """Money coming in that the bank still has as PENDING: it may post as another movement, or
    never."""
    return mv.amount_minor > 0 and mv.status is not MovementStatus.BOOKED


def refuse_used(repo: ReceivablesRepository, conn, ws: str, movement_id: str) -> None:
    """A movement that already backs a funding or a receipt, or is tied to another ref, cannot
    be tied again: the refusal names what to undo first. Nor can one that came in and has not
    posted."""
    mv = repo.movement_current(conn, ws, movement_id)
    if mv is None:
        raise ValidationError("payment", {"reason": "not_found"})
    if _awaits_posting(mv):
        raise ValidationError("payment", {"reason": "pending"})
    ref = _used_by(repo, conn, movement_id)
    if ref is not None:
        raise ValidationError("payment", {"reason": "already_used", "ref": ref})


def _payee_and_text(mv: Movement) -> list[str]:
    """What the owner sees of a movement, uncut: digit-bearing words dropped, so never an IBAN
    or a reference number. "-" when nothing is left, so that an answer can still name it."""
    parts = sender_key(mv.counterparty_name, mv.remittance), display_text(mv.remittance, None)
    return [part for part in parts if part] or ["-"]


def _shown(mv: Movement) -> str:
    return fold(" ".join(_payee_and_text(mv)))


def _narrow(repo: ReceivablesRepository, conn, found: list[Movement], on: date,
            said: str | None) -> list[Movement]:
    """The matches worth asking about: those of the exact day before the rest, then the free
    ones before the used ones. Between payments of one day and account, one that shows exactly
    ``said`` goes before those that only contain it. Then one for each group that reads the
    same (day, account, amount, payee and text): the first by root id, so it stays the same
    when one of them posts."""
    found = [mv for mv in found if movement_day(mv) == on] or found
    found = [mv for mv in found if _used_by(repo, conn, mv.id) is None] or found
    exact = {(movement_day(mv), mv.account_id) for mv in found if _shown(mv) == said}
    found = [mv for mv in found
             if _shown(mv) == said or (movement_day(mv), mv.account_id) not in exact]
    first: dict[tuple, str] = {}
    for mv in sorted(found, key=lambda mv: repo.movement_root(conn, mv.id)):
        first.setdefault((movement_day(mv), mv.account_id, mv.amount_minor, _shown(mv)), mv.id)
    return [mv for mv in found if mv.id in first.values()]


def _lines(found: Sequence[Movement], labels: dict[str, str]) -> list[str]:
    """One line for each payment to choose from; those that would read the same also show payee
    and text."""
    lines = [f"{movement_day(mv).isoformat()} · {labels[mv.account_id]} · "
             f"{format_minor(abs(mv.amount_minor), mv.currency)}" for mv in found]
    return [" · ".join([line, *_payee_and_text(mv)]) if lines.count(line) > 1 else line
            for line, mv in zip(lines, found)]


def _amounts(value, accounts: Sequence[Account], sign: int) -> dict[str, int]:
    """Currency -> the stated amount in it. A currency that cannot hold the amount (decimals)
    is left out, which skips its accounts; when none can, the amount is refused."""
    from .proposals import positive  # lazy: see ``find_payment``

    amounts, refusal = {}, None
    for cur in dict.fromkeys(a.currency for a in accounts):
        try:
            amounts[cur] = sign * positive(value, cur, "payment.amount")
        except ValidationError as exc:
            refusal = refusal or exc
    if refusal is not None and not amounts:
        raise refusal
    return amounts


def own_accounts(accounts: Sequence[Account], actor: str) -> list[Account]:
    """Those that ``actor`` alone owns: a command has no grant for the accounts of others."""
    return [a for a in accounts if a.owner_person_ids == (actor,)]


def find_payment(ctx: Ctx, conn, actor: str, payment: dict, sign: int,
                 taken: Sequence[str] = (), *, posted: bool = False) -> str:
    """The root id of the one bank movement the owner describes, still free to be tied.

    ``payment`` is ``{"date", "amount", "account"?, "text"?}``. It looks only in
    ``own_accounts``, for the exact amount in the account's currency going out
    (``sign`` -1) or coming in (+1), within ``DAY_WINDOW`` of the date; ``account`` and
    ``text`` narrow it. Money that came in counts only once posted: when every match is still
    PENDING it is refused as such. So does money that went out with ``posted``. Several matches
    are narrowed (``_narrow``); if several are left, it asks which one. ``taken`` holds root ids
    that are not looked at, such as those that the same proposal already names, so equal
    requests find different movements."""
    from .proposals import (  # lazy: proposals imports pots, which imports this module
        Clarify, account_labels, accounts_named, known_keys, past_day, text,
    )

    if not isinstance(payment, dict):
        raise ValidationError("payment")
    known_keys(payment, PAYMENT_KEYS, "payment")
    on = past_day(ctx, payment.get("date"), "payment.date")
    if on is None:
        raise ValidationError("payment.date", {"expected": "YYYY-MM-DD"})
    bank = text(payment.get("account"), "payment.account", required=False)
    words = text(payment.get("text"), "payment.text", required=False)
    accounts = ctx.repo.base.list_accounts(ctx.ws)
    labels = account_labels(accounts)
    own = own_accounts(accounts, actor)
    amounts = _amounts(payment.get("amount"), own, sign)
    if bank is not None:
        own = accounts_named(own, labels, bank)
    found = [mv for _, mv in ctx.repo.current_movements_between(
                 conn, ctx.ws, [a.id for a in own], on - DAY_WINDOW, on + DAY_WINDOW)
             if mv.amount_minor == amounts.get(mv.currency)
             and ctx.repo.movement_root(conn, mv.id) not in taken]
    said = None
    if words is not None:
        said = fold(words.replace("·", " "))  # as copied from a line of the question
        found = [mv for mv in found if _shown(mv) == said
                 or matches(words, mv.counterparty_name, mv.remittance)]
    if not found:
        raise ValidationError("payment", {"reason": "not_found"})
    found = [mv for mv in found if not (
        _awaits_posting(mv) or (posted and mv.status is not MovementStatus.BOOKED))]
    if not found:
        raise ValidationError("payment", {"reason": "pending"})
    found = _narrow(ctx.repo, conn, found, on, said)
    if len(found) > 1:
        raise Clarify("payment", _lines(found, labels))
    root = ctx.repo.movement_root(conn, found[0].id)
    refuse_used(ctx.repo, conn, ctx.ws, root)
    return root


def refuse_larger(mv: Movement, currency: str, amount_minor: int) -> None:
    """A payment larger than the fact it backs, in the same currency, is refused: tying it
    would hide the rest of it from the owner's own income or spending."""
    if mv.currency == currency and abs(mv.amount_minor) > amount_minor:
        raise ValidationError("payment", {"reason": "larger",
                                          "max": format_minor(amount_minor, currency)})


def link(repo: ReceivablesRepository, conn, ws: str, root_id: str, ref: str,
         queue: PendingQueue) -> None:
    """Ties a movement to ``ref`` and closes the question open about it: this answers it."""
    refuse_used(repo, conn, ws, root_id)
    root = repo.movement_root(conn, root_id)
    HouseholdRepository(repo).link_movement(conn, ws, root, ref)
    for kind in QUESTIONS:
        item = repo.pending_by_dedupe(conn, ws, f"{kind.value}:{root}")
        if item is not None:
            queue.resolve(conn, ws, item.code, AUTO_RESOLUTION, human=False)


def _changed_key(ref: str, root: str) -> str:
    """The text key of the notice; its first word is the kind (``matcher._BOOKED_CHANGED``)."""
    return f"booked_amount_changed:{ref}:{root}"


def tell_changed(repo: ReceivablesRepository, conn, ws: str, mv: Movement, root: str,
                 queue: PendingQueue) -> bool:
    """The BOOKED row ``mv`` of a payment tied while PENDING (its ``root``). With another amount
    the owner gets one notice, with the ref and both amounts, and decides: what was recorded
    and the link stay as they are. False when the payment is not tied."""
    ref = repo.movement_link(conn, root)
    if ref is None:
        return False
    before = repo.movement_by_id(conn, ws, root).amount_minor
    if mv.amount_minor != before:
        queue.notice(conn, ws, _changed_key(ref, root), {
            "ref": ref, "currency": mv.currency,
            "amount_before": format_minor(abs(before), mv.currency),
            "amount_after": format_minor(abs(mv.amount_minor), mv.currency)},
            dedupe_include_resolved=True)
    return True


def _never_asked(repo: ReceivablesRepository, conn, ws: str, root: str) -> bool:
    """A freed payment that came in and that the matcher would look into, by its own
    conditions, but passed over because it was tied. What a payer rule says does not count:
    the owner had said that it was something else, so only their answer records it."""
    state, mv = repo.cursor_state(conn, ws), repo.movement_current(conn, ws, root)
    return (state is not None and mv is not None and movement_day(mv) is not None
            and is_unsettled(repo, conn, ws, root, state[1])
            and is_watched_credit(repo, conn, ws, mv)
            and not is_own_transfer(repo, conn, ws, mv))


def _ask_again(repo: ReceivablesRepository, conn, ws: str, root: str,
               queue: PendingQueue) -> None:
    """Asks the question about a freed movement again if its link had closed it, or for the
    first time (``_never_asked``). Nothing is asked when the owner had answered it, or when a
    role still says what the movement was."""
    if repo.movement_role(conn, root) is not None:
        return
    for kind in QUESTIONS:
        last = repo.pending_by_dedupe(conn, ws, f"{kind.value}:{root}", include_resolved=True)
        if not (last.resolution == AUTO_RESOLUTION if last is not None else
                kind is PendingKind.EXPLAIN_INCOMING and _never_asked(repo, conn, ws, root)):
            continue
        if kind is PendingKind.LINK_FUNDING:
            ask_link_funding(repo, conn, ws, root, queue)
        else:
            ask_explain_incoming(repo, conn, ws, repo.movement_current(conn, ws, root), queue)


def unlink_ref(repo: ReceivablesRepository, conn, ws: str, ref: str, reason: str,
               now: datetime, queue: PendingQueue | None = None) -> int:
    """Frees every movement tied to ``ref``; returns how many. With ``queue`` the question
    that tying one of them had closed is asked again, or asked at last (``_ask_again``), and
    an open notice about its amount is closed; an undo always passes it (``free_refs``)."""
    household = HouseholdRepository(repo)
    ids, roots = household.link_ids(conn, ws, ref), household.linked_roots(conn, ws, ref)
    for link_id in ids:
        repo.revoke(conn, ws, "movement_link", link_id, reason, now)
    if queue is not None:
        for root in roots:
            notice = repo.pending_by_dedupe(conn, ws, f"INFO:{_changed_key(ref, root)}")
            if notice is not None:  # it offers to undo what is undone now
                queue.resolve(conn, ws, notice.code, AUTO_RESOLUTION, human=False)
            _ask_again(repo, conn, ws, root, queue)
    return len(ids)


def free_refs(repo: ReceivablesRepository, conn, ws: str, refs: Sequence[str], reason: str,
              queue: PendingQueue, now: datetime) -> dict:
    """``unlink_ref`` for the undo of a fact: its part of the result, ``{"questions": [P<n>]}``
    with those now open about the freed movements, or ``{}`` when there are none."""
    household = HouseholdRepository(repo)
    roots = [root for ref in refs for root in household.linked_roots(conn, ws, ref)]
    for ref in refs:
        unlink_ref(repo, conn, ws, ref, reason, now, queue)
    asked = [item.code for root in roots for kind in QUESTIONS
             if (item := repo.pending_by_dedupe(conn, ws, f"{kind.value}:{root}")) is not None]
    return {"questions": asked} if asked else {}
