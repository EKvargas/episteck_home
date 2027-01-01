import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import {
  parseConfirmation, parseDay, parseDays, parseDraft, parseSettingsDraft, parseSummary,
} from '../src/integration/health/health-parsers.ts';
import { answer, answerWrite } from './fake-health.mjs';
import { newMemory, viewWith } from './fake-health-writes.mjs';

const FIXTURE = JSON.parse(readFileSync(new URL('./health-fixture.json', import.meta.url), 'utf8'));
/** Days as a form could send them, and what the real service says; services/health/tests/test_hub_day_cases.py writes them. */
const CASES = JSON.parse(readFileSync(new URL('./health-day-cases.json', import.meta.url), 'utf8'));
const NOW = new Date('2027-03-02T03:25:00Z');
const TODAY = '2027-03-02';
const PERSON = 'PSN-00001';
const PEOPLE = ['standard', 'pregnancy', 'care'];

/** One test of a browser: a scenario and its own memory, at the time its `clock` says. */
function run(scenario, clock = { now: NOW }) {
  const memory = newMemory();
  const post = (path, body, person = PERSON, as = scenario) => answerWrite(as, `/people/${person}/${path}`, body, clock.now, memory);
  return {
    read: (path, query = '', person = PERSON) => answer(scenario, `/people/${person}/${path}`, new URLSearchParams(query), clock.now, memory).body,
    propose: (change = {}, person = PERSON, as = scenario) => (
      post('drafts', { kind: 'DAY', key: TODAY, base_version: 1, payload: FIXTURE.care.draft.payload, ...change }, person, as)
    ),
    confirm: (draftId, change = {}, person = PERSON, as = scenario) => post(`drafts/${draftId}/confirm`, { kind: 'DAY', ...change }, person, as),
  };
}
const invalid = (field, reason) => ({ status: 422, body: { detail: 'INVALID_FIELD', field, reason } });

test('the view of a saved day is the one the service gives, for every day of the fixture', () => {
  for (const name of PEOPLE) {
    const { days: { days }, summary: { settings, targets } } = FIXTURE[name];
    for (const day of days) {
      assert.deepEqual(viewWith(day, day.payload, { settings: settings.payload, targets: targets?.payload }), day, `${name} ${day.date}`);
    }
  }
});

test('a proposal is answered as the service does, for each person of the fixture', () => {
  for (const name of PEOPLE) {
    const { draft } = FIXTURE[name];
    const { status, body } = run(name).propose({ payload: draft.payload });
    assert.equal(status, 200, name);
    assert.match(body.draft_id, /^[0-9a-f]{32}$/);
    assert.deepEqual(body, { ...draft, draft_id: body.draft_id, key: TODAY }, name);
    assert.ok(parseDraft('DAY', body), name);
  }
});

test('the fake says to every day of a form what the service says', () => {
  const differing = CASES.payloads.flatMap(({ name, payload, kept, refused }) => {
    const { read, propose, confirm } = run('care');
    let said;
    try {
      const { status, body } = propose({ payload });
      said = status === 200 ? { kept: body.payload } : { refused: { field: body.field, reason: body.reason } };
      if (status === 200) {
        confirm(body.draft_id);
        const saved = read('days/today');
        if (!parseDay(saved)) said = 'saved, and then the day cannot be read';
        else if (!isDeepStrictEqual(saved.payload, body.payload)) said = { read: saved.payload };
      }
    } catch (error) {
      said = error.name;
    }
    const service = kept ? { kept } : { refused };
    return isDeepStrictEqual(said, service) ? [] : [{ name, said, service }];
  });
  assert.deepEqual(differing, []);
});

test('a day reads as in the service: one that nobody saved, and one whose marks were set and cleared', () => {
  // On the day of the fixture, so that the dates are the ones of the service.
  const clock = { now: new Date('2027-01-15T17:30:00Z') };
  for (const { name, person, saves, day, view } of CASES.views) {
    const { read, propose, confirm } = run(person, clock);
    for (const { day: key, payload } of saves) {
      const { status, body } = propose({ key, base_version: read(`days/${key}`).version, payload });
      assert.equal(status, 200, name);
      assert.equal(confirm(body.draft_id).status, 200, name);
    }
    const got = Object.fromEntries(Object.entries(read(`days/${day}`)).filter(([field]) => !field.startsWith('saved_')));
    assert.deepEqual(got, view, name);
    assert.ok(parseDay(read(`days/${day}`)), name);
  }
});

test('a day that is no date or has not come is refused, when it is read as when it is saved', () => {
  const { read, propose } = run('care');
  assert.deepEqual(read('days/2027-03-03'), invalid('key', 'IN_FUTURE').body);
  for (const day of ['2027-02-30', '2027-13-01', 'yesterday']) {
    assert.deepEqual(read(`days/${day}`), invalid('day', 'INVALID_DATE').body, day);
    assert.deepEqual(propose({ key: day }), invalid('key', 'INVALID_DATE'), day);
  }
});

test('the scenario where a dose changed today can be saved: the new pill marked, the old one kept or cleared', () => {
  const { read, propose, confirm } = run('changed');
  const today = read('days/today');
  assert.deepEqual(read('summary').today, today);
  assert.deepEqual(read('days').days.at(-1), today);
  assert.deepEqual(today.payload.doses.e, { state: 'TAKEN', time: '13:10' });

  const { doses } = today.payload;
  const marked = propose({ payload: { ...today.payload, doses: { ...doses, e2: { state: 'SKIPPED' } } } });
  assert.deepEqual(marked.body.changes.map((change) => change.field), ['doses.e2.state']);
  confirm(marked.body.draft_id);
  const row = (view, id) => view.doses.find((dose) => dose.item_id === id);
  const both = read('days/today');
  assert.deepEqual(both.doses.map((dose) => dose.item_id), today.doses.map((dose) => dose.item_id));
  assert.deepEqual([row(both, 'e').state, row(both, 'e').stopped, row(both, 'e2').state, row(both, 'e2').stopped], ['TAKEN', true, 'SKIPPED', false]);
  assert.deepEqual(read('summary').today, both);

  const { e, ...others } = doses;
  confirm(propose({ base_version: 2, payload: { ...today.payload, doses: others } }).body.draft_id);
  const cleared = read('days/today');
  assert.equal(row(cleared, 'e'), undefined, e.state);
  assert.deepEqual(cleared.other_pills.map((pill) => [pill.item_id, pill.dose]), [['e', '1 tableta']]);
});

test('what a scenario says of today is the same in every read, and stays when another day is saved', () => {
  for (const scenario of ['callnow', 'nophones', 'changed']) {
    const { read, propose, confirm } = run(scenario);
    const { today } = read('summary');
    const same = () => assert.deepEqual([read('days/today'), read('days').days.at(-1), read('summary').today], [today, today, today], scenario);
    same();
    confirm(propose({ key: '2027-03-01', payload: {} }).body.draft_id);
    same();
  }
});

test('a pressure beyond the limit of the doctor and breathlessness warn in the proposal, for a call', () => {
  const { payload } = FIXTURE.care.draft;
  const { body } = run('care').propose({ payload: {
    ...payload,
    bp: [{ moment: 'NIGHT', systolic: 151, diastolic: 80 }, { moment: 'MORNING', systolic: 150, diastolic: 95 }],
    symptoms: { flags: ['BREATHLESSNESS'] },
  } });
  assert.deepEqual(body.alerts, [{ code: 'CALL_NOW', field: 'symptoms' }, { code: 'CALL_DOCTOR', field: 'bp.NIGHT' }]);
  // What was left out comes back as nothing, never as 0.
  assert.deepEqual(body.payload.symptoms, { flags: ['BREATHLESSNESS'], text: '' });
  assert.deepEqual(body.payload.bp[0], { moment: 'NIGHT', systolic: 151, diastolic: 80, pulse: null, time: null });
});

test('only the yes saves: then every read shows the new version of that day, and the others stay', () => {
  const { read, propose, confirm } = run('care');
  const before = { days: read('days').days, summary: read('summary') };
  const { body: draft } = propose();
  assert.deepEqual(read('days').days, before.days);
  assert.deepEqual(confirm(draft.draft_id), { status: 200, body: { key: TODAY, version: 2 } });
  assert.deepEqual(parseConfirmation(confirm(draft.draft_id).body), { key: TODAY, version: 2 });

  const day = parseDay(read('days/today'));
  assert.deepEqual([day.version, day.savedBy, day.savedByName, day.savedAt], [2, PERSON, 'Persona a', '2027-03-02T03:25:00.000000+00:00']);
  assert.deepEqual(day.water.total, { ml: 1200, status: 'COMPLETE' });
  assert.deepEqual(parseDay(read(`days/${TODAY}`)), day);
  assert.deepEqual(parseSummary(read('summary')).today, day);
  const days = parseDays({ days: read('days').days });
  assert.deepEqual(days.at(-1), day);
  assert.deepEqual(read('days').days.slice(0, -1), before.days.slice(0, -1));
  assert.deepEqual({ ...read('summary'), today: null }, { ...before.summary, today: null });
});

test('a past day, and one that nobody saved, are saved under their own date', () => {
  const { read, propose, confirm } = run('care');
  const old = read('days').days[0];
  const { body: again } = propose({ key: old.date, payload: { ...old.payload, weight_g: 70500 } });
  assert.deepEqual(again.changes, [{ field: 'weight_g', before: null, after: 70500 }]);
  assert.deepEqual(confirm(again.draft_id).body, { key: old.date, version: 2 });
  assert.equal(read(`days/${old.date}`).weight_g, 70500);

  const { body: first } = propose({ key: '2027-02-01', base_version: 0, payload: { doses: { a: { state: 'TAKEN' } } } });
  assert.deepEqual(confirm(first.draft_id).body, { key: '2027-02-01', version: 1 });
  const day = parseDay(read('days/2027-02-01'));
  assert.deepEqual([day.version, day.bp, day.doses.filter((dose) => dose.state !== 'UNMARKED').map((dose) => dose.itemId)], [1, null, ['a']]);
  assert.deepEqual(read('days', 'start=2027-02-01&end=2027-02-10').days.map((one) => one.date), ['2027-02-01']);
});

test('a pill of another plan of that day can be marked, and then it leads the list as a stopped one', () => {
  const { read, propose, confirm } = run('care');
  const changed = read('days').days.find((day) => day.other_pills.length > 0);
  const [pill] = changed.other_pills;
  const { body } = propose({
    key: changed.date, payload: { ...changed.payload, doses: { ...changed.payload.doses, [pill.item_id]: { state: 'TAKEN', time: '08:00' } } },
  });
  confirm(body.draft_id);
  const day = read(`days/${changed.date}`);
  assert.deepEqual(day.other_pills, []);
  assert.deepEqual(day.doses[0], { ...pill, state: 'TAKEN', time: '08:00', missed_instruction: null, stopped: true, last_taken_on: null });
});

test('a wrong base version is a conflict, when it is proposed and when it is confirmed', () => {
  const { read, propose, confirm } = run('care');
  assert.deepEqual(propose({ base_version: 0 }), { status: 409, body: { detail: 'VERSION_CONFLICT' } });
  const [first, second] = [propose().body, propose({ payload: {} }).body];
  assert.equal(confirm(second.draft_id).status, 200);
  assert.deepEqual(confirm(first.draft_id), { status: 409, body: { detail: 'VERSION_CONFLICT' } });
  assert.deepEqual(read('days/today').payload, {});
});

test('a draft is only there for its own person, kind and run', () => {
  const [one, other] = [run('family'), run('family')];
  const { body } = one.propose({}, 'PSN-00007');
  const notFound = { status: 404, body: { detail: 'NOT_FOUND' } };
  assert.deepEqual(one.confirm(body.draft_id), notFound);
  assert.deepEqual(one.confirm(body.draft_id, { kind: 'LAB' }, 'PSN-00007'), notFound);
  assert.deepEqual(other.confirm(body.draft_id, {}, 'PSN-00007'), notFound);
  assert.equal(one.confirm(body.draft_id, {}, 'PSN-00007').status, 200);
  assert.equal(one.read('days/today', '', 'PSN-00007').version, 2);
  assert.equal(one.read('days/today').version, 1);
  // Another test that runs at the same time sees nothing of it.
  assert.equal(other.read('days/today', '', 'PSN-00007').version, 1);
});

test('what the service refuses by name', () => {
  const { propose, confirm } = run('care');
  assert.deepEqual(propose({ kind: 'LAB', key: null }), invalid('kind', 'INVALID_CHOICE'));
  assert.deepEqual(propose({ key: null }), invalid('key', 'REQUIRED'));
  assert.deepEqual(propose({ key: 'today' }), invalid('key', 'INVALID_DATE'));
  assert.deepEqual(propose({ key: '2027-03-03' }), invalid('key', 'IN_FUTURE'));
  assert.deepEqual(propose({ payload: { sleep: 8 } }), invalid('sleep', 'UNKNOWN_FIELD'));
  assert.deepEqual(propose({ payload: { doses: { q: { state: 'TAKEN' } } } }), invalid('doses.q', 'UNKNOWN_ITEM'));
  assert.deepEqual(propose({ actor: PERSON }), invalid('actor', 'UNKNOWN_FIELD'));
  assert.deepEqual(propose({ base_version: undefined }), invalid('base_version', 'REQUIRED'));
  assert.deepEqual(confirm('0'.repeat(32), { person: PERSON }), invalid('person', 'UNKNOWN_FIELD'));
  assert.deepEqual(run('empty').propose(), invalid('settings.timezone', 'MISSING'));
  assert.equal(run('absent').propose().status, 404);
});

test('a scenario refuses one of the two steps, and the reads of that person work', () => {
  const refusals = {
    401: { status: 401, body: { detail: 'SESSION_INVALID' } },
    403: { status: 403, body: { detail: 'ACCESS_DENIED' } },
    404: { status: 404, body: { detail: 'NOT_FOUND' } },
    409: { status: 409, body: { detail: 'VERSION_CONFLICT' } },
    expired: { status: 409, body: { detail: 'DRAFT_EXPIRED' } },
    422: invalid('water.closing_ml', 'OUT_OF_RANGE'),
    503: { status: 503, body: { detail: 'SERVICE_UNAVAILABLE' } },
    badbody: { status: 200, body: { detail: 'not what the Hub expects' } },
    hang: null,
  };
  for (const [what, expected] of Object.entries(refusals)) {
    const { read, propose, confirm } = run('care');
    assert.deepEqual(propose({}, PERSON, `draft-${what}`), expected, what);
    const { draft_id: draftId } = propose({}, PERSON, `confirm-${what}`).body;
    assert.deepEqual(confirm(draftId, {}, PERSON, `confirm-${what}`), expected, what);
    assert.equal(read('days/today').version, 1, what);
    assert.equal(run(`draft-${what}`).read('days/today').version, 1, what);
    // The session is well again: the same draft is saved. An expired one stays expired, and a new one is saved.
    if (what === 'expired') assert.deepEqual(confirm(draftId), expected);
    assert.equal(confirm(what === 'expired' ? propose().body.draft_id : draftId).status, 200, what);
  }
  assert.deepEqual(run('403').propose(), refusals[403]);
  assert.equal(run('hang').propose(), null);
});

test('somebody who may only look is refused at both steps, whatever is sent, and nothing is saved', () => {
  const denied = { status: 403, body: { detail: 'ACCESS_DENIED' } };
  const { read, propose, confirm } = run('viewonly');
  assert.deepEqual(propose(), denied);
  // The service asks Home before it looks at the version or at the day.
  assert.deepEqual(propose({ base_version: 7 }), denied);
  assert.deepEqual(propose({ payload: { weight_g: -1 } }), denied);
  // Also a proposal of somebody who could write when it was made.
  const { draft_id: draftId } = propose({}, PERSON, 'care').body;
  assert.deepEqual(confirm(draftId), denied);
  assert.deepEqual(confirm('0'.repeat(32)), denied);
  assert.equal(read('days/today').version, 1);
});

test('a draft is good for thirty minutes, and one that was confirmed for ever', () => {
  const clock = { now: NOW };
  const { propose, confirm } = run('care', clock);
  const [saved, late] = [propose().body, propose({ key: '2027-03-01' }).body];
  const after = (minutes) => { clock.now = new Date(NOW.getTime() + minutes * 60_000 - 1); };
  after(30);
  assert.equal(confirm(saved.draft_id).status, 200);
  clock.now = new Date(NOW.getTime() + 30 * 60_000);
  assert.deepEqual(confirm(late.draft_id), { status: 409, body: { detail: 'DRAFT_EXPIRED' } });
  assert.equal(confirm(saved.draft_id).status, 200);
});

test('a lost answer: the first confirm saves and says nothing, the next one says the version', () => {
  const { read, propose, confirm } = run('confirm-lost');
  const { draft_id: draftId } = propose().body;
  assert.equal(confirm(draftId), null);
  assert.equal(read('days/today').version, 2);
  assert.deepEqual(confirm(draftId), { status: 200, body: { key: TODAY, version: 2 } });
  assert.equal(read('days/today').version, 2);
});

test('a race: another person of the family saves first, once, and then the day can be saved again', () => {
  for (const step of ['draft', 'confirm']) {
    const { read, propose, confirm } = run(`${step}-raced`);
    const first = propose();
    const refused = step === 'draft' ? first : confirm(first.body.draft_id);
    assert.deepEqual(refused, { status: 409, body: { detail: 'VERSION_CONFLICT' } });
    const day = read('days/today');
    assert.deepEqual([day.version, day.saved_by, day.saved_by_name], [2, 'PSN-00002', 'Luz']);
    assert.equal(NOW - Date.parse(day.saved_at), 150_000);
    assert.equal(day.doses.find((row) => row.item_id === 'c').state, 'TAKEN');
    if (step === 'confirm') assert.equal(confirm(first.body.draft_id).body.detail, 'VERSION_CONFLICT');
    const again = propose({ base_version: 2 });
    assert.deepEqual(confirm(again.body.draft_id).body, { key: TODAY, version: 3 });
  }
});

test('a person whose bottle has no size has no total of water', () => {
  const { read, propose } = run('nobottle');
  assert.equal(read('summary').settings.payload.water_bottle_ml, null);
  const { body } = propose({ payload: { water: { opening_ml: 2000, closing_ml: 500, refills_left_ml: [100] } } });
  assert.deepEqual(body.totals.water, { ml: null, status: 'INCOMPLETE' });
});

// --- the settings ---

const CARE_PROFILE = { kind: 'CARE', label: 'Una condición de ejemplo', doctor: 'el médico de cabecera', due_date: null, sections: ['MEALS'] };
const settingsOf = (payload, base_version = 1) => ({ kind: 'SETTINGS', key: null, base_version, payload });

test('the settings are proposed and saved, and the summary has them and their profile', () => {
  const { read, propose, confirm } = run('standard');
  const { settings } = read('summary');
  const payload = { ...settings.payload, profile: CARE_PROFILE };
  const { status, body } = propose(settingsOf(payload));
  assert.equal(status, 200);
  const proposed = parseSettingsDraft(body);
  assert.deepEqual(proposed?.fields.sort(), ['profile.doctor', 'profile.kind', 'profile.label', 'profile.sections']);
  assert.equal(read('summary').settings.version, 1, 'a proposal saves nothing');
  assert.deepEqual(confirm(body.draft_id, { kind: 'SETTINGS' }).body, { key: 'current', version: 2 });
  assert.deepEqual(confirm(body.draft_id, { kind: 'SETTINGS' }).body, { key: 'current', version: 2 }, 'the same yes, the same version');
  const after = parseSummary(read('summary'));
  assert.deepEqual([after?.settings?.version, after?.profile.kind, after?.profile.sections], [2, 'CARE', ['MEALS']]);
  assert.equal(propose(settingsOf(payload)).status, 409);
});

test('the first settings of a person need a time zone, and give them a today', () => {
  const { read, propose, confirm } = run('empty');
  const payload = { profile: { ...CARE_PROFILE, kind: 'PREGNANCY', label: null, doctor: null, due_date: '2027-05-07', sections: [] } };
  assert.deepEqual(propose(settingsOf(payload, 0)), invalid('timezone', 'REQUIRED'));
  confirm(propose(settingsOf({ ...payload, timezone: 'America/Bogota' }, 0)).body.draft_id, { kind: 'SETTINGS' });
  const after = parseSummary(read('summary'));
  assert.deepEqual([after?.today?.date, after?.today?.version, after?.profile.weeks], [TODAY, 0, 30]);
});

test('whoever may only look changes no settings', () => {
  assert.equal(run('viewonly').propose(settingsOf({})).status, 403);
});

test('settings that Luz changed first are a conflict, and nothing of hers is lost', () => {
  const { read, propose, confirm } = run('confirm-raced');
  const { payload, version } = read('summary').settings;
  const { body } = propose(settingsOf({ ...payload, profile: CARE_PROFILE }, version));
  assert.equal(confirm(body.draft_id, { kind: 'SETTINGS' }).status, 409);
  assert.equal(read('summary').profile.doctor, 'la doctora');
  assert.equal(confirm(body.draft_id, { kind: 'SETTINGS' }).status, 409, 'that draft can never be saved');
});
