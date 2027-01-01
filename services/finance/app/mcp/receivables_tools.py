"""MCP tools for receivables: thin adapters over ``ReceivablesService``.

No tool accepts an actor, a workspace, a token, an account or SQL. The delegated human
session comes from the transport (``current_delegation``). Money is a decimal string.
Docstrings are the model's only manual: keep them short and free of example figures.
"""
from __future__ import annotations

import logging

from pydantic import ConfigDict
# typing_extensions, not typing: the image runs Python 3.11, where pydantic refuses
# typing.TypedDict as a tool argument type.
from typing_extensions import TypedDict

from fastmcp import FastMCP

from ..receivables.service import ReceivablesService
from ..service import (
    AccessDenied, FeatureOff, PolicyUnavailable, SessionInvalid, UnsupportedValuation,
)
from ..session import current_delegation

logger = logging.getLogger("finance.mcp")


# extra=allow: a misspelt key reaches the service, which refuses it by name (it is never
# silently dropped, which would disable e.g. the VES duplicate check).
_KEEP_EXTRAS = ConfigDict(extra="allow")


class Line(TypedDict, total=False):
    __pydantic_config__ = _KEEP_EXTRAS
    payer: str  # a counterparty name or alias, or "owner"
    usd: str  # decimal string
    debt_currency: str
    beneficiary: str
    eur: str  # decimal string


class Evidence(TypedDict, total=False):
    __pydantic_config__ = _KEEP_EXTRAS
    partner: str
    ves_amount: str  # decimal string, copied as written
    ves_reference: str  # the partner's reference: the natural duplicate key
    date: str  # YYYY-MM-DD


class Allocation(TypedDict, total=False):
    __pydantic_config__ = _KEEP_EXTRAS
    exchange: str  # an exchange or item reference such as C1
    amount: str  # decimal string


class Payment(TypedDict, total=False):
    __pydantic_config__ = _KEEP_EXTRAS
    date: str  # YYYY-MM-DD, the day of the bank payment
    amount: str  # decimal string, without sign
    account: str  # only to narrow the search
    text: str  # only to narrow the search


class TripPayment(Payment, total=False):
    __pydantic_config__ = _KEEP_EXTRAS
    word: str  # what it was, in the owner's words; the service refuses one without it


class Details(TypedDict, total=False):
    __pydantic_config__ = _KEEP_EXTRAS
    counterparty: str  # who the money was from, when the answer is "other"
    remember: bool  # false: do not save a payer rule


_REFUSALS = (
    (SessionInvalid, "session_invalid"),
    (AccessDenied, "access_denied"),
    (PolicyUnavailable, "service_unavailable"),
    (FeatureOff, "feature_off"),
    (UnsupportedValuation, "unsupported_valuation_currency"),
)


class _ToolNameOnly(logging.Filter):
    """FastMCP logs rejected arguments with their values; keep the tool name only."""

    def filter(self, record: logging.LogRecord) -> bool:
        message = record.getMessage()
        if message.startswith("Invalid arguments for tool"):
            record.msg = message.split(":", 1)[0] + ": arguments rejected"
            record.args = None
            record.exc_info = None
        return True


def quiet_invalid_arguments() -> None:
    log = logging.getLogger("fastmcp.server.server")
    if not any(isinstance(f, _ToolNameOnly) for f in log.filters):
        log.addFilter(_ToolNameOnly())


def refusal_code(error: Exception) -> str | None:
    return next((code for exc, code in _REFUSALS if isinstance(error, exc)), None)


def _call(method, *args, **kwargs) -> dict:
    """One service call with the caller's delegation; refusals become typed results."""
    try:
        return method(current_delegation(), *args, **kwargs)
    except Exception as error:  # never str(error): it may hold labels or figures
        code = refusal_code(error)
        if code is None:
            logger.error("receivables tool failed: %s", type(error).__name__)
            code = "internal_error"
        return {"ok": False, "error": code}


def register_receivables_tools(mcp: FastMCP, service: ReceivablesService) -> None:
    @mcp.tool
    def finance_receivables(counterparty: str | None = None) -> dict:
        """Who owes what: debts per person, held funds and pots, and the exchange partner,
        optionally for one counterparty. other_debts are debts outside the exchanges (D<n>),
        in both directions: never add them to the exchange debts. Every figure you state must
        come from this tool's result."""
        return _call(service.receivables, counterparty)

    @mcp.tool
    def finance_exchanges(status: str | None = None, since: str | None = None) -> dict:
        """List recorded exchanges with their lines. status is OPEN, PAID or POT (kept in
        a pot instead of paying the partner; pot_ref and pot say where); since is a start
        date (YYYY-MM-DD)."""
        return _call(service.exchanges, status, since)

    @mcp.tool
    def finance_pending(for_delivery: bool = False) -> dict:
        """Open questions for the owner, each with a code and its choices. for_delivery is
        only for the scheduled delivery job: it marks the items as sent, so never set it
        in a conversation."""
        return _call(service.pending, for_delivery)

    @mcp.tool
    def finance_explain(ref: str) -> dict:
        """History and corrections of one reference: an exchange (C<n>), receipt (R<n>),
        funding (F<n>), entry (E<n>), pot move (W<n>), other debt (D<n>; D<n>-<k> gives its
        debt) or pending code (P<n>). ref="ignored" lists payments the owner marked as not
        exchanges."""
        return _call(service.explain, ref)

    @mcp.tool
    def finance_record_exchange(total_usd: str, lines: list[Line],
                                evidence: Evidence | None = None,
                                delivered_on: str | None = None) -> dict:
        """Propose an exchange with the partner and how it splits per payer. This shows an
        echo; the owner must tap or answer before you call
        finance_resolve_pending(code, <the owner's answer>). Copy figures from a screenshot
        as written; always pass the partner's reference as evidence.ves_reference."""
        return _call(service.propose_exchange, total_usd, lines, evidence, delivered_on)

    @mcp.tool
    def finance_record_receipt(payer: str, amount: str, currency: str, kind: str,
                               received_on: str | None = None,
                               description: str | None = None) -> dict:
        """Propose that a person paid back in cash (kind CASH) or in goods (kind IN_KIND,
        which needs a description). Bank payments come from the bank sync, never record
        them here. A repayment of a debt outside the exchanges (D<n>) is finance_debt_entry.
        This shows an echo; the owner must tap or answer before you call
        finance_resolve_pending(code, <the owner's answer>)."""
        return _call(service.propose_receipt, payer, amount, currency, kind, received_on,
                     description)

    @mcp.tool
    def finance_resolve_pending(code: str, choice: str, details: Details | None = None) -> dict:
        """Answer an open item by its code with the owner's own choice, never your own
        guess: send 'yes' only after the owner tapped or said yes to the echo in this
        conversation. A possible duplicate takes only the owner's 'other' or 'same'. If a
        'yes' returns possible_duplicate, duplicate_of is already recorded: tell the owner;
        if theirs is another one, cancel this code and propose it again."""
        return _call(service.resolve, code, choice, details)

    @mcp.tool
    def finance_mark_held_cash(counterparty: str, amount: str, currency: str) -> dict:
        """Record how much cash a person holds for us, as the owner states it (display
        only, no confirmation step)."""
        return _call(service.mark_held_cash, counterparty, amount, currency)

    @mcp.tool
    def finance_correct_exchange(exchange_ref: str, lines: list[Line], reason: str) -> dict:
        """Propose new lines for an existing exchange. This shows an echo; the owner must
        tap or answer before you call finance_resolve_pending(code, <the owner's answer>)."""
        return _call(service.propose_correction, exchange_ref, lines, None, reason)

    @mcp.tool
    def finance_reallocate(receipt_ref: str, allocations: list[Allocation]) -> dict:
        """Propose moving a receipt between exchanges. This shows an echo; the owner must
        tap or answer before you call finance_resolve_pending(code, <the owner's answer>)."""
        return _call(service.propose_reallocate, receipt_ref, allocations)

    @mcp.tool
    def finance_forgive(target: str, reason: str, amount: str | None = None) -> dict:
        """Propose forgiving all (or the given amount) of what a person owes; the reason is
        required. Exchange debts and starting balances only. A debt D<n> the owner lent and
        gives away: nothing paid back, finance_reverse of D<n>, so that its payment counts
        as spending again; part paid back, finance_debt_entry CORRECTION 0, and the gift is
        in no summary. One the owner owes: CORRECTION 0. This shows an echo; the owner must
        tap or answer before you call finance_resolve_pending(code, <the owner's answer>)."""
        return _call(service.propose_forgive, target, amount, reason)

    @mcp.tool
    def finance_setup_counterparty(label: str, kind: str, aliases: list[str] | None = None,
                                   pay_currency: str | None = None,
                                   settles_to: str | None = None) -> dict:
        """Propose a new counterparty of kind PERSON, FUND or EXCHANGE_PARTNER with its
        aliases; settles_to is the account where their payments arrive. This shows an echo;
        the owner must tap or answer before you call
        finance_resolve_pending(code, <the owner's answer>)."""
        return _call(service.propose_counterparty, label, kind, aliases, pay_currency,
                     settles_to)

    @mcp.tool
    def finance_record_opening(counterparty: str, amount: str, currency: str, basis: str,
                               note: str) -> dict:
        """Propose a starting balance the owner states; basis is APPROXIMATE or CONFIRMED.
        A debt apart from the exchanges is finance_record_debt. This shows an echo; the owner
        must tap or answer before you call
        finance_resolve_pending(code, <the owner's answer>)."""
        return _call(service.propose_opening, counterparty, amount, currency, basis, note)

    @mcp.tool
    def finance_reverse(ref: str, reason: str) -> dict:
        """Propose undoing an exchange, funding, receipt, entry, pot move (W<n>), other
        debt (D<n>), debt entry (D<n>-<k>), trip (T<n>), trip cost (T<n>-<k>), rule or
        answer by its reference. This shows an echo; the owner must tap or answer before you call
        finance_resolve_pending(code, <the owner's answer>). If its result lists questions,
        they are open: ask the owner."""
        return _call(service.propose_reverse, ref, reason)

    @mcp.tool
    def finance_keep_in_pot(exchange_ref: str, pot: str, new_pot: bool = False,
                            place: str | None = None, kept_on: str | None = None) -> dict:
        """Propose "I keep the money for them": an open exchange's USD goes into a pot.
        Not for paying the partner: the bank match records that. new_pot only if the owner
        wants a new one; place (an account or CASH_ABROAD) only then. kept_on defaults to
        today. Show the echo; then finance_resolve_pending with the owner's answer."""
        return _call(service.propose_keep_in_pot, exchange_ref, pot, new_pot, place, kept_on)

    @mcp.tool
    def finance_pay_from_pot(pot: str, amount: str, currency: str, description: str,
                             paid_on: str | None = None,
                             payment: Payment | None = None) -> dict:
        """Propose money taken out of a pot, e.g. a gift or a purchase. Not for a pot that
        pays an exchange line: there the pot is lines[].payer in finance_record_exchange. If
        it left through the bank, name it in payment: date and amount (required, no sign);
        account and text only narrow the search. paid_on defaults to the bank payment's day
        when one is named, else today. Show the echo; then finance_resolve_pending with the
        owner's answer."""
        return _call(service.propose_pay_from_pot, pot, amount, currency, description,
                     paid_on, payment)

    @mcp.tool
    def finance_set_pot_place(pot: str, place: str) -> dict:
        """Propose where an existing pot's money is held: an account or CASH_ABROAD. Not
        for taking money out (finance_pay_from_pot) or a new pot (finance_keep_in_pot).
        Show the echo; then finance_resolve_pending with the owner's answer."""
        return _call(service.propose_pot_place, pot, place)

    @mcp.tool
    def finance_record_debt(who: str, direction: str, amount: str, currency: str,
                            started_on: str | None = None, monthly_amount: str | None = None,
                            ends_on: str | None = None, note: str | None = None,
                            payments: list[Payment] | None = None) -> dict:
        """Propose a new debt apart from the exchanges, such as a loan; direction is
        OWED_TO_ME or I_OWE. Never for an exchange; later changes are finance_debt_entry.
        payments: the bank payments that created it, each with date and amount (required, no
        sign); account and text only narrow the search; money that came in, only once
        posted. started_on defaults to the bank payment's day when one is named, else today.
        Show the echo; then finance_resolve_pending with the owner's answer."""
        return _call(service.propose_debt, who, direction, amount, currency, started_on,
                     monthly_amount, ends_on, note, payments)

    @mcp.tool
    def finance_debt_entry(debt_ref: str, kind: str, amount: str, on: str | None = None,
                           note: str | None = None, payment: Payment | None = None) -> dict:
        """Propose a change to a debt D<n>; kind is PAYMENT (repaid, either way), INCREASE
        (more lent or borrowed) or CORRECTION (amount is what is left now). Not for
        exchange debts. If it went through the bank, name it in payment: date and amount
        (required, no sign); account and text only narrow the search; money that came in,
        only once posted. on defaults to the bank payment's day when one is named, else
        today. Show the echo; then finance_resolve_pending with the owner's answer."""
        return _call(service.propose_debt_entry, debt_ref, kind, amount, on, note, payment)

    @mcp.tool
    def finance_mark_trip(trip: str, new_trip: bool = False,
                          payments: list[TripPayment] | None = None,
                          exchanges: list[str] | None = None) -> dict:
        """Propose what belongs to a trip (a name or T<n>), several costs in one call;
        new_trip only if the owner wants a new one. payments: posted ones of the owner's own
        spending, each with date and amount (required, no sign) and word (required), what it
        was in the owner's words; account and text only narrow the search. exchanges: C<n>;
        only the owner's part counts, and no word is asked. Not for its total (finance_trips)
        or taking a cost out (finance_reverse). Show the echo; then finance_resolve_pending
        with the owner's answer."""
        return _call(service.propose_trip_costs, trip, new_trip, payments, exchanges)


__all__: list[str] = ["register_receivables_tools", "refusal_code", "quiet_invalid_arguments"]
