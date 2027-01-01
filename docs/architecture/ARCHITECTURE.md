# Episteck Home — Architecture (canonical, current truth)

> **Read this first.** Before any architectural change, read this file and the
> relevant ADRs in `adr/`. Do not silently contradict accepted decisions. If the
> architecture changes: update this file, add/update an ADR, update `STATUS.md`,
> and commit the docs **with** the implementation change. Git documentation is the
> architecture source of truth. (See `ROADMAP.md` §Change Rule.)

**Status date:** 2026-09-16 · **Scope:** describes what EXISTS today plus clearly
labelled `[PLANNED]` / `[CONTRACT-ONLY]` items. No aspirational fiction.

## 1. What Episteck Home is

Episteck Home is a privacy-first personal/family operating system. A conversational
**Home Agent** helps a household coordinate nutrition, health, finance, documents,
tasks and (later) Mind — through **approved tools and APIs**, never through broad
data access. Authorization is explicit and consent-driven.

## 2. Planes and nodes

| Plane | Runs on | Role |
| --- | --- | --- |
| **Home Control Plane** — `episteck_home` Frappe app on **home.episteck.com** | Ashburn VPS | Canonical identity, family/care relationships, consent, coordination. `[LIVE]` |
| **Episteck company ERP** — `erp.episteck.com` | Ashburn VPS | Company-internal ERP. **Separate** from Home. Not part of this product. |
| **Domain services** | Nuremberg node | Independent specialized services (Nutrition, Mealie, Finance `[I1 LIVE]`, Health `[built, not deployed]`, future FHIR/Device Gateway/Mind/Knowledge) |
| **Agents** | Nuremberg node | Two independent Hermes instances: `infra-agent` (privileged ops) and `home-agent` (unprivileged, user-facing) |
| **Home BFF** — confidential OAuth client + session boundary | **Nuremberg node (EU)** | Holds the client secret and user tokens server-side; browser gets an opaque cookie. Mints short-lived delegations. `[G1.6]` |

Nodes are separate (US Ashburn / EU Nuremberg). Cross-node calls use **Tailscale**,
never public unauthenticated endpoints and **never cross-region DB connections**.

## 3. Current component map

```mermaid
flowchart TB
  user([User / tablet / voice / mobile])

  subgraph NBG["Nuremberg node (EU)"]
    BFF["Home BFF :9933 (confidential OAuth client)<br/>opaque Secure+HttpOnly cookie<br/>[G1.6]"]
    HA["home-agent (Hermes, unprivileged)"]
    IA["infra-agent (Hermes, privileged)"]
    HMCP["Home MCP :9932 (loopback)<br/>[LIVE]"]
    subgraph NUT["svc-nutrition (rootless Podman)"]
      NAPI["Nutrition API :9930 (loopback)"]
      NMCP["Nutrition MCP :9931 (loopback)"]
    end
    subgraph FIN["svc-finance (rootless Podman) [I1 — LIVE]"]
      FAPI["Finance API :9935 (loopback)"]
      FMCP["Finance MCP :9936 (loopback)"]
      FSYNC["sync timer (same image)"]
    end
    MEAL["Mealie :9925 (loopback + tailnet)"]
    BKP["restic → Hetzner Storage Box (off-box DR)"]
  end

  subgraph ASH["Ashburn VPS (US)"]
    HOME["home.episteck.com — episteck_home Frappe app<br/>(Home Control Plane: Person/Circle/Consent)"]
    ERP["erp.episteck.com — company ERP (separate)"]
  end

  FDC["USDA FoodData Central"]:::ext
  OFF["Open Food Facts"]:::ext
  BANKS["Banks: SimpleFIN (BofA), Enable Banking PSD2 (Sparkasse, Trade Republic)"]:::ext
  OAI["OpenAI (openai-codex, home-agent model)"]:::ext

  user -- login (OAuth code + S256 PKCE) --> BFF
  BFF -- confidential OAuth --> HOME
  user -- "Telegram (owner allowlist)" --> HA
  HA -- "model calls" --> OAI
  HA -- "MCP via gateway :9934<br/>(finance delegation, ADR-0015)" --> FMCP
  FMCP -- "authorize_batch, once per operation<br/>(machine token + delegation)" --> HOME
  user -- "PSD2 bank redirect via nginx (ADR-0013)" --> FAPI
  FSYNC -- "read balances" --> BANKS
  FIN --> BKP
  BFF -- "short-lived delegation<br/>(opaque session id, no Person id)" --> HA
  HA -- "MCP via gateway :9934<br/>Ana's agent: :9937 (no Finance)" --> HMCP
  HA -- "MCP via gateway :9934<br/>Ana's agent: :9937 (no Finance)" --> NMCP
  HMCP -- "machine token + delegation<br/>(actor resolved server-side)" --> HOME
  NMCP --> NAPI
  NAPI -- adapter/token --> MEAL
  NAPI -- provider chain --> FDC
  NAPI -- provider chain --> OFF
  NAPI -- "resolves actor INDEPENDENTLY, then<br/>check_access (machine token + delegation)" --> HOME
  IA -- admin --> NUT
  IA -- admin --> MEAL
  NUT --> BKP
  MEAL --> BKP

  classDef ext fill:#eee,stroke:#999,stroke-dasharray:3 3;
```

### 3.1 Home business API and actor boundary `[G1.6 — trusted actor binding]`

**`actor_person_id` is never an input.** It is always a server-side derivation of
validated authentication context:

```
validated authentication -> Frappe User -> Person.linked_user -> actor
```

Neither `actor_person_id` nor `User.name` is ever a caller assertion. No Home business
method, MCP tool, or Nutrition route accepts an actor parameter, so actor substitution
is **unrepresentable** rather than merely rejected. `subject_person_id` remains a
parameter — the person legitimately asks about someone else — and is still gated by
`can_access`.

`get_person` checks discoverability from self, visible circle/care context, or
effective consent **before** loading the Person. Circle rosters require actor
membership, care queries are filtered to the actor, and effective-access queries can
inspect only that actor's access.

**Dual principal.** Every delegated sensitive request carries two independent
principals: `machine_caller` (proven by the service API key) and `human_actor`
(resolved from the delegated session). A service credential proves only "this service
may call this interface"; it never means "this service is Person X". Both identities
are retained in audit context. A machine credential alone yields `PermissionError`.

**Delegated context, not a trusted header.** A short-lived, single-audience,
replay-resistant token carries an **opaque session id** and never a Person id. A plain
`X-Actor-ID` header is forbidden. Frappe `auth_hooks` verifies it and maps the session
to a User via a `Home Delegated Session` record, so logout and revocation deny the very
next call. `Person.linked_user` is unique; ambiguity fails closed.

**Agent runtime grant `[H5]`.** The agent no longer depends on a browser login: the owner
grants their own agent (`home-agent-primary`; per person since ADR-0017) a revocable session of at most 90 days (self-service, human OAuth
token only, runtime and grantee allowlists in site config). Delegations are still 120 s,
single use, without a Person id. See `adr/0009-trusted-actor-binding.md` and
`adr/0010-agent-runtime-grant.md`.

**Per-person agent runtimes.** A second agent, `home-agent-ana`, acts only as Ana. The runtime
comes from the gateway port and the Linux uid, never from the caller: `:9934` (uid 1003) stamps
`home-agent-primary`; `:9937` (only the `home-agent-ana` uid) stamps `home-agent-ana` and has no
Finance route. The BFF reads `X-Runtime-ID` and returns 401 for a missing or unknown value.
Grants carry an HMAC of the Home Person id, and each person can see and revoke only their own.
Ana's grant never includes Finance. See `adr/0017-per-person-agent-runtimes.md`.

The Nuremberg Home MCP is a thin business adapter only. It owns no identity, consent,
or family data and exposes no consent mutation. It canonicalizes agent-supplied
domain/action display casing before the canonical Frappe policy validates the exact
values. A Home Agent deny/invalid/indeterminate result is terminal: it may not retry
with altered parameters or call the downstream domain tool. Frappe remains the
Control Plane.

## 4. Key decisions (see ADRs)

1. **home.episteck + episteck_home Frappe = the Home Control Plane** for Person,
   Circle, CircleMembership, CareRelationship, ConsentGrant, CareJourney,
   FeatureActivation. **No `svc-home-core`.** → `adr/0001-home-control-plane-is-frappe.md`
2. **Domain services stay independent** — each owns its truth; no universal DB. →
   `adr/0002-independent-domain-services.md`
3. **Two independent Hermes agents** — `infra-agent` (privileged) and `home-agent`
   (unprivileged). Separate identities/state/systemd scope. →
   `adr/0003-two-hermes-agents.md`
4. **svc-nutrition is the Nutrition source of truth** (profiles, targets, planned/
   actual intake, deterministic calc). → `adr/0004-svc-nutrition-source-of-truth.md`
5. **Mealie is a recipe/meal-plan/shopping provider only** — behind an Episteck
   adapter; Mealie tokens are provider credentials, not authorization. →
   `adr/0005-mealie-as-provider.md`
6. **Family/Care graph** — Person/Circle/CareRelationship; membership ≠
   authorization. → `adr/0006-family-care-graph.md`
7. **Knowledge architecture** — governance layer owning Scope/Episode/Claim with
   provenance; candidate tech (Mem0/Docling/pgvector) not installed. →
   `adr/0007-knowledge-architecture.md`
8. **Consent is centralized + fail-closed** (`can_access`). →
   `adr/0008-consent-fail-closed.md`
9. **Trusted actor binding** — actor is derived from an authenticated session, never
   supplied; confidential BFF on the EU node; dual principal; native OIDC deferred
   because Frappe cannot require PKCE. → `adr/0009-trusted-actor-binding.md`
10. **Agent runtime grant** `[H5]` — the owner explicitly grants `home-agent-primary` up to
    90 days of delegated access, revocable and independent of browser sessions. A grant is a
    long-lived `Home Delegated Session` (`client = agent-runtime:<id>`); the BFF keeps only a
    pointer row with no OAuth tokens. → `adr/0010-agent-runtime-grant.md`. Amended by
    ADR-0017: one runtime per agent (`home-agent-primary`, `home-agent-ana`), each grant
    owned by one person.
11. **svc-finance is the Finance source of truth** — bank-first connectors, immutable
    facts, one balance authority per account, workspace-partitioned, authorization
    delegated to Home, read-only in v1. → `adr/0011-svc-finance-domain-service.md`
12. **Finance has exactly one public route, the PSD2 callback** —
    `bff.home.episteck.com/finance/connect/callback` (GET) to the Finance API. The
    single-use state is its authority; it stores the code and the operator's command
    exchanges it, so the API never holds a provider key. → `adr/0013-finance-psd2-callback.md`
13. **Finance asks Home once per operation** — its own audience (`svc-finance`, accepted
    only from its machine user), one `authorize_batch` call for the actor and every
    co-owner, and its own mint route `/gateway/finance/` with nft port `9936`. Any
    non-answer from Home is a refusal with no data (503). → `adr/0015-finance-authorization-through-home.md`

## 5. Cross-cutting rules

- **Authorization before retrieval.** No sensitive data is fetched before
  `can_access` allows it. Membership/care relationship alone never authorizes.
- **Actor identity is derived, never asserted.** `[G1.6]` No caller — user, LLM, tool
  argument, client JSON, or header — may supply an actor. A machine credential is a
  service identity and never a human one.
- **Provenance everywhere.** Nutrition facts, targets, intake, and Knowledge claims
  all carry a source. AI output is a proposal/hypothesis until user-confirmed.
- **Secrets never in Git, never to home-agent, never in MCP output or logs.**
- **Deterministic domain math.** LLMs explain; they never fabricate nutrient
  numbers or authoritative values.

See `DATA_OWNERSHIP.md`, `SECURITY_AND_CONSENT.md`, `KNOWLEDGE.md`, `AGENTS.md`,
`DEPLOYMENT.md`, `ROADMAP.md`, `STATUS.md`, and `G1_5_VALIDATION.md`.
