"""Household ledger facts: pot moves and debts outside the exchanges."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from enum import Enum


class PotMoveKind(str, Enum):
    KEEP = "KEEP"
    PAYOUT = "PAYOUT"


class DebtDirection(str, Enum):
    OWED_TO_ME = "OWED_TO_ME"
    I_OWE = "I_OWE"


class DebtEntryKind(str, Enum):
    PAYMENT = "PAYMENT"
    INCREASE = "INCREASE"
    CORRECTION = "CORRECTION"


@dataclass(frozen=True)
class PotMove:
    id: str
    workspace_id: str
    number: int
    kind: PotMoveKind
    pot_id: str
    currency: str
    amount_minor: int
    moved_on: date
    exchange_id: str | None
    description: str


@dataclass(frozen=True)
class OtherDebt:
    id: str
    workspace_id: str
    number: int
    direction: DebtDirection
    label: str
    counterparty_id: str | None
    currency: str
    amount_minor: int  # at the start; what is left adds the live entries
    started_on: date
    monthly_minor: int | None
    ends_on: date | None
    note: str
    created_at: datetime


@dataclass(frozen=True)
class OtherDebtEntry:
    id: str
    workspace_id: str
    debt_id: str
    number: int
    kind: DebtEntryKind
    amount_minor: int  # signed change in what is left
    effective_on: date
    note: str
