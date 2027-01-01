"""Auth-hook tests: session -> User binding, revocation, and logout (G1.6).

These cover the transport seam that maps a verified delegation to an authenticated
Frappe User. The hook never accepts a Person id from any caller.
"""
from __future__ import annotations

import importlib
import sys
import time
import types
from types import SimpleNamespace

import pytest

from episteck_home.identity.delegation import sign

SECRET = "hook-secret"
ISSUER = "episteck-home-bff"
# The hook derives its clock from real epoch UTC (time.time()), never from the site's
# naive local datetime — see auth_hook TIME IS UTC. So these tokens must be minted
# against real time, not a frozen constant, or every one of them reads as expired.
NOW = int(time.time())


def _claims(**overrides):
    base = {
        "iss": ISSUER,
        "aud": "home-control-plane",
        "iat": NOW,
        "exp": NOW + 120,
        "jti": "tok-1",
        "sid": "sess-1",
    }
    base.update(overrides)
    return base


def _make_fake_frappe():
    fake = types.ModuleType("frappe")
    fake.session = SimpleNamespace(user="home-mcp@example.invalid")
    fake.local = SimpleNamespace()
    fake.conf = {
        "home_delegation_secret": SECRET,
        "home_delegation_issuer": ISSUER,
    }
    fake.headers = {}
    fake.sessions = {
        "sess-1": {"user": "person@example.invalid", "status": "Active", "expires_at": None},
        "sess-revoked": {"user": "person@example.invalid", "status": "Revoked", "expires_at": None},
        "sess-expired": {
            "user": "person@example.invalid",
            "status": "Active",
            "expires_at": "2000-01-01 00:00:00",
        },
        "sess-disabled": {"user": "disabled@example.invalid", "status": "Active", "expires_at": None},
    }
    fake.users = {
        "person@example.invalid": {"enabled": 1},
        "disabled@example.invalid": {"enabled": 0},
    }

    fake.get_request_header = lambda name: fake.headers.get(name)

    def get_all(doctype, filters=None, fields=None, **kwargs):
        assert doctype == "Home Delegated Session"
        row = fake.sessions.get((filters or {}).get("name"))
        if not row or row["status"] != (filters or {}).get("status"):
            return []
        return [{"user": row["user"], "expires_at": row["expires_at"]}]

    class _DB:
        def get_value(self, doctype, name, fieldname):
            assert doctype == "User"
            return fake.users.get(name, {}).get(fieldname)

    fake.get_all = get_all
    fake.db = _DB()
    fake.utils = SimpleNamespace(
        now_datetime=lambda: SimpleNamespace(timestamp=lambda: NOW),
        now=lambda: "2026-09-16 00:00:00",
    )
    # The hook makes an atomic single-use claim in the shared cache. Without a cache
    # the claim is indeterminate and the hook denies — correct behaviour, but it
    # would mask what these tests are actually about. Replay itself is covered in
    # test_replay_enforcement.py.
    fake.conf["db_name"] = "_test_auth_hook_db"
    claimed: set[str] = set()

    class _Cache:
        def set(self, key, value, nx=False, ex=None):
            if nx and key in claimed:
                return None
            claimed.add(key)
            return True

    fake.cache = _Cache
    return fake


@pytest.fixture
def hook(monkeypatch):
    fake = _make_fake_frappe()
    monkeypatch.setitem(sys.modules, "frappe", fake)
    sys.modules.pop("episteck_home.identity.auth_hook", None)
    module = importlib.import_module("episteck_home.identity.auth_hook")
    return module, fake


def _token(**overrides):
    return sign(_claims(**overrides), SECRET)


def test_valid_delegation_binds_the_session_user(hook):
    module, fake = hook
    fake.headers["X-Episteck-Delegation"] = _token()
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user == "person@example.invalid"
    assert fake.local.episteck_machine_caller == "home-mcp@example.invalid"


def test_no_header_leaves_no_delegated_user(hook):
    module, fake = hook
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_anonymous_request_cannot_bootstrap_identity(hook):
    """A delegation header alone, with no authenticated machine caller, is inert."""
    module, fake = hook
    fake.session.user = "Guest"
    fake.headers["X-Episteck-Delegation"] = _token()
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_revoked_session_denies_on_the_next_call(hook):
    """Logout: the token is still cryptographically valid, the session is not."""
    module, fake = hook
    fake.headers["X-Episteck-Delegation"] = _token(sid="sess-revoked")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_expired_session_record_denies(hook):
    module, fake = hook
    fake.headers["X-Episteck-Delegation"] = _token(sid="sess-expired")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_disabled_user_denies_even_with_a_live_session(hook):
    module, fake = hook
    fake.headers["X-Episteck-Delegation"] = _token(sid="sess-disabled")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_unknown_session_denies(hook):
    module, fake = hook
    fake.headers["X-Episteck-Delegation"] = _token(sid="sess-does-not-exist")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_forged_signature_denies(hook):
    module, fake = hook
    fake.headers["X-Episteck-Delegation"] = sign(_claims(), "attacker-secret")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_wrong_audience_denies(hook):
    """A delegation minted for Nutrition must not bind at the Control Plane."""
    module, fake = hook
    fake.headers["X-Episteck-Delegation"] = _token(aud="svc-nutrition")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_expired_token_denies(hook):
    module, fake = hook
    fake.headers["X-Episteck-Delegation"] = _token(iat=NOW - 600, exp=NOW - 1)
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_missing_secret_configuration_fails_closed(hook):
    module, fake = hook
    fake.conf["home_delegation_secret"] = None
    fake.headers["X-Episteck-Delegation"] = _token()
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_a_person_id_in_the_header_is_not_an_identity(hook):
    """Amendment A7: a plain actor header must never work."""
    module, fake = hook
    fake.headers["X-Episteck-Delegation"] = "PSN-00001"
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_hook_never_raises_into_the_request_path(hook):
    module, fake = hook

    def explode(*args, **kwargs):
        raise RuntimeError("database down")

    fake.get_all = explode
    fake.headers["X-Episteck-Delegation"] = _token()
    module.establish_delegated_context()  # must not raise
    assert fake.local.episteck_delegated_user is None


NUTRITION_CALLER = "nutrition@example.invalid"


def _configure_nutrition_caller(fake):
    fake.conf["home_nutrition_machine_user"] = NUTRITION_CALLER


def test_nutrition_audience_binds_for_the_configured_nutrition_caller(hook):
    module, fake = hook
    _configure_nutrition_caller(fake)
    fake.session.user = NUTRITION_CALLER
    fake.headers["X-Episteck-Delegation"] = _token(aud="svc-nutrition", jti="tok-n1")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user == "person@example.invalid"
    assert fake.local.episteck_delegation_audience == "svc-nutrition"


def test_nutrition_audience_from_another_machine_caller_denies(hook):
    module, fake = hook
    _configure_nutrition_caller(fake)  # caller stays home-mcp@example.invalid
    fake.headers["X-Episteck-Delegation"] = _token(aud="svc-nutrition", jti="tok-n2")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None
    assert fake.local.episteck_delegation_audience is None


def test_nutrition_audience_denies_when_nutrition_caller_is_not_configured(hook):
    module, fake = hook
    fake.session.user = NUTRITION_CALLER
    fake.headers["X-Episteck-Delegation"] = _token(aud="svc-nutrition", jti="tok-n3")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_rejected_nutrition_token_does_not_burn_its_id(hook):
    module, fake = hook
    _configure_nutrition_caller(fake)
    fake.headers["X-Episteck-Delegation"] = _token(aud="svc-nutrition", jti="tok-n4")
    module.establish_delegated_context()  # presented by home-mcp: rejected
    assert fake.local.episteck_delegated_user is None
    fake.session.user = NUTRITION_CALLER
    module.establish_delegated_context()  # same token, right caller: still first use
    assert fake.local.episteck_delegated_user == "person@example.invalid"


def test_expired_nutrition_token_denies(hook):
    module, fake = hook
    _configure_nutrition_caller(fake)
    fake.session.user = NUTRITION_CALLER
    fake.headers["X-Episteck-Delegation"] = _token(
        aud="svc-nutrition", jti="tok-n5", iat=NOW - 600, exp=NOW - 1
    )
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


FINANCE_CALLER = "finance@example.invalid"


def _configure_finance_caller(fake):
    fake.conf["home_finance_machine_user"] = FINANCE_CALLER


def test_finance_audience_binds_for_the_configured_finance_caller(hook):
    module, fake = hook
    _configure_finance_caller(fake)
    fake.session.user = FINANCE_CALLER
    fake.headers["X-Episteck-Delegation"] = _token(aud="svc-finance", jti="tok-f1")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user == "person@example.invalid"
    assert fake.local.episteck_delegation_audience == "svc-finance"


def test_finance_audience_denies_for_any_other_machine_caller(hook):
    module, fake = hook
    _configure_finance_caller(fake)  # caller stays home-mcp@example.invalid
    fake.headers["X-Episteck-Delegation"] = _token(aud="svc-finance", jti="tok-f2")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None
    assert fake.local.episteck_delegation_audience is None


def test_finance_audience_denies_when_finance_caller_is_not_configured(hook):
    module, fake = hook
    fake.session.user = FINANCE_CALLER
    fake.headers["X-Episteck-Delegation"] = _token(aud="svc-finance", jti="tok-f3")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_finance_caller_cannot_present_a_nutrition_audience(hook):
    module, fake = hook
    _configure_finance_caller(fake)
    _configure_nutrition_caller(fake)
    fake.session.user = FINANCE_CALLER
    fake.headers["X-Episteck-Delegation"] = _token(aud="svc-nutrition", jti="tok-f4")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_other_callers_still_present_a_control_plane_audience_with_finance_configured(hook):
    module, fake = hook
    _configure_finance_caller(fake)  # caller stays home-mcp@example.invalid
    fake.headers["X-Episteck-Delegation"] = _token(aud="home-control-plane", jti="tok-f7")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user == "person@example.invalid"


def test_nutrition_caller_cannot_present_a_finance_audience(hook):
    module, fake = hook
    _configure_finance_caller(fake)
    _configure_nutrition_caller(fake)
    fake.session.user = NUTRITION_CALLER
    fake.headers["X-Episteck-Delegation"] = _token(aud="svc-finance", jti="tok-f5")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


def test_finance_caller_cannot_present_the_default_control_plane_token(hook):
    """B11 F3 (2026-11-15) reverses the old one-way isolation: Finance's machine user
    no longer binds a Control Plane delegation, only its own svc-finance audience."""
    module, fake = hook
    _configure_finance_caller(fake)
    fake.session.user = FINANCE_CALLER
    fake.headers["X-Episteck-Delegation"] = _token(jti="tok-f8")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None
    assert fake.local.episteck_delegation_audience is None


def test_control_plane_binding_records_its_audience(hook):
    module, fake = hook
    fake.headers["X-Episteck-Delegation"] = _token(jti="tok-c1")
    module.establish_delegated_context()
    assert fake.local.episteck_delegation_audience == "home-control-plane"


def test_recorded_audience_is_reset_on_every_request(hook):
    module, fake = hook
    fake.headers["X-Episteck-Delegation"] = _token(jti="tok-c2")
    module.establish_delegated_context()
    fake.headers.clear()
    module.establish_delegated_context()
    assert fake.local.episteck_delegation_audience is None


# ------------------------------------------------- H5: bound session id (local only)


def test_session_id_is_set_only_after_the_session_binds(hook):
    module, fake = hook
    fake.headers["X-Episteck-Delegation"] = _token(jti="tok-s1")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_session_id == "sess-1"


@pytest.mark.parametrize(
    "case", ["no_token", "guest", "forged", "unknown", "revoked", "disabled", "replay", "exception"]
)
def test_session_id_is_none_on_every_failure_path(hook, case):
    module, fake = hook
    fake.local.episteck_delegated_session_id = "stale-from-previous-request"
    token = _token(jti=f"tok-f-{case}")
    if case == "guest":
        fake.session.user = "Guest"
    if case == "forged":
        token = token[:-3] + "AAA"
    if case == "unknown":
        token = _token(jti="tok-u", sid="sess-missing")
    if case == "revoked":
        token = _token(jti="tok-r", sid="sess-revoked")
    if case == "disabled":
        token = _token(jti="tok-d", sid="sess-disabled")
    if case == "replay":
        fake.headers["X-Episteck-Delegation"] = token
        module.establish_delegated_context()
        fake.local.episteck_delegated_session_id = "stale-from-previous-request"
    if case == "exception":
        def explode(*args, **kwargs):
            raise RuntimeError("database down")
        fake.get_all = explode
    if case != "no_token":
        fake.headers["X-Episteck-Delegation"] = token
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_session_id is None


def test_session_id_never_reaches_logs_or_stage_codes(hook):
    module, fake = hook
    logged = []
    fake.log_error = lambda *args, **kwargs: logged.append((args, kwargs))

    def explode(*args, **kwargs):
        raise RuntimeError("sess-1 leaked?")

    fake.get_all = explode
    fake.headers["X-Episteck-Delegation"] = _token(jti="tok-l1")
    module.establish_delegated_context()
    assert "sess-1" not in repr(logged)
    assert "sess-1" not in fake.local.episteck_delegation_stage


HEALTH_CALLER = "health@example.invalid"


def _configure_health_caller(fake):
    fake.conf["home_health_machine_user"] = HEALTH_CALLER


def test_health_audience_binds_only_for_the_health_machine_user(hook):
    module, fake = hook
    _configure_health_caller(fake)
    _configure_finance_caller(fake)
    _configure_nutrition_caller(fake)
    others = (fake.session.user, NUTRITION_CALLER, FINANCE_CALLER)
    for number, caller in enumerate(others):
        fake.session.user = caller
        fake.headers["X-Episteck-Delegation"] = _token(aud="svc-health", jti=f"tok-h{number}")
        module.establish_delegated_context()
        assert fake.local.episteck_delegated_user is None, caller

    fake.session.user = HEALTH_CALLER
    fake.headers["X-Episteck-Delegation"] = _token(aud="svc-health", jti="tok-h-own")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user == "person@example.invalid"
    assert fake.local.episteck_delegation_audience == "svc-health"

    # With the key unset the audience binds for nobody.
    del fake.conf["home_health_machine_user"]
    fake.headers["X-Episteck-Delegation"] = _token(aud="svc-health", jti="tok-h-unset")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None


@pytest.mark.parametrize(
    "audience", ["home-control-plane", "svc-nutrition", "svc-finance"]
)
def test_health_machine_user_may_present_nothing_else(hook, audience):
    module, fake = hook
    _configure_health_caller(fake)
    _configure_finance_caller(fake)
    _configure_nutrition_caller(fake)
    fake.session.user = HEALTH_CALLER
    fake.headers["X-Episteck-Delegation"] = _token(aud=audience, jti="tok-h-other")
    module.establish_delegated_context()
    assert fake.local.episteck_delegated_user is None
    assert fake.local.episteck_delegation_audience is None
