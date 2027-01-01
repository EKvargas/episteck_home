"""The one interface every bank/provider connector implements."""
from __future__ import annotations

import re
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import date, datetime
from enum import Enum
from typing import Protocol

import httpx

from .. import domain

MAX_TEXT = 500
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_SPACES = re.compile(r"\s+")


class ErrorKind(str, Enum):
    AUTH_REQUIRED = "AUTH_REQUIRED"        # owner must re-authorise or fix the subscription
    CONSENT_EXPIRED = "CONSENT_EXPIRED"    # PSD2 consent ended
    RATE_LIMITED = "RATE_LIMITED"          # provider or our own access budget says stop
    UNAVAILABLE = "UNAVAILABLE"            # network, 5xx, timeout: try next run
    MALFORMED = "MALFORMED"                # the answer cannot be trusted


class ConnectorError(Exception):
    """Typed failure. The message is the kind only: never a payload, URL or credential."""

    def __init__(self, kind: ErrorKind) -> None:
        super().__init__(kind.value)
        self.kind = kind


MAX_PUBLIC_FEED_BYTES = 5_000_000
PUBLIC_FEED_SECONDS = 30


class _Deadlined(httpx.SyncByteStream):
    """A response body that is given up after ``end``. It sees every chunk from the network,
    also one that decodes to nothing."""

    def __init__(self, stream: httpx.SyncByteStream, clock: Callable[[], float],
                 end: float) -> None:
        self._stream, self._clock, self._end = stream, clock, end

    def __iter__(self) -> Iterator[bytes]:
        for chunk in self._stream:
            if self._clock() > self._end:
                raise ConnectorError(ErrorKind.UNAVAILABLE)
            yield chunk

    def close(self) -> None:
        self._stream.close()


def get_capped(client: httpx.Client, url: str, *,
               clock: Callable[[], float] = time.monotonic) -> bytes:
    """GET a public feed, giving up on a body larger than any real one, or one still arriving
    ``PUBLIC_FEED_SECONDS`` after the request: the client's timeout only bounds each read."""
    body = bytearray()
    end = clock() + PUBLIC_FEED_SECONDS
    try:
        with client.stream("GET", url) as response:
            if response.status_code != 200:
                raise ConnectorError(ErrorKind.UNAVAILABLE)
            response.stream = _Deadlined(response.stream, clock, end)
            for chunk in response.iter_bytes():
                body += chunk
                if len(body) > MAX_PUBLIC_FEED_BYTES:
                    raise ConnectorError(ErrorKind.MALFORMED)
    except httpx.HTTPError:
        raise ConnectorError(ErrorKind.UNAVAILABLE) from None
    return bytes(body)


def sanitize_text(value: object, limit: int = MAX_TEXT) -> str:
    """Provider text is untrusted: drop control characters, collapse spaces, cap length."""
    if not isinstance(value, str):
        return ""
    text = _SPACES.sub(" ", _CONTROL.sub("", value)).strip()
    return text[:limit]


@dataclass(frozen=True)
class ProviderAccount:
    ref: str
    name: str
    currency: str
    institution: str


@dataclass(frozen=True)
class RawBalance:
    kind: domain.BalanceKind
    amount_minor: int
    currency: str
    as_of: datetime


@dataclass(frozen=True)
class RawMovement:
    provider_tx_id: str | None
    status: domain.MovementStatus
    booking_date: date | None
    value_date: date | None
    amount_minor: int
    currency: str
    counterparty_name: str
    counterparty_iban: str | None
    remittance: str


class Connector(Protocol):
    provider: domain.Provider

    def list_accounts(self) -> list[ProviderAccount]: ...

    def fetch_balances(self, account_ref: str) -> list[RawBalance]: ...

    def fetch_movements(self, account_ref: str, since: date | None) -> list[RawMovement]: ...
