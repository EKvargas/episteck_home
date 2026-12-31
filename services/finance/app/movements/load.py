"""The one read of movements and their meaning, shared by the chat and the Hub page, so
both show the same figures. Read only."""
from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from datetime import date, timedelta

from .. import domain
from ..receivables.explain import incoming_key
from ..store.receivables_repo import ReceivablesRepository
from ..store.repo import FinanceRepository
from .help import help_items
from .interpret import family_senders, interpret
from .model import (
    PAIR_WINDOW_DAYS, Interpretation, InterpretationFacts, Period, movement_day,
)


def load_movements(repo: FinanceRepository, rx: ReceivablesRepository, conn, ws: str,
                   visible: Sequence[domain.Account], lo: date, hi: date, today: date, *,
                   description_rules: bool, default_help: str | None,
                   on_facts: Callable[[InterpretationFacts], None] | None = None):
    """``(interp, rows, helps, history)``: the interpretation of the visible accounts' rows
    in [lo, hi], widened to pair across the edges (the caller filters back). One bulk read
    per kind of fact; ``on_facts`` sees the facts read."""
    ids = [a.id for a in visible]
    wide = timedelta(days=PAIR_WINDOW_DAYS)
    rows = rx.current_movements_between(conn, ws, ids, lo - wide, hi + wide)
    facts = rx.interpretation_facts(conn, ws)
    key_of = lambda mv: incoming_key(rx, mv, description_rules)  # noqa: E731
    usd = [a.id for a in visible if a.currency == "USD"]
    senders = family_senders(rx.current_incoming(conn, ws, usd), facts, key_of)
    interp = interpret(rows, {a.id: a for a in visible}, facts, key_of, senders, today)
    if on_facts is not None:
        on_facts(facts)
    helps = help_items(rx, conn, ws, facts, default_help)
    return (interp, rows, helps, rx.history_from(conn, ws))


def period_rows(span: Period, rows: Sequence[tuple[int, domain.Movement]],
                interp: Mapping[str, Interpretation]
                ) -> list[tuple[domain.Movement, Interpretation]]:
    """The loaded rows dated inside ``span``, each with its meaning."""
    return [(mv, interp[mv.id]) for _rowid, mv in rows
            if span.start <= movement_day(mv) <= span.end]


def incomplete_reasons(span: Period, today: date, listed: Sequence[dict], unsynced_empty: bool,
                       hidden: int, without_split: bool) -> list[str]:
    """Why the figures of ``span`` may still change or miss something (spec 5.4).
    ``listed`` and ``unsynced_empty`` come from ``account_rows``."""
    return [name for name, applies in (
        ("in_progress", span.start <= today <= span.end),
        ("history_starts_late", unsynced_empty
         or any(a["history_from"] and a["history_from"] > span.start.isoformat()
                for a in listed)),
        ("account_stale", any(a["stale"] for a in listed)),
        ("hidden_accounts", hidden > 0),
        ("exchanges_without_split", without_split),
    ) if applies]
