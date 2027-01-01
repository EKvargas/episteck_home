# Data Ownership

**Principle: no universal database.** Each domain owns its truth; other components
reference it, they do not duplicate it.

| Domain / data | Owner (source of truth) | Notes |
| --- | --- | --- |
| Person, Circle, CircleMembership, CareRelationship, ConsentGrant, CareJourney, FeatureActivation | **Home Control Plane** (`episteck_home` on home.episteck.com) | Identity + relationships + consent + coordination. Feature Activation is a per-Person/Circle on/off switch, not an authorization (ADR-0012) |
| Nutrition Profile, nutrient targets + provenance, planned/actual intake, deterministic calculations | **svc-nutrition** (Nuremberg) | Authoritative Nutrition store (SQLite → repo abstraction) |
| Account balances (as observed by the bank/provider), movements, ECB reference rates used for valuation; later classification and receivables; counterparties, exchanges, running accounts, pending questions (I2, ADR-0016) | **svc-finance** `[I1 — LIVE]` (Nuremberg) | Authoritative Finance store (SQLite). The bank is the source of each balance; Finance keeps the canonical copy. Consent and feature activation stay in Home. Real financial data lives only on Nuremberg and in its encrypted off-box backup (restic). The figures the owner asks for in chat are processed by OpenAI, the `home-agent` model provider, and by no other provider (decision P2). See ADR-0011. PSD2 consent state (state hash, a one-time code kept until the operator's command takes it, session uid map) is Finance's too (ADR-0013). I1 holds cash balances only: securities holdings (Trade Republic CSV export) are I3 |
| Per person: day record (pill doses, hand-entered blood pressure and pulse, water, urine, meal notes, symptoms), lab results as printed, appointments, doctor notes, pill plan, doctor-set limits, settings (the profile with the condition in the family's words, the doctor, the due date and the sections; the hours of the day's moments, the time zone, the bottle sizes and what the family calls each person who saves), the explanation of what happened, the family's questions for the doctor and their answers, and the emergency facts | **svc-health** | Authoritative Health store (SQLite). Every confirmed version is immutable; a write is a draft a person confirms. Consent (domain `HEALTH`) stays in Home. Not coded clinical truth and no device data. See ADR-0018 |
| Recipes, meal plans, shopping lists | **Mealie** (Nuremberg) | Provider only, behind Episteck adapter |
| Clinical truth (diagnoses, conditions) | **FHIR service** `[PLANNED]` | Not built |
| Measurements + device provenance (weight, BP, etc.) | **Device Gateway** `[PLANNED]` | Not built |
| Mind domain truth | **Mind service** `[PLANNED]` | Not built |
| Durable personal/family contextual knowledge | **Knowledge service** `[CONTRACT-ONLY]` | Governance layer; references canonical domain data, never duplicates structured facts |
| Calendar events | **Calendar service/provider** `[PLANNED]` | |

## Knowledge is not a domain-fact duplicate
Knowledge stores contextual/reusable **meaning** and **references** canonical domain
data. Weight → Device Gateway. Diagnosis → FHIR. Nutrition intake → svc-nutrition.
Calendar event → Calendar. Person/Circle → Home Control Plane. Never store
credentials/secrets as Knowledge.

## Company vs Home
`erp.episteck.com` (company ERP) and `home.episteck.com` (Home Control Plane) are
**separate Frappe sites** with separate data. `EKvargas/episteck` = company code;
`EKvargas/episteck_home` = the Home product (canonical).
