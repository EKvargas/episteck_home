import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { get } from 'node:http';
import test from 'node:test';
import { parseDay, parseDays, parseRecords, parseSummary } from '../src/integration/health/health-parsers.ts';
import { answer, fakeHealth } from './fake-health.mjs';

const FIXTURE = JSON.parse(readFileSync(new URL('./health-fixture.json', import.meta.url), 'utf8'));
const PERSON = '/people/PSN-00001';
const NOW = new Date('2027-03-02T03:25:00Z');
const read = (scenario, path, query = '') => answer(scenario, path, new URLSearchParams(query), NOW);
const READS = [
  [`${PERSON}/summary`, parseSummary],
  [`${PERSON}/days/today`, parseDay],
  [`${PERSON}/days`, parseDays],
  [`${PERSON}/records/LAB`, (body) => parseRecords('LAB', body)],
  [`${PERSON}/records/APPOINTMENT`, (body) => parseRecords('APPOINTMENT', body)],
  [`${PERSON}/records/NOTE`, (body) => parseRecords('NOTE', body)],
  [`${PERSON}/records/STORY`, (body) => parseRecords('STORY', body)],
  [`${PERSON}/records/QUESTION`, (body) => parseRecords('QUESTION', body)],
  [`${PERSON}/records/EMERGENCY`, (body) => parseRecords('EMERGENCY', body)],
];

test('the three people answer every read with a body the real contract accepts', () => {
  for (const scenario of ['standard', 'pregnancy', 'care']) {
    for (const [path, parse] of READS) {
      const { status, body } = read(scenario, path);
      assert.equal(status, 200, `${scenario} ${path}`);
      assert.ok(parse(body), `${scenario} ${path}`);
    }
  }
  assert.equal(parseSummary(read('care', `${PERSON}/summary`).body).profile.kind, 'CARE');
  assert.equal(parseDay(read('care', `${PERSON}/days/2027-02-24`).body).date, '2027-02-24');
});

test('its today is the day of the caller, in a zone where it is between 14:00 and 15:00', () => {
  for (let hour = 0; hour < 24; hour += 1) {
    const now = new Date(Date.UTC(2027, 2, 2, hour, 25));
    const summary = parseSummary(answer('care', `${PERSON}/summary`, new URLSearchParams(), now).body);
    const { timezone } = summary.settings.payload;
    const local = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
    }).format(now);
    assert.equal(local, `${summary.today.date}, 14:25`, `${hour}:25 UTC in ${timezone}`);
  }
});

test('every date and instant moves with today, and the facts stay as they are', () => {
  const { summary: before } = FIXTURE.care;
  const after = read('care', `${PERSON}/summary`).body;
  assert.equal(after.today.date, '2027-03-02');
  assert.equal(after.latest_labs[0].payload.taken_on, '2027-02-26');
  assert.equal(after.open_lab_calls[0].taken_on, '2027-02-26');
  assert.equal(after.next_appointment.payload.on, '2027-03-07');
  assert.equal(after.today.doses.at(-1).last_taken_on, '2027-02-23');
  // Saved at noon in Bogota: at noon in the zone of the answer, eleven hours ahead of UTC.
  assert.equal(before.today.saved_at, '2027-01-15T17:00:00.000000+00:00');
  assert.equal(after.today.saved_at, '2027-03-02T01:00:00.000000+00:00');
  assert.equal(read('pregnancy', `${PERSON}/summary`).body.profile.due_date, '2027-06-22');

  const facts = (body) => JSON.stringify(body, (key, value) => (
    key === 'timezone' || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(T|$)/.test(value)) ? 'moved' : value
  ));
  assert.equal(facts(after), facts(before));
});

test('a range of days gets the days of that range only', () => {
  const dates = (query) => read('care', `${PERSON}/days`, query).body.days.map((day) => day.date);
  assert.equal(dates('start=2027-02-23&end=2027-03-03').length, 7);
  assert.deepEqual(dates('start=2027-02-25&end=2027-02-26'), ['2027-02-25', '2027-02-26']);
  assert.deepEqual(dates('start=2027-02-01&end=2027-02-07'), []);
});

test('in a family the person decides whose record it is', () => {
  const kind = (person) => read('family', `/people/${person}/summary`).body.profile.kind;
  assert.equal(kind('PSN-00001'), 'STANDARD');
  assert.equal(kind('PSN-00007'), 'CARE');
});

test('each changed care record differs from care only in what its name says, and the contract accepts it', () => {
  const summaryOf = (scenario) => parseSummary(read(scenario, `${PERSON}/summary`).body);
  const care = summaryOf('care');

  assert.deepEqual(summaryOf('daysdown'), care);
  assert.equal(read('daysdown', `${PERSON}/days`).status, 503);

  const now = summaryOf('callnow');
  assert.deepEqual(now.today.symptoms, { flags: ['BREATHLESSNESS'], text: '' });
  assert.deepEqual(now.today.alerts, [{ code: 'CALL_NOW', field: 'symptoms' }]);
  assert.deepEqual({ ...now, today: null }, { ...care, today: null });

  const { doctorPhone, emergencyPhone } = summaryOf('nophones').targets.payload;
  assert.deepEqual([doctorPhone, emergencyPhone], [null, null]);
  assert.deepEqual(summaryOf('nophones').today, now.today);

  const { doses, planChanged } = summaryOf('changed').today;
  assert.equal(planChanged, true);
  assert.deepEqual(doses.filter((dose) => dose.name === 'Pastilla e').map(({ dose, state, time, stopped }) => [dose, state, time, stopped]), [
    ['1 tableta', 'TAKEN', '13:10', true], ['2 tabletas', 'UNMARKED', null, false],
  ]);
  // The service sends the rows that left the list first.
  assert.equal(doses[0].stopped, true);
  assert.deepEqual(doses.filter((dose) => !dose.inCurrentPlan).map((dose) => dose.itemId), ['e']);

  const unset = summaryOf('unset');
  assert.deepEqual([unset.settings, unset.today, unset.profile.kind], [null, null, 'STANDARD']);
  assert.deepEqual(unset.latestLabs, care.latestLabs);
  assert.equal(unset.openLabCalls.length, 1);
  assert.deepEqual(unset.openLabCalls, care.openLabCalls);
  assert.equal(read('unset', `${PERSON}/days`).status, 422);
});

test('every person may write and manage, but for the one scenario of somebody who may only look', () => {
  const may = (scenario) => {
    const { may_write: write, may_manage: manage } = read(scenario, `${PERSON}/summary`).body;
    return [write, manage];
  };
  for (const scenario of ['standard', 'pregnancy', 'care', 'family', 'empty', 'unset', 'nozone', 'gaps', 'draft-403']) {
    assert.deepEqual(may(scenario), [true, true], scenario);
  }
  assert.deepEqual(may('viewonly'), [false, false]);
  // The record is the one of care, on every read.
  for (const [path, parse] of READS.slice(1)) assert.deepEqual(parse(read('viewonly', path).body), parse(read('care', path).body), path);
  const [seen, care] = ['viewonly', 'care'].map((scenario) => parseSummary(read(scenario, `${PERSON}/summary`).body));
  assert.deepEqual(seen, { ...care, mayWrite: false, mayManage: false });
});

const recordsOf = (scenario, kind) => parseRecords(kind, read(scenario, `${PERSON}/records/${kind}`).body);
const potassiumOf = (scenario) => recordsOf(scenario, 'LAB')
  .flatMap(({ payload }) => payload.results.filter((one) => one.test === 'POTASSIUM').map((one) => [payload.takenOn, one.valueText, one.unit]));

test('the care record with other tests: the contract accepts every body, and the summary agrees with the lists', () => {
  for (const scenario of [
    'notests', 'manytests', 'twounits', 'unverified', 'between', 'corrected', 'nounit', 'oneday', 'twodays', 'gaps', 'breathlessday', 'manyvisits',
  ]) {
    for (const [path, parse] of READS) assert.ok(parse(read(scenario, path).body), `${scenario} ${path}`);
    const summary = parseSummary(read(scenario, `${PERSON}/summary`).body);
    const labs = recordsOf(scenario, 'LAB');
    assert.deepEqual(summary.latestLabs, labs.toReversed().slice(0, 3), scenario);
    assert.ok(summary.openLabCalls.every((call) => labs.some((lab) => lab.key === call.key)), scenario);
    const next = summary.nextAppointment;
    assert.ok(recordsOf(scenario, 'APPOINTMENT').some((visit) => visit.key === next.key), scenario);
  }
  assert.deepEqual(recordsOf('notests', 'LAB'), []);
  assert.deepEqual(parseSummary(read('notests', `${PERSON}/summary`).body).openLabCalls, []);
  // Two of them on days side by side.
  assert.equal(potassiumOf('manytests').length, 13);
  assert.deepEqual([...new Set(potassiumOf('twounits').map(([, , unit]) => unit))], ['mmol/L', 'mg/dL']);
  assert.deepEqual(potassiumOf('unverified').slice(-2).map(([, text]) => text), ['5,9', '<3,0']);
  assert.equal(parseSummary(read('unverified', `${PERSON}/summary`).body).openLabCalls[0].valueText, '5,9');
});

/**
 * What services/health/app/domain/alerts.py says about one report, for plain numbers and equal units: a limit
 * of the doctor replaces that side of the range of the laboratory.
 */
function asTheServiceSays({ results }, limits) {
  const number = (text) => (/^\d+(,\d+)?$/.test(text) ? Number(text.replace(',', '.')) : null);
  const isBeyond = (value, above, below) => (
    value !== null && ((above !== null && value > Number(above)) || (below !== null && value < Number(below)))
  );
  const said = results.map((one) => {
    const recorded = limits.filter((limit) => limit.test === one.test);
    const own = recorded.filter((limit) => limit.unit === one.unit);
    const value = number(one.value_text);
    const high = own.some((limit) => limit.above !== null) ? null : one.ref_high;
    const low = own.some((limit) => limit.below !== null) ? null : one.ref_low;
    const isCall = own.some((limit) => isBeyond(value, limit.above, limit.below));
    return {
      isCall, alert: isCall ? 'CALL_DOCTOR' : isBeyond(value, high, low) ? 'ASK_SPECIALIST' : null,
      checked: value !== null && own.length === recorded.length && (own.length > 0 || one.ref_low !== null || one.ref_high !== null),
    };
  });
  const alerts = said.flatMap(({ alert }, index) => (alert ? [`${alert} ${results[index].test}`] : []));
  return { alerts: [...new Set(alerts)], checked: said.map((one) => one.checked), calls: said.map((one) => one.isCall) };
}

test('no report has an alert, a check or an open call that the service would not send', () => {
  for (const scenario of [
    'standard', 'pregnancy', 'care', 'manytests', 'twounits', 'unverified', 'oldcall', 'threecalls', 'between', 'nounit', 'oneday', 'twodays',
  ]) {
    const { targets, open_lab_calls: open } = read(scenario, `${PERSON}/summary`).body;
    const labs = read(scenario, `${PERSON}/records/LAB`).body.records;
    assert.ok(labs.length > 0, scenario);
    const said = labs.map((lab) => ({ ...lab.payload, key: lab.key, ...asTheServiceSays(lab.payload, targets?.payload.lab_call ?? []) }));
    for (const [index, { taken_on: on, alerts, checked, results }] of said.entries()) {
      assert.deepEqual(labs[index].alerts.map(({ code, field }) => `${code} ${field}`), alerts, `${scenario}: the alerts of ${on}`);
      assert.deepEqual(results.map((one) => one.checked), checked, `${scenario}: what was compared on ${on}`);
    }
    // Only a later result of the same test that was compared settles a call.
    const isSettled = (test, on) => said.some((lab) => lab.taken_on > on && lab.results.some((one, index) => one.test === test && lab.checked[index]));
    const calls = said.flatMap(({ key, taken_on: on, results, calls: isCall }) => (
      results.filter((one, index) => isCall[index] && !isSettled(one.test, on)).map((one) => `${key} ${one.test} ${one.value_text}`)
    ));
    assert.deepEqual(open.map((call) => `${call.key} ${call.test} ${call.value_text}`), calls.reverse(), `${scenario}: the open calls`);
  }
});

test('crowded days, a value between the range of the laboratory and the limit, and one without a unit', () => {
  assert.deepEqual(potassiumOf('between').slice(-2).map(([, text]) => text), ['5,9', '5,3']);
  assert.deepEqual(potassiumOf('nounit').map(([, text, unit]) => [text, unit]), [['4,9', null]]);
  const daysOf = (scenario) => new Set(potassiumOf(scenario).map(([on]) => on)).size;
  assert.deepEqual([potassiumOf('oneday').length, daysOf('oneday')], [8, 1]);
  assert.deepEqual([potassiumOf('twodays').length, daysOf('twodays')], [12, 2]);
  assert.deepEqual([...new Set(potassiumOf('twodays').map(([, text]) => text))], ['5,0', '5,1']);
});

test('a day of last week without breath, and appointments of a person without settings', () => {
  const days = parseDays(read('breathlessday', `${PERSON}/days`).body);
  const [day, ...rest] = days.filter((one) => one.alerts.length > 0);
  assert.equal(rest.length, 0);
  assert.deepEqual([day.date, day.symptoms.flags, day.alerts], ['2027-02-24', ['BREATHLESSNESS'], [{ code: 'CALL_NOW', field: 'symptoms' }]]);

  const summary = parseSummary(read('nozone', `${PERSON}/summary`).body);
  assert.deepEqual([summary.settings, summary.today, summary.nextAppointment], [null, null, null]);
  assert.deepEqual(recordsOf('nozone', 'APPOINTMENT').map((visit) => visit.payload.on), ['2027-01-25', '2027-03-07']);
  assert.equal(read('nozone', `${PERSON}/days`).status, 422);
});

test('a week with gaps, a day that warned and older days', () => {
  const days = parseDays(read('gaps', `${PERSON}/days`).body);
  assert.deepEqual(days.map((day) => day.date), ['2027-02-15', '2027-02-18', '2027-02-24', '2027-02-27', '2027-03-02']);
  assert.deepEqual(days.filter((day) => day.alerts.length > 0).map((day) => day.date), ['2027-02-27']);
});

test('a list of 25 pills, the same in every place that shows today', () => {
  const [summary, day, { days }] = READS.slice(0, 3).map(([path]) => read('manypills', path).body);
  assert.equal(new Set(parseDay(day).doses.map(({ name }) => name)).size, 25);
  assert.deepEqual(summary.today, day);
  assert.deepEqual(days.at(-1), day);
});

test('a record in which every text is as long as the service takes it, and the contract accepts it', () => {
  for (const [path, parse] of READS) assert.ok(parse(read('longest', path).body), path);
  const [{ payload: story }] = recordsOf('longest', 'STORY');
  assert.deepEqual(story.cards.map(({ title, line }) => [title.length, line.length]), Array(6).fill([80, 160]));
  const [{ payload: sheet }] = recordsOf('longest', 'EMERGENCY');
  assert.deepEqual([sheet.conditions, sheet.askBefore].map((lines) => lines.map(({ length }) => length)), Array(2).fill(Array(20).fill(120)));
  assert.deepEqual([sheet.allergies.length, sheet.sickDay.length, sheet.hospital.length], [300, 600, 200]);
  const { doses } = parseDay(read('longest', `${PERSON}/days/today`).body);
  assert.deepEqual([doses.length, doses[0].name.length, doses[0].dose.length], [40, 120, 120]);
  assert.ok(recordsOf('longest', 'QUESTION').every(({ payload }) => payload.text.length === 300 && payload.answer === null));
  const { nextAppointment } = parseSummary(read('longest', `${PERSON}/summary`).body);
  assert.equal(nextAppointment.payload.questions.length, 4000);
  assert.deepEqual(recordsOf('longest', 'APPOINTMENT').find(({ key }) => key === nextAppointment.key), nextAppointment);
  const days = parseDays(read('longest', `${PERSON}/days`).body);
  assert.ok(days.every(({ symptoms }) => symptoms.text.length === 1000));
  assert.deepEqual(days.at(-1).symptoms, parseSummary(read('longest', `${PERSON}/summary`).body).today.symptoms);
});

test('a call that four newer results did not settle, and a text of many short lines', () => {
  const summary = parseSummary(read('oldcall', `${PERSON}/summary`).body);
  assert.deepEqual(summary.openLabCalls.map(({ valueText, takenOn }) => [valueText, takenOn]), [['5,9', '2027-02-26']]);
  const newer = recordsOf('oldcall', 'LAB').filter(({ payload }) => payload.takenOn > '2027-02-26');
  assert.deepEqual(newer.map(({ payload: { results: [one] } }) => [one.test, one.checked]), Array(4).fill(['POTASSIUM', false]));
  const [{ payload: sheet }] = recordsOf('manylines', 'EMERGENCY');
  assert.equal(sheet.allergies.split('\n').length, 60);
  assert.ok(sheet.allergies.length <= 300);
});

test('with "-on-" and a date, every read answers as on that day', () => {
  const summary = parseSummary(read('care-on-2027-01-15', `${PERSON}/summary`).body);
  assert.equal(summary.today.date, '2027-01-15');
  assert.equal(recordsOf('care-on-2027-01-15', 'EMERGENCY')[0].payload.setOn, '2027-01-12');
  // The caller asks for the days around its own today, which is the 2nd of March.
  const dates = (query) => read('care-on-2027-01-15', `${PERSON}/days`, query).body.days.map((day) => day.date);
  assert.deepEqual(dates('start=2027-03-01&end=2027-03-02'), ['2027-01-14', '2027-01-15']);
  assert.equal(read('testsdown-on-2027-01-15', `${PERSON}/records/LAB`).status, 503);
});

test('one list of records can fail while the rest answers', () => {
  for (const [scenario, kind] of [
    ['testsdown', 'LAB'], ['visitsdown', 'APPOINTMENT'], ['notesdown', 'NOTE'],
    ['storydown', 'STORY'], ['questionsdown', 'QUESTION'], ['emergencydown', 'EMERGENCY'],
  ]) {
    for (const [path] of READS) {
      assert.equal(read(scenario, path).status, path.endsWith(kind) ? 503 : 200, `${scenario} ${path}`);
    }
  }
});

test('one list of records can hang while the rest answers', () => {
  for (const [path] of READS) {
    const got = read('testshang', path);
    assert.equal(got === null, path.endsWith('LAB'), path);
    if (got) assert.equal(got.status, 200, path);
  }
});

test('the explanation, the questions and the emergency sheet: of care, unknown, and of somebody without any', () => {
  const [story] = recordsOf('care', 'STORY');
  // 46 days after the fixture, like every other date.
  assert.equal(story.payload.asOf, '2027-02-27');
  assert.deepEqual(recordsOf('care', 'QUESTION').map((one) => one.askedAt.slice(0, 10)), ['2027-02-24', '2027-02-27', '2027-02-28', '2027-03-01']);
  assert.equal(recordsOf('care', 'EMERGENCY')[0].payload.protectedArm, 'LEFT');
  const { setBy, setOn, ...facts } = recordsOf('emergencyunknown', 'EMERGENCY')[0].payload;
  assert.deepEqual([setBy, setOn], ['Dr X', '2027-02-27']);
  assert.deepEqual([...new Set(Object.values(facts))], [null]);
  for (const scenario of ['nostory', 'standard', 'pregnancy', 'empty']) {
    for (const kind of ['STORY', 'QUESTION', 'EMERGENCY']) assert.deepEqual(recordsOf(scenario, kind), [], `${scenario} ${kind}`);
  }
  assert.deepEqual(parseSummary(read('nostory', `${PERSON}/summary`).body), parseSummary(read('care', `${PERSON}/summary`).body));
});

test('a person with nothing saved: an empty summary and lists, and days refused for want of a time zone', () => {
  const summary = parseSummary(read('empty', `${PERSON}/summary`).body);
  assert.equal(summary.profile.kind, 'STANDARD');
  assert.equal(summary.settings, null);
  assert.equal(summary.today, null);
  assert.deepEqual(parseRecords('LAB', read('empty', `${PERSON}/records/LAB`).body), []);
  for (const path of [`${PERSON}/days/today`, `${PERSON}/days`]) {
    assert.deepEqual(read('empty', path), {
      status: 422, body: { detail: 'INVALID_FIELD', field: 'settings.timezone', reason: 'MISSING' },
    });
  }
});

test('the refusals carry the status of the real service, and a hang has no answer', () => {
  const summary = `${PERSON}/summary`;
  assert.deepEqual(read('401', summary), { status: 401, body: { detail: 'SESSION_INVALID' } });
  assert.deepEqual(read('403', summary), { status: 403, body: { detail: 'ACCESS_DENIED' } });
  assert.deepEqual(read('503', summary), { status: 503, body: { detail: 'SERVICE_UNAVAILABLE' } });
  assert.equal(read('hang', summary), null);
  assert.equal(parseSummary(read('badbody', summary).body), null);
});

test('an unknown path, kind or scenario is 404, never somebody else\'s data', () => {
  assert.equal(read('care', '/people').status, 404);
  assert.equal(read('care', `${PERSON}/records/SECRET`).status, 404);
  assert.equal(read('absent', `${PERSON}/summary`).status, 404);
});

test('a request that breaks the fake gets 503, and the tests beside it go on', async () => {
  const server = fakeHealth().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const ask = async (path) => {
    const [response] = await once(get({ host: '127.0.0.1', port, path, headers: { 'x-episteck-delegation': 'tok.care.1' } }), 'response');
    let text = '';
    for await (const chunk of response) text += chunk;
    return [response.statusCode, JSON.parse(text)];
  };
  try {
    // No URL can be made of this path.
    assert.deepEqual(await ask('//'), [503, { detail: 'SERVICE_UNAVAILABLE' }]);
    assert.equal((await ask(`${PERSON}/days/today`))[0], 200);
  } finally {
    server.close();
  }
});
