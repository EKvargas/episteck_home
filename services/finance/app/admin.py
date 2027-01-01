"""Operator bootstrap CLI. Run on the node as the service user; it has no HTTP surface.

Keeping account and connection creation out of the API means a model or a remote caller
can never add an account. Every command is idempotent and audited as channel ``admin``.
Secrets are only ever read from, or written to, mode-600 files; nothing secret is printed.

    python -m app.admin init-workspace --name Home --owner PSN-...
    python -m app.admin claim-simplefin --setup-token-file T --out SECRETS/conn-1.simplefin
    python -m app.admin add-connection --id conn-1 --provider simplefin --owner PSN-...
    python -m app.admin provider-accounts --connection conn-1
    python -m app.admin link-account --id acc-1 --connection conn-1 --provider-ref ... ...
    python -m app.admin list
    python -m app.admin watch-account acc-1 on        # I2: ask about credits on this account
    python -m app.admin ask-payment acc-1 2026-11-10 123.40  # one that came before the watch
    python -m app.admin own-iban acc-1                 # I2: reads the IBAN, stores its hash
"""
from __future__ import annotations

import argparse
import getpass
import os
import re
import sqlite3
import sys
import uuid
from collections.abc import Mapping, Sequence
from datetime import date, datetime, timezone

import httpx

from . import domain
from .config import SecretFileError, Settings, read_secret_file
from .connectors.base import ConnectorError
from .connectors.simplefin import SimpleFinConnector, TokenAlreadyClaimed, claim
from .money import parse_amount
from .receivables.explain import ask_explain_incoming, is_unsettled
from .receivables.funding import is_history
from .receivables.pending import PendingQueue
from .store.receivables_repo import ReceivablesRepository
from .store.repo import FinanceRepository, IdempotencyConflict
from .wiring import load_eb_credentials, secret_path

MACHINE_CALLER = "svc-finance-admin"
CHANNEL = "admin"
_PROVIDERS = {"simplefin": domain.Provider.SIMPLEFIN,
              "enable_banking": domain.Provider.ENABLE_BANKING}
_IBAN = re.compile(r"[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}")


class AdminError(Exception):
    """A refusal with a static, secret-free message."""


def _values(enum) -> list[str]:
    return [e.value for e in enum]


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="app.admin")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("init-workspace")
    p.add_argument("--name", required=True)
    p.add_argument("--owner", required=True)

    p = sub.add_parser("claim-simplefin")
    p.add_argument("--setup-token-file", required=True)
    p.add_argument("--out", required=True)

    p = sub.add_parser("add-connection")
    p.add_argument("--id", required=True)
    p.add_argument("--provider", required=True, choices=sorted(_PROVIDERS))
    p.add_argument("--owner", required=True)

    p = sub.add_parser("link-account")
    p.add_argument("--id", required=True)
    p.add_argument("--connection", required=True)
    p.add_argument("--provider-ref", required=True)
    p.add_argument("--institution", required=True)
    p.add_argument("--type", required=True, choices=_values(domain.AccountType))
    p.add_argument("--liquidity", required=True, choices=_values(domain.Liquidity))
    p.add_argument("--balance-authority", default="PROVIDER", choices=_values(domain.BalanceAuthority))
    p.add_argument("--preferred-kind", default="BOOKED", choices=_values(domain.BalanceKind))
    p.add_argument("--currency", required=True)
    p.add_argument("--owner", required=True, action="append")
    p.add_argument("--sla-hours", type=int, default=36)

    sub.add_parser("list")

    p = sub.add_parser("provider-accounts")
    p.add_argument("--connection", required=True)

    p = sub.add_parser("watch-account")
    p.add_argument("account_id")
    p.add_argument("state", choices=("on", "off"))

    p = sub.add_parser("ask-payment")
    p.add_argument("account_id")
    p.add_argument("booked_on", type=date.fromisoformat)
    p.add_argument("amount")

    p = sub.add_parser("own-iban")
    p.add_argument("account_id")
    return parser


def _audited(repo: FinanceRepository, workspace_id: str, key: str, command: str,
             payload: dict, effect) -> dict:
    return repo.run_command(workspace_id, key, command, payload, effect,
                            human_actor=None, machine_caller=MACHINE_CALLER, channel=CHANNEL)


def _init_workspace(repo, settings, args) -> None:
    ws = domain.Workspace(settings.workspace_id, args.name, "PERSONAL", domain.WorkspaceStatus.ACTIVE)

    def effect(conn):
        repo.create_workspace_in_tx(conn, ws)
        repo.add_member_in_tx(conn, ws.id, args.owner, "OWNER")
        return {"workspace": ws.id}

    _audited(repo, ws.id, f"admin:init-workspace:{ws.id}", "init-workspace",
             {"name": args.name, "owner": args.owner}, effect)


def _add_connection(repo, settings, args) -> None:
    provider = _PROVIDERS[args.provider]
    if not settings.secrets_dir:
        raise AdminError("FINANCE_SECRETS_DIR is required")
    path = secret_path(settings.secrets_dir, args.id, provider)
    if provider is domain.Provider.ENABLE_BANKING:
        load_eb_credentials(path)  # exists, mode 600, valid JSON with an RSA-looking key field
    else:
        read_secret_file(path)  # exists, mode 600, non-empty
    connection = domain.Connection(args.id, settings.workspace_id, provider, args.owner,
                                   domain.ConnectionStatus.OK)

    def effect(conn):
        repo.add_connection_in_tx(conn, connection)
        return {"connection": args.id}

    _audited(repo, settings.workspace_id, f"admin:add-connection:{args.id}", "add-connection",
             {"provider": args.provider, "owner": args.owner}, effect)


def _connection(repo, settings, connection_id: str) -> domain.Connection:
    connection = next((c for c in repo.list_connections(settings.workspace_id)
                       if c.id == connection_id), None)
    if connection is None:
        raise AdminError("unknown connection")
    return connection


def _link_account(repo, settings, args) -> None:
    connection = _connection(repo, settings, args.connection)
    account = domain.Account(
        id=args.id, workspace_id=settings.workspace_id, owner_person_ids=tuple(args.owner),
        institution=args.institution, type=domain.AccountType(args.type),
        currency=args.currency, liquidity=domain.Liquidity(args.liquidity),
        balance_authority=domain.BalanceAuthority(args.balance_authority),
        movement_authority=connection.provider,
        preferred_balance_kind=domain.BalanceKind(args.preferred_kind),
        freshness_sla_hours=args.sla_hours, connection_id=connection.id,
        provider_account_ref=args.provider_ref)

    def effect(conn):
        repo.add_account_in_tx(conn, account)
        return {"account": account.id}

    _audited(repo, settings.workspace_id, f"admin:link-account:{args.id}", "link-account",
             vars(args) | {"owner": list(args.owner)}, effect)


def _claim(settings, args, transport) -> None:
    token = read_secret_file(args.setup_token_file).decode()
    # Create the destination FIRST (O_EXCL): claiming burns the token, so a destination
    # that cannot be written must be discovered before, not after.
    try:
        fd = os.open(args.out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        raise AdminError("output file already exists; refusing to overwrite a secret") from None
    try:
        access_url = claim(token, transport=transport)
        with os.fdopen(fd, "w") as handle:
            handle.write(access_url + "\n")
    except BaseException:
        try:
            os.remove(args.out)
        except OSError:
            pass
        raise


def _list(repo, settings, out) -> None:
    ws = repo.get_workspace(settings.workspace_id)
    out(f"workspace {settings.workspace_id} status={ws.status.value if ws else 'MISSING'}")
    for c in repo.list_connections(settings.workspace_id):
        out(f"connection {c.id} provider={c.provider.value} status={c.status.value}")
    for a in repo.list_accounts(settings.workspace_id):
        out(f"account {a.id} institution={a.institution} currency={a.currency} "
            f"liquidity={a.liquidity.value} owners={len(a.owner_person_ids)}")


def _provider_accounts(repo, settings, args, transport, out) -> None:
    """The references a provider offers, so the operator can ``link-account`` by them.

    Reference, name, currency and institution only: never a balance, never a secret.
    """
    connection = _connection(repo, settings, args.connection)
    if connection.provider is not domain.Provider.SIMPLEFIN:
        # Enable Banking returns its accounts once, when the owner authorizes the consent.
        raise AdminError("enable banking accounts are listed by the authorization step")
    if not settings.secrets_dir:
        raise AdminError("FINANCE_SECRETS_DIR is required")
    url = read_secret_file(secret_path(settings.secrets_dir, connection.id, connection.provider))
    for account in SimpleFinConnector(url.decode(), transport=transport).list_accounts():
        out(f"{account.ref} | {account.name} | {account.currency} | {account.institution}")


def _account(repo, settings, account_id: str) -> domain.Account:
    account = next((a for a in repo.list_accounts(settings.workspace_id)
                    if a.id == account_id), None)
    if account is None:
        raise AdminError("unknown account")
    return account


def _watch_account(repo, settings, args) -> None:
    """Credits on a watched account are matched to payers or asked about (I2)."""
    _account(repo, settings, args.account_id)
    receivables = ReceivablesRepository(repo)

    def effect(conn):
        receivables.set_watch(conn, settings.workspace_id, args.account_id, args.state == "on")
        return {"account": args.account_id, "watch": args.state}

    # A fresh key each time: on, off and on again must each take effect (and be audited).
    _audited(repo, settings.workspace_id,
             f"admin:watch-account:{args.account_id}:{uuid.uuid4().hex}", "watch-account",
             {"account": args.account_id, "watch": args.state}, effect)


def _ask_payment(repo, settings, args, out) -> None:
    """Asks the owner who sent one posted payment that the matcher passed because its account
    was not watched yet. The usual question: only the owner's answer records anything. A payment
    from before go-live is never asked about: the starting balances already count it (R59)."""
    account = _account(repo, settings, args.account_id)
    amount = parse_amount(args.amount, account.currency)
    receivables = ReceivablesRepository(repo)
    queue = PendingQueue(receivables, lambda: datetime.now(timezone.utc))

    def effect(conn):
        ws = settings.workspace_id
        found = receivables.posted_credits(conn, ws, account.id, args.booked_on, amount)
        if not found:
            raise AdminError("no such payment")
        if len(found) > 1:
            raise AdminError("several payments match")
        root = receivables.movement_root(conn, found[0].id)
        state = receivables.cursor_state(conn, ws)
        if state is None or is_history(receivables, conn, ws, root, state[1]):
            raise AdminError("the payment is from before go-live")
        if not is_unsettled(receivables, conn, ws, root, state[1]):
            raise AdminError("the payment is already explained")
        return {"code": ask_explain_incoming(receivables, conn, ws, found[0], queue).code}

    # A fresh key each time: an open question is returned as it is, never asked twice.
    result = _audited(repo, settings.workspace_id, f"admin:ask-payment:{uuid.uuid4().hex}",
                      "ask-payment", {"account": account.id}, effect)
    out(f"asked {result['code']}")


def _read_iban(stdin) -> str:
    """One IBAN: without echo from a terminal, else one line of stdin. Never printed."""
    raw = getpass.getpass("IBAN: ") if stdin.isatty() else stdin.readline()
    iban = "".join(raw.split()).upper()
    if not _IBAN.fullmatch(iban):
        raise AdminError("expected one IBAN")
    return iban


def _own_iban(repo, settings, args, stdin) -> None:
    """Stores only the peppered hash of one of the owner's own IBANs: credits from it are
    transfers between own accounts and are never asked about (I2)."""
    _account(repo, settings, args.account_id)
    iban_hash = repo.hash_iban(_read_iban(stdin))
    receivables = ReceivablesRepository(repo)

    def effect(conn):
        if iban_hash not in receivables.own_hashes(conn, settings.workspace_id):
            receivables.add_own_identifier(conn, settings.workspace_id, iban_hash)
        return {"account": args.account_id}

    _audited(repo, settings.workspace_id, f"admin:own-iban:{args.account_id}:{iban_hash}",
             "own-iban",
             {"account": args.account_id}, effect)


def run(argv: Sequence[str], env: Mapping[str, str] | None = None, *,
        transport: httpx.BaseTransport | None = None, out=print, stdin=None) -> int:
    try:
        args = _parser().parse_args(argv)
    except SystemExit as exit_:
        return int(exit_.code or 2)
    try:
        settings = Settings.from_env(env)
        repo = FinanceRepository(settings.db_path, pepper=settings.pepper)
        if args.command == "init-workspace":
            _init_workspace(repo, settings, args)
        elif args.command == "claim-simplefin":
            _claim(settings, args, transport)
        elif args.command == "add-connection":
            _add_connection(repo, settings, args)
        elif args.command == "link-account":
            _link_account(repo, settings, args)
        elif args.command == "provider-accounts":
            _provider_accounts(repo, settings, args, transport, out)
        elif args.command == "watch-account":
            _watch_account(repo, settings, args)
        elif args.command == "ask-payment":
            _ask_payment(repo, settings, args, out)
        elif args.command == "own-iban":
            _own_iban(repo, settings, args, stdin or sys.stdin)
        else:
            _list(repo, settings, out)
    except (AdminError, SecretFileError, TokenAlreadyClaimed, ConnectorError, ValueError,
            KeyError, IdempotencyConflict, sqlite3.IntegrityError) as error:
        # Static, secret-free text only. AdminError messages are written in this file and a
        # ConnectorError's message is its kind; every other type prints its name alone.
        detail = f": {error}" if isinstance(error, (AdminError, ConnectorError)) else ""
        print(f"error: {type(error).__name__}{detail}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(run(sys.argv[1:]))
