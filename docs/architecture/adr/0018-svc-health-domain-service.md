# ADR-0018: svc-health domain service

## Status
Accepted (2026-12-30). Amended 2026-12-31: what the app may write; the explanation, the questions
and the emergency facts; what a viewer is told; how long a rejected draft is kept.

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
doctor's limits, settings, the explanation of what happened (`STORY`), the family's questions for
the doctor (`QUESTION`) and the emergency facts (`EMERGENCY`). It owns no identity, consent or
relationship data.

**Own audience.** Its delegation audience is `svc-health`. Home binds it only for the machine
user in site config `home_health_machine_user`, and that user may present nothing else. Two callers
may have it minted, each delegation for one call:

- the owner's agent runtime, through `/internal/mint_health`, from a stored grant that names
  `svc-health`. Grants given before this do not name it and are not migrated;
- a signed-in browser session, through the BFF's `/delegation?audience=svc-health`, for the app's
  reads and the writes below. The Home Hub server asks for it and sends it to the REST API;
  the browser never receives it.

Every operation makes one `authorize_batch` call with domain `HEALTH` and fails closed on anything
but a complete answer (ADR-0008, ADR-0015).

**Versions and confirmation.** A write is a draft that is shown to its proposer and saved only
when that person confirms it. A confirmed version is immutable, enforced by database triggers; a
correction is a new version. A draft built on an old version is refused. A lab result, appointment,
note or question recorded by mistake is marked withdrawn in a new version, never deleted. The pill
plan, limits, settings, explanation and emergency facts need `MANAGE`.

**Rejected drafts do not stay.** A draft that nobody confirmed holds health values that somebody
typed and then rejected. Saving any draft deletes, in the same transaction, the unconfirmed drafts
of every person that expired more than 7 days before; until then a late yes is told that the draft
expired, and afterwards that there is no such draft. Confirmed drafts stay, because they make a
repeated confirm safe. SQLite overwrites what it deletes with zeros (`secure_delete`), which covers
the database file, but not older backups, or the write-ahead log until SQLite writes over it.

**A theory is not a fact.** A card of the explanation keeps apart what saved reports show
(`known`), what somebody believes (`think`) and what is still to be found out (`ask`). A theory
goes only in `think`, never as a fact in any other field of the card, and a card never says what to
take, change or stop unless the doctor said it. The answer to a question is what the doctor said,
as somebody reports it, never the agent's own. The service checks the shape of a text and never its
truth, so the MCP tool tells the agent all this, and the owner reads the draft before the yes.

**Unknown is not "none".** Every emergency fact that nobody wrote down is null, also when an empty
list was sent, and having no emergency record at all means the same: unknown. "None" exists only
when somebody says it in words, such as "ninguna conocida".

**What a viewer is told.** The summary says `may_write` (`VIEW`, `CREATE` and `UPDATE`) and
`may_manage` (`VIEW` and `MANAGE`), from the one authorization call it already makes. The app uses
them only to leave out a form that would be refused at the end. Whatever Home does not allow is
false, and every write still asks Home.

**What the app may write.** Two kinds: a day (`DAY`) and a question for the doctor (`QUESTION`).
Both are what the family itself knows and types. Of the settings it may change one part, the
profile, and only through the two routes of its own below. The Hub refuses every other kind before
it reads the session, and they go through the owner's agent:

- lab results, appointments and notes come from papers and chat, so what was read is compared with
  the paper before the yes;
- the pill plan and the limits come from the doctor, the agent drafts the explanation, and the rest
  of the settings (the bottles, the hours, the names) says how every day is counted. A wrong one
  changes what is given, what a total says or when the app warns;
- of the emergency facts, the allergies, the conditions, the arm and the hospital come from the
  doctor, a paper or the family. What to do on a day of illness and what to ask before are medical
  instructions, and come only from the doctor or a paper.

This list is not a permission. Who may write is decided here, by asking Home on every call.

**A second net behind that list.** The REST write routes of svc-health take a day, a question and
the settings, because the profile is part of them and the app is meant to change it. Any other kind
is refused on draft and on confirm before anything is looked up, so a mistake in the Hub cannot
change a pill plan. This is not a permission either. The MCP adapter, which the owner's agent uses,
takes every kind.

**The two write routes of the Hub.** `POST /app/api/health/draft` proposes and
`POST /app/api/health/confirm` saves. Each request passes these checks in this order, and the first
that fails is the answer: the `Origin` is the app's own, and so is `Sec-Fetch-Site` when it is sent;
the content is JSON; the body has at most 64 KB, counted as it arrives; it has exactly the fields of
the route; the session is valid; the person is in the list of that session, never replaced by the
signed-in one. Then one delegation and one call. The browser gets only checked fields and fixed
codes, and the log only the step and the outcome.

An open day form reads its day again through `POST /app/api/health/fill`, so that a read that fails
leaves what was entered on the screen. It saves nothing and passes the same checks. Its answer is
what the page of the form would show, built by the same function; whoever may only look gets that
word and nothing of the day. When there is no day to give, the answer is a fixed word for the reason,
the same as in the log, and a form with something entered stays as it is.

**One profile for Nutrition and Health.** A person has one profile: standard, pregnancy, or an
illness that is followed by a doctor. svc-health keeps it in the settings; svc-nutrition keeps the
mode that belongs to it (`GENERAL`, `PREGNANCY`, `DOCTOR`). Neither service calls the other, so the
Hub sets both, with `POST /app/api/profile/draft` and `POST /app/api/profile/confirm`. They make the
same checks in the same order as the two routes above. Besides:

- The browser sends the profile and nothing else of the settings. The Hub reads the saved settings
  and sends all of them back with only the profile changed, also a field it does not know. It gives
  out no draft that would change anything else. The time zone is asked once, for a person who has no
  settings yet.
- The draft asks svc-health first, so somebody without `MANAGE` is refused before anything changes.
  It is given to the browser with a seal: an HMAC, keyed with the session, over the person, the
  profile that was reviewed, the versions of the settings and of the Nutrition profile it was made
  from, and the time. A confirm with another person, another profile or another session is
  `NOT_FOUND`. The answer to the draft also says what Nutrition had: the review shows that.
- The confirm changes Nutrition first and Health second. When Nutrition refuses, nothing has
  changed. When Health refuses after it, the answer is `{nutrition: SAVED, health: FAILED}` with the
  reason, and the same confirm again finishes it: Nutrition is only changed when it does not have
  that mode yet. When the reason is that Health did not answer, the screen says that nobody knows
  whether Health changed too, never that it is missing.
- A confirm changes only what was reviewed. When the settings or the Nutrition profile changed after
  the draft, the answer is a conflict, and the screen makes the review again and asks for a new yes.
- A confirm that Health had saved already says so only while both still have it. When somebody saved
  newer settings since then, or Nutrition has another mode, the answer is a conflict too. When
  Nutrition does not say what it has, the answer is `{nutrition: UNKNOWN, health: SAVED}`.
- After a conflict the screen says only what the new draft read. The change is half done when
  Nutrition has the profile and Health does not. When both have it, no further yes is asked for.
- The two can still differ, because the mode can be changed in the chat. Then both screens say so and
  lead to the choice. The Hub never settles it by itself.

**A confirm without an answer.** When svc-health does not answer in time, nobody knows whether it
saved, and the Hub answers 503. The caller may send the same confirm again: a draft that was already
confirmed answers the version it became and saves nothing twice. So a screen never says "not saved"
after a 503 on confirm. The Hub never repeats a call by itself.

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
