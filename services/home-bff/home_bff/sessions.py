"""Home BFF session and delegation minting (G1.6).

The BFF is a CONFIDENTIAL OAuth client running on the Nuremberg EU node (amendment
A1). It holds the client secret and the user's OAuth tokens server-side. The browser
receives only an opaque ``Secure + HttpOnly + SameSite`` cookie (amendment A2).

For each agent turn the BFF mints a short-lived, single-audience delegation token that
proves WHICH HUMAN SESSION a downstream service acts for. The token carries no Person
id — only an opaque session id that the Control Plane resolves server-side.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import time
from base64 import urlsafe_b64encode
from dataclasses import dataclass

# Audiences a delegation may be minted for. A token is valid at exactly one of them.
AUDIENCE_CONTROL_PLANE = "home-control-plane"
AUDIENCE_NUTRITION = "svc-nutrition"
AUDIENCE_FINANCE = "svc-finance"
AUDIENCE_HEALTH = "svc-health"
KNOWN_AUDIENCES = frozenset(
    {AUDIENCE_CONTROL_PLANE, AUDIENCE_NUTRITION, AUDIENCE_FINANCE, AUDIENCE_HEALTH}
)

ISSUER = "episteck-home-bff"

# Delegations live for a single agent turn, not a session (proposal §18 Q2).
DELEGATION_TTL_SECONDS = 120

# A runtime grant needs a login at most this old (H5): a stolen session cookie alone
# cannot hand the agent a 90-day permission.
RECENT_LOGIN_SECONDS = 600

# Cookie policy for the browser-facing session reference.
#
# ``samesite=lax`` is REQUIRED here, not a weakening of ``strict``: the cookie is set
# on the top-level GET redirect back from Frappe's authorization endpoint, and a
# strict cookie is withheld on that cross-site navigation, so the session would be
# invisible on the very next request. ``lax`` still blocks cross-site POST, and the
# cookie carries no authority of its own — it is an opaque lookup key.
COOKIE_NAME = "episteck_home_session"
COOKIE_MAX_AGE_SECONDS = 12 * 60 * 60
COOKIE_FLAGS = {
    "httponly": True,
    "secure": True,
    "samesite": "lax",
    "path": "/",
}

# Login-CSRF browser-binding cookie (B3 / §9). Bound to the browser that started
# /login, not to the OAuth transaction's identity. The __Host- prefix forbids a
# Domain attribute and requires Secure + Path=/, which is why COOKIE_FLAGS below
# carries no "domain" key — that omission is load-bearing, not an oversight.
LOGIN_BINDING_COOKIE_NAME = "__Host-episteck_home_login"
LOGIN_BINDING_MAX_AGE_SECONDS = 600
LOGIN_BINDING_COOKIE_FLAGS = {
    "httponly": True,
    "secure": True,
    "samesite": "lax",
    "path": "/",
}

# Carries "go to /runtime after login" across the OAuth round trip (H5). Only the
# literal marker "runtime" is ever written or honoured, so it can never redirect
# anywhere else.
NEXT_COOKIE_NAME = "__Host-episteck_home_next"
NEXT_COOKIE_VALUE = "runtime"
NEXT_COOKIE_MAX_AGE_SECONDS = 600
NEXT_COOKIE_FLAGS = LOGIN_BINDING_COOKIE_FLAGS


def new_login_binding() -> str:
    """Opaque, high-entropy value carried only in the binding cookie."""
    return secrets.token_urlsafe(32)


def hash_login_binding(value: str) -> str:
    """The transaction stores only this. The raw value never leaves the cookie."""
    return hashlib.sha256(value.encode()).hexdigest()


class UnknownAudienceError(ValueError):
    """Raised when a delegation is requested for an unrecognised audience."""


@dataclass(frozen=True)
class MintedDelegation:
    token: str
    token_id: str
    audience: str
    expires_at: int


def _b64url(raw: bytes) -> str:
    return urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def new_session_id() -> str:
    """Opaque session id. Never derived from, and never revealing, a Person."""
    return secrets.token_urlsafe(32)


def mint_delegation(
    session_id: str,
    audience: str,
    secret: str,
    *,
    now: int | None = None,
    ttl_seconds: int = DELEGATION_TTL_SECONDS,
) -> MintedDelegation:
    """Mint a single-audience, short-lived delegation for one downstream call.

    The token asserts only "this request acts for session X". Who X *is* remains the
    Control Plane's decision, so the BFF cannot elevate or substitute an identity.
    """
    if audience not in KNOWN_AUDIENCES:
        raise UnknownAudienceError(audience)
    if not session_id or not secret:
        raise ValueError("session id and signing secret are required")

    issued_at = int(time.time()) if now is None else now
    expires_at = issued_at + ttl_seconds
    token_id = secrets.token_urlsafe(16)

    claims = {
        "iss": ISSUER,
        "aud": audience,
        "iat": issued_at,
        "exp": expires_at,
        "jti": token_id,
        "sid": session_id,
    }
    body = _b64url(json.dumps(claims, sort_keys=True, separators=(",", ":")).encode())
    signature = hmac.new(secret.encode(), body.encode(), hashlib.sha256).digest()
    return MintedDelegation(
        token=f"{body}.{_b64url(signature)}",
        token_id=token_id,
        audience=audience,
        expires_at=expires_at,
    )


# Opaque reference to the Home Person who logged in. Lets the BFF recognise "the same
# person" without ever holding or showing the Person id. Hex HMAC-SHA256 under the
# delegation secret; the label separates it from every other use of that secret.
PERSON_REF_LABEL = b"episteck-person-ref\x00"


def person_ref(person_id: str, secret: str) -> str:
    if not person_id:
        raise ValueError("person id is required")
    return hmac.new(
        secret.encode(), PERSON_REF_LABEL + person_id.encode(), hashlib.sha256
    ).hexdigest()


def refs_match(a: str, b: str) -> bool:
    """An empty reference never matches anything, not even another empty one."""
    if not a or not b:
        return False
    return hmac.compare_digest(a, b)


def redact(value: str | None) -> str:
    """Render a credential safe for logs. Never log the token itself."""
    if not value:
        return "<none>"
    return f"<redacted:{len(value)} chars>"
