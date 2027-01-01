"""Matcher: after each sync, turn new bank movements into fundings, receipts and questions.

It runs inside the sync unit and never calls Home; its writes are system writes (ADR-0016).
``Matcher.run`` owns one transaction per run, so a crash leaves nothing half done. The other
functions take the caller's connection and validate before their first write.

Spec §6.2 (auto-link), §6.4 (pending kinds), §6.5 (funds), §7 F2/F3/F9; ruling R32. Option
values are ``CP:<counterparty id>`` and ``M:<root movement id>``; payloads carry their labels
and never an IBAN. Logs carry kinds and counts only.

Final review rulings: an incoming credit counts only once BOOKED (R58); a movement whose ROOT
is from before go-live is history (R59) when its BOOKED row posted that PENDING (same provider
id, or booked within the week), else it is new (R65, ``funding.is_history``); a payment whose
funding the owner undid is linked again only by the owner's answer (R57, ``funding.try_link``);
after a ``REGISTER`` answer a newly registered exchange asks LINK_FUNDING once more (R61).
"""
from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import date, datetime, timedelta

from .. import domain
from ..money import format_minor
from ..store.receivables_repo import IGNORE, ReceivablesRepository
from .corrections import reverse
from .explain import (
    PAYERS, active_partners, answer_rule_target, ask_explain_incoming, incoming_key,
    is_own_transfer, is_unsettled, is_watched_credit,
)
from .funding import (
    ask_link_funding, funding_day, is_history, redo_funding, registered_since, reverse_funding,
    try_link,
)
from .fx import deviation, implied_rate
from .ledger import ValidationError
from .links import tell_changed
from .model import (
    FUND_ALERT_DEFAULT_MINOR, LINK_BAND, CounterpartyKind, EntryKind, Exchange,
    MovementRoleKind, Opening, PendingItem, PendingKind, ReceiptKind, Verification,
)
from .pending import AUTO_RESOLUTION, PendingQueue
from .receipts import CURRENCIES, record_receipt

__all__ = ["COUNT_KEYS", "Matcher", "ask_explain_incoming", "ask_previous_unpaid",
           "close_settled_questions", "incoming_key", "reopen_explain", "resolve_explain_incoming",
           "unhide"]

logger = logging.getLogger("finance.matcher")

COUNT_KEYS = ("linked", "waiting", "asked", "receipts", "ignored")
LOOKBACK = timedelta(days=30)  # PREVIOUS_UNPAID lists payments of the last 30 days
PICK_LIMIT = 8
REVIEW_WINDOW = timedelta(weeks=4)
_KNOWN_OPENING = (Opening.APPROXIMATE, Opening.CONFIRMED)
_REOPENED = "explain_reopened"
_BOOKED_CHANGED = "booked_amount_changed"


def _day(mv: domain.Movement) -> date | None:
    return mv.booking_date or mv.value_date


def _aware(value: datetime, what: str) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError(f"{what} must be timezone-aware")
    return value


def _error(code: str) -> dict:
    return {"ok": False, "error": code}


def _remember(repo: ReceivablesRepository, conn, ws: str, key: str | None,
              cp_id: str | None) -> bool:
    """A payer rule ``key`` → ``cp_id`` (``None``: IGNORE) unless the live one already says so."""
    if key is None:
        return False
    if repo.rule_for(conn, ws, key) != (cp_id or IGNORE):
        repo.insert_payer_rule(conn, ws, key, cp_id)
    return True


def resolve_explain_incoming(repo: ReceivablesRepository, conn, ws: str, movement_id: str,
                             choice: str, queue: PendingQueue, now: datetime, *,
                             description_rules: bool = False, remember: bool = True) -> dict:
    """Applies the owner's answer to EXPLAIN_INCOMING: ``CP:<id>`` records a BANK receipt for
    that person or fund, ``NOT_EXCHANGE`` the role, ``PARTNER`` (with exactly one active exchange
    partner) the role ``PARTNER_SIDE``; all write a payer rule (IGNORE for
    ``NOT_EXCHANGE``, the partner for ``PARTNER``) when the movement has a key
    (``incoming_key``), so the next payment from that sender needs no answer;
    ``remember=False`` writes no rule. ``OTHER`` writes nothing:
    the caller asks which counterparty and answers again with ``CP:<id>``. Refusals write
    nothing; the caller resolves the item."""
    mv = repo.movement_current(conn, ws, movement_id or "")
    if mv is None or mv.amount_minor <= 0 or mv.currency not in CURRENCIES or _day(mv) is None:
        return _error("unknown_movement")
    if (repo.movement_role(conn, mv.id) is not None
            or repo.live_receipt_for_movement(conn, mv.id) is not None
            or repo.live_funding_for_movement(conn, mv.id) is not None
            or repo.movement_link(conn, mv.id) is not None):
        return _error("already_classified")
    choice = choice.strip()
    key = incoming_key(repo, mv, description_rules) if remember else None
    if choice == "OTHER":
        return {"ok": True, "status": "needs_counterparty"}
    if choice == "NOT_EXCHANGE":
        rule = _remember(repo, conn, ws, key, None)
        repo.insert_movement_role(conn, ws, mv.id, MovementRoleKind.NOT_EXCHANGE)
        return {"ok": True, "status": "not_exchange", "rule": rule}
    if choice == "PARTNER":
        partners = active_partners(repo, conn, ws)
        if len(partners) != 1:
            return _error("unknown_choice")
        rule = _remember(repo, conn, ws, key, partners[0].id)
        repo.insert_movement_role(conn, ws, mv.id, MovementRoleKind.PARTNER_SIDE)
        return {"ok": True, "status": "partner_favor", "rule": rule}
    if not choice.startswith("CP:"):
        return _error("unknown_choice")
    cp = repo.get_counterparty(conn, ws, choice[3:])
    if cp is None or cp.kind not in PAYERS:
        return _error("unknown_counterparty")
    rec = record_receipt(repo, conn, ws, kind=ReceiptKind.BANK, payer_id=cp.id,
                         currency=mv.currency, amount_minor=mv.amount_minor,
                         received_on=_day(mv), verification=Verification.BANK_POSTED,
                         movement_id=mv.id, queue=queue, now=now)
    rule = _remember(repo, conn, ws, key, cp.id)
    return {"ok": True, "status": "recorded", "receipt_ref": f"R{rec.number}", "rule": rule}


def reopen_explain(repo: ReceivablesRepository, conn, ws: str, code: str, queue: PendingQueue,
                   now: datetime) -> dict:
    """Undoes the answer to a resolved EXPLAIN_INCOMING and asks again: its receipt (by the
    normal reversal, which asks) or its NOT_EXCHANGE role, and the live payer rule for the
    movement's key when it says what that answer said. Refusals write nothing."""
    item = repo.pending_by_code(conn, ws, code)
    if item is None or item.kind is not PendingKind.EXPLAIN_INCOMING:
        return _error("unknown_pending")
    if item.resolved_at is None:
        return _error("not_resolved")
    mv = repo.movement_current(conn, ws, item.payload.get("movement_id") or "")
    if mv is None or mv.amount_minor <= 0:
        return _error("unknown_movement")
    if (repo.live_funding_for_movement(conn, mv.id) is not None
            or repo.movement_link(conn, mv.id) is not None):
        return _error("already_linked")
    receipt = repo.live_receipt_for_movement(conn, mv.id)
    question = None
    if receipt is not None:
        question = reverse(repo, conn, ws, f"R{receipt.number}", _REOPENED, queue, now)["question"]
    role = repo.movement_role(conn, mv.id)
    for role_id in repo.live_role_ids_for_movement(conn, mv.id):
        repo.revoke(conn, ws, "movement_role", role_id, _REOPENED, now)
    key = incoming_key(repo, mv, True)  # a description rule exists only if rules were on
    target = answer_rule_target(repo, conn, ws, key, receipt.payer_id if receipt else None, role)
    revoked = False
    while key and target and repo.rule_for(conn, ws, key) == target:  # the newest rule says so
        repo.revoke(conn, ws, "payer_rule", repo.live_rule_ids(conn, ws, key)[-1], _REOPENED, now)
        revoked = True
    if question is None:
        question = ask_explain_incoming(repo, conn, ws, mv, queue).code
    hidden = MovementRoleKind.PARTNER_SIDE if role is MovementRoleKind.PARTNER_SIDE \
        else MovementRoleKind.NOT_EXCHANGE
    also = unhide(repo, conn, ws, key, mv.id, queue, now, hidden) if revoked and receipt is None \
        else []
    return {"ok": True, "status": "reopened", "question": question, "also_asked": also}


def unhide(repo: ReceivablesRepository, conn, ws: str, key: str, movement_id: str,
           queue: PendingQueue, now: datetime,
           role: MovementRoleKind = MovementRoleKind.NOT_EXCHANGE) -> list[str]:
    """R36: the ``role`` roles (NOT_EXCHANGE, or PARTNER_SIDE after a partner rule) a revoked
    rule wrote on its own (incoming movements
    with the same key that never had an EXPLAIN_INCOMING question) are revoked, and each of
    those movements is asked about. Returns the question codes."""
    root, codes = repo.movement_root(conn, movement_id), []
    for other in repo.roots_with_role(conn, ws, role):
        mv = repo.movement_current(conn, ws, other)
        if (other == root or mv is None or mv.amount_minor <= 0
                or repo.movement_link(conn, other) is not None
                or incoming_key(repo, mv, True) != key
                or repo.pending_by_dedupe(conn, ws, f"EXPLAIN_INCOMING:{other}",
                                          include_resolved=True) is not None):
            continue
        for role_id in repo.live_role_ids_for_movement(conn, other):
            repo.revoke(conn, ws, "movement_role", role_id, _REOPENED, now)
        codes.append(ask_explain_incoming(repo, conn, ws, mv, queue).code)
    return codes


def close_settled_questions(repo: ReceivablesRepository, conn, ws: str,
                            queue: PendingQueue) -> int:
    """Resolves (``human=False``) the open questions the data has answered since: a
    LINK_FUNDING or EXPLAIN_INCOMING whose movement is linked (to a funding, a pot payout or
    another debt) or classified, a PREVIOUS_UNPAID
    whose exchange is paid, kept in a pot or reversed, a REVIEW_OPENING whose counterparty's
    opening is CONFIRMED (R46) or whose effective openings are no longer the ones it shows
    (R64: the matcher asks again with today's figures if still needed). Call it after a link
    made elsewhere (R32)."""
    closed = 0
    for item in repo.pending_open(conn, ws):
        if item.kind in (PendingKind.LINK_FUNDING, PendingKind.EXPLAIN_INCOMING):
            mid = item.payload.get("movement_id") or ""
            done = (repo.live_funding_for_movement(conn, mid) is not None
                    or repo.movement_role(conn, mid) is not None
                    or repo.movement_link(conn, mid) is not None)
        elif item.kind is PendingKind.PREVIOUS_UNPAID:
            ex = repo.exchange_by_ref(conn, ws, item.payload.get("exchange_ref") or "")
            done = (ex is None or repo.live_funding_for_exchange(conn, ex.id) is not None
                    or repo.exchange_pot_ref(conn, ex.id) is not None)
        elif item.kind is PendingKind.REVIEW_OPENING:  # REVIEW_OPENING:<counterparty id>:<week>
            cp = repo.get_counterparty(conn, ws, item.dedupe_key.split(":")[1])
            done = (cp is None or cp.opening is Opening.CONFIRMED
                    or opening_refs(repo, conn, ws, cp.id) != shown_openings(item))
        else:
            continue
        if done:
            queue.resolve(conn, ws, item.code, AUTO_RESOLUTION, human=False)
            closed += 1
    return closed


def shown_openings(item: PendingItem) -> list[str]:
    """The opening refs (``E<n>``) a REVIEW_OPENING question shows, sorted."""
    return sorted(str(o.get("entry_ref")) for o in item.payload.get("openings") or []
                  if isinstance(o, dict))


def opening_refs(repo: ReceivablesRepository, conn, ws: str, cp_id: str) -> list[str]:
    """The refs of a counterparty's effective OPENING entries, sorted."""
    return sorted(f"E{e.number}" for e in repo.effective_entries_for_refs(
        conn, ws, [cp_id], (EntryKind.OPENING,)))


def recent_payments(repo: ReceivablesRepository, conn, ws: str,
                    now: datetime) -> list[tuple[str, domain.Movement]]:
    """Unlinked outgoing EUR payments of the last 30 days (not to an own IBAN), newest
    first, as ``(root id, current movement)``. A payment from before go-live to a partner
    IBAN Finance knows is history (``is_history``, R59/R65); one to an unknown IBAN stays, so
    the first load can learn the partner's IBAN from it (R59)."""
    own, partners = repo.own_hashes(conn, ws), repo.partner_hashes(conn, ws)
    start = repo.go_live_rowid(conn, ws)
    pool = []
    for mv in repo.recent_outgoing(conn, ws, "EUR", now.date() - LOOKBACK):
        root = repo.movement_root(conn, mv.id)
        if (mv.counterparty_iban_hash in own or repo.movement_role(conn, root) is not None
                or repo.live_funding_for_movement(conn, root) is not None
                or repo.movement_link(conn, root) is not None):
            continue
        if (mv.counterparty_iban_hash in partners
                and is_history(repo, conn, ws, root, start)):
            continue
        pool.append((root, mv))
    return pool


def _ranked(repo: ReceivablesRepository, conn, pool: list[tuple[str, domain.Movement]],
            usd: int) -> dict[str, str]:
    """R35: up to 8 picks for an exchange of ``usd``, as ``M:<root id>`` -> label
    ``dd/mm · amount · name[:20]``: first the payments whose EUR is within LINK_BAND of
    it at the ECB rate, then those to an IBAN, then the rest (card payments), newest first
    in each group."""
    def group(mv: domain.Movement) -> int:
        ecb = repo.usd_per_eur_on(conn, _day(mv))
        if ecb is not None and deviation(implied_rate(-mv.amount_minor, usd), ecb) <= LINK_BAND:
            return 0
        return 1 if mv.counterparty_iban_hash else 2

    labels: dict[str, str] = {}
    for root, mv in sorted(pool, key=lambda p: group(p[1]))[:PICK_LIMIT]:
        parts = (f"{_day(mv):%d/%m}", format_minor(-mv.amount_minor, "EUR"),
                 mv.counterparty_name[:20])
        labels[f"M:{root}"] = " · ".join(p for p in parts if p)
    return labels


def ask_previous_unpaid(repo: ReceivablesRepository, conn, ws: str, ex: Exchange,
                        after_ref: str, queue: PendingQueue, now: datetime, *,
                        pool: list[tuple[str, domain.Movement]] | None = None) -> PendingItem:
    """Asks whether the open exchange ``ex`` was paid, with recent payments as picks (key
    ``PREVIOUS_UNPAID:<exchange id>``; an open question for it is returned instead)."""
    usd = sum(ln.usd_minor for ln in repo.current_lines(conn, ex.id))
    if pool is None:
        pool = recent_payments(repo, conn, ws, now)
    labels = _ranked(repo, conn, pool, usd)
    return queue.add(conn, ws, PendingKind.PREVIOUS_UNPAID, [*labels, "NOT_YET"], {
        "exchange_ref": f"C{ex.number}", "delivered_on": ex.delivered_on.isoformat(),
        "usd": format_minor(usd, "USD"), "after_ref": after_ref, "labels": labels},
        f"PREVIOUS_UNPAID:{ex.id}")


class Matcher:
    def __init__(self, repo: ReceivablesRepository, queue: PendingQueue,
                 clock: Callable[[], datetime], description_rules: bool) -> None:
        self._repo = repo
        self._queue = queue
        self._clock = clock
        self._rules = description_rules

    def run(self, ws: str, sync_started_at: datetime) -> dict[str, int]:
        """One pass over the movements after the cursor, then the periodic steps: waiting
        partner payments, PREVIOUS_UNPAID, fund_low and REVIEW_OPENING. The first run for a
        workspace sets the cursor to the newest movement, so no movement from before go-live
        is processed or asked about (R32); the periodic steps run on it as on any run, so
        PREVIOUS_UNPAID, fund_low and REVIEW_OPENING may fire at go-live. An inactive
        workspace is left alone."""
        started = _aware(sync_started_at, "sync_started_at")
        now = _aware(self._clock(), "clock")
        counts = dict.fromkeys(COUNT_KEYS, 0)
        workspace = self._repo.base.get_workspace(ws)
        if workspace is None or workspace.status is not domain.WorkspaceStatus.ACTIVE:
            return counts
        repo = self._repo
        with repo.tx() as conn:
            state = repo.cursor_state(conn, ws)
            if state is None:
                top = repo.max_movement_rowid(conn, ws)
                repo.init_cursor(conn, ws, top)
                state = (top, top)
            cursor, start = state
            last = cursor
            for rowid, mv in repo.movements_after(conn, ws, cursor):
                self._movement(conn, ws, mv, start, now, counts)
                last = rowid
            self._waiting(conn, ws, start, cursor, now, counts)
            close_settled_questions(repo, conn, ws, self._queue)  # after every link of the run
            self._previous_unpaid(conn, ws, started, now, counts)
            self._funds(conn, ws)
            self._openings(conn, ws, now, counts)
            repo.set_cursor(conn, ws, last)
        logger.info("matcher run: linked=%d waiting=%d asked=%d receipts=%d ignored=%d",
                    *(counts[k] for k in COUNT_KEYS))
        return counts

    def _count_new(self, conn, ws: str, key: str, counts: dict[str, int]) -> None:
        """Counts a question about to be asked unless one is already open for ``key``."""
        if self._repo.pending_by_dedupe(conn, ws, key) is None:
            counts["asked"] += 1

    # --- steps 1-3: one new movement ----------------------------------------------
    def _movement(self, conn, ws: str, mv: domain.Movement, start: int, now: datetime,
                  counts: dict[str, int]) -> None:
        """A new movement: a partner payment (PENDING or BOOKED) is linked or waits; an
        incoming credit on a watched account counts only BOOKED (R58: a PENDING one may post
        under another id or never post), so a PENDING credit is skipped and its BOOKED row is
        handled when it arrives. The BOOKED row that posted a PENDING from before go-live is
        history (R59) unless its root already has a funding or a link (``_successor``); a
        BOOKED row that only took a stale pre-go-live PENDING's place is new (R65,
        ``is_history``)."""
        repo = self._repo
        current = repo.movement_current(conn, ws, mv.id)
        if current is None or current.id != mv.id or _day(mv) is None:
            return  # superseded: its successor comes later in this run
        root = repo.movement_root(conn, mv.id)
        if root != mv.id and self._successor(conn, ws, mv, root, now, counts):
            return
        if not is_unsettled(repo, conn, ws, root, start):
            return
        if (mv.currency == "EUR" and mv.amount_minor < 0
                and mv.counterparty_iban_hash in repo.partner_hashes(conn, ws)):
            was_open = repo.pending_by_dedupe(conn, ws, f"LINK_FUNDING:{root}") is not None
            result = try_link(repo, conn, ws, mv, self._queue, now)
            counts["linked"] += int(result == "LINKED")
            counts["waiting"] += int(result == "WAITING")
            counts["asked"] += int(result == "AMBIGUOUS" and not was_open)
        elif is_watched_credit(repo, conn, ws, mv):
            self._incoming(conn, ws, mv, root, now, counts)

    def _incoming(self, conn, ws: str, mv: domain.Movement, root: str, now: datetime,
                  counts: dict[str, int]) -> None:
        """Its payer rule says what it was, else the owner is asked. While a question about it
        is open the rule decides nothing: the owner had tied the payment to something and
        undid that before this run, so only the answer records it (``links``)."""
        repo = self._repo
        if is_own_transfer(repo, conn, ws, mv):
            counts["ignored"] += 1
            return
        open_question = repo.pending_by_dedupe(conn, ws, f"EXPLAIN_INCOMING:{root}")
        key = None if open_question else incoming_key(repo, mv, self._rules)
        target = repo.rule_for(conn, ws, key) if key else None
        if target == IGNORE:
            repo.insert_movement_role(conn, ws, mv.id, MovementRoleKind.NOT_EXCHANGE)
            counts["ignored"] += 1
            return
        cp = repo.get_counterparty(conn, ws, target) if target is not None else None
        if cp is not None and cp.kind is CounterpartyKind.EXCHANGE_PARTNER:
            repo.insert_movement_role(conn, ws, mv.id, MovementRoleKind.PARTNER_SIDE)
            counts["ignored"] += 1  # the partner's family paid a favor: not the owner's money
            return
        if target is not None:
            try:
                record_receipt(repo, conn, ws, kind=ReceiptKind.BANK, payer_id=target,
                               currency=mv.currency, amount_minor=mv.amount_minor,
                               received_on=_day(mv), verification=Verification.BANK_POSTED,
                               movement_id=mv.id, queue=self._queue, now=now)
                counts["receipts"] += 1
                return
            except ValidationError:
                pass  # the rule's counterparty cannot take it (nothing written): ask instead
        self._count_new(conn, ws, f"EXPLAIN_INCOMING:{root}", counts)
        ask_explain_incoming(repo, conn, ws, mv, self._queue)

    def _successor(self, conn, ws: str, mv: domain.Movement, root: str, now: datetime,
                   counts: dict[str, int]) -> bool:
        """A BOOKED successor of a partner payment already linked (R32). The same amount
        changes nothing. Another amount makes the funding again with the new EUR (or undoes it
        and asks when the rate leaves LINK_BAND); a notice says so. One tied to a pot payout or
        another debt only gets a notice (``links.tell_changed``). False when the root has no
        funding and no link. A credit is recorded or tied only from its BOOKED row (R58), which
        is never superseded, so it never has a successor to follow."""
        repo, queue = self._repo, self._queue
        funding = repo.live_funding_for_movement(conn, root)
        if funding is not None:
            pays = [repo.movement_current(conn, ws, r) for r in funding.movement_ids]
            if any(p is None or p.currency != "EUR" or p.amount_minor >= 0 for p in pays):
                return True
            eur = sum(-p.amount_minor for p in pays)
            if eur == funding.eur_minor:
                return True
            usd = sum(ln.usd_minor for eid in funding.exchange_ids
                      for ln in repo.current_lines(conn, eid))
            ecb = repo.usd_per_eur_on(conn, funding_day(repo, conn, ws, funding))
            new_ref = None
            if ecb is None or deviation(implied_rate(eur, usd), ecb) <= LINK_BAND:
                new = redo_funding(repo, conn, ws, funding.id, _BOOKED_CHANGED, queue, now)
                new_ref = f"F{new.number}"
            else:
                for r in funding.movement_ids:
                    self._count_new(conn, ws, f"LINK_FUNDING:{r}", counts)
                reverse_funding(repo, conn, ws, funding.id, _BOOKED_CHANGED, queue, now)
            ref = f"F{funding.number}"
            queue.notice(conn, ws, f"{_BOOKED_CHANGED}:{ref}", {
                "funding_ref": ref, "new_funding_ref": new_ref,
                "eur_before": format_minor(funding.eur_minor, "EUR"),
                "eur_after": format_minor(eur, "EUR")})
            return True
        return tell_changed(repo, conn, ws, mv, root, queue)

    # --- step 4: previous exchange unpaid -----------------------------------------
    def _previous_unpaid(self, conn, ws: str, started: datetime, now: datetime,
                         counts: dict[str, int]) -> None:
        """Once a sync has run after an exchange was registered, every older exchange still
        OPEN is asked about: once per newest exchange, never while its question is open, and
        not while an open LINK_FUNDING already offers it (the same payment, asked twice)."""
        repo = self._repo
        registered = [ex for ex in repo.live_exchanges(conn, ws) if ex.created_at < started]
        if not registered:
            return
        newest = registered[-1]
        older = [ex for ex in repo.open_exchanges(conn, ws) if ex.number < newest.number]
        if not older:
            return
        offered = {ref for p in repo.pending_open(conn, ws) if p.kind is PendingKind.LINK_FUNDING
                   for ref in p.payload.get("candidates", [])}
        pool = recent_payments(repo, conn, ws, now)
        for ex in older:
            key = f"PREVIOUS_UNPAID:{ex.id}"
            last = repo.pending_by_dedupe(conn, ws, key, include_resolved=True)
            if f"C{ex.number}" in offered or (last is not None and (
                    last.resolved_at is None
                    or last.payload.get("after_ref") == f"C{newest.number}")):
                continue
            ask_previous_unpaid(repo, conn, ws, ex, f"C{newest.number}", self._queue, now,
                                pool=pool)
            counts["asked"] += 1

    # --- step 5: payments still waiting -------------------------------------------
    def _waiting(self, conn, ws: str, start: int, cursor: int, now: datetime,
                 counts: dict[str, int]) -> None:
        """R34: every unlinked partner payment an earlier run saw after go-live (its root or
        its current row in ``(start, cursor]``) that is not history (R59/R65) is tried again,
        so a payment links once its exchange is registered or the rest of a split payment
        arrives, whatever the order. Still waiting (or fitting several exchanges) and never
        asked about: LINK_FUNDING. A payment whose question was answered is retried link-only;
        after a ``REGISTER`` answer, an open exchange registered since that question was asked
        asks LINK_FUNDING once more with it among the options (R61, R65: a new question once
        per such registration); an open question stays."""
        repo = self._repo
        for mv in repo.unlinked_partner_payments(conn, ws):
            root = repo.movement_root(conn, mv.id)
            seen = [repo.movement_rowid(conn, m) or 0 for m in (root, mv.id)]
            if (_day(mv) is None or not any(start < rid <= cursor for rid in seen)
                    or is_history(repo, conn, ws, root, start)):
                continue
            last = repo.pending_by_dedupe(conn, ws, f"LINK_FUNDING:{root}", include_resolved=True)
            answered = last is not None and last.resolved_at is not None
            result = try_link(repo, conn, ws, mv, self._queue, now, ask=not answered)
            if result == "LINKED":
                counts["linked"] += 1
            elif result in ("WAITING", "AMBIGUOUS") and last is None:
                if result == "WAITING":
                    ask_link_funding(repo, conn, ws, mv.id, self._queue)
                counts["asked"] += 1  # AMBIGUOUS: try_link asked
            elif (answered and last.resolution == "REGISTER"
                  and registered_since(repo, conn, ws, last.created_at)):
                ask_link_funding(repo, conn, ws, mv.id, self._queue)
                counts["asked"] += 1

    # --- step 6: funds below their alert ------------------------------------------
    def _funds(self, conn, ws: str) -> None:
        """``fund_low`` (§6.5): a fund with a stated opening holding less USD than its alert.
        Deduplicated on the entry where the held amount last crossed below the alert (counted
        from the first OPENING), so each crossing notifies once."""
        repo = self._repo
        for cp in repo.list_counterparties(conn, ws):
            if (cp.kind is not CounterpartyKind.FUND or cp.status != "ACTIVE"
                    or cp.opening not in _KNOWN_OPENING):
                continue
            alert = FUND_ALERT_DEFAULT_MINOR if cp.alert_below_minor is None \
                else cp.alert_below_minor
            entries = [e for e in repo.entries(conn, ws, cp.id)
                       if e.currency == "USD" and repo.is_live(conn, "ledger_entry", e.id)]
            openings = [e.number for e in entries if e.kind is EntryKind.OPENING]
            if not openings:
                continue
            held, above, crossing = 0, True, None
            for e in entries:
                held -= e.amount_minor
                if e.number >= openings[0]:
                    if above and held < alert:
                        crossing = e
                    above = held >= alert
            if above or crossing is None:
                continue
            ref = f"E{crossing.number}"
            self._queue.notice(conn, ws, f"fund_low:{cp.id}:{ref}", {
                "counterparty": cp.label, "currency": "USD", "held": format_minor(held, "USD"),
                "alert": format_minor(alert, "USD"), "entry_ref": ref},
                dedupe_include_resolved=True)

    # --- step 7: openings to review -----------------------------------------------
    def _openings(self, conn, ws: str, now: datetime, counts: dict[str, int]) -> None:
        """REVIEW_OPENING: an APPROXIMATE or UNKNOWN opening, once per ISO week during the 4
        weeks after the first OPENING entry (an UNKNOWN fund: after it was first asked about),
        never while an earlier review is open."""
        repo = self._repo
        year, week, _ = now.isocalendar()
        for cp in repo.list_counterparties(conn, ws):
            basis = cp.opening or (Opening.UNKNOWN if cp.kind is CounterpartyKind.FUND else None)
            if cp.status != "ACTIVE" or basis not in (Opening.APPROXIMATE, Opening.UNKNOWN):
                continue
            prefix = f"REVIEW_OPENING:{cp.id}:"
            asked = repo.pending_by_prefix(conn, ws, prefix)
            if any(p.resolved_at is None for p in asked):
                continue
            firsts = [e.effective_on for e in repo.entries(conn, ws, cp.id)
                      if e.kind is EntryKind.OPENING]
            begin = min(firsts) if firsts else min(
                (p.created_at.date() for p in asked), default=now.date())
            key = f"{prefix}{year}-W{week:02d}"
            if now.date() >= begin + REVIEW_WINDOW or any(p.dedupe_key == key for p in asked):
                continue
            sign = -1 if cp.kind is CounterpartyKind.FUND else 1  # a fund's held amount
            stated = repo.effective_entries_for_refs(conn, ws, [cp.id], (EntryKind.OPENING,))
            self._queue.add(conn, ws, PendingKind.REVIEW_OPENING, ["CONFIRM", "LATER"], {
                "counterparty": cp.label, "kind": cp.kind.value, "opening": basis.value,
                "openings": [{"entry_ref": f"E{e.number}", "currency": e.currency,
                              "amount": format_minor(sign * e.amount_minor, e.currency)}
                             for e in stated]}, key, dedupe_include_resolved=True)
            counts["asked"] += 1
