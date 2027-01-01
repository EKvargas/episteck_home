"""Text keys for alias matching and bank-description grouping."""
from __future__ import annotations

import unicodedata


def normalize_alias(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    stripped = "".join(c for c in decomposed if not unicodedata.combining(c))
    folded = " ".join(stripped.casefold().split())
    start, end = 0, len(folded)
    while start < end and unicodedata.category(folded[start]).startswith("P"):
        start += 1
    while end > start and unicodedata.category(folded[end - 1]).startswith("P"):
        end -= 1
    return folded[start:end].strip()


# A bank names the account a transfer came from only by its ending ("CHK 1234"): the one number
# that says who sent it. Without it every account, the owner's own included, is one sender.
_ACCOUNT_WORDS = ("CHK", "SAV")


def _is_ending(token: str) -> bool:
    return len(token) == 4 and token.isascii() and token.isdigit()


def description_key(text: str) -> str:
    """Upper case; drop digit-bearing tokens (but an account's ending, right after ``CHK`` or
    ``SAV``, stays) and the token right after one ending in ``#``."""
    kept: list[str] = []
    skip_next, previous = False, ""
    for token in text.upper().split():
        before, previous = previous, token
        if skip_next:
            skip_next, previous = False, ""
            continue
        if token.endswith("#"):
            skip_next = True
        if (any(c.isdigit() for c in token)
                and not (before in _ACCOUNT_WORDS and _is_ending(token))):
            continue
        kept.append(token)
    return " ".join(kept)
