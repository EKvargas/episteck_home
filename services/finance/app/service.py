"""FinanceService: authorize first, read second. Nothing else reads the repository.

* The caller supplies only an opaque delegation (from transport) and, optionally, a
  valuation currency. No actor, workspace or SQL: the workspace is service configuration
  and the actor is whatever Home resolves from the delegation.
* ONE Home request per operation. Anything but a complete, positive answer reads nothing
  and is not retried. There is no decision cache.
* The single read allowed before Home answers is ``workspace_scope`` (owner ids and a
  status) because the requirements are built from the owners.
"""
from __future__ import annotations

import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone

from . import domain
from .authz import (
    ANSWERED, MAX_REQUIREMENTS, SELF, SESSION_INVALID, Authorizer, Requirement,
)
from .overview import compute_overview, observation_kind
from .store.repo import FinanceRepository

logger = logging.getLogger("finance.service")


class SessionInvalid(Exception):
    """No usable human session (missing or rejected delegation)."""


class AccessDenied(Exception):
    """Home answered and the actor may not read this."""


class PolicyUnavailable(Exception):
    """Home could not give a complete, trustworthy answer."""


class FeatureOff(Exception):
    """Finance is switched off for this workspace."""


class UnsupportedValuation(Exception):
    """A valuation currency other than EUR was requested."""


@dataclass(frozen=True)
class ViewGrant:
    """What Home allowed: the actor plus every owner whose VIEW was granted."""

    actor: str
    allowed_owners: frozenset[str]

    def visible(self, accounts: Sequence[domain.Account]) -> tuple[list[domain.Account], int]:
        """Accounts whose owners are all allowed, and how many were hidden."""
        shown = [a for a in accounts
                 if all(o in self.allowed_owners for o in a.owner_person_ids)]
        return shown, len(accounts) - len(shown)


def authorize_view(repo: FinanceRepository, authorizer: Authorizer, workspace_id: str,
                   delegation: str | None) -> ViewGrant:
    """One Home request; reads only ``workspace_scope`` and ``is_member``."""
    if not delegation:
        raise SessionInvalid()
    scope = repo.workspace_scope(workspace_id)
    owners = scope.owner_person_ids if scope else ()
    requirements = [Requirement(SELF, "VIEW")] + [Requirement(o, "VIEW") for o in owners]
    if len(requirements) > MAX_REQUIREMENTS:
        logger.warning("finance authorization not possible: too many owners")
        raise PolicyUnavailable()
    try:
        batch = authorizer.authorize(delegation, requirements)
    except Exception:
        logger.warning("finance authorization not granted: authorizer_error")
        raise PolicyUnavailable() from None
    if batch.outcome == SESSION_INVALID:
        raise SessionInvalid()
    if batch.outcome != ANSWERED:
        raise PolicyUnavailable()
    if not batch.is_allowed(SELF):
        raise AccessDenied()
    actor = batch.actor_person_id
    if not actor or not repo.is_member(workspace_id, actor):
        raise AccessDenied()
    if scope is None or scope.status is not domain.WorkspaceStatus.ACTIVE:
        raise FeatureOff()
    allowed = frozenset({actor} | {o for o in owners if batch.is_allowed(o)})
    return ViewGrant(actor, allowed)


def read_overview(repo: FinanceRepository, workspace_id: str,
                  visible: Sequence[domain.Account], now: datetime,
                  valuation_currency: str | None = None) -> dict:
    """The overview of accounts already authorized. The chat and the Hub page share it, so
    their total is one figure."""
    observations = {}
    for account in visible:
        kind = observation_kind(account)
        observations[account.id] = (
            repo.latest_balance(workspace_id, account.id, kind) if kind else None
        )
    connections = {c.id: c for c in repo.list_connections(workspace_id)}
    rates = repo.latest_fx_rates() if valuation_currency else None
    return compute_overview(visible, observations, connections, now, rates, valuation_currency)


class FinanceService:
    def __init__(self, repo: FinanceRepository, authorizer: Authorizer, workspace_id: str,
                 clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc)) -> None:
        self._repo = repo
        self._authorizer = authorizer
        self._workspace_id = workspace_id
        self._clock = clock

    def overview(self, delegation: str | None, valuation_currency: str | None = None) -> dict:
        grant = authorize_view(self._repo, self._authorizer, self._workspace_id, delegation)
        if valuation_currency not in (None, "EUR"):
            raise UnsupportedValuation()
        accounts = self._repo.list_accounts(self._workspace_id)
        visible, hidden = grant.visible(accounts)
        result = read_overview(self._repo, self._workspace_id, visible, self._clock(),
                               valuation_currency)
        result["hidden_accounts"] = hidden
        return result
