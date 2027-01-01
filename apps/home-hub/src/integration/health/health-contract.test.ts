import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fillShown } from '../../components/features/health/fill-page.ts';
import { PICTURES } from './health-contract.ts';
import {
  parseConfirmation, parseDay, parseDays, parseDraft, parseFillAnswer, parseRecords, parseSavedSettings, parseSettingsDraft, parseSummary,
} from './health-parsers.ts';

type Wire = Record<string, unknown>;
type Person = { summary: Wire; day: Wire; days: { days: Wire[] }; labs: { records: Wire[] }; appointments: { records: Wire[] }; notes: { records: Wire[] }; draft: Wire };
type Explained = Person & Record<'story' | 'questions' | 'emergency' | 'emergency_unknown', { records: Wire[] }>;

const fixture = JSON.parse(
  readFileSync(new URL('../../../test-support/health-fixture.json', import.meta.url), 'utf8'),
) as Record<'standard' | 'pregnancy', Person> & { care: Explained; pictures: string[] };
const { standard, pregnancy, care } = fixture;
const NAMES = ['standard', 'pregnancy', 'care'] as const;

/** A copy of `value` with the field at `path` replaced, or removed when `next` is undefined. */
function changed(value: unknown, path: string, next?: unknown): Wire {
  const copy = structuredClone(value) as Wire;
  const keys = path.split('.');
  const last = keys.pop() as string;
  const parent = keys.reduce<Wire>((node, key) => node[key] as Wire, copy);
  assert.ok(last in parent, `the fixture has no ${path}`);
  if (next === undefined) delete parent[last];
  else parent[last] = next;
  return copy;
}

test('every answer in the fixture parses, for each person', () => {
  for (const name of NAMES) {
    const person = fixture[name];
    assert.ok(parseSummary(person.summary), `${name} summary`);
    assert.ok(parseDay(person.day), `${name} day`);
    assert.equal(parseDays(person.days)?.length, person.days.days.length, `${name} days`);
    assert.equal(parseRecords('LAB', person.labs)?.length, person.labs.records.length, `${name} labs`);
    assert.equal(parseRecords('APPOINTMENT', person.appointments)?.length, person.appointments.records.length, `${name} appointments`);
    assert.equal(parseRecords('NOTE', person.notes)?.length, person.notes.records.length, `${name} notes`);
  }
});

test('the profile says what to show: kind, name, doctor, weeks and sections', () => {
  assert.deepEqual(parseSummary(standard.summary)?.profile, {
    kind: 'STANDARD', label: null, doctor: null, dueDate: null, weeks: null, sections: [],
  });
  assert.deepEqual(parseSummary(pregnancy.summary)?.profile, {
    kind: 'PREGNANCY', label: null, doctor: null, dueDate: '2027-05-07', weeks: 24, sections: ['EXPLANATION'],
  });
  assert.deepEqual(parseSummary(care.summary)?.profile, {
    kind: 'CARE', label: 'Una condición de ejemplo', doctor: 'el médico de cabecera', dueDate: null, weeks: null,
    sections: ['WATER', 'URINE', 'MEALS', 'LIMITS', 'EXPLANATION'],
  });
});

test('a day becomes camelCase and keeps "not recorded" as null', () => {
  const day = parseDay(care.day);
  assert.ok(day);
  assert.equal(day.date, '2027-01-15');
  assert.equal(day.version, 1);
  assert.equal(day.savedBy, 'PSN-00002');
  assert.equal(day.savedByName, 'Luz');
  assert.equal(day.savedAt, '2027-01-15T17:00:00.000000+00:00');
  assert.equal(day.planVersion, 2);
  assert.equal(day.planChanged, false);
  assert.equal(day.weightG, 70500);
  assert.equal(day.symptoms, null);
  assert.deepEqual(day.alerts, []);
  assert.deepEqual(day.otherPills, []);
  assert.deepEqual(day.bp, [{ moment: 'MORNING', systolic: 121, diastolic: 79, pulse: 70, time: '08:10' }]);
  assert.deepEqual(day.water, {
    openingMl: 2000, closingMl: null, refillsLeftMl: [], otherMl: null, otherText: '',
    total: { ml: null, status: 'INCOMPLETE' },
  });
  assert.deepEqual(day.urine, {
    voids: [{ fill: 'FULL', time: '07:00' }, { fill: 'HALF', time: null }], elsewhere: null,
    total: { ml: 750, count: 2, status: 'COMPLETE' },
  });
  assert.deepEqual(day.meals, { BREAKFAST: 'Pan' });
  assert.deepEqual(day.doses.find((dose) => dose.itemId === 'c'), {
    itemId: 'c', name: 'Pastilla c', dose: '1 tableta', moment: 'BREAKFAST', state: 'UNMARKED', time: null,
    missedInstruction: 'Llamar antes de darla tarde.', stopped: false, lastTakenOn: null,
    inCurrentPlan: true,
  });
  assert.equal(day.doses.find((dose) => dose.moment === 'NOT_DAILY')?.lastTakenOn, '2027-01-08');
});

test('the saved payload of a day comes back untouched, whatever it holds', () => {
  assert.deepEqual(parseDay(care.day)?.payload, care.day.payload);
  const unknown = { ...(care.day.payload as Wire), new_section: { some_field: [1, null, 'x'] } };
  assert.deepEqual(parseDay({ ...care.day, payload: unknown })?.payload, unknown);
});

test('the summary carries today, the newest records, the open lab calls, the limits and the settings', () => {
  const summary = parseSummary(care.summary);
  assert.ok(summary);
  assert.deepEqual(summary.today, parseDay(care.day));
  assert.deepEqual(summary.missingLimits, ['WATER']);
  assert.equal(summary.nextAppointment?.payload.on, '2027-01-20');
  assert.deepEqual(summary.latestLabs.map((lab) => lab.payload.takenOn), (care.summary.latest_labs as Wire[]).map((lab) => (lab.payload as Wire).taken_on));
  assert.deepEqual(summary.openLabCalls, [{
    key: summary.latestLabs[0].key, takenOn: '2027-01-11', test: 'POTASSIUM', label: null, valueText: '5,9', unit: 'mmol/L',
  }]);
  assert.deepEqual(summary.targets?.payload, {
    setBy: 'Dr X', setOn: '2027-01-04', waterMl: null,
    bpCallAbove: { systolic: 150, diastolic: 95 }, bpCallBelow: null,
    labCall: [{ test: 'POTASSIUM', unit: 'mmol/L', above: '5.5', below: null }],
    foods: { allowed: ['Alimento a'], limited: ['Alimento b'], avoid: ['Alimento c'] },
    doctorPhone: '000 111 222', emergencyPhone: '000',
  });
  assert.deepEqual(summary.settings?.payload, {
    timezone: 'America/Bogota', waterBottleMl: 2000, urineBottleMl: 500,
    profile: {
      kind: 'CARE', label: 'Una condición de ejemplo', doctor: 'el médico de cabecera', dueDate: null,
      sections: ['WATER', 'URINE', 'MEALS', 'LIMITS', 'EXPLANATION'],
    },
    people: [{ personId: 'PSN-00001', name: 'Persona a' }, { personId: 'PSN-00002', name: 'Luz' }],
    momentTimes: { BREAKFAST: '08:00', MIDDAY: '12:00', LUNCH: '13:00', EVENING_18: '18:00', DINNER: '20:00', NIGHT: '22:00' },
  });
});

test('the summary says what the viewer may do, each by itself', () => {
  for (const [write, manage] of [[true, true], [true, false], [false, true], [false, false]]) {
    const summary = parseSummary({ ...care.summary, may_write: write, may_manage: manage });
    assert.deepEqual([summary?.mayWrite, summary?.mayManage], [write, manage]);
  }
});

test('settings saved before profiles, names and times existed still parse', () => {
  const { timezone, water_bottle_ml, urine_bottle_ml } = (care.summary.settings as Wire).payload as Wire;
  const summary = parseSummary(changed(care.summary, 'settings.payload', { timezone, water_bottle_ml, urine_bottle_ml }));
  assert.deepEqual(summary?.settings?.payload, {
    timezone: 'America/Bogota', waterBottleMl: 2000, urineBottleMl: 500, profile: null, people: [], momentTimes: null,
  });
});

test('a person with nothing saved has a summary of nothing, not an error', () => {
  const summary = parseSummary({
    may_write: true, may_manage: false,
    profile: standard.summary.profile, today: null, latest_labs: [], open_lab_calls: [], next_appointment: null, latest_notes: [],
    targets: null, settings: null, missing_limits: [],
  });
  assert.equal(summary?.today, null);
  assert.equal(summary?.settings, null);
  assert.deepEqual(summary?.latestLabs, []);
  assert.deepEqual(summary?.openLabCalls, []);
});

test('a lab, an appointment and a note become camelCase; a printed value stays text', () => {
  const lab = parseRecords('LAB', care.labs)?.[0];
  assert.equal(lab?.key, '00000000-0000-4000-8000-000000000001');
  assert.equal(lab?.savedByName, 'Luz');
  assert.equal(lab?.payload.takenOn, '2026-10-05');
  assert.equal(lab?.payload.labName, 'Laboratorio de ejemplo');
  assert.equal(lab?.payload.withdrawn, false);
  assert.deepEqual(lab?.payload.results[0], {
    test: 'POTASSIUM', label: null, valueText: '4,8', unit: 'mmol/L', refLow: '3.5', refHigh: '5.1', checked: true,
  });
  assert.deepEqual(parseRecords('APPOINTMENT', care.appointments)?.at(-1)?.payload, {
    on: '2027-01-20', time: '09:00', doctor: 'Dr X', place: 'Consultorio 1',
    questions: '¿Qué hago si olvido una pastilla?', withdrawn: false,
  });
  assert.deepEqual(parseRecords('NOTE', care.notes)?.at(-1)?.payload, {
    on: '2027-01-04', doctor: null, text: 'Otra nota de ejemplo.', withdrawn: false,
  });
});

test('a saved DAY record keeps its payload untouched and its alerts', () => {
  const row = {
    key: '2027-01-15', version: 2, plan_version: 1, saved_by: 'PSN-00002', saved_by_name: null,
    saved_at: '2027-01-15T17:00:00.000000+00:00', source: 'APP_FORM',
    alerts: [{ code: 'CALL_NOW', field: 'symptoms' }], payload: { symptoms: { flags: ['BREATHLESSNESS'], text: '' } },
  };
  const day = parseRecords('DAY', { records: [row] })?.[0];
  assert.deepEqual(day?.alerts, row.alerts);
  assert.deepEqual(day?.payload, row.payload);
  assert.equal(day?.planVersion, 1);
});

test('the three alert codes pass; an unknown one or a missing list is refused', () => {
  for (const code of ['CALL_NOW', 'CALL_DOCTOR', 'ASK_SPECIALIST']) {
    const alerts = [{ code, field: 'bp.MORNING' }];
    assert.deepEqual(parseDay({ ...care.day, alerts })?.alerts, alerts);
  }
  const unknown = [{ code: 'ALL_FINE', field: 'bp.MORNING' }];
  assert.equal(parseDay({ ...care.day, alerts: unknown }), null);
  assert.equal(parseDay(changed(care.day, 'alerts')), null);
  assert.equal(parseSummary(changed(care.summary, 'today.alerts', unknown)), null);
  assert.equal(parseSummary(changed(care.summary, 'today.alerts')), null);
  assert.equal(parseSummary(changed(care.summary, 'latest_labs.0.alerts')), null);
  assert.equal(parseDays(changed(care.days, 'days.0.alerts')), null);
  assert.equal(parseRecords('LAB', changed(care.labs, 'records.0.alerts')), null);
  assert.equal(parseRecords('LAB', changed(care.labs, 'records.0.alerts', unknown)), null);
});

const wrongDays: Array<[string, unknown?]> = [
  ['date', '15/01/2027'], ['version', '1'], ['version', -1], ['payload', null], ['payload', []],
  ['doses', {}], ['doses.0.state', 'MAYBE'], ['doses.0.moment', 'SOMETIME'], ['doses.0.time', '8:05'],
  ['doses.0.stopped', null], ['doses.0.missed_instruction'], ['doses.0.name', ''], ['doses.0.in_current_plan'],
  ['bp.0.systolic', '121'], ['bp.0.moment', 'NOON'], ['weight_g', 70.5], ['weight_g'],
  ['water.closing_ml'], ['water.total'], ['water.total.status', 'FULL'], ['urine.total.count', null],
  ['urine.voids.0.fill', 'LOTS'], ['meals', []], ['meals.BREAKFAST', 3], ['plan_changed', 'no'], ['saved_at', 'yesterday'],
];
test('a missing field or a wrong type refuses the whole day', () => {
  for (const [path, next] of wrongDays) {
    assert.equal(parseDay(changed(care.day, path, next)), null, `${path} = ${JSON.stringify(next)}`);
  }
  // Without it nobody knows whether a pill outside the list of that day left the list or came later.
  const other = { item_id: 'z', name: 'Pastilla z', dose: '1 tableta', moment: 'NIGHT' };
  assert.equal(parseDay({ ...care.day, other_pills: [other] }), null);
  assert.equal(parseDay({ ...care.day, other_pills: [{ ...other, in_current_plan: true }] })?.otherPills[0].inCurrentPlan, true);
});

const wrongSummaries: Array<[string, unknown?]> = [
  ['profile', null], ['profile.kind', 'OTHER'], ['profile.sections', ['SLEEP']], ['profile.sections'], ['profile.weeks', '24'],
  ['today'], ['latest_labs', null], ['latest_notes'], ['next_appointment'], ['missing_limits', ['SALT']], ['missing_limits'],
  // Without them nobody knows whether to offer the form: a summary of a service older than the Hub says nothing at all.
  ['may_write'], ['may_write', null], ['may_write', 'true'], ['may_write', 1],
  ['may_manage'], ['may_manage', null], ['may_manage', 'false'], ['may_manage', 0],
  ['open_lab_calls'], ['open_lab_calls', null], ['open_lab_calls.0', null], ['open_lab_calls.0.key', 1],
  ['open_lab_calls.0.taken_on', '11/01/2027'], ['open_lab_calls.0.test', 'SUGAR'], ['open_lab_calls.0.label', ''],
  ['open_lab_calls.0.label'], ['open_lab_calls.0.value_text', 5.9], ['open_lab_calls.0.unit', 3], ['open_lab_calls.0.unit'],
  ['settings.payload.timezone', ''], ['settings.payload.people', [{ name: 'Luz' }]], ['settings.payload.moment_times', { NIGHT: 22 }],
  ['targets.payload.water_ml', '1500'], ['targets.payload.bp_call_above', { systolic: 150 }],
  ['targets.payload.lab_call.0.above', 5.5], ['targets.payload.doctor_phone'],
];
test('a missing field or a wrong type refuses the whole summary', () => {
  for (const [path, next] of wrongSummaries) {
    assert.equal(parseSummary(changed(care.summary, path, next)), null, `${path} = ${JSON.stringify(next)}`);
  }
});

const wrongLabs: Array<[string, unknown?]> = [
  ['records.0.key', 1], ['records.0.saved_by', null], ['records.0.payload.taken_on', null],
  ['records.0.payload.results.0.test', 'SUGAR'], ['records.0.payload.results.0.value_text', 4.8],
  ['records.0.payload.results.0.ref_high', 'high'], ['records.0.payload.results.0.checked'], ['records.0.payload.withdrawn', null],
];
test('one wrong record refuses the list, and so does the wrong kind', () => {
  for (const [path, next] of wrongLabs) {
    assert.equal(parseRecords('LAB', changed(care.labs, path, next)), null, `${path} = ${JSON.stringify(next)}`);
  }
  assert.equal(parseRecords('NOTE', care.appointments), null);
});

test('anything that is not the expected container is refused', () => {
  for (const body of [null, undefined, [], 'x', 3, {}]) {
    assert.equal(parseSummary(body), null);
    assert.equal(parseDay(body), null);
    assert.equal(parseDays(body), null);
    assert.equal(parseRecords('LAB', body), null);
  }
});

test('extra fields are ignored at every level', () => {
  const day = parseDay(care.day);
  const extraDay = structuredClone(care.day);
  extraDay.extra = 1;
  (extraDay.water as Wire).extra = 1;
  (extraDay.doses as Wire[])[0].extra = 1;
  assert.deepEqual(parseDay(extraDay), day);

  const extraSummary = structuredClone(care.summary);
  extraSummary.story = { title: 'x' };
  (extraSummary.profile as Wire).extra = 1;
  ((extraSummary.settings as Wire).payload as Wire).extra = 1;
  assert.deepEqual(parseSummary(extraSummary), parseSummary(care.summary));

  const extraLabs = structuredClone(care.labs) as { records: Wire[]; next?: string };
  extraLabs.next = 'x';
  (extraLabs.records[0].payload as Wire).extra = 1;
  assert.deepEqual(parseRecords('LAB', extraLabs), parseRecords('LAB', care.labs));
});

test('the pictures are the ones the service knows, in its order', () => {
  assert.deepEqual([...PICTURES], fixture.pictures);
});

test('an explanation: true up to a day, with cards that keep facts, theories and open points apart', () => {
  const [story, ...others] = parseRecords('STORY', care.story)!;
  assert.deepEqual(others, []);
  assert.deepEqual([story.key, story.version, story.savedByName, story.alerts], ['current', 2, 'Luz', []]);
  assert.equal(story.payload.asOf, '2027-01-12');
  assert.equal(story.payload.cards.length, 6);
  assert.deepEqual(story.payload.cards[0], {
    picture: 'GAUGE_HIGH', title: 'El potasio salió alto', line: 'El último examen dio 5,9 y el anterior 5,1.', tone: 'URGENT',
    text: 'Es el número que el médico pidió vigilar. Subió un poco en cada examen.',
    items: [
      { picture: 'FOOD', label: 'Alimentos', text: 'Algunos tienen más potasio que otros.' },
      { picture: 'PILLS', label: 'Medicinas', text: 'Algunas lo suben.' },
      { picture: 'DOCTOR', label: 'El médico', text: 'Él dice qué cambiar.' },
    ],
    known: ['El potasio fue 4,8, 5,0, 5,1 y 5,9 en los cuatro exámenes.', 'El último pasa el límite que puso el médico.'],
    think: ['Quizás subió por la comida de esos días.'],
    ask: ['¿Hay que repetir el examen?', '¿Cambia alguna pastilla?'],
    chart: { tests: ['POTASSIUM'], start: '2026-10-01', end: null, marks: [{ on: '2027-01-12', text: 'Cambió el plan' }] },
  });
  assert.equal(story.payload.cards[2].text, null);
  assert.equal(story.payload.cards[2].chart, null);
});

test('a question carries when it was asked, and null for what nobody wrote', () => {
  const questions = parseRecords('QUESTION', care.questions)!;
  assert.equal(questions.length, 4);
  assert.deepEqual(questions[0].payload, {
    text: '¿Puede comer el Alimento b?', asks: 'Persona a', answer: 'Sí, una porción pequeña.', answeredOn: '2027-01-12', withdrawn: false,
  });
  // The time of its first version, also after it was answered. No other kind has one.
  assert.equal(questions[0].askedAt, '2027-01-09T23:00:00.000000+00:00');
  assert.equal(parseRecords('STORY', care.story)![0].askedAt, null);
  assert.deepEqual([questions[1].payload.asks, questions[1].payload.answer, questions[1].payload.answeredOn], [null, null, null]);
  assert.equal(questions[3].payload.withdrawn, true);
});

test('the emergency facts, and null for each one that nobody wrote down', () => {
  assert.deepEqual(parseRecords('EMERGENCY', care.emergency)![0].payload, {
    setBy: 'Dr X', setOn: '2027-01-12', conditions: ['Una condición de ejemplo', 'Otra condición de ejemplo'],
    allergies: 'Ninguna conocida', protectedArm: 'LEFT', askBefore: ['Medicina de ejemplo a', 'Medicina de ejemplo b'],
    sickDay: 'Llamar al médico ese mismo día y decirle qué pastillas toma.', hospital: 'Hospital de ejemplo',
  });
  assert.deepEqual(parseRecords('EMERGENCY', care.emergency_unknown)![0].payload, {
    setBy: 'Dr X', setOn: '2027-01-12', conditions: null, allergies: null, protectedArm: null, askBefore: null, sickDay: null, hospital: null,
  });
});

const wrongStory: Array<[string, unknown?]> = [
  ['as_of'], ['as_of', null], ['cards', []], ['cards.0.picture', 'CAT'], ['cards.0.tone', 'FINE'], ['cards.0.title', ''], ['cards.0.line', null],
  ['cards.0.text'], ['cards.0.items.0.picture', 'CAT'], ['cards.0.items.0.text'], ['cards.0.known'], ['cards.0.think', null], ['cards.0.ask', ['']],
  ['cards.0.chart'], ['cards.0.chart.tests', []], ['cards.0.chart.tests', ['SUGAR']], ['cards.0.chart.start', null], ['cards.0.chart.end'],
  ['cards.0.chart.marks', null], ['cards.0.chart.marks.0.on', 'ayer'],
  // As many as the service takes, and only tests with a name of their own.
  ['cards', Array(7).fill(((care.story.records[0].payload as Wire).cards as Wire[])[2])], ['cards.0.chart.tests', ['OTHER']],
  ['cards.0.chart.tests', ['POTASSIUM', 'UREA', 'SODIUM']], ['cards.0.items', Array(7).fill({ picture: 'FOOD', label: 'Algo', text: null })],
  ['cards.0.known', Array(5).fill('Algo')], ['cards.0.think', Array(5).fill('Algo')], ['cards.0.ask', Array(5).fill('Algo')],
  ['cards.0.chart.marks', Array(5).fill({ on: '2027-01-01', text: 'Algo' })],
];
const wrongQuestion: Array<[string, unknown?]> = [
  ['text', ''], ['text', null], ['asks'], ['answer'], ['answered_on'], ['answered_on', 'ayer'], ['withdrawn'],
  // The first one has a day for its answer.
  ['answer', null],
];
const wrongEmergency: Array<[string, unknown?]> = [
  // A fact that is missing may not read as "nobody wrote it down".
  ['conditions'], ['allergies'], ['protected_arm'], ['protected_arm', 'BOTH'], ['ask_before'], ['sick_day'], ['hospital'], ['set_by'], ['set_on', null],
];
test('an explanation, a question or an emergency sheet with anything missing or of another type is refused', () => {
  for (const [kind, body, wrong] of [
    ['STORY', care.story, wrongStory], ['QUESTION', care.questions, wrongQuestion], ['EMERGENCY', care.emergency, wrongEmergency],
  ] as const) {
    for (const [path, next] of wrong) {
      assert.equal(parseRecords(kind, changed(body, `records.0.payload.${path}`, next)), null, `${kind} ${path} = ${JSON.stringify(next)}`);
    }
  }
  assert.equal(parseRecords('QUESTION', changed(care.questions, 'records.0.asked_at')), null);
  assert.equal(parseRecords('QUESTION', changed(care.questions, 'records.0.asked_at', 'ayer')), null);
});

test('a proposal: its id, its day, what changes, the warnings and the new totals', () => {
  assert.deepEqual(parseDraft('DAY', care.draft), {
    draftId: '00000000000040008000000000000015', key: '2027-01-15',
    changes: [{ field: 'water.closing_ml', before: null, after: 800 }], alerts: [],
    totals: { water: { ml: 1200, status: 'COMPLETE' }, urine: { ml: 750, count: 2, status: 'COMPLETE' } },
  });
  for (const { draft } of [standard, pregnancy]) {
    const parsed = parseDraft('DAY', draft);
    assert.deepEqual(parsed?.totals, { water: null, urine: null });
    assert.deepEqual(parsed?.changes[0], { field: 'symptoms.flags', before: null, after: ['DIZZINESS'] });
  }
  // A question adds nothing up.
  assert.equal(parseDraft('QUESTION', changed(care.draft, 'totals'))?.totals, null);
});

test('a change holds what a record can hold: nothing, text, a number, a flag, or a list of those or of small rows', () => {
  const change = (before: unknown) => parseDraft('DAY', { ...care.draft, changes: [{ field: 'x', before, after: null, more: 1 }] })?.changes;
  const row = { moment: 'MORNING', systolic: 121, pulse: null };
  for (const value of [null, '', 'Pan', 0, 70500, true, false, [], ['SWELLING'], [500, null], [row, row]]) {
    assert.deepEqual(change(value), [{ field: 'x', before: value, after: null }]);
  }
  for (const value of [undefined, {}, row, [[1]], [{ row }], [{ list: [1] }]]) assert.equal(change(value), undefined, JSON.stringify(value));
});

test('a proposal with anything missing or of another type is refused', () => {
  for (const [path, value] of [
    ['draft_id', undefined], ['draft_id', ''], ['draft_id', '../x'], ['draft_id', 'A'.repeat(32)], ['key', undefined], ['key', ''], ['key', 7],
    ['changes', undefined], ['changes', {}], ['changes.0.field', undefined], ['changes.0.before', undefined], ['alerts', undefined],
    ['alerts', [{ code: 'FINE', field: 'bp' }]], ['totals', undefined], ['totals', null], ['totals.water', undefined],
    ['totals.water.status', 'OK'], ['totals.urine.count', undefined],
  ] as const) {
    assert.equal(parseDraft('DAY', changed(care.draft, path, value)), null, `${path} ${JSON.stringify(value)}`);
  }
  for (const body of [null, undefined, [], 'x', {}]) assert.equal(parseDraft('DAY', body), null);
});

test('a confirmation says which version it became, and 0 is no version', () => {
  assert.deepEqual(parseConfirmation({ key: '2027-01-15', version: 2, saved_by: 'PSN-00002' }), { key: '2027-01-15', version: 2 });
  for (const body of [
    null, {}, { key: '2027-01-15' }, { version: 2 }, { key: '', version: 2 }, { key: '2027-01-15', version: 0 },
    { key: '2027-01-15', version: 1.5 }, { key: '2027-01-15', version: '2' },
  ]) {
    assert.equal(parseConfirmation(body), null, JSON.stringify(body));
  }
});

test('the saved settings for whoever changes them: the record as it came, also what this app does not know', () => {
  const settings = care.summary.settings as Wire;
  const payload = { ...(settings.payload as Wire), later: { a: [1] } };
  assert.deepEqual(parseSavedSettings({ ...care.summary, settings: { ...settings, version: 4, payload } }), {
    mayManage: true, version: 4, payload,
    profile: { kind: 'CARE', label: 'Una condición de ejemplo', doctor: 'el médico de cabecera', dueDate: null, sections: ['WATER', 'URINE', 'MEALS', 'LIMITS', 'EXPLANATION'] },
  });
  assert.deepEqual(parseSavedSettings({ may_manage: false, settings: null }), { mayManage: false, version: 0, payload: null, profile: null });
  for (const body of [
    null, {}, { may_manage: true }, { settings }, { may_manage: 'yes', settings }, { may_manage: true, settings: {} },
    { may_manage: true, settings: { ...settings, version: 0 } }, { may_manage: true, settings: { ...settings, payload: null } },
    { may_manage: true, settings: { ...settings, payload: { ...payload, profile: { kind: 'OTHER' } } } },
  ]) assert.equal(parseSavedSettings(body), null, JSON.stringify(body)?.slice(0, 80));
});

test('a proposal for the settings: which fields change, and the profile it would save', () => {
  const draft = {
    draft_id: '0'.repeat(32), changes: [{ field: 'profile.kind', before: null, after: 'STANDARD' }],
    payload: { timezone: 'America/Bogota', profile: { kind: 'STANDARD', label: null, doctor: null, due_date: null, sections: [] } },
  };
  assert.deepEqual(parseSettingsDraft(draft), {
    draftId: '0'.repeat(32), fields: ['profile.kind'], after: { kind: 'STANDARD', label: null, doctor: null, dueDate: null, sections: [] },
  });
  for (const change of [{ draft_id: '../x' }, { changes: null }, { payload: null }, { payload: { profile: null } }]) {
    assert.equal(parseSettingsDraft({ ...draft, ...change }), null, JSON.stringify(change));
  }
});

// --- the answer of the Hub to an open day form ---

/** What the Hub answers for a person of the fixture, after the way over the network. */
function fillAnswer(name: (typeof NAMES)[number], more: Wire = {}): Wire {
  const data = parseSummary({ ...fixture[name].summary, ...more });
  assert.ok(data);
  const shown = fillShown({
    summary: { delivery: 'READY', authorization: 'GRANTED', freshness: 'FRESH', environment: 'LIVE', data }, day: null, date: null,
  }, new Date('2027-01-15T19:20:00Z'));
  assert.ok('page' in shown, name);
  return JSON.parse(JSON.stringify({ page: shown.page }));
}

test('the phone reads the day as the Hub gave it, for each person', () => {
  for (const name of NAMES) assert.deepEqual(parseFillAnswer(fillAnswer(name)), fillAnswer(name), name);
  // A day with everything in it, and one with nothing.
  const full = fillAnswer('care', { today: care.day });
  assert.deepEqual(parseFillAnswer(full), full);
  assert.deepEqual(parseFillAnswer({ instead: 'VIEW_ONLY' }), { instead: 'VIEW_ONLY' });
  for (const unread of ['UNAVAILABLE', 'INVALID', 'NOT_CONFIGURED', 'NOT_SET_UP', 'EMPTY']) assert.deepEqual(parseFillAnswer({ unread }), { unread });
});

test('each field of the day is needed: without one, or with another kind of value, nothing of the answer counts', () => {
  const answer = fillAnswer('care', { today: care.day });
  let checked = 0;
  (function without(path: string) {
    const here = path.split('.').reduce<Wire>((node, key) => node[key] as Wire, answer);
    for (const [key, value] of Object.entries(here)) {
      // What was saved is for the form alone to read, and of an item of a list the first one is enough.
      if (key === 'payload' && path === 'page.view') continue;
      if (Array.isArray(here) && key !== '0') continue;
      const own = `${path}.${key}`;
      if (!Array.isArray(here) && !/\.(momentTimes|meals|symptoms\.chosen)$/.test(path)) {
        assert.equal(parseFillAnswer(changed(answer, own)), null, `without ${own}`);
        checked += 1;
      }
      assert.equal(parseFillAnswer(changed(answer, own, [{ not: 'this' }])), null, `another ${own}`);
      if (typeof value === 'object' && value !== null) without(own);
    }
  })('page');
  assert.ok(checked > 40, `only ${checked} fields`);
});

test('a state, a word or an instant that the phone does not know refuses the whole answer', () => {
  const answer = fillAnswer('care');
  for (const [path, next] of [
    ['page.view.doses.0.state', 'GIVEN'], ['page.view.doses.0.time', '8:00 a. m.'], ['page.view.date', '15/01/2027'],
    ['page.sections', ['OTHER']], ['page.readAt', '2027-01-15'], ['page.readAt', '2027-01-15T19:20:00+00:00'],
  ] as const) {
    assert.equal(parseFillAnswer(changed(answer, path, next)), null, path);
  }
  for (const body of [null, 'x', [], {}, { page: null }, { instead: 'SESSION' }, { instead: null }, { unread: 'LOADING' }, { error: 'SERVICE_UNAVAILABLE' }]) {
    assert.equal(parseFillAnswer(body), null, JSON.stringify(body));
  }
});
