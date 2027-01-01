import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { careRecords } from './fake-health-records.mjs';
import { dateUntilToday, dayOf, newMemory, orRefusal, viewWith, withSaved, withSettings, writeRecord } from './fake-health-writes.mjs';

/** Real answers of svc-health for three synthetic people; services/health/tests/test_hub_fixture.py writes them. */
const PEOPLE = JSON.parse(readFileSync(new URL('./health-fixture.json', import.meta.url), 'utf8'));
const LISTS = { LAB: 'labs', APPOINTMENT: 'appointments', NOTE: 'notes', STORY: 'story', QUESTION: 'questions', EMERGENCY: 'emergency' };
const REFUSALS = { 401: 'SESSION_INVALID', 403: 'ACCESS_DENIED', 503: 'SERVICE_UNAVAILABLE' };

const ok = (body) => ({ status: 200, body });
const NOT_FOUND = { status: 404, body: { detail: 'Not Found' } };

/** A person with nothing saved, as the service answers: no settings, so no time zone and no day. */
const EMPTY_SUMMARY = {
  may_write: true, may_manage: true,
  profile: { kind: 'STANDARD', label: null, doctor: null, due_date: null, sections: [], weeks: null },
  today: null, latest_labs: [], open_lab_calls: [], next_appointment: null, latest_notes: [], targets: null, settings: null,
  missing_limits: [],
};
const WITHOUT_SETTINGS = ['empty', 'emptyview', 'unset', 'nozone'];
const NO_TIME_ZONE = { status: 422, body: { detail: 'INVALID_FIELD', field: 'settings.timezone', reason: 'MISSING' } };

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The fixture was written on this day in Bogota, five hours behind UTC. */
const FIXTURE_TODAY = Date.UTC(2027, 0, 15);
const FIXTURE_OFFSET = -5;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T/;

/**
 * The fixture as it reads at `now`: its "today" is today, in a time zone where it is between 14:00
 * and 15:00, so what is "ahora" and "más tarde" is the same whenever the tests run. Dates and
 * instants move together; every other fact stays. That zone always has the same date as UTC.
 */
function movedTo(now, body) {
  const days = Math.floor(now.getTime() / DAY_MS) - FIXTURE_TODAY / DAY_MS;
  const offset = 14 - now.getUTCHours();
  // These names count the other way round: Etc/GMT-3 is three hours ahead of UTC.
  const timezone = offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
  const move = (text, hours) => new Date(Date.parse(text) + days * DAY_MS + hours * HOUR_MS).toISOString();
  return JSON.parse(JSON.stringify(body), (key, value) => {
    if (key === 'timezone') return timezone;
    if (typeof value !== 'string') return value;
    if (DATE.test(value)) return move(value, 0).slice(0, 10);
    // The same time on the clock of the new zone.
    return INSTANT.test(value) ? move(value, FIXTURE_OFFSET - offset).replace('Z', '000+00:00') : value;
  });
}

/** The care record with another today, in every place that shows it, and with `phones` in place of its own. */
function careWithToday(change, phones = {}) {
  const { summary, days, ...care } = structuredClone(PEOPLE.care);
  Object.assign(summary.targets.payload, phones);
  const today = change(care.day, { settings: summary.settings.payload, targets: summary.targets.payload });
  return {
    ...care, day: today, summary: { ...summary, today },
    days: { ...days, days: days.days.map((day) => (day.date === today.date ? today : day)) },
  };
}

const breathless = (today, limits) => viewWith(today, { ...today.payload, symptoms: { flags: ['BREATHLESSNESS'], text: '' } }, limits);

function withoutBottle() {
  const care = structuredClone(PEOPLE.care);
  care.summary.settings.payload.water_bottle_ml = null;
  return care;
}

/** The care record after the doctor added a pill yesterday, when that day was saved already: the two days it changes. */
function withAddedPill() {
  const { yesterday, day } = PEOPLE.added;
  const { summary, days, ...care } = PEOPLE.care;
  return {
    ...care, day, summary: { ...summary, today: day },
    days: { ...days, days: days.days.map((one) => [yesterday, day].find(({ date }) => date === one.date) ?? one) },
  };
}

/** The care record for somebody who has only the permission to look at it. */
const viewOnly = { ...PEOPLE.care, summary: { ...PEOPLE.care.summary, may_write: false, may_manage: false } };

/** What happens to the care record on a harder day, and who looks at it. */
const CARE_CHANGED = {
  callnow: careWithToday(breathless),
  nophones: careWithToday(breathless, { doctor_phone: null, emergency_phone: null }),
  // Lunch was taken; then its dose changed, so the list has a new row that nobody marked.
  changed: careWithToday((today, limits) => {
    const { item_id, name, dose, moment } = today.doses.find((row) => row.item_id === 'e');
    const replaced = {
      ...today, plan_version: today.plan_version + 1, plan_changed: true,
      other_pills: [{ item_id, name, dose, moment, in_current_plan: false }],
      doses: today.doses.map((row) => (row.item_id === 'e' ? { ...row, item_id: 'e2', dose: '2 tabletas' } : row)),
    };
    const { payload } = today;
    return viewWith(replaced, { ...payload, doses: { ...payload.doses, e: { state: 'TAKEN', time: '13:10' } } }, limits);
  }),
  // Pill c goes with two moments, and nobody marked either, nor the other pill of midday.
  twice: careWithToday((today, limits) => {
    const { d: _d, ...marked } = today.payload.doses;
    void _d;
    const doses = today.doses.flatMap((row) => (row.item_id === 'c' ? [row, { ...row, item_id: 'c2', moment: 'MIDDAY' }] : [row]));
    return viewWith({ ...today, doses }, { ...today.payload, doses: marked }, limits);
  }),
  // Pill c left midday, where it was marked already, and the list still has it for breakfast.
  lessoften: careWithToday((today, limits) => {
    const { name, dose } = today.doses.find((row) => row.item_id === 'c');
    const other_pills = [{ item_id: 'c2', name, dose, moment: 'MIDDAY', in_current_plan: false }];
    const { payload } = today;
    return viewWith({ ...today, plan_changed: true, other_pills }, { ...payload, doses: { ...payload.doses, c2: { state: 'SKIPPED' } } }, limits);
  }),
  added: withAddedPill(),
  nobottle: withoutBottle(),
  viewonly: viewOnly,
  nostory: { ...PEOPLE.care, story: undefined, questions: undefined, emergency: undefined },
  emergencyunknown: { ...PEOPLE.care, emergency: PEOPLE.care.emergency_unknown },
  ...careRecords(PEOPLE.care),
};

/** The care record when one read fails: the range of days, or one list of records. */
const DOWN = {
  daysdown: 'days', testsdown: 'LAB', visitsdown: 'APPOINTMENT', notesdown: 'NOTE',
  storydown: 'STORY', questionsdown: 'QUESTION', emergencydown: 'EMERGENCY',
};
/** The same when one list never answers. */
const HANGS = { testshang: 'LAB' };

/** The care record when one step of a write goes wrong: `draft-<what>`, `confirm-<what>` (see fake-health-writes.mjs). */
const WRITE = /^(draft|confirm)-(.+)$/;

/** Any scenario on another day. */
const ON_DAY = /^(.+)-on-(\d{4}-\d{2}-\d{2})$/;
/** The caller counts from its own today. */
const movedRange = (query, ms) => new URLSearchParams(
  [...query].map(([name, value]) => [name, DATE.test(value) ? new Date(Date.parse(value) + ms).toISOString().slice(0, 10) : value]),
);

/** In "family" each person has their own record. */
const personOf = (scenario, personId) => {
  if (scenario === 'family') return PEOPLE[personId === 'PSN-00001' ? 'standard' : 'care'];
  return DOWN[scenario] || HANGS[scenario] || WRITE.test(scenario) ? PEOPLE.care : CARE_CHANGED[scenario] ?? PEOPLE[scenario];
};

function summaryWithoutSettings(scenario, now) {
  if (scenario === 'empty') return EMPTY_SUMMARY;
  if (scenario === 'emptyview') return { ...EMPTY_SUMMARY, may_write: false, may_manage: false };
  const { latest_labs, open_lab_calls, latest_notes, targets } = PEOPLE.care.summary;
  return { ...EMPTY_SUMMARY, ...movedTo(now, { latest_labs, open_lab_calls, latest_notes, targets }) };
}

/**
 * The answer to one GET, or null for a service that never answers.
 * Scenarios: standard, pregnancy, care (the fixture), family, empty, emptyview (the same for somebody who may only
 * look), 401, 403, 503, badbody, hang;
 * care with a change: callnow (breathless today), nophones (the same without any phone), changed (a new
 * dose of a pill already taken), twice (one pill at two moments, both unmarked), lessoften (one that left one of two
 * moments, marked there), added (a pill that came into the list yesterday, after that day was saved),
 * nobottle (the water bottle has no size), viewonly (whoever asks may only look, and every write is refused), daysdown (only the range of days fails), unset (tests, notes and limits, but no
 * settings), nozone (the same with its appointments), testsdown, visitsdown, notesdown, storydown, questionsdown and
 * emergencydown (only that list fails), testshang (that list never answers), nostory (no explanation, question or
 * emergency sheet), emergencyunknown (a sheet on which nobody wrote any fact), and the ones of fake-health-records.mjs: notests (and the days of gaps), manytests
 * (13 results of one test, some on days side by side), twounits, unverified (a newest result that could not
 * be compared), oldcall (four of those), threecalls (two of those after three open calls), between (a newest one over the range of the laboratory and under the limit of the doctor),
 * corrected (the newest result has another version, saved after the explanation), nounit, oneday (8 results of one day, one to call about), twodays (12 results of two days with two values),
 * gaps (days that nobody saved), breathlessday (six days ago), manyvisits, manypills (25 in the list), longest (every
 * list and text of a printed sheet is as long as it can be), manylines (the allergies are 60 short lines), longwords (words that are longer than a line).
 * With "-on-" and a date after it, as in care-on-2027-01-15, its today is that day; that is for reads only.
 * The days that `memory` holds are read in place of the ones of the fixture. Any other date is a day that nobody
 * saved, also the ones before the week of the fixture.
 */
export function answer(scenario, pathname, query = new URLSearchParams(), now = new Date(), memory = newMemory()) {
  const [, other, date] = ON_DAY.exec(scenario) ?? [];
  if (other) {
    const then = new Date(`${date}${now.toISOString().slice(10)}`);
    return answer(other, pathname, movedRange(query, then - now), then, memory);
  }
  const [, personId, area, detail] = /^\/people\/([A-Za-z0-9-]+)\/(summary|days|records)(?:\/([A-Za-z0-9-]+))?$/.exec(pathname) ?? [];
  if (!area) return NOT_FOUND;
  if (scenario === 'hang') return null;
  if (scenario === 'badbody') return ok({ detail: 'not what the Hub expects' });
  if (REFUSALS[scenario]) return { status: Number(scenario), body: { detail: REFUSALS[scenario] } };

  if (WITHOUT_SETTINGS.includes(scenario)) {
    if (area === 'summary') return ok(withSettings(summaryWithoutSettings(scenario, now), personId, memory, now));
    if (area === 'days') return memory.settings.has(personId) ? ok({ days: [] }) : NO_TIME_ZONE;
    if (scenario === 'nozone' && detail === 'APPOINTMENT') return ok(movedTo(now, PEOPLE.care.appointments));
    return LISTS[detail] ? ok({ records: [] }) : NOT_FOUND;
  }

  const fixture = personOf(scenario, personId);
  if (!fixture) return NOT_FOUND;
  const person = withSaved(movedTo(now, fixture), personId, memory);
  if (area === 'summary') return ok(withSettings(person.summary, personId, memory, now));
  if (DOWN[scenario] === (detail ?? area)) return { status: 503, body: { detail: REFUSALS[503] } };
  if (detail && HANGS[scenario] === detail) return null;
  if (area === 'records') return LISTS[detail] ? ok(person[LISTS[detail]] ?? { records: [] }) : NOT_FOUND;
  if (!detail) {
    const [start, end] = [query.get('start') ?? '', query.get('end') ?? '9999'];
    return ok({ days: person.days.days.filter((one) => one.date >= start && one.date <= end) });
  }
  return orRefusal(() => ok(detail === 'today' ? person.day : dayOf(person, dateUntilToday(person, detail, 'day'))));
}

/**
 * The answer to one POST, or null for a service that never answers. What it saves goes into `memory`.
 * Any scenario above can write, but for viewonly: it is 403 at both steps. In empty, unset and nozone only the settings
 * can be saved, and then there is a today. With `draft-<what>` or `confirm-<what>` only that step goes wrong:
 * 401, 403, 404, 409 (a conflict), expired (for good: that draft can never be saved), 422, 503, badbody, hang.
 * With confirm-once the first confirm is a 503 and saves nothing. With confirm-lost the first confirm saves and never
 * answers, and the next one says the version. With raced
 * Luz saves the same day, or the settings, just before that step, once.
 */
export function answerWrite(scenario, pathname, body, now, memory) {
  const [, personId, draftId] = /^\/people\/([A-Za-z0-9-]+)\/drafts(?:\/([^/]+)\/confirm)?$/.exec(pathname) ?? [];
  if (!personId) return NOT_FOUND;
  const isSettings = (memory.drafts.get(draftId) ?? body)?.kind === 'SETTINGS';
  if (WITHOUT_SETTINGS.includes(scenario)) {
    if (scenario === 'emptyview') return { status: 403, body: { detail: REFUSALS[403] } };
    if (!isSettings) return NO_TIME_ZONE;
    return writeRecord({ person: { summary: withSettings(EMPTY_SUMMARY, personId, memory, now) }, personId, draftId, body, memory, now });
  }
  const [, step, what] = WRITE.exec(scenario) ?? [];
  const isThisStep = step === (draftId ? 'confirm' : 'draft');
  const everyStep = scenario in REFUSALS || ['hang', 'badbody'].includes(scenario);
  const fixture = everyStep ? PEOPLE.care : personOf(scenario, personId);
  if (!fixture) return NOT_FOUND;
  const read = withSaved(movedTo(now, fixture), personId, memory);
  const person = { ...read, summary: withSettings(read.summary, personId, memory, now) };
  // The service asks Home before it looks at the record.
  const refusal = !(isSettings ? person.summary.may_manage : person.summary.may_write) ? '403' : everyStep ? scenario : isThisStep ? what : undefined;
  return writeRecord({ person, personId, draftId, body, memory, now, refusal });
}

async function jsonOf(request) {
  let text = '';
  for await (const chunk of request.setEncoding('utf8')) text += chunk;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The service of the browser tests. Each run of a test has its own records. */
export function fakeHealth() {
  const calls = new Map();
  const memories = new Map();
  const send = (response, status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1:9938');
    if (url.pathname === '/health') {
      response.writeHead(200).end('ok');
      return;
    }
    if (url.pathname.startsWith('/__test/calls/')) {
      send(response, 200, { calls: calls.get(url.pathname.split('/').pop()) ?? [] });
      return;
    }
    if (request.method !== 'GET' && request.method !== 'POST') {
      response.writeHead(404).end();
      return;
    }
    // The fake BFF puts the scenario and the run of the test in the token.
    const token = request.headers['x-episteck-delegation'];
    const [, scenario = 'absent', run = 'none'] = typeof token === 'string' ? token.split('.') : [];
    calls.set(run, [...(calls.get(run) ?? []), {
      method: request.method, path: url.pathname + url.search, hasCookie: 'cookie' in request.headers,
    }]);
    if (!memories.has(run)) memories.set(run, newMemory());
    const memory = memories.get(run);
    const result = request.method === 'GET'
      ? answer(scenario, url.pathname, url.searchParams, new Date(), memory)
      : answerWrite(scenario, url.pathname, await jsonOf(request), new Date(), memory);
    if (result) send(response, result.status, result.body);
  }

  // An error here would end the process, and every test beside this one with it.
  return createServer((request, response) => {
    handle(request, response).catch(() => {
      if (response.headersSent) response.destroy();
      else send(response, 503, { detail: REFUSALS[503] });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) fakeHealth().listen(9938, '127.0.0.1');
