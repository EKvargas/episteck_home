"""The input checks every record kind shares.

Pure code. Errors name the field and a static reason code, never the submitted value.
"""
from __future__ import annotations

import re
from datetime import date
from zoneinfo import ZoneInfo

MAX_KEY_IN_FIELD = 64
SHORT_TEXT = 120  # a name, or a few words

_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
_TIME = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]")
# A phone number. The Hub makes its call link by the same rules (phoneHref in
# health-format.ts). No country starts with 0.
_PHONE = re.compile(r"(?:\+(?![ .()-]*0))?[0-9 .()-]+")
_COUNTRY = r"(?:\+|[ .()-]*00)[ .()-]*[1-9][0-9]{0,2}"
# "+49 (0)176": people write this 0 and nobody dials it. Any other 0 there does not connect.
_WRITTEN_ZERO = re.compile(rf"^({_COUNTRY}[ .()-]*)\(0\)")
_DIALED_ZERO = re.compile(rf"{_COUNTRY}[ .()-]+0[ .()-]*[1-9]")
FULL_PHONE = 7  # with fewer digits it is an emergency number, which stands alone: 911
EMERGENCY_PHONE = 3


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


def choices(value: object, field: str, allowed: tuple[str, ...], most: int) -> list[str]:
    """Up to ``most`` of the ``allowed`` codes, each one once."""
    chosen: list[str] = []
    for index, one in enumerate(array(value, field, most)):
        path = f"{field}.{index}"
        code = choice(one, path, allowed)
        if code in chosen:
            raise HealthInvalid(path, "DUPLICATE")
        chosen.append(code)
    return chosen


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


def optional_text(value: object, field: str, most: int = SHORT_TEXT) -> str | None:
    """Trimmed text; absent or empty is None."""
    return text(value, field, most) or None


def required_text(value: object, field: str, most: int = SHORT_TEXT) -> str:
    trimmed = text(value, field, most)
    if not trimmed:
        raise HealthInvalid(field, "REQUIRED")
    return trimmed


def phone(value: object, field: str, most: int, shortest: int) -> str | None:
    """One phone number, kept as it was written; absent or empty is None.

    ``shortest`` is how few digits it may have. Two numbers, an extension or words beside
    the number are refused: whoever calls would dial the wrong digits.
    """
    written = text(value, field, most)
    if not written:
        return None
    number = _WRITTEN_ZERO.sub(r"\1 ", written)
    digits = re.sub(r"[^0-9]", "", number)
    longest = 13 if written[0] == "+" else 15 if re.match("00[1-9]", digits) else 12
    if (
        not _PHONE.fullmatch(written)
        or _DIALED_ZERO.match(number)
        or not shortest <= len(digits) <= longest
        or (len(digits) < FULL_PHONE and digits != written)
    ):
        raise HealthInvalid(field, "INVALID_PHONE")
    return written


def zone_info(name: object, field: str) -> ZoneInfo:
    """The IANA time zone called ``name``."""
    if not isinstance(name, str):
        raise HealthInvalid(field, "UNKNOWN_TIME_ZONE")
    try:
        return ZoneInfo(name)
    except (KeyError, ValueError, OSError):
        raise HealthInvalid(field, "UNKNOWN_TIME_ZONE") from None
