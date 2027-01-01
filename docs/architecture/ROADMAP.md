# Roadmap

## Knowledge Authorization Plan (updated 2026-11-07)

KAP-1 contracts are merged. KAP-2's disconnected PERSON candidate is merged and inert
(#71). The fresh-incarnation recovery amendment was **ratified for v1** on 2026-11-07
([ADR-0014](adr/0014-knowledge-authorization-recovery-incarnation.md)). Erick is the
witness operator and the KAP-2 latency screen is a gate. KAP-2 still needs R2, R3,
R4 and one authorized two-host run; KAP-3–10 follow. The rejected GCS request-time
path is retained only as evidence. The
[consolidation handoff](proposals/KNOWLEDGE_KAP2_CONSOLIDATION_HANDOFF.md) names the
selected files, the next integration gate and the deployment implications.

## Delivered (stages A–G1)
- Nuremberg node baseline; Tailscale mesh; infra-agent + home-agent (independent Hermes).
- Mealie MVP (recipe/meal-plan/shopping provider).
- svc-nutrition MVP: deterministic domain, FastAPI + MCP, planned/actual, provenance.
- Stage F: USDA + Open Food Facts provider chain; DGE/EFSA pregnancy targets; consent
  gate; unknown≠zero; menu planning; home-agent pilot (synthetic).
- Stage G1: off-box restic backup + restore validated; USDA production key live.

**Stage G1 — COMPLETE (PASS).**

## Stage G1.5 — COMPLETE (PASS)
Home Control Plane model + Knowledge contracts + architecture docs. **No real data.**
- ✅ Person/Circle/CircleMembership/CareRelationship/ConsentGrant + central `can_access`.
- ✅ Actor-aware Home Core API + live thin Home Agent MCP.
- ✅ Nutrition Home authorization client + live pre-retrieval fail-closed cutover.
- ✅ Knowledge + ContextBundle contracts (`packages/home-contracts`; no tech installed).
- ✅ Synthetic Home Agent conversation, denial matrix, and latency evidence.

See `G1_5_VALIDATION.md`. Stop here; do not begin G2.

## Stage G1.6 — COMPLETE (PASS)
Actor identity is derived from an authenticated session, never supplied. **No real data.**
- ✅ `actor_person_id` removed from the Home API, all MCP tools, and Nutrition routes.
- ✅ Server-side resolution: validated auth → Frappe User → `Person.linked_user` → actor.
- ✅ Delegated context (opaque session id, single audience, short TTL, replay-resistant).
- ✅ Dual principal: `machine_caller` + `human_actor`, both retained in audit context.
- ✅ Nutrition resolves the actor independently; never trusts an asserted actor.
- ✅ Home BFF: confidential OAuth client on the **EU node**, always S256 PKCE.
- ✅ Consent semantics unchanged; final authorization-cardinality suite passes 56/56.
- ✅ Production cutover complete from SHA `ddebab6439c9d68487d180dec6995fc546d3cf68`.
- ✅ Final operator (`PSN-00001`) and zero-role (`PSN-00002`) Hermes paths proven live.
- ✅ Nutrition allowed, denied, and compound VIEW+CREATE paths proven live; temporary
  synthetic closeout rows removed.

See `adr/0009-trusted-actor-binding.md` and `G1_6_VALIDATION.md`.

## Home Hub F0–F2 — COMPLETE (PASS)

The Home Hub integration foundation, session-bound viewer/bootstrap flow, BFF routing,
and authenticated Hub rollout are complete. The 2026-09-27 live login resolved
`vargas3rick@gmail.com` to `PSN-00013` / Erick Vargas; the bootstrap contained only
his Person context, with no Circle or care relationships. See
`deploy/home-hub/README.md` for the rollout record. Historical F0/F2 design files
may retain their original pre-implementation status labels.

## Home F3 — ARCHITECTURE BOARD DISPOSITION RECORDED

`proposals/HOME_F3_ACTIVE_CONTEXT_DOMAIN_INTEGRATION.md` records the Board-accepted
Person-only active context and one read-only, server-mediated Nutrition profile
vertical. An authorized no-profile response is sufficient for the first live
integration proof; it does not prove populated profile rendering. Home must establish
subject Person existence before any positive authorization decision through its shared
policy boundary. The older foundation's separate F3 context, F4 adapter, and F5 UI
steps become four small F3 implementation reviews. No implementation, deployment,
family topology creation, or real-data onboarding is authorized by this documentation
update. The G2 real family/health onboarding gate below remains in force.

## Gates ahead

### ~~Stage G1.7 — EU Home Control Plane migration~~ `[WITHDRAWN 2026-09-16]`
**Not a blocker. Do not create this stage.** `home.episteck.com` is the operator's own
personal/family deployment, and Ashburn/US hosting for the Home Control Plane is
accepted. Real family onboarding may proceed on the existing Ashburn instance once G1.6
is complete. **Do not migrate `home.episteck.com` during this phase.**

EU data residency is a **future commercialization** concern. Before onboarding external
EU customers, a regional deployment/data-residency strategy will be designed separately —
likely dedicated EU Home instances for those customers rather than migrating the personal
US instance. No stage is scheduled for it.

### Knowledge Technology Gate `[CLOSED 2026-09-25 — SELECTION COMPLETE]`
**B1–B6 are RESOLVED.** Phase 1 was accepted 2026-09-22, the isolated synthetic spike
ran, and the Board closed the Gate on 2026-09-25 with **S1: relational canonical
owner with structured retrieval, on SQLite 3.41.2**
(`proposals/KNOWLEDGE_TECHNOLOGY_GATE.md`, spike report §27). Closing the Gate
authorizes **no** runtime, schema, migration or deployment. Six pre-runtime
obligations remain open:
1. a production durability mode;
2. warm/cold end-to-end latency;
3. timing side-channel closure;
4. a production R13 mechanism;
5. a real R14 domain read;
6. restore-freshness realization.

**Accepted B5 ownership boundary** (`proposals/KNOWLEDGE_B5_OWNERSHIP_BOUNDARIES.md`):
Home is the trusted identity, security-partition resolution and authorization
authority; a **distinct logical Knowledge owner** owns canonical contextual
assertions and Knowledge control state; domain services own structured
operational/domain truth. Physical placement, runtime and storage remain
**undecided** — the gate may choose them, but may not collapse canonical Knowledge
ownership into ordinary Home Control Plane persistence/DocTypes. B5 acceptance
approves **no** runtime implementation.

### The Hub's Finance page `[BUILT ON A BRANCH; NOT MERGED, NOT DEPLOYED]`
The read behind it (`GET /dashboard` in Finance) is live since 2026-12-31. The page and its
path (ADR-0019) are on the branch `feature/finance-page`. Next: review and merge, then the
rollout by `docs/runbooks/finance-hub.md`, with the owner's OK at every stage. It is finished
only when the owner has compared five figures with the chat and says yes; the record goes in
`STATUS.md`.

Not in this release: entering data on the page, spending by category, upcoming bills, and
other people's finances.

### LLM Routing & Cost Management Gate `[FUTURE / PARALLEL]`
Preserve a dedicated architecture gate for inference-provider routing, quota/cost
management, BYOK/user-owned provider credentials, privacy-aware model eligibility, and
bounded Episteck-paid fallback. **OmniRoute is a candidate, not selected or deployed.**

Olin must retain ownership of trusted identity, security partition, domain sensitivity,
provider eligibility, and budget policy; an inference gateway may handle provider
connections, quota awareness, routing/fallback, and usage metering only within those
constraints. See
`proposals/LLM_ROUTING_AND_COST_GATE.md`.

This work may proceed as architecture research in parallel, but it is **not a Knowledge
Technology Gate blocker** and does not authorize production deployment or provider
credential onboarding.

### G2 — Health / real family onboarding `[USER APPROVED; ONBOARDING PENDING]`
First real Person + explicit consent + real Pregnancy Nutrition Profile + real
providers + real meal plan + planned→actual + Home Agent with the real user.

Approval and remaining delivery:
1. ✅ **Knowledge Technology Gate** closed 2026-09-25 (see above).
2. ✅ User explicitly approved G2 on 2026-11-15 for Ana's pregnancy nutrition
   ("G2 es aprobado"); see `STATUS.md`. Do not re-request the same project approval.
3. Concrete G2 / Health architecture, Real-Person onboarding, and authenticated,
   scoped ConsentGrants remain to be delivered and validated. Project approval
   does not create runtime grants or establish another person's sharing consent.

Duplicate OIDC `sub` remediation is deferred under approved amendment A5. The G1.6
actor path does not use `sub`; remediation remains mandatory before any native/public
OIDC client relies on `(issuer, sub)` and is not a G1.6 completion blocker.

EU residency is **not** a blocker — see the withdrawn G1.7 note above.

Trusted actor design, implementation, production cutover, and closeout are complete.
Next for Knowledge: KAP-2 close-out, then KAP-3…KAP-10. G2 pregnancy nutrition has
user authorization recorded; concrete architecture and real onboarding are pending.

### Later
Device Gateway/Withings, FHIR, Mind, Calendar, Documents, Finance, reverse proxy +
public UI, voice, grocery automation.

## Architecture Change Rule (contributors & agents)
Before architectural changes:
1. Read `ARCHITECTURE.md`. 2. Read relevant ADRs. 3. Do not silently contradict
accepted decisions. 4. If architecture changes, update `ARCHITECTURE.md`. 5.
Create/update an ADR. 6. Update `STATUS.md`. 7. Commit documentation **with** the
implementation change. Git documentation is the architecture source of truth.
