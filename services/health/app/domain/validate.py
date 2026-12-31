"""The input checks every record kind shares.

Pure code. Errors name the field and a static reason code, never the submitted value.
"""
from __future__ import annotations

import re
from datetime import date
from zoneinfo import ZoneInfo

MAX_KEY_IN_FIELD = 64

_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
_TIME = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]")


class HealthInvalid(ValueError):
    """Refused input. ``field`` is a dotted path, ``reason`` a static code."""

    def __init__(self, field: str, reason: str) -> None:
        super().__init__(reason)
        self.field = field
        self.reason = reason


def obj(
    value: object, field: str, keys: tuple[str, ...] | None = None, root: bool = False
) -> dict:
    """A dict holding only ``keys``. Under the ``root`` a key is its own path."""
    if not isinstance(value, dict):
        raise HealthInvalid(field, "INVALID_TYPE")
    if keys is not None:
        for key in value:
            if key not in keys:
                name = str(key)[:MAX_KEY_IN_FIELD]
                path = name if root else f"{field}.{name}"
                raise HealthInvalid(path, "UNKNOWN_FIELD")
    return value


def array(value: object, field: str, most: int | None = None) -> list:
    if value is None:
        return []
    if not isinstance(value, list):
        raise HealthInvalid(field, "INVALID_TYPE")
    if most is not None and len(value) > most:
        raise HealthInvalid(field, "TOO_MANY")
    return value


def flag(value: object, field: str) -> bool:
    """A yes or no; absent is no."""
    if value is None:
        return False
    if not isinstance(value, bool):
        raise HealthInvalid(field, "INVALID_TYPE")
    return value


def integer(value: object, field: str, limits: tuple[int, int]) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise HealthInvalid(field, "INVALID_TYPE")
    if not limits[0] <= value <= limits[1]:
        raise HealthInvalid(field, "OUT_OF_RANGE")
    return value


def choice(value: object, field: str, choices: tuple[str, ...]) -> str:
    if value is None:
        raise HealthInvalid(field, "REQUIRED")
    if not isinstance(value, str) or value not in choices:
        raise HealthInvalid(field, "INVALID_CHOICE")
    return value


def clock_time(value: object, field: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not _TIME.fullmatch(value):
        raise HealthInvalid(field, "INVALID_TIME")
    return value


def iso_date(value: object, field: str) -> str:
    """A real calendar date written YYYY-MM-DD."""
    if value is None:
        raise HealthInvalid(field, "REQUIRED")
    if not isinstance(value, str) or not _DATE.fullmatch(value):
        raise HealthInvalid(field, "INVALID_DATE")
    try:
        date.fromisoformat(value)
    except ValueError:
        raise HealthInvalid(field, "INVALID_DATE") from None
    return value


def text(value: object, field: str, most: int) -> str:
    """Trimmed text of at most ``most`` characters; absent is empty."""
    if value is None:
        return ""
    if not isinstance(value, str):
        raise HealthInvalid(field, "INVALID_TYPE")
    try:
        value.encode("utf-8")  # a lone surrogate cannot be stored or sent back
    except UnicodeEncodeError:
        raise HealthInvalid(field, "INVALID_TEXT") from None
    trimmed = value.strip()
    if len(trimmed) > most:
        raise HealthInvalid(field, "TOO_LONG")
    return trimmed


def zone_info(name: object, field: str) -> ZoneInfo:
    """The IANA time zone called ``name``."""
    if not isinstance(name, str):
        raise HealthInvalid(field, "UNKNOWN_TIME_ZONE")
    try:
        return ZoneInfo(name)
    except (KeyError, ValueError, OSError):
        raise HealthInvalid(field, "UNKNOWN_TIME_ZONE") from None
