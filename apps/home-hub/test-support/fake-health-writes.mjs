import { randomUUID } from 'node:crypto';
import { calendarDate, FILL_QUARTERS, InvalidField, readDay } from './fake-health-day.mjs';
import { keepQuestion, proposedQuestion, takeAsLuz, versionOf, withQuestions } from './fake-health-questions.mjs';

/**
 * The two write routes of svc-health, for days, questions and the settings: a proposal, then the yes that saves it. What
 * a form shows (changes, totals, warnings, rows) is worked out as services/health does, and fake-health-writes.test.mjs
 * holds it against the real answers in health-fixture.json and health-day-cases.json.
 */

const invalid = (field, reason) => ({ status: 422, body: { detail: 'INVALID_FIELD', field, reason } });
const refused = (status, detail) => ({ status, body: { detail } });
const NOT_FOUND = refused(404, 'NOT_FOUND');
const CONFLICT = refused(409, 'VERSION_CONFLICT');
const EXPIRED = refused(409, 'DRAFT_EXPIRED');
/** How long a proposal waits for its yes. */
const DRAFT_MS = 30 * 60_000;

/** What `operation` answers; a field it refuses is a 422. */
export function orRefusal(operation) {
  try {
    return operation();
  } catch (error) {
    if (error instanceof InvalidField) return invalid(error.field, error.reason);
    throw error;
  }
}

/** What a scenario named `draft-<what>` or `confirm-<what>` answers at that step; null never answers. */
const REFUSALS = {
  401: refused(401, 'SESSION_INVALID'),
  403: refused(403, 'ACCESS_DENIED'),
  404: NOT_FOUND,
  409: CONFLICT,
  expired: EXPIRED,
  422: invalid('water.closing_ml', 'OUT_OF_RANGE'),
  503: refused(503, 'SERVICE_UNAVAILABLE'),
  badbody: { status: 200, body: { detail: 'not what the Hub expects' } },
  hang: null,
};

/** What one run of a test has proposed and saved. Every run has its own, so tests side by side do not meet. */
export const newMemory = () => ({
  drafts: new Map(), days: new Map(), questions: new Map(), settings: new Map(), isRaced: false, isRefused: false,
});
const dayKey = (personId, date) => `${personId}/${date}`;

// --- a day, as the service shows it ---

function waterTotal(water, bottle) {
  if (!water) return null;
  const { opening_ml: opening, closing_ml: closing, refills_left_ml: refills, other_ml: other, other_text: text } = water;
  if ([opening, closing, other].every((ml) => ml === null) && refills.length === 0 && !text) return { ml: null, status: 'NO_DATA' };
  const isUnknown = opening === null || closing === null || (text !== '' && other === null)
    || (refills.length > 0 && (bottle === null || refills.includes(null)))
    || (bottle !== null && [opening, closing, ...refills].some((ml) => ml > bottle));
  const ml = isUnknown ? -1 : opening + refills.reduce((sum, left) => sum + bottle - left, 0) + (other ?? 0) - closing;
  return ml < 0 ? { ml: null, status: 'INCOMPLETE' } : { ml, status: 'COMPLETE' };
}

function urineTotal(urine, bottle) {
  if (!urine) return null;
  const { voids } = urine;
  const elsewhere = urine.elsewhere ?? 0;
  const count = voids.length + elsewhere;
  if (count === 0) return { ml: null, count, status: 'NO_DATA' };
  if (bottle === null) return { ml: null, count, status: 'UNMEASURED' };
  const quarters = voids.reduce((sum, { fill }) => sum + FILL_QUARTERS[fill], 0);
  return { ml: voids.length > 0 ? Math.floor((bottle * quarters) / 4) : null, count, status: elsewhere > 0 ? 'PARTIAL' : 'COMPLETE' };
}

const totalsOf = (day, settings) => ({
  water: waterTotal(day.water, settings.water_bottle_ml), urine: urineTotal(day.urine, settings.urine_bottle_ml),
});

function alertsOf(day, targets) {
  const isBeyond = (reading, name) => reading[name] !== null && (
    reading[name] > (targets?.bp_call_above?.[name] ?? Infinity) || reading[name] < (targets?.bp_call_below?.[name] ?? -Infinity)
  );
  return [
    ...(day.symptoms?.flags.includes('BREATHLESSNESS') ? [{ code: 'CALL_NOW', field: 'symptoms' }] : []),
    ...(day.bp ?? []).filter((reading) => isBeyond(reading, 'systolic') || isBeyond(reading, 'diastolic'))
      .map(({ moment }) => ({ code: 'CALL_DOCTOR', field: `bp.${moment}` })),
  ];
}

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNothing = (value) => value === null || value === false || value === '' || (typeof value === 'object' && Object.keys(value).length === 0);

/** Field by field through objects; a list is one field. */
function changesOf(before, after, field = '') {
  if (isRecord(before) || isRecord(after)) {
    const [old, next] = [before ?? {}, after ?? {}];
    return [...new Set([...Object.keys(old), ...Object.keys(next)])]
      .flatMap((name) => changesOf(old[name] ?? null, next[name] ?? null, field ? `${field}.${name}` : name));
  }
  if (JSON.stringify(before) === JSON.stringify(after) || (isNothing(before) && isNothing(after))) return [];
  return [{ field, before, after }];
}

/** `view` with this payload in place of its own. When a pill was last taken is for withSaved: other days say it. */
export function viewWith(view, payload, { settings, targets }) {
  const marked = payload.doses ?? {};
  const rowOf = (row) => {
    const { state = 'UNMARKED', time = null } = marked[row.item_id] ?? {};
    return { ...row, state, time };
  };
  // A pill of another plan is a row only while it is marked, and then it comes first.
  const others = [
    ...view.doses.filter((row) => row.stopped)
      .map(({ item_id, name, dose, moment, in_current_plan }) => ({ item_id, name, dose, moment, in_current_plan })),
    ...view.other_pills,
  ];
  const stopped = Object.keys(marked).flatMap((id) => others.filter((pill) => pill.item_id === id))
    .map((pill) => rowOf({ ...pill, missed_instruction: null, stopped: true, last_taken_on: null }));
  const totals = totalsOf(payload, settings);
  return {
    ...view,
    payload,
    doses: [...stopped, ...view.doses.filter((row) => !row.stopped).map(rowOf)],
    other_pills: others.filter((pill) => !marked[pill.item_id]),
    bp: payload.bp ?? null,
    weight_g: payload.weight_g ?? null,
    water: payload.water ? { ...payload.water, total: totals.water } : null,
    urine: payload.urine ? { ...payload.urine, total: totals.urine } : null,
    meals: payload.meals ?? null,
    symptoms: payload.symptoms ?? null,
    alerts: alertsOf(payload, targets),
  };
}

// --- reading what was saved ---

const limitsOf = ({ summary }) => ({ settings: summary.settings.payload, targets: summary.targets?.payload });

/** `view` with the last day up to its own that each pill that is not daily was taken, on one of `days` or before them. */
function withLastTaken(view, days, before) {
  const lastTaken = (id) => [
    ...days.filter((day) => day.payload.doses?.[id]?.state === 'TAKEN').map((day) => day.date),
    ...before.filter((row) => row.item_id === id).map((row) => row.last_taken_on),
  ].filter((date) => date <= view.date).sort().at(-1) ?? null;
  return { ...view, doses: view.doses.map((row) => (row.moment === 'NOT_DAILY' ? { ...row, last_taken_on: lastTaken(row.item_id) } : row)) };
}
/** The rows that name a day the records do not hold. */
const takenBefore = ({ days: { days } }) => days.flatMap((day) => day.doses)
  .filter((row) => row.last_taken_on !== null && !days.some((day) => day.date === row.last_taken_on));

/** The plan of a day that nobody saved is the one of the last saved day before it, or else of the first one. */
const planDay = ({ days: { days } }, date) => days.findLast((day) => day.date <= date) ?? days[0];

/** A day of the records; one that nobody saved is there too, empty and with version 0, as in the service. */
export function dayOf(person, date) {
  const { days } = person.days;
  const saved = days.find((day) => day.date === date);
  if (saved) return saved;
  const { doses, ...near } = planDay(person, date);
  const empty = {
    ...near, date, version: 0, saved_by: null, saved_by_name: null, saved_at: null, plan_version: null, plan_changed: false,
    doses: doses.filter((row) => !row.stopped), other_pills: [],
  };
  return withLastTaken(viewWith(empty, {}, limitsOf(person)), days, takenBefore(person));
}

/** The date of a read or a save, unless it is no date or has not come yet. */
export function dateUntilToday(person, value, field) {
  if (calendarDate(value, field) > person.day.date) throw new InvalidField('key', 'IN_FUTURE');
  return value;
}

/** The records of a person with the days and the questions this run saved in place of the ones of the fixture. */
export const withSaved = (person, personId, memory) => withQuestions(withDays(person, personId, memory), personId, memory);

function withDays(person, personId, { days: saved }) {
  const mine = [...saved].filter(([key]) => key.startsWith(`${personId}/`))
    .map(([, { payload, ...facts }]) => ({ ...viewWith(dayOf(person, facts.date), payload, limitsOf(person)), ...facts }));
  if (mine.length === 0) return person;
  const days = [...person.days.days.filter((day) => !mine.some((one) => one.date === day.date)), ...mine]
    .sort((a, b) => a.date.localeCompare(b.date));
  const before = takenBefore(person).filter((row) => !mine.some((day) => day.date === row.last_taken_on));
  const views = days.map((day) => withLastTaken(day, days, before));
  const today = views.find((day) => day.date === person.day.date);
  return { ...person, day: today, days: { ...person.days, days: views }, summary: { ...person.summary, today } };
}

// --- the settings ---

const NO_PROFILE = { kind: 'STANDARD', label: null, doctor: null, due_date: null, sections: [] };
const PREGNANCY_DAYS = 280;
const MAX_WEEKS = 42;
const DAY_MS = 24 * 3_600_000;
/** What there is of today once somebody chose a time zone and nothing else. Its date is the one of UTC, as everywhere here. */
const emptyDay = (now) => ({
  date: now.toISOString().slice(0, 10), version: 0, saved_by: null, saved_by_name: null, saved_at: null, payload: {},
  doses: [], other_pills: [], bp: null, weight_g: null, water: null, urine: null, meals: null, symptoms: null, alerts: [],
  plan_version: null, plan_changed: false,
});

/** The summary with the settings that this run saved, and the profile in them. */
export function withSettings(summary, personId, { settings }, now) {
  const saved = settings.get(personId);
  if (!saved) return summary;
  const profile = saved.payload.profile ?? NO_PROFILE;
  const left = profile.due_date === null ? NaN : (Date.parse(profile.due_date) - Date.parse(now.toISOString().slice(0, 10))) / DAY_MS;
  const weeks = Math.floor((PREGNANCY_DAYS - left) / 7);
  return {
    ...summary, settings: { key: 'current', plan_version: null, source: 'APP_FORM', alerts: [], ...saved }, today: summary.today ?? emptyDay(now),
    profile: { ...profile, weeks: weeks >= 0 && weeks <= MAX_WEEKS ? weeks : null },
  };
}

/** The service answers and saves every field, also those that nobody sent. */
const NO_SETTINGS = { timezone: null, water_bottle_ml: null, urine_bottle_ml: null, profile: null, people: [], moment_times: null };

function proposeSettings({ settings }, personId, { key, base_version: base, payload: given }, memory, now) {
  const payload = { ...NO_SETTINGS, ...given };
  if (key !== null && key !== 'current') return invalid('key', 'INVALID');
  if (base !== (settings?.version ?? 0)) return CONFLICT;
  if (!payload.timezone) return invalid('timezone', 'REQUIRED');
  const { profile } = payload;
  if (profile?.kind === 'CARE' && !profile.label) return invalid('profile.label', 'REQUIRED');
  if (profile?.kind !== 'PREGNANCY' && profile?.due_date) return invalid('profile.due_date', 'NOT_FOR_KIND');
  const draftId = randomUUID().replaceAll('-', '');
  memory.drafts.set(draftId, { personId, kind: 'SETTINGS', key: 'current', base, payload, expiresAt: now.getTime() + DRAFT_MS, saved: null });
  return {
    status: 200,
    body: { draft_id: draftId, key: 'current', payload, changes: changesOf(settings?.payload ?? {}, payload), alerts: [], totals: null },
  };
}

function confirmSettings({ settings }, personId, draft, memory, now) {
  if (draft.base !== (settings?.version ?? 0)) return CONFLICT;
  draft.saved = { key: 'current', version: draft.base + 1 };
  memory.settings.set(personId, { version: draft.saved.version, payload: draft.payload, saved_by: 'PSN-00001', saved_by_name: null, saved_at: stamp(now) });
  return { status: 200, body: draft.saved };
}

/** Luz changes the word for the doctor. */
function changeAsLuz({ settings }, personId, memory, now) {
  const { version, payload } = settings;
  memory.settings.set(personId, {
    version: version + 1, payload: { ...payload, profile: { ...payload.profile, doctor: 'la doctora' } },
    saved_by: 'PSN-00002', saved_by_name: 'Luz', saved_at: stamp(now),
  });
}

// --- the two steps ---

/** An instant as the service writes it. */
const stamp = (now) => now.toISOString().replace('Z', '000+00:00');

/** The first field that is missing, or that the service does not know. */
function wrongField(body, names) {
  if (!isRecord(body)) return invalid('body', 'INVALID');
  const unknown = Object.keys(body).find((name) => !names.includes(name));
  if (unknown) return invalid(unknown, 'UNKNOWN_FIELD');
  const missing = names.find((name) => body[name] === undefined);
  return missing ? invalid(missing, 'REQUIRED') : null;
}

function propose(person, personId, body, memory, now) {
  const wrong = wrongField(body, ['kind', 'key', 'base_version', 'payload']);
  if (wrong) return wrong;
  const { kind, key, base_version: base, payload: given } = body;
  if (!isRecord(given)) return invalid('payload', 'INVALID');
  if (kind === 'SETTINGS') return proposeSettings(person.summary, personId, body, memory, now);
  if (kind === 'QUESTION') return proposeQuestion(person, personId, body, memory, now);
  if (kind !== 'DAY') return invalid('kind', 'INVALID_CHOICE');
  if (key === null) return invalid('key', 'REQUIRED');
  const view = dayOf(person, dateUntilToday(person, key, 'key'));
  if (base !== view.version) return CONFLICT;
  const payload = readDay(given);
  const pills = [...view.doses, ...view.other_pills].map((pill) => pill.item_id);
  const pill = Object.keys(payload.doses ?? {}).find((id) => !pills.includes(id));
  if (pill) return invalid(`doses.${pill}`, 'UNKNOWN_ITEM');

  const { settings, targets } = limitsOf(person);
  const draftId = randomUUID().replaceAll('-', '');
  memory.drafts.set(draftId, { personId, kind, key, base, payload, expiresAt: now.getTime() + DRAFT_MS, saved: null });
  return {
    status: 200,
    body: {
      draft_id: draftId, key, payload, changes: changesOf(view.payload, payload), alerts: alertsOf(payload, targets),
      totals: totalsOf(payload, settings),
    },
  };
}

function proposeQuestion(person, personId, { kind, key: asked, base_version: base, payload: given }, memory, now) {
  const proposed = proposedQuestion(person, asked, base, given);
  if (!proposed) return CONFLICT;
  const { key, before, payload } = proposed;
  const draftId = randomUUID().replaceAll('-', '');
  memory.drafts.set(draftId, { personId, kind, key, base, payload, expiresAt: now.getTime() + DRAFT_MS, saved: null });
  return { status: 200, body: { draft_id: draftId, key, payload, changes: changesOf(before, payload), alerts: [] } };
}

/** The fake BFF signs in PSN-00001 and nobody else. */
const byViewer = (person, now) => ({
  saved_by: 'PSN-00001',
  saved_by_name: person.summary.settings.payload.people.find((one) => one.person_id === 'PSN-00001')?.name ?? null,
  saved_at: stamp(now),
});

function confirm(person, personId, draftId, body, memory, now) {
  const wrong = wrongField(body, ['kind']);
  if (wrong) return wrong;
  const draft = memory.drafts.get(draftId);
  if (!draft || draft.personId !== personId || draft.kind !== body.kind) return NOT_FOUND;
  if (!draft.saved) {
    if (now.getTime() >= draft.expiresAt) return EXPIRED;
    if (draft.kind === 'SETTINGS') return confirmSettings(person.summary, personId, draft, memory, now);
    const isQuestion = draft.kind === 'QUESTION';
    const view = isQuestion ? { version: versionOf(person, draft.key) } : dayOf(person, draft.key);
    if (draft.base !== view.version) return CONFLICT;
    draft.saved = { key: draft.key, version: draft.base + 1 };
    if (isQuestion) keepQuestion(person, personId, draft, memory, byViewer(person, now));
    else memory.days.set(dayKey(personId, draft.key), {
      date: draft.key,
      payload: draft.payload,
      version: draft.saved.version,
      plan_version: view.plan_version ?? planDay(person, draft.key).plan_version,
      ...byViewer(person, now),
    });
  }
  return { status: 200, body: draft.saved };
}

/**
 * Luz saves this day two and a half minutes ago, with one more pill, or takes this question, or changes the settings.
 * False when there is nothing to be first with.
 */
function saveAsLuz(person, personId, { kind, key: date }, memory, now) {
  if (kind === 'SETTINGS') {
    changeAsLuz(person.summary, personId, memory, now);
    return true;
  }
  const savedAt = stamp(new Date(now.getTime() - 150_000));
  if (kind === 'QUESTION') return takeAsLuz(person, personId, date, memory, savedAt);
  const view = dayOf(person, date);
  memory.days.set(dayKey(personId, date), {
    date,
    payload: readDay({ ...view.payload, doses: { ...view.payload.doses, c: { state: 'TAKEN', time: '14:00' } } }),
    version: view.version + 1,
    plan_version: view.plan_version ?? planDay(person, date).plan_version,
    saved_by: 'PSN-00002',
    saved_by_name: 'Luz',
    saved_at: savedAt,
  });
  return true;
}

/**
 * The answer to one POST below /people/{id}/, or null for a service that never answers. `person` already
 * holds what this run saved. `refusal` is the part of the scenario after `draft-` or `confirm-`, for this step.
 */
export function writeRecord({ person, personId, draftId, body, memory, now, refusal }) {
  const draft = memory.drafts.get(draftId);
  // It stays expired after the scenario: only a new proposal can be saved.
  if (refusal === 'expired' && draft) draft.expiresAt = now.getTime();
  if (refusal === '422' && body?.kind === 'QUESTION') return invalid('text', 'TOO_LONG');
  if (refusal in REFUSALS) return REFUSALS[refusal];
  if (refusal === 'once' && !memory.isRefused) {
    memory.isRefused = true;
    return REFUSALS[503];
  }
  if (refusal === 'raced' && !memory.isRaced && saveAsLuz(person, personId, draft ?? body, memory, now)) {
    memory.isRaced = true;
    return CONFLICT;
  }
  const isFirst = !draft?.saved;
  const answer = orRefusal(() => (
    draftId ? confirm(person, personId, draftId, body, memory, now) : propose(person, personId, body, memory, now)
  ));
  return draftId && refusal === 'lost' && isFirst && answer.status === 200 ? null : answer;
}
