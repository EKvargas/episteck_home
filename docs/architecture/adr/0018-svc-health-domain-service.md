# ADR-0018: svc-health domain service

## Status
Accepted (2026-12-30).

## Context

A person looking after their health, or helping a relative, needs one record of what happens day
to day: which pills were taken, readings, what was drunk, lab results, appointments, what the
doctor said. The numbers are sensitive and a wrong one can do harm. The agent reads them from
chat and photos, so a misread must not become a fact. The Care Graph and consent stay in Home,
which already has a `HEALTH` consent domain.

## Decision

`svc-health` is an independent domain service in `services/health`, with a REST API and an MCP
adapter over the same service functions.

**What it owns.** Per person: the day record (doses, hand-entered blood pressure and pulse,
water, urine, meal notes, symptoms), lab results, appointments, doctor notes, the pill plan, the
doctor's limits, and settings. It owns no identity, consent or relationship data.

**Own audience.** Its delegation audience is `svc-health`. Home binds it only for the machine
user in site config `home_health_machine_user`, and that user may present nothing else. Only the
owner's agent runtime may mint it, through `/internal/mint_health`, from a stored grant that
names `svc-health`. Grants given before this do not name it and are not migrated. Every operation
makes one `authorize_batch` call with domain `HEALTH` and fails closed on anything but a complete
answer (ADR-0008, ADR-0015).

**Versions and confirmation.** A write is a draft that is shown to its proposer and saved only
when that person confirms it. A confirmed version is immutable, enforced by database triggers; a
correction is a new version. A draft built on an old version is refused. A lab result, appointment or note
recorded by mistake is marked withdrawn in a new version, never deleted. The pill plan, limits and
settings need `MANAGE`.

**Per-person time zone.** Each person's settings name their time zone, and "today" is computed
there. A day cannot be recorded without it.

**No thresholds of its own.** The service has no built-in thresholds or defaults and gives no
medical advice. It raises an alert in three cases: a value beyond a doctor's limit someone
recorded, a lab result beyond the range the lab itself printed on a side with no recorded limit,
and breathlessness. It reports which limits are missing, and says when a lab result could not be
compared with anything.

## Why not inside Nutrition

Nutrition owns food intake and nutrient targets. Health records have another consent domain,
other readers and other risks. One service would mean one audience and one database for both, so
access to meals would reach lab results (ADR-0002).

## Consequences

**Positive:** health data has its own audience, store and failure domain; a saved record cannot
change silently.

**Negative:** one more service, mint route, gateway route and firewall rule; the owner's agent
must be granted again; reads depend on Home being reachable.
