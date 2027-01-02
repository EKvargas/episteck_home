"""DashboardService: the Hub page's one read. Authorize, read, compose; the rules are in the
blocks. Read only.

One Home request, then the OWNER role, and nothing is read for a refused caller. The ledger,
movements and pending questions are read on one connection inside one transaction, so they
show one state. Balances, accounts, connections and rates are read on their own connections
and can be newer.
"""
from __future__ import annotations

from collections.abc import Callable
from datetime import date, datetime

from ..authz import Authorizer
from ..connectors.dolarapi import CURRENCY, SOURCE
from ..movements.accounts import account_rows
from ..movements.load import incomplete_reasons, load_movements, period_rows
from ..movements.service import _period, _utc_now, require_owner
from ..movements.summary import exchanges_without_split
from ..movements.trips import trip_views
from ..overview import observation_kind
from ..receivables.ledger import receivables_view
from ..receivables.other_debts import other_debts_view
from ..service import authorize_view, read_overview
from ..store.household_repo import HouseholdRepository
from ..store.receivables_repo import ReceivablesRepository
from ..store.repo import FinanceRepository
from .convert import rate_book
from .debts import debts_block, open_items_block, partner_rows, pots_block
from .have import (
    account_names, have_block, held_flows, held_rows, history_block, trend_rows,
)
from .rates import rates_block
from .spending import help_year_block, month_block, month_spans, spend_items
from .trips import trips_block


class DashboardService:
    def __init__(self, repo: FinanceRepository, authorizer: Authorizer, workspace_id: str, *,
                 description_rules: bool = False, default_help: str | None = None,
                 clock: Callable[[], datetime] = _utc_now) -> None:
        self._repo = repo
        self._authorizer = authorizer
        self._ws = workspace_id
        self._rules = description_rules
        self._default_help = default_help
        self._clock = clock
        self._rx = ReceivablesRepository(repo)

    def dashboard(self, delegation: str | None) -> dict:
        grant = authorize_view(self._repo, self._authorizer, self._ws, delegation)
        now = self._clock()
        today = now.date()
        repo, rx, ws = self._repo, self._rx, self._ws
        with rx.read() as conn:
            conn.execute("BEGIN")  # one snapshot; closing the connection ends it
            require_owner(rx, conn, ws, grant)
            visible, hidden = grant.visible(repo.list_accounts(ws))
            connections = {c.id: c for c in repo.list_connections(ws)}
            # before ``balance_days``: the trend then never misses the total's balance
            overview = read_overview(repo, ws, visible, now, "EUR")
            balances = {a.id: repo.balance_days(ws, a.id, kind)
                        for a in visible if (kind := observation_kind(a))}
            book = rate_book(repo.fx_rates)

            held = held_rows(rx, conn, ws)
            have = have_block(overview, held, book, today)
            history = history_block(visible, balances, trend_rows(rx, conn, ws),
                                    held_flows(rx, conn, ws), book, today, overview=overview)
            view = receivables_view(rx, conn, ws, now)
            debts = debts_block(view, other_debts_view(rx, conn, ws),
                                partner_rows(rx, conn, ws, view), book, today)
            pots = pots_block(rx, HouseholdRepository(rx), conn, ws, held,
                              account_names(overview))
            rates = rates_block(rx, conn, ws, repo.market_rates(CURRENCY, SOURCE), today)
            open_items = open_items_block(rx, conn, ws, connections, visible, now,
                                          overview=overview)

            # one load per span, as the chat loads each: a wider one can pair otherwise
            months = month_spans(today)
            year = _period(str(today.year), today)
            loads = {span: load_movements(
                rx, conn, ws, visible, span.start, span.end, today,
                description_rules=self._rules, default_help=self._default_help)
                for span in (*months, year)}
            trips = trips_block(trip_views(
                rx, conn, ws, visible, today, book, description_rules=self._rules,
                default_help=self._default_help, loads=loads))
            labels = {cp.label for cp in rx.list_counterparties(conn, ws)}
            history_from = loads[year][3]
            exchanged = [ex.delivered_on for ex in rx.live_exchanges(conn, ws)]

        items = {span: spend_items(rows, interp, helps, labels)
                 for span, (interp, rows, helps, _history) in loads.items()}
        listed, unsynced_empty = account_rows(repo, ws, visible, history_from, now)
        spending = []
        for span in months:
            interp, rows, _helps, _history = loads[span]
            reasons = incomplete_reasons(
                span, today, listed, unsynced_empty, hidden,
                exchanges_without_split(period_rows(span, rows, interp)))
            spending.append(month_block(items[span], span, today, book, reasons))

        new_year = date(today.year, 1, 1)
        started = exchanged + [history_from[a.id] for a in visible if a.id in history_from]
        # help can be older than every movement, as a debt forgiven before the first sync
        started += [i.day for i in items[year] if i.group == "help" and i.day.year == today.year]
        synced = [link.last_success_at for a in visible
                  if (link := connections.get(a.connection_id)) and link.last_success_at]
        return {
            "ok": True, "as_of": now.isoformat(), "today": today.isoformat(),
            "last_sync_at": max(synced).isoformat() if synced else None,
            "have": have, "history": history, "debts": debts, "pots": pots, "rates": rates,
            "spending": spending,
            "help_year": help_year_block(items[year], today.year,
                                         max(new_year, min(started, default=new_year)), book),
            "trips": trips, "open_items": open_items}
