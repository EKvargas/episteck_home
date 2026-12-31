# ADR-0019: The Hub reads the Finance dashboard through a one-route nginx listener

## Status
Accepted (owner approval of the Finance Hub page design, 2026-12-30). Extends ADR-0015.
Spec: `docs/superpowers/specs/2026-12-30-finance-hub-design.md`, "The path to Finance".
Configuration only so far; nothing is deployed.

Ports 9938 and 9939 and ADR-0018 are reserved by the unmerged Health work.

## Context
The Hub's Finance page needs one owner-only read, `GET /dashboard` on the Finance REST API
(`127.0.0.1:9935`). That API also has write routes and serves the public PSD2 callback, so
nftables lets only nginx (`www-data`) reach it (B11 finding F1). The Hub is a Next.js server
in a rootless container of the user `svc-home-hub`.

## Decision
1. **A listener with one route.** The node's system nginx listens on `127.0.0.1:9941`
   (`deploy/gateway/nginx-finance-dashboard.conf`) and passes `GET /dashboard` to
   `127.0.0.1:9935/dashboard`. Every other path and method is 404. nginx itself answers some
   requests before that, for example 413 to a body over 1 KB, 405 to `TRACE` and `CONNECT`,
   400 to a malformed one. None of them reaches Finance.
2. **One header travels.** Only `X-Episteck-Delegation` is forwarded. Cookies, other request
   headers, the request body and the query string are not. Finance still decides access,
   through Home, as in ADR-0015; this path grants nothing by itself.
3. **One caller.** nftables accepts `127.0.0.1:9941` from the `svc-home-hub` uid and drops
   everyone else. The rules for other ports do not change.
4. **The figures leave no trace.** No access log, error log at `crit`, no response buffering
   or temporary file, no cache, `Cache-Control: no-store` on every answer.
5. **The container.** The Hub forwards `-T,9941` and sets
   `HOME_HUB_FINANCE_BASE_URL=http://127.0.0.1:9941`. Who sees the menu entry
   (`HOME_HUB_FINANCE_PERSON_IDS`) is set in a drop-in on the node, not in the repository.

## Consequences
- A compromised Hub can call the dashboard read and nothing else in Finance, and only with a
  delegation that Home accepts.
- Each further Finance read the Hub needs is a new, reviewed `location`.
- One more port to keep in step across nginx, nftables and the Quadlet, and `render-nft.sh`
  now also needs the `svc-home-hub` user to exist.
- Upstream errors below `crit` are not logged here; Finance logs its own failures by type.

## Alternatives considered
- **Open 9935 to the `svc-home-hub` uid.** Rejected: the Hub could then call the write routes
  and every other read of that API.
- **Route through the MCP gateway's nginx.** Rejected: it serves agent runtimes and mints
  their delegations; the Hub brings the signed-in person's own delegation.
- **A second Finance process that serves only the read.** Rejected: another service to deploy
  and keep in step for what one nginx file does.
- **Publish the read on the public nginx with its own authentication.** Rejected: the figures
  would gain a public route.
