import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type {
  HealthRecord, HealthSummary, Lab, LabResult, LabTest, OpenLabCall, Targets,
} from '../../../integration/health/health-contract.ts';
import { parseRecords, parseSummary } from '../../../integration/health/health-parsers.ts';
import { EnvelopeFactory } from '../../../integration/state/DataEnvelope.ts';
import { labNumber, labSeries, labsState, labTiles, limitLines, otherTests, type LabTile } from './labs-model.ts';

const people = JSON.parse(
  readFileSync(new URL('../../../../test-support/health-fixture.json', import.meta.url), 'utf8'),
) as Record<'standard' | 'care', { summary: unknown; labs: unknown }>;
const care = { summary: parseSummary(people.care.summary)!, labs: parseRecords('LAB', people.care.labs)! };
const standard = { summary: parseSummary(people.standard.summary)!, labs: parseRecords('LAB', people.standard.labs)! };

type LabRecord = HealthRecord<'LAB'>;
const result = (change: Partial<LabResult> = {}): LabResult => ({
  test: 'POTASSIUM', label: null, valueText: '4,8', unit: 'mmol/L', refLow: '3.5', refHigh: '5.1', checked: true, ...change,
});
let reports = 0;
/** One report. Alerts are what the service sent with it. */
const report = (
  takenOn: string, results: Partial<LabResult>[],
  { alerts = [], savedAt = '2027-01-12T02:00:00.000000+00:00', ...lab }: Partial<LabRecord> & Partial<Lab> = {},
): LabRecord => {
  reports += 1;
  return {
    ...care.labs[0], key: `report ${reports}`, savedAt, alerts,
    payload: { takenOn, labName: null, withdrawn: false, ...lab, results: results.map(result) },
  };
};
const ASK = { code: 'ASK_SPECIALIST', field: 'POTASSIUM' } as const;
const CALL = { code: 'CALL_DOCTOR', field: 'POTASSIUM' } as const;
const callOf = (record: LabRecord, index = 0): OpenLabCall => {
  const { test: name, label, valueText, unit } = record.payload.results[index];
  return { key: record.key, takenOn: record.payload.takenOn, test: name, label, valueText, unit };
};
const withLimits = (labCall: Targets['labCall'], change: Partial<HealthSummary> = {}): HealthSummary => ({
  ...care.summary, openLabCalls: [], ...change,
  targets: { ...care.summary.targets!, payload: { ...care.summary.targets!.payload, labCall } },
});
const LIMIT = { test: 'POTASSIUM', unit: 'mmol/L', above: '5.5', below: null } as const;
const calm = withLimits([LIMIT]);
const noLimit = withLimits([]);
const line = ({ title, value, unit, on, word, range, open }: LabTile) => (
  [title, value, unit, on, word?.text, range, open].filter((part) => part !== null && part !== undefined).join(' | ')
);

// ------------------------------------------------------------------ tiles

test('one tile per test with its newest value, unit and date: calls first, then what to ask about, then the fixed order', () => {
  assert.deepEqual(labTiles(care.labs, care.summary).map(line), [
    'Potasio | 5,9 | mmol/L | 11 ene | llama al médico',
    'Sodio | 150 | mmol/L | 7 dic 2026 | consulta',
    'Creatinina | 1,0 | mg/dL | 11 ene | lab.: 0,7 a 1,3',
    'Fósforo | 3,5 | mg/dL | 9 nov 2026 | lab.: 2,5 a 4,5',
    'Urea | 32 | mg/dL | 11 ene | lab.: 15 a 45',
    'Hemoglobina | 13,8 | g/dL | 11 ene | lab.: 12 a 17',
    'Calcio | 9,5 | mg/dL | 9 nov 2026 | lab.: 8,5 a 10,5',
    'Otros | 1 examen | 7 dic 2026 | sin verificar',
  ]);
  assert.deepEqual(labTiles(care.labs, care.summary).map((tile) => tile.word?.tone ?? null), [
    'urgent', 'missing', null, null, null, null, null, 'plain',
  ]);
  assert.deepEqual(labTiles(standard.labs, standard.summary).map((tile) => tile.title), ['Potasio', 'Hemoglobina']);
  assert.deepEqual(labTiles([], calm), []);
});

test('the newest is by the day it was taken and then by when it was saved; a withdrawn report counts for nothing', () => {
  const first = report('2027-01-10', [{ valueText: '4,1' }], { savedAt: '2027-01-14T10:00:00.000000+00:00' });
  const later = report('2027-01-11', [{ valueText: '4,2' }], { savedAt: '2027-01-12T10:00:00.000000+00:00' });
  const again = report('2027-01-11', [{ valueText: '4,3' }], { savedAt: '2027-01-13T10:00:00.000000+00:00' });
  const withdrawn = report('2027-01-12', [{ valueText: '9,9' }, { test: 'UREA' }], { withdrawn: true });
  const labs = [again, withdrawn, first, later];
  assert.deepEqual(labTiles(labs, calm).map((tile) => [tile.title, tile.value]), [['Potasio', '4,3']]);
  assert.deepEqual(labSeries(labs, 'POTASSIUM', calm)[0].points.map((point) => point.text), ['4,1', '4,2', '4,3']);
  assert.deepEqual(labTiles([withdrawn], calm), []);
});

test('a newest result that could not be compared is "sin verificar", and the older call stays on the tile with its date', () => {
  const high = report('2027-01-04', [{ valueText: '6,1' }], { alerts: [CALL] });
  const unread = report('2027-01-11', [{ valueText: '<3,0', checked: false }]);
  const summary = { ...calm, openLabCalls: [callOf(high)] };
  const [tile] = labTiles([high, unread], summary);
  assert.equal(line(tile), 'Potasio | <3,0 | mmol/L | 11 ene | sin verificar | 6,1 del 4 ene: llama al médico');
  assert.equal(tile.urgent, true);
  // Another unit does not settle it either, and then the unit of the call is said.
  const other = report('2027-01-11', [{ valueText: '18', unit: 'mg/dL', checked: false }]);
  assert.equal(labTiles([high, other], summary)[0].open, '6,1 mmol/L del 4 ene: llama al médico');
});

test('only the service says what is still to call about', () => {
  const high = report('2027-01-04', [{ valueText: '6,1' }], { alerts: [CALL] });
  assert.deepEqual(labTiles([high], calm).map((tile) => [tile.urgent, tile.word?.text]), [[false, 'fuera del límite del médico']]);
  // Its call is there, also when the report is not in the list that was read a moment earlier or later.
  const [tile] = labTiles([], { ...calm, openLabCalls: [callOf(high)] });
  assert.equal(line(tile), 'Potasio | 6,1 | mmol/L | 4 ene | llama al médico');
});

test('a report with the same test in two units shows the one that says most', () => {
  const both = report('2027-01-11', [{ valueText: '23', unit: 'mg/dL', refLow: null, refHigh: null, checked: false }, { valueText: '5,9' }], { alerts: [CALL] });
  assert.equal(line(labTiles([both], { ...calm, openLabCalls: [callOf(both, 1)] })[0]), 'Potasio | 5,9 | mmol/L | 11 ene | llama al médico');
  const fine = report('2027-01-11', [{ valueText: '19', unit: 'mg/dL', refLow: null, refHigh: null, checked: false }, { valueText: '4,9' }]);
  assert.equal(line(labTiles([fine], calm)[0]), 'Potasio | 4,9 | mmol/L | 11 ene | lab.: 3,5 a 5,1');
  const high = [{ valueText: '4,0' }, { valueText: '5,3', unit: 'mEq/L' }];
  // The range of the laboratory asks only where the doctor has no limit.
  assert.equal(line(labTiles([report('2027-01-11', high, { alerts: [ASK] })], noLimit)[0]), 'Potasio | 5,3 | mEq/L | 11 ene | consulta');
  assert.equal(line(labTiles([report('2027-01-11', high)], calm)[0]), 'Potasio | 5,3 | mEq/L | 11 ene | fuera del rango del lab.');
});

test('a value outside the range of the laboratory and within the limit of the doctor says so, and asks for nothing', () => {
  const between = report('2027-01-11', [{ valueText: '5,3' }]);
  const [tile] = labTiles([between], calm);
  assert.equal(line(tile), 'Potasio | 5,3 | mmol/L | 11 ene | fuera del rango del lab.');
  assert.deepEqual([tile.word?.tone, tile.urgent], ['plain', false]);
  const twoUnits = withLimits([LIMIT, { ...LIMIT, unit: 'mg/dL', above: '21' }]);
  const unread = report('2027-01-11', [{ valueText: '5,3', checked: false }]);
  assert.equal(labTiles([unread], twoUnits)[0].word?.text, 'fuera del rango del lab., sin verificar');
  // The limit covers one side; the other one is still the range of the laboratory.
  const low = report('2027-01-11', [{ valueText: '3,1' }], { alerts: [ASK] });
  assert.equal(labTiles([low], calm)[0].word?.text, 'consulta');
});

test('the order of the tiles: a call, beyond the limit, what to ask about, outside the range, and the rest', () => {
  const of = (name: LabTest, valueText: string, refLow: string, refHigh: string) => ({ test: name, valueText, refLow, refHigh });
  const labs = [report('2027-01-11', [
    of('POTASSIUM', '4,8', '3.5', '5.1'), of('SODIUM', '147', '135', '145'), of('CREATININE', '1,5', '0.7', '1.3'),
    of('PHOSPHORUS', '6,2', '2.5', '4.5'), of('UREA', '99', '15', '45'),
  ], { alerts: [
    { code: 'ASK_SPECIALIST', field: 'CREATININE' }, { code: 'CALL_DOCTOR', field: 'PHOSPHORUS' }, { code: 'CALL_DOCTOR', field: 'UREA' },
  ] })];
  const limits = withLimits([
    { ...LIMIT, test: 'SODIUM', above: '150' }, { ...LIMIT, test: 'PHOSPHORUS', above: '6' }, { ...LIMIT, test: 'UREA', above: '90' },
  ]);
  assert.deepEqual(labTiles(labs, { ...limits, openLabCalls: [callOf(labs[0], 4)] }).map((tile) => [tile.title, tile.word?.text]), [
    ['Urea', 'llama al médico'], ['Fósforo', 'fuera del límite del médico'], ['Creatinina', 'consulta'],
    ['Sodio', 'fuera del rango del lab.'], ['Potasio', undefined],
  ]);
});

test('a tile whose value has no unit says so', () => {
  const [tile] = labTiles([report('2027-01-11', [{ valueText: '4,9', unit: null, checked: false }])], calm);
  assert.equal(line(tile), 'Potasio | 4,9 | sin unidad | 11 ene | sin verificar');
});

test('outside the range of the laboratory and also not compared with the limit of the doctor: both are said', () => {
  const odd = report('2027-01-11', [{ valueText: '25', unit: 'mg/dL', refLow: '14', refHigh: '20', checked: false }], { alerts: [ASK] });
  assert.equal(labTiles([odd], calm)[0].word?.text, 'consulta, sin verificar');
});

test('a range with one side reads as what it is, and nothing is ever called normal', () => {
  const range = (change: Partial<LabResult>) => labTiles([report('2027-01-11', [change])], calm)[0].range;
  assert.equal(range({ refLow: null }), 'lab.: hasta 5,1');
  assert.equal(range({ refHigh: null }), 'lab.: desde 3,5');
  assert.equal(range({ refLow: null, refHigh: null }), null);
  assert.doesNotMatch(JSON.stringify([labTiles(care.labs, care.summary), labSeries(care.labs, 'POTASSIUM', care.summary)]), /normal|bien\b|dentro/i);
});

test('the other tests are one tile and one line per name', () => {
  const labs = [
    report('2027-01-02', [{ test: 'OTHER', label: 'Prueba x', valueText: '3', unit: 'mg/L', refLow: null, refHigh: '5' }]),
    report('2027-01-11', [
      { test: 'OTHER', label: 'prueba  X', valueText: '8', unit: 'mg/L', refLow: null, refHigh: '5' },
      { test: 'OTHER', label: 'Prueba y', valueText: 'negativo', unit: null, refLow: null, refHigh: null, checked: false },
      { test: 'OTHER', label: null, valueText: '2', unit: null, refLow: null, refHigh: null, checked: false },
    ], { alerts: [{ code: 'ASK_SPECIALIST', field: 'OTHER' }] }),
  ];
  assert.equal(line(labTiles(labs, calm)[0]), 'Otros | 3 exámenes | 11 ene | consulta, 2 sin verificar');
  const others = otherTests(labs, calm);
  assert.deepEqual(others.map((one) => [one.name, one.points.map((point) => point.text)]), [
    ['prueba  X', ['3', '8']], ['Prueba y', ['negativo']], ['Otro examen', ['2']],
  ]);
  // The report warned about one of its other tests: the one that is outside its range.
  assert.deepEqual(others.map((one) => one.points.at(-1)!.word?.text), [
    'Consulta este resultado con el médico de cabecera', 'sin verificar', 'sin verificar',
  ]);
  // A number without its unit says so; a word never had one.
  assert.deepEqual(others.map((one) => one.points.at(-1)!.otherUnit), ['mg/L', null, 'sin unidad']);
});

test('the tile of the other tests has the date of what its word is about', () => {
  const x = (takenOn: string, asks: boolean) => (
    report(takenOn, [{ test: 'OTHER', label: 'Prueba x', valueText: asks ? '8' : '3', unit: 'mg/L', refLow: null, refHigh: '5' }], {
      alerts: asks ? [{ code: 'ASK_SPECIALIST', field: 'OTHER' }] : [],
    })
  );
  const other = (takenOn: string, label: string, checked: boolean) => (
    report(takenOn, [{ test: 'OTHER', label, valueText: checked ? '1' : 'negativo', unit: null, refLow: null, refHigh: checked ? '5' : null, checked }])
  );
  const tile = (...labs: LabRecord[]) => line(labTiles(labs, calm)[0]);
  assert.equal(tile(x('2027-01-02', true), other('2027-01-11', 'Prueba y', true)), 'Otros | 2 exámenes | 2 ene | consulta');
  assert.equal(
    tile(x('2027-01-02', true), other('2027-01-08', 'Prueba y', false), other('2027-01-11', 'Prueba z', true)),
    'Otros | 3 exámenes | 2 ene | consulta, 1 sin verificar',
  );
  assert.equal(tile(x('2027-01-11', false), other('2027-01-08', 'Prueba y', false)), 'Otros | 2 exámenes | 8 ene | 1 sin verificar');
  assert.equal(tile(x('2027-01-02', false), other('2027-01-11', 'Prueba y', true)), 'Otros | 2 exámenes | 11 ene');
});

// ------------------------------------------------------------------ one test

test('a printed value is read as svc-health reads it, or not at all', () => {
  const read = (texts: string[]) => texts.map(labNumber);
  assert.deepEqual(read(['5,8', '5.8', ' 140 ', '-2,5', '+3', '0,123', '1234,567', '1,2345', '1234']), [
    5.8, 5.8, 140, -2.5, 3, 0.123, 1234.567, 1.2345, 1234,
  ]);
  const unread = [
    '<0,5', 'negativo', '1.234,5', '1,234.5', '5.8 H', '5,', ',5', '1e3', 'NaN', '', '1,234', '250.000', '-1,234', '+12.500',
    '100,000', '00,123', '٣',
  ];
  assert.deepEqual(read(unread), unread.map(() => null));
});

test('one test: its values from old to new, what each one is, and the limit of the doctor', () => {
  const [series, ...rest] = labSeries(care.labs, 'POTASSIUM', care.summary);
  assert.equal(rest.length, 0);
  assert.equal(series.unit, 'mmol/L');
  assert.deepEqual(series.limit, { above: '5.5', below: null });
  assert.deepEqual(series.points.map((point) => [point.on, point.text, point.value, point.word?.text ?? null, point.urgent]), [
    ['2026-10-05', '4,8', 4.8, null, false], ['2026-11-09', '5,0', 5, null, false],
    ['2026-12-07', '5,1', 5.1, null, false], ['2027-01-11', '5,9', 5.9, 'llama al médico', true],
  ]);
});

test('the newest result outside the range of the laboratory says what to do; an older one says what it is', () => {
  const words = (labs: LabRecord[], summary: HealthSummary) => (
    labSeries(labs, 'POTASSIUM', summary)[0].points.map((point) => [point.word?.tone, point.word?.text])
  );
  const asked = [report('2026-12-01', [{ valueText: '5,4' }], { alerts: [ASK] }), report('2027-01-11', [{ valueText: '5,3' }], { alerts: [ASK] })];
  assert.deepEqual(words(asked, noLimit), [
    ['missing', 'fuera del rango del lab.'], ['missing', 'Consulta este resultado con el médico de cabecera'],
  ]);
  const plain = { ...noLimit, profile: { ...noLimit.profile, doctor: null } };
  assert.equal(words(asked, plain)[1][1], 'Consulta este resultado con el médico');
  // With a limit of the doctor on that side the service asks for nothing, and the fact is still said.
  const settled = [
    report('2026-12-01', [{ valueText: '5,4' }]), report('2027-01-02', [{ valueText: '6,1' }], { alerts: [CALL] }), report('2027-01-11', [{ valueText: '5,3' }]),
  ];
  assert.deepEqual(words(settled, calm), [
    ['plain', 'fuera del rango del lab.'], ['plain', 'fuera del límite del médico'], ['plain', 'fuera del rango del lab.'],
  ]);
});

test('two units are two series, never one line, and the limit is only on the one with its unit', () => {
  const labs = [
    report('2026-12-01', [{ valueText: '4,8' }]),
    report('2026-12-20', [{ valueText: '19', unit: 'mg/dL', checked: false }]),
    report('2027-01-11', [{ valueText: '21', unit: 'mg/dL', checked: false }]),
  ];
  const series = labSeries(labs, 'POTASSIUM', calm);
  // The one with the newest result is first.
  assert.deepEqual(series.map((one) => [one.unit, one.points.map((point) => point.text)]), [['mg/dL', ['19', '21']], ['mmol/L', ['4,8']]]);
  assert.deepEqual(series.map((one) => one.limit), [null, { above: '5.5', below: null }]);
  assert.deepEqual(series.map((one) => one.limitNote), ['El límite del médico está en mmol/L', null]);
});

test('units that svc-health compares as the same are one series', () => {
  const labs = [
    report('2026-12-01', [{ valueText: '4,8', unit: 'mEq/L' }]), report('2026-12-20', [{ valueText: '4,9', unit: ' MMOL / lt' }]),
    report('2027-01-11', [{ valueText: '5,0', unit: 'mmol/L' }]),
  ];
  const [series, ...rest] = labSeries(labs, 'POTASSIUM', calm);
  assert.equal(rest.length, 0);
  assert.deepEqual([series.unit, series.limit?.above], ['mmol/L', '5.5']);
  // A value printed in another way keeps its own unit beside it.
  assert.deepEqual(series.points.map((point) => point.otherUnit), ['mEq/L', ' MMOL / lt', null]);
  // One charge per ion holds for potassium and sodium only.
  const calcium = labs.map((lab) => ({
    ...lab, payload: { ...lab.payload, results: lab.payload.results.map((one) => ({ ...one, test: 'CALCIUM' as const })) },
  }));
  assert.equal(labSeries(calcium, 'CALCIUM', calm).length, 3);
});

test('a value without a unit is its own series, and no limit belongs to it', () => {
  const labs = [report('2027-01-02', [{}]), report('2027-01-11', [{ valueText: '4,9', unit: null, checked: false }])];
  assert.deepEqual(labSeries(labs, 'POTASSIUM', calm).map((one) => [one.unit, one.limit]), [
    [null, null], ['mmol/L', { above: '5.5', below: null }],
  ]);
});

test('several limits for one test: the strictest one on each side counts', () => {
  const limits = withLimits([LIMIT, { ...LIMIT, above: '6', below: '3' }, { ...LIMIT, unit: 'mEq/L', above: null, below: '3.2' }]);
  assert.deepEqual(labSeries(care.labs, 'POTASSIUM', limits)[0].limit, { above: '5.5', below: '3.2' });
});

test('the name of a limit says whose it is, and which side when that is not the usual one', () => {
  assert.deepEqual(limitLines(null), []);
  assert.deepEqual(limitLines({ above: '5.5', below: null }), [{ value: 5.5, text: 'Límite del médico 5,5' }]);
  assert.deepEqual(limitLines({ above: null, below: '3.2' }), [{ value: 3.2, text: 'Límite bajo del médico 3,2' }]);
  assert.deepEqual(limitLines({ above: '5.5', below: '3.2' }), [
    { value: 5.5, text: 'Límite alto del médico 5,5' }, { value: 3.2, text: 'Límite bajo del médico 3,2' },
  ]);
});

test('a limit is missing for the test that the service counts, when it says so, and for no other one', () => {
  const note = (summary: HealthSummary, name: LabTest = 'POTASSIUM') => labSeries(care.labs, name, summary)[0].limitNote;
  const missing = withLimits([], { missingLimits: ['BP', 'POTASSIUM'] });
  assert.equal(note(missing), 'Falta el límite del médico');
  assert.equal(note({ ...missing, targets: null }), 'Falta el límite del médico');
  assert.equal(note(missing, 'UREA'), null);
  // A lower limit alone says nothing about a potassium that is too high.
  assert.equal(note(withLimits([{ ...LIMIT, above: null, below: '3' }], { missingLimits: ['POTASSIUM'] })), 'Falta el límite del médico para un valor alto');
  // The profile has limits, and a record of the doctor is there: the service decides, not these.
  for (const summary of [calm, noLimit, { ...noLimit, targets: null }]) assert.equal(note(summary), null);
  assert.equal(labSeries(standard.labs, 'POTASSIUM', standard.summary)[0].limitNote, null);
});

// ------------------------------------------------------------------ what the page shows

const state = (params: Record<string, string | string[] | undefined>, labs = care.labs, summary = care.summary) => (
  labsState(summary, EnvelopeFactory.ready(labs, 'LIVE'), params)
);

test('the address opens a test that has results; anything else shows the tiles', () => {
  assert.equal(state({}).kind, 'TILES');
  const one = state({ examen: 'POTASSIUM' });
  assert.deepEqual(one.kind === 'ONE_TEST' && [one.title, one.test, one.all, one.series.length], ['Potasio', 'POTASSIUM', false, 1]);
  assert.equal(state({ examen: 'OTHER' }).kind, 'OTHER_TESTS');
  for (const examen of ['', 'potassium', 'Potasio', 'POTASSIUM ', 'NOPE', '__proto__', ['POTASSIUM', 'UREA']]) {
    assert.equal(state({ examen }).kind, 'TILES', JSON.stringify(examen));
  }
  assert.equal(state({ examen: 'UREA' }, standard.labs, standard.summary).kind, 'TILES');
  assert.equal(state({ examen: 'OTHER' }, standard.labs, standard.summary).kind, 'TILES');
});

test('one test shows its last five values, and all of them on request', () => {
  const labs = Array.from({ length: 7 }, (_, index) => report(`2026-0${index + 1}-10`, [{ valueText: `4,${index}` }]));
  const texts = (todos?: string | string[]) => {
    const one = state({ examen: 'POTASSIUM', todos }, labs, calm);
    return one.kind === 'ONE_TEST' ? [one.all, one.series[0].points.map((point) => point.text), one.series[0].hidden] : null;
  };
  assert.deepEqual(texts(), [false, ['4,2', '4,3', '4,4', '4,5', '4,6'], 2]);
  assert.deepEqual(texts('1'), [true, ['4,0', '4,1', '4,2', '4,3', '4,4', '4,5', '4,6'], 0]);
  assert.deepEqual(texts('0'), texts());
  assert.deepEqual(texts(['1', '1']), texts());
});

test('a result to call about is never among the hidden ones', () => {
  const high = report('2026-01-10', [{ valueText: '6,1' }], { alerts: [CALL] });
  const unread = Array.from({ length: 6 }, (_, index) => report(`2026-0${index + 2}-10`, [{ valueText: `<${index}`, checked: false }]));
  const one = state({ examen: 'POTASSIUM' }, [high, ...unread], { ...calm, openLabCalls: [callOf(high)] });
  assert.ok(one.kind === 'ONE_TEST');
  assert.deepEqual(one.series[0].points.map((point) => point.text), ['6,1', '<1', '<2', '<3', '<4', '<5']);
  assert.equal(one.series[0].hidden, 1);
});

test('the other tests show their newest value each, and all of them on request', () => {
  const x = (takenOn: string, valueText: string) => report(takenOn, [{ test: 'OTHER', label: 'Prueba x', valueText }]);
  const labs = [x('2026-11-02', '1'), x('2026-12-02', '2')];
  const texts = (todos?: string) => {
    const others = state({ examen: 'OTHER', todos }, labs, calm);
    return others.kind === 'OTHER_TESTS' && [others.tests[0].points.map((point) => point.text), others.hidden];
  };
  assert.deepEqual(texts(), [['2'], 1]);
  assert.deepEqual(texts('1'), [['1', '2'], 0]);
});

test('no tests is said only when they were read and there are none', () => {
  const none = { ...calm, latestLabs: [] };
  assert.equal(state({}, [], none).kind, 'EMPTY');
  assert.equal(state({ examen: 'UREA' }, [], none).kind, 'EMPTY');
  assert.equal(state({}, [report('2027-01-02', [{}], { withdrawn: true })], none).kind, 'EMPTY');
  assert.equal(labsState(none, EnvelopeFactory.error('SERVICE_UNAVAILABLE', 'LIVE'), {}).kind, 'UNREADABLE');
  assert.equal(state({}, [], { ...none, openLabCalls: care.summary.openLabCalls }).kind, 'TILES');
});
