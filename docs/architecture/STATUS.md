# Status

## Knowledge (2026-11-09)

No Knowledge endpoint, witness service, runtime or production schema is active.

| Item | State |
| --- | --- |
| B1–B6 architecture decisions | ✅ resolved |
| Technology Gate | ✅ closed 2026-09-25: S1 relational owner on **SQLite 3.41.2**. Six pre-runtime obligations remain (durability mode, warm/cold e2e, timing side-channel, R13 production, real R14 domain read, restore-freshness realization) |
| Authorization Plan contract (KAP-1…KAP-10) | ✅ §17 accepted; **§19 recovery amendment ratified for v1 on 2026-11-07** ([ADR-0014](adr/0014-knowledge-authorization-recovery-incarnation.md)) |
| KAP-1 wire contracts | ✅ merged (with #71) |
| KAP-2 PERSON candidate | 🟡 merged 2026-10-24 (#71) and deployed to the Home bench as **inert** code. No import, hook, whitelisted method or schema reaches it; `tests/test_knowledge_disconnected.py` enforces this. R1/R6 fixed locally |
| KAP-2 decisions | ✅ 2026-11-07: Erick is witness operator with no backup delegate (accepted risk); latency screen accepted as a gate ([decision sheet](../../spike/knowledge-kap2-two-host/DECISION_SHEET.md)) |
| KAP-2 R2/R3/R5 | ✅ local, 2026-11-07: writer principal rotation and retirement on every recovery (restore-safe minted credentials); exact-event resolution of unknown outcomes at every mutation position; A10 latency gate enforced ([validation](reviews/2026-11-07-knowledge-kap2-r2-r3-validation.md)) |
| KAP-2 two-host run | ❌ attempt 03 (2026-11-09, `56c7c3f`) **stopped at A6**: A0–A5 passed on MariaDB 11.8.6; the witness lost its pinned reader session after a fresh recovery; 112/400 requests; no latency measured; cleanup verified. **Root cause corrected locally:** on MariaDB 11.4+, PyMySQL silently used TLS on the witness's unix-socket sessions. A Nagle stall and the A9 restart timeout were also fixed. With a local replica of the 11.8.6 witness, all 11 locally executable steps pass. The ratified A10 gate cannot be met across Ashburn↔Nuremberg's ~96 ms RTT. **Decided 2026-11-10:** keep the gate, and run attempt 04 against a new dedicated witness host in Home's region (Hetzner Ashburn). Its MariaDB preparation passed in a local fresh-host test. **Next:** Erick creates the host; read-only RTT and capacity checks; then a new exact-SHA authorization ([decision sheet](../../spike/knowledge-kap2-two-host/DECISION_SHEET.md)) |
| KAP-2 open | ⏳ R4: CIRCLE, production Home writers (pinned sessions must also disable TLS explicitly), process attach and reconcile, RT#2 contexts, reauthorization interface, credential custody. Plus the dedicated Ashburn witness host and a new authorized two-host run |
| KAP-3…KAP-10 | ⏳ not started |

Details: [KAP-2 consolidation handoff](proposals/KNOWLEDGE_KAP2_CONSOLIDATION_HANDOFF.md). The GCS request-time authorization path is rejected.

**Updated:** 2026-11-09

## Live now
| Component | State |
| --- | --- |
| Nuremberg node + Tailscale mesh | ✅ operational |
| infra-agent / home-agent (Hermes) | ✅ operational, independent. `home-agent` answers on Telegram (`@EpisteckHome_bot`, owner allowlist) and runs on `openai-codex` / `gpt-5.6-sol` with no fallback since 2026-11-07 |
| Mealie v3.26.0 | ✅ operational (loopback + tailnet) |
| svc-nutrition (API + MCP) | ✅ operational; USDA prod key live; OFF live; food diary (drafts, confirm, day summary, BLS 4.0) merged to main (#136), not deployed; Nutrition release 1 plan 3 (error mapping, read-only BLS, Ana's agent, the Hoy page and the rollout) merged, not deployed (rollout: `docs/runbooks/nutrition-r1-rollout.md`) |
| Off-box restic backup | ✅ operational + restore validated; Finance SQLite included since 2026-11-07 (tag `finance`) |
| home.episteck.com Frappe site | ✅ live (frappe+erpnext) |
| episteck_home app on home.episteck.com | ✅ actor-aware Control Plane API live |
| Home MCP | ✅ live behind dedicated gateway; direct loopback `:9932` blocked from callers |
| Home BFF (confidential OAuth client, EU node) | ✅ live; public session app + socket-only mint process |
| Hermes delegation gateway | ✅ live on `127.0.0.1:9934`; Home, Nutrition and Finance paths |
| Home Hub (`svc-home-hub`, Nuremberg) | ✅ live; `/app/nutrition` shows the live Nutrition profile panel (F3c). Follow-ups #108/#109 live since 2026-11-07 (image `3b9a3dc`); signed-in banner check pending (owner). The Hoy page (`/app/nutrition/hoy`) merged, not deployed |
| Ana's agent (`home-agent-ana`, Telegram, gateway `:9937`) | ⏳ merged, not deployed; the owner runs the rollout (`docs/runbooks/nutrition-r1-rollout.md`). The `ubuntu:26.04` gateway harness run is still open |
| Olin Finance (`svc-finance`: API `:9935`, MCP `:9936`) | ✅ live since 2026-10-13; image `9b5e9a8` (movements, pots and other debts, the Hub page's read) since 2026-12-31. Bank of America via SimpleFIN (2 accounts) since 2026-10-25; Sparkasse and Trade Republic cash via Enable Banking since 2026-11-07. Backed up nightly; sync timer at 06:20 and 18:20 UTC (#117). Live verification B11 passed 2026-11-08 (`FINANCE_I1_VALIDATION.md`) |
| Health (`svc-health`: API `:9938`, MCP `:9939`) | ⏳ built, not deployed: service, Home audience, mint and gateway route (ADR-0018). Steps before the first start: `deploy/gateway/README.md` |

## G1.5 final state — PASS
| Item | State |
| --- | --- |
| Architecture docs + ADRs + archify diagram | ✅ canonical; final report complete |
| Person/Circle/CircleMembership/CareRelationship | ✅ live; synthetic records only |
| ConsentGrant + can_access policy engine | ✅ live; 11 pure policy tests |
| Actor-aware Home Core API | ✅ live; actor enforcement before Person retrieval |
| Thin Home Agent MCP | ✅ live; exactly seven business-safe tools |
| Nutrition auth migration (client, fail-closed) | ✅ live; Home is sole authority |
| Knowledge contracts + ContextBundle | ✅ pure contracts; no runtime installed |
| Synthetic conversational + latency validation | ✅ pass; see `G1_5_VALIDATION.md` |

## Deliberately NOT done
Real family/health onboarding (G2: user approval recorded 2026-11-15 for Ana's
pregnancy nutrition; release 1 design in progress, see
`docs/superpowers/specs/2026-11-18-nutrition-release-1-design.md`; nothing
implemented or onboarded yet). Knowledge tech install
(Mem0/Graphiti/RAGFlow/pgvector/Docling). FHIR, Device Gateway, Mind, Calendar,
public UI, voice. (Finance I1 runs on the owner's own real data, decision P1.) `svc-home-core` (explicitly rejected — Frappe is the plane).

## Stage completion

| Stage | State |
| --- | --- |
| G1 | ✅ **COMPLETE** |
| G1.5 | ✅ **COMPLETE** |
| G1.6 | ✅ **COMPLETE** — production closeout 2026-09-19 |

Next: **Knowledge KAP-2 close-out** (the Technology Gate closed 2026-09-25), then
KAP-3…KAP-10. **G2** user approval for Ana's pregnancy nutrition is recorded;
the Nutrition release 1 design is in progress and real onboarding is pending. No G1.7
stage is created.

## G1.6 — trusted actor binding (COMPLETE)

| Item | State |
| --- | --- |
| Actor removed from every caller-facing surface | ✅ Home API, 8 MCP tools, Nutrition routes/tools |
| Server-side resolution (session → User → Person) | ✅ `identity/actor.py`, fail-closed |
| Delegated context (pure, verified) | ✅ `identity/delegation.py` — issuer/audience/exp/jti/replay |
| Frappe `auth_hooks` seam + `Home Delegated Session` | ✅ revocation & logout deny next call |
| Dual principal (machine_caller + human_actor) | ✅ retained in audit context |
| Nutrition independent actor resolution | ✅ never accepts an asserted actor |
| Home BFF (confidential client, always S256 PKCE) | ✅ EU node; browser holds no tokens |
| `Person.linked_user` unique + ambiguity fails closed | ✅ schema + tests |
| Consent semantics | ✅ **unchanged** (`policy/access.py` untouched) |
| Authorization cardinality suite | ✅ **56 passing** from deployed SHA; service/HTTP/MCP inventory + replay cases |
| Live delegation matrix on prod runtime | ✅ 10/10 pass |
| PKCE S256 agreement with Frappe's computation | ✅ byte-for-byte on live box |
| Final Hermes/gateway actor proof | ✅ operator `PSN-00001`; zero-role synthetic user `PSN-00002` |
| Nutrition compound proof | ✅ allowed planned→actual; denied synthetic subject created zero rows; test rows removed |
| Final deployed source | ✅ `ddebab6439c9d68487d180dec6995fc546d3cf68` for BFF, Home MCP, Nutrition |

Full runtime, provenance, network, rollback, and trust-boundary evidence is in
`G1_6_VALIDATION.md`.

## H5 — agent runtime grant (LIVE, legacy binding off)

| Item | State |
| --- | --- |
| Home: `open_runtime_grant`, `close_runtime_grant`, `get_runtime_grant_status` | ✅ merged (PR #75), deployed |
| BFF: grant table, `/runtime`, mint precedence, `RUNTIME_LEGACY_BINDING` | ✅ merged (PRs #76, #77), deployed; per-person runtime grants (ADR-0017, `home-agent-ana`) merged, not deployed |
| Live verification | ✅ 2026-10-13: grant carries Hermes with no browser session; Revoke stops it; re-grant restores it |
| `RUNTIME_LEGACY_BINDING` | `off` in both units (grant only) |

Design: `adr/0010-agent-runtime-grant.md`.

## Olin Finance I1 (live; two owner checks open)

Board: `FINANCE_I1_PROGRESS.md`. Evidence: `FINANCE_I1_VALIDATION.md`. Authorization
design: ADR-0011, ADR-0012, ADR-0013 and ADR-0015.

| Item | State |
| --- | --- |
| Architecture proposal (PR #74) and ADR-0011 | ✅ merged |
| `services/finance` (store, read model, API/MCP, connectors) | ✅ live on Nuremberg since 2026-10-13 (#96, #97, #99, #102). Bank of America connected 2026-10-25 via SimpleFIN (runbook 8a); first sync OK |
| Feature Activation DocType + `get_feature_state` (B3, ADR-0012) | ✅ merged (#90) and migrated on home.episteck.com. Finance I1 does not consult it |
| Home changes H1–H4 (audience, `authorize_batch`, Feature Activation, mint + gateway route) | ✅ merged and deployed (#89, #90, #92, #93); `/gateway/finance/` live. Decisions recorded in ADR-0015 (H1, H2, H4) and ADR-0012 (H3) |
| Home accepts `svc-finance` (B1; extends ADR-0009 pattern) | ✅ merged (#89); `home_finance_machine_user` set (2026-10-13) |
| PSD2 callback `/finance/connect/callback` + `app.connect authorize` (B5, ADR-0013) | ✅ live 2026-11-07 (image `6a31366`); nginx route with rate limit (#113) on the BFF vhost; 403/400/404 and 429-after-burst verified, no query string in nginx logs |
| Sparkasse and Trade Republic cash via Enable Banking (runbook 8b) | ✅ connected 2026-11-07 (#119 accepts Trade Republic's single `OTHR` balance; image `dbe6632`). Consents run to 2027-05-06 (Sparkasse) and 2027-02-05 (Trade Republic, 90 days at most): renew Trade Republic before 2027-02-05 |
| Finance backup block and sync timer (runbook 9–10) | ✅ applied 2026-11-07; snapshot `8af2d8ea` holds `finance.sqlite`. Timer schedule fixed in #117 (`06:20,18:20` fired 06:18 and 06:20 only) |
| Olin Finance skill + `finance` MCP on `home-agent` (B9) | ✅ installed 2026-11-07; tool discovery through the gateway works, so the runtime grant covers `svc-finance` (B10) |
| Telegram (B7) and `openai-codex` login (B8) | ✅ 2026-11-07. Bot `@EpisteckHome_bot` answers only the owner's allowlisted account. Model `gpt-5.6-sol` with no fallback, so Finance figures reach OpenAI only (P2) |
| Live verification (B11) | ✅ automated matrix passed 2026-11-08 (`FINANCE_I1_VALIDATION.md`): allow, forged header, direct-port bypass, missing, garbage, replayed and expired delegation, Home refused, hanging, 500 and malformed, log hygiene, model provider. ⏳ owner checks O1 (logout or revoke, then re-grant) and O2 (stranger on Telegram) |
| B11 findings | ✅ owner approved 2026-11-15, all three fixed in one PR: F1 nft lets only `www-data` reach API `:9935` (`deploy/gateway/episteck-gateway.nft`, applied on the node), F2 `bringup.sh build` labels the image `org.opencontainers.image.revision=<sha>` (takes effect on the next Finance build), F3 Home binds only `svc-finance` delegations for `home_finance_machine_user` (`auth_hook._accepted_audiences`, isolation now two-way). Node SSH also hardened the same day: key-only + fail2ban |
| Trade Republic securities (I3) | ⏳ not in I1: PSD2 carries the cash account only. Holdings come from Trade Republic's CSV export (proposal R5) |

## Olin Finance I2 (live; first load in progress)

Board: `FINANCE_I2_PROGRESS.md`. Design: `docs/superpowers/specs/2026-11-18-finance-i2-exchanges-design.md`.
Decision: ADR-0016. Runbook: `docs/runbooks/finance-i2-exchanges.md`.

| Item | State |
| --- | --- |
| I2 family currency exchanges (receivables ledger in svc-finance) | ✅ live since 2026-11-20 (image `3edbc60`; #140 fixed a Python 3.11 start-up crash). Olin skill and the `olin-finance-pending` cron (06:35 and 18:35 UTC) installed. ⏳ the owner's first load, then `watch-account` on the two receiving accounts |
| Home refusals seen by Finance | 2026-11-20 17:03–22:41 UTC every delegated call was refused: an app install on the shared Frappe bench rewrote `sites/apps.txt` without `episteck_home`, because the app had no `patches.txt` (bench only keeps folders with `hooks.py`, `modules.txt` and `patches.txt`). Line restored on the host; the app now ships `patches.txt`, and runbook step 8 counts Home refusals daily |
| `finance_movements` and `finance_summary` (I3 first slice: search, own income and spending, family help) | ✅ live since 2026-12-31 (#142; image `408ecc8`). The chat was not tested by the agent. Runbook: `docs/runbooks/finance-movements.md` |
| Pots and debts apart from the exchanges (household ledger, plan 1: five chat tools, Olin skill 2.2.0) | ✅ live since 2026-12-31 (image `408ecc8`, skill 2.2.0, together with the movements tools). `FINANCE_DEFAULT_HELP_PERSON` is not set (optional); the chat was not tested by the agent. Runbook: `docs/runbooks/finance-household.md` |
| `GET /dashboard`, the one owner-only read for the Hub's Finance page (total without money held for others and its trend, debts, pots, rate comparison, spending; Olin skill 2.3.0) | ✅ live since 2026-12-31 (#155; image `9b5e9a8`), reachable only by nginx until the page's path exists. Release: `docs/runbooks/finance-household.md` step 7 |
| The Hub's Finance page (`/app/finance`, five tabs, only for the persons named on the node; its path to Finance on `127.0.0.1:9941`, ADR-0019) | ⏳ built on the branch `feature/finance-page`. Not merged, not deployed. Runbook: `docs/runbooks/finance-hub.md` |
| Rollout record of the Finance page | Empty until the rollout: date, `main` commit, Hub image ID, the checks that passed, the owner's yes. No figures, names or person ids |

## G2 — approval recorded; onboarding not complete

1. ✅ **Knowledge Technology Gate** closed 2026-09-25 (SQLite 3.41.2 selected; no
   runtime approved).
2. ✅ **User approval, 2026-11-15:** "G2 es aprobado", in the Nutrition session.
   Scope: Ana's pregnancy nutrition diary, simple text/audio/photo capture with
   approximate portions, and source-backed dietary notices. This records project
   authorization; it does not assert that Ana's authenticated sharing consent or
   any runtime ConsentGrant already exists. No real health data was imported.
3. Remaining delivery: concrete G2 / Health architecture (release 1 design:
   `docs/superpowers/specs/2026-11-18-nutrition-release-1-design.md`), Real-Person
   onboarding, and authenticated, scoped ConsentGrants with allow/revoke validation.
   The approval itself must not be requested again for the same scope. Production
   readiness and completion are not implied by this approval.

Duplicate OIDC `sub` remediation is not a G1.6 or G2 actor-binding blocker because the
live path does not consume `sub`. It remains mandatory before any native/public OIDC
client relies on `(issuer, sub)`; no identity-data regeneration was performed.

**Not a blocker:** EU data residency. Stage G1.7 (EU Home Control Plane migration) is
**withdrawn** as of 2026-09-16 — `home.episteck.com` is a personal/family deployment and
Ashburn/US hosting is accepted. Real onboarding may proceed on the existing Ashburn
instance. EU residency is a future commercialization concern only.

## Known notes
- USDA key was logged once to the root-only sudo journal (low risk, user accepted).
- Nutrition's old SQLite consent rows are retained only for audit/migration; current
  source no longer uses them as authorization and exposes no consent endpoint/tool.
- The initial Home Agent trace used lowercase `nutrition`; Home MCP now canonicalizes
  display casing before Frappe validation, and the agent has a persistent deny-stop
  rule. Allow and revoked-deny traces pass.
- Live p95: Home `check_access` 119.88 ms; cross-person Nutrition profile 121.60 ms
  (30 samples each). Full evidence: `G1_5_VALIDATION.md`.
