# Deployment

## Nodes
- **Ashburn VPS** (US) — `episteck home`. Hosts erp.episteck.com + home.episteck.com
  (Home Control Plane), plus legacy workloads. SSH port 2222, user `frappe`.
- **Nuremberg node** (EU) — `episteck server`. Hosts the agents + domain services.
  SSH port 22, user `episteck`. See node baseline docs.
- Cross-node: **Tailscale** mesh (`episteck-ashburn` 100.71.79.33 /
  `episteck-nuremberg` 100.81.4.57). No cross-region DB.

## Services on Nuremberg (rootless Podman + Quadlet, unprivileged svc users)
| Service | User | Bind | Notes |
| --- | --- | --- | --- |
| Mealie v3.26.0 | svc-mealie (1004) | 127.0.0.1:9925 + tailnet | recipe provider |
| Nutrition API | svc-nutrition (1005) | 127.0.0.1:9930 | FastAPI. Mounts the BLS 4.0 reference database read-only at `/reference` (`BLS_DB=/reference/bls-4.0.sqlite`, host file `/srv/episteck/services/nutrition/reference/bls-4.0.sqlite`, 0440; built locally, never in git) |
| Nutrition MCP | svc-nutrition (1005) | 127.0.0.1:9931 | FastMCP, home-agent connects |
| Home MCP | svc-home-mcp (1006) | 127.0.0.1:9932 | thin business adapter; no Home data store |
| Home BFF `[G1.6]` | svc-home-bff (uid 1007) | 127.0.0.1:9933 + public 443 via nginx | confidential OAuth client + session boundary; holds client secret and user tokens server-side. FastAPI/uvicorn, rootless Quadlet. Runbook: `deploy/home-bff/README.md` |
| Finance API `[I1, not deployed]` | svc-finance (uid assigned at creation) | 127.0.0.1:9935 | FastAPI, read-only overview; mounts only the pepper from `secrets/` |
| Finance MCP `[I1, not deployed]` | svc-finance | 127.0.0.1:9936 | FastMCP `finance_overview`; reachable by Hermes only through the gateway (Phase B) |
| Finance sync `[I1, not deployed]` | svc-finance | none | `finance-sync.timer` twice a day runs `python -m app.sync`; only unit that reads provider credentials |
| Health API and MCP `[built, not deployed]` | svc-health (uid assigned at creation) | 127.0.0.1:9938 (API), 127.0.0.1:9939 (MCP) | FastAPI and FastMCP over one SQLite store; the MCP is reachable only through the gateway. Steps before the first start: `deploy/gateway/README.md` (ADR-0018) |
| infra-agent gateway | infra-agent (1002) | none public | system-scope systemd |
| home-agent gateway | home-agent (1003) | none public | user-scope systemd |
| home-agent-ana gateway `[Nutrition R1, not deployed]` | home-agent-ana | none public; reaches only gateway `127.0.0.1:9937` | user-scope systemd, `MemoryMax=900M`; Ana's Telegram agent. See `AGENTS.md` and `docs/runbooks/nutrition-r1-rollout.md` |

Only the Home BFF is exposed publicly, on 80/443 via nginx at
`bff.home.episteck.com` `[G1.6]` — a browser must reach the OAuth callback over HTTPS.
Application ports stay on loopback; `/delegation` is denied at the proxy. Every other
service remains unreachable from the Internet.

## Source & image flow
- **Home product code:** `EKvargas/episteck_home` (canonical). Company code:
  `EKvargas/episteck`.
- Nutrition service image built on Nuremberg from a recorded commit SHA of
  `episteck_home` (rootless podman build), deployed via Quadlet. The G1.5 cutover
  image is `localhost/episteck-nutrition:7af4cd8`.
- **Home Control Plane app:** the `episteck_home` Frappe app is installed onto the
  `home.episteck.com` bench on Ashburn (provisioning over SSH; schema via
  `bench migrate`). Application code is mirrored from GitHub `main` only by the
  `episteck-deploy` job's dedicated `episteck_home` block.
- **Home MCP image:** built on Nuremberg from `services/home-mcp` at the recorded
  `episteck_home` commit. It connects to `home.episteck.com` through the Ashburn
  Tailscale address while retaining TLS hostname verification. The validated image
  is `localhost/episteck-home-mcp:243bede`.
- **Nutrition authorization:** both Nutrition containers receive a dedicated Home
  API machine credential and resolve the Home hostname to the Tailscale address.
  There is no cross-region database connection and no authorization cache.

## Nutrition reference data and Ana's agent `[Nutrition R1, not deployed]`
- The BLS 4.0 database (Max Rubner-Institut, CC BY 4.0) is built locally by `services/nutrition/scripts/import_bls.py` (7140 foods), staged with `scp` and installed 0440 for `svc-nutrition`. Both Nutrition containers mount it `:ro`. It needs no backup of its own: it is rebuilt from the source workbook.
- Ana's Hermes (`home-agent-ana`) reaches Home and Nutrition only through the second gateway listener `127.0.0.1:9937`, whose mint stamps runtime `home-agent-ana`. Rollout order, rollback and checks: `docs/runbooks/nutrition-r1-rollout.md`.
- Images roll out with `deploy/ops/image-rollout.sh` (preview, apply, verify, rollback) and the owner runs every live step.

## Human authentication `[G1.6]`

The **Home BFF** on the Nuremberg EU node is the only OAuth client. It is
**confidential**: the client secret never leaves the server and the authorization code
never reaches a browser. It always sends S256 PKCE.

Frappe v15.99.0 **cannot require PKCE** — a client that omits `code_challenge` is
accepted (`oauth.py` `validate_code` falls through to `return True`), and `OAuth Client`
has no `public_client` or `require_pkce` field. Creating a public client is therefore
**forbidden**, and direct native/mobile OIDC stays deferred. Mobile ships against the
BFF.

The browser holds only an opaque `Secure + HttpOnly + SameSite` cookie. Per agent turn
the BFF mints a short-lived, single-audience delegation carrying an **opaque session
id and no Person id**.

**Schema note:** the `Home Delegated Session` DocType and the unique index on
`Person.linked_user` require a manual `bench --site home.episteck.com migrate` after
merge. `home.episteck.com` has **no** post-deploy hook (only `imox` does).

Required site config keys: `home_delegation_secret`, `home_delegation_issuer`.
`home_delegation_secret` must match `HOME_DELEGATION_SECRET` in the BFF's
`EnvironmentFile` byte for byte, or every delegation fails closed.

**BFF session state:** `/srv/episteck/services/home-bff/data/bff.sqlite`, owner
`svc-home-bff`, dir `700` / file `600`. Holds OAuth tokens and PKCE verifiers, so it is
treated as a secret and **excluded from backup** (all contents are re-obtainable by
logging in again). Transactions expire in 10 min, sessions in 12 h, purged on `/login`.

## Machine credentials

Home MCP and Nutrition authorization use separate Frappe API Users with no System
Manager role and no Consent Grant or other DocType mutation permission. `[G1.6]` A
machine credential proves only that the service may call the interface; it is **never**
a human actor and alone cannot reach person data. Their API
secrets live only in owner-readable Nuremberg service files. `home-agent` receives
only loopback MCP URLs and cannot read the secrets. The Frappe site allowlists the
machine usernames for actor-aware business methods; this allowlist does not grant
generic DocType access.

`[F3b]` Site config `home_nutrition_machine_user` names Nutrition's Frappe API User. Home
accepts a `svc-nutrition`-audience delegation only from that machine caller, and only at
`check_access`/`check_access_many`. If the key is unset, such delegations never bind.

The Home Agent's persistent policy requires literal `allow: true` before it may call
a person-specific downstream tool. Denial, malformed output, timeout, or unavailable
authorization stops the workflow without parameter substitution or escalation.

Measured live latency and the full runtime matrix are in `G1_5_VALIDATION.md`.

## Off-box backup
restic 0.18.1 → Hetzner Storage Box (u670254, EU, SFTP key-based). Daily systemd
timer, keep 7d/4w/3m, client-side encrypted. Backs up Nutrition SQLite (consistent
`.backup`) + Mealie native zip. Finance (`finance.sqlite`, when deployed): the same consistent `.backup` snapshot, then `PRAGMA integrity_check` on the snapshot; the `secrets/` directory is EXCLUDED (re-obtainable from the providers, same rule as other services). Exact job diff: `docs/runbooks/finance-i1-nuremberg-bringup.md`. Restore validated. Secrets in `/etc/episteck/backup`
(root-only). Hermes state = separate future job.
