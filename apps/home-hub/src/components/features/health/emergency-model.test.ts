import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Emergency, HealthSummary } from '../../../integration/health/health-contract.ts';
import { parseRecords, parseSummary } from '../../../integration/health/health-parsers.ts';
import { EnvelopeFactory, type DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { emergencyModel, type EmergencyModel } from './emergency-model.ts';

const { care } = JSON.parse(
  readFileSync(new URL('../../../../test-support/health-fixture.json', import.meta.url), 'utf8'),
) as { care: Record<'summary' | 'labs' | 'emergency' | 'emergency_unknown', unknown> };
const summary = parseSummary(care.summary)!;
const labs = parseRecords('LAB', care.labs)!;
const known = parseRecords('EMERGENCY', care.emergency)!;
const unknown = parseRecords('EMERGENCY', care.emergency_unknown)!;

const ready = <T>(data: T): DataEnvelope<T> => EnvelopeFactory.ready(data, 'LIVE');
const failed = <T>(): DataEnvelope<T> => EnvelopeFactory.error<T>('SERVICE_UNAVAILABLE', 'LIVE');
/** Somebody whose profile names no condition. */
const unnamed: HealthSummary = { ...summary, profile: { ...summary.profile, label: null } };
const factsOf = ({ facts, care: rest }: EmergencyModel) => [...facts, ...rest].map(({ title, lines, isKnown }) => [title, lines, isKnown]);
const sheet = (change: Partial<Emergency>) => (
  emergencyModel(summary, ready([{ ...known[0], payload: { ...known[0].payload, ...change } }]), ready(labs), 'Persona b')
);

test('the facts as they were written, the ones a stranger asks for first on top', () => {
  const model = emergencyModel(summary, ready(known), ready(labs), 'Persona b');
  assert.equal(model.name, 'Persona b');
  assert.deepEqual(factsOf(model), [
    ['Alergias', ['Ninguna conocida'], true],
    ['Brazo sin agujas ni tensiómetro', ['Izquierdo'], true],
    ['Enfermedades', ['Una condición de ejemplo', 'Otra condición de ejemplo'], true],
    ['Hospital', ['Hospital de ejemplo'], true],
    ['Preguntar antes de dar', ['Medicina de ejemplo a', 'Medicina de ejemplo b'], true],
    ['En un día de enfermedad', ['Llamar al médico ese mismo día y decirle qué pastillas toma.'], true],
  ]);
  assert.deepEqual(factsOf(sheet({ protectedArm: 'RIGHT' }))[1], ['Brazo sin agujas ni tensiómetro', ['Derecho'], true]);
  // Nobody says "según" anywhere: the record has one name for facts of several people.
  assert.equal(model.signed, 'Anotado el 12 ene por Dr X');
  assert.doesNotMatch(JSON.stringify(model), /según/i);
});

test('what nobody wrote down is said for each fact, and never reads as none', () => {
  const UNKNOWN = [
    ['Alergias', ['No está anotado: pregunta a la familia'], false],
    ['Brazo sin agujas ni tensiómetro', ['Pregunta qué brazo'], false],
    ['Enfermedades', ['No está anotado'], false],
    ['Hospital', ['No está anotado'], false],
    ['Preguntar antes de dar', ['No está anotado'], false],
    ['En un día de enfermedad', ['No está anotado'], false],
  ];
  const model = emergencyModel(unnamed, ready(unknown), ready(labs), 'Persona b');
  assert.deepEqual(factsOf(model), UNKNOWN);
  // A name under a sheet without a single fact would say that somebody knows all this.
  assert.equal(model.signed, null);
  assert.equal(emergencyModel(unnamed, ready([{ ...unknown[0], payload: { ...unknown[0].payload, hospital: 'Uno' } }]), ready(labs), 'b').signed, 'Anotado el 12 ene por Dr X');
  // No sheet at all is the same for every fact, and nobody signs it.
  const none = emergencyModel(unnamed, ready([]), ready(labs), 'Persona b');
  assert.deepEqual(factsOf(none), UNKNOWN);
  assert.equal(none.signed, null);
  for (const one of [model, none]) assert.doesNotMatch(JSON.stringify([one.facts, one.care]), /ningun/i);
  // One unknown fact among known ones.
  assert.deepEqual(factsOf(sheet({ allergies: null })).map(([, , isKnown]) => isKnown), [false, true, true, true, true, true]);
});

test('what the profile names is there when nobody wrote the conditions down, and that it is from there', () => {
  const named = (emergency: Parameters<typeof emergencyModel>[1]) => {
    const model = emergencyModel(summary, emergency, ready(labs), 'Persona b');
    return [model.facts.find(({ title }) => title === 'Enfermedades'), model.signed];
  };
  const fact = { title: 'Enfermedades', lines: ['Una condición de ejemplo, según el perfil'], isKnown: true, gap: 'Otras: no está anotado' };
  // Nobody signed what the profile says, and it may not be all there is.
  assert.deepEqual(named(ready([])), [fact, null]);
  assert.deepEqual(named(ready(unknown)), [fact, null]);
  const others = factsOf(emergencyModel(summary, ready([]), ready(labs), 'Persona b')).filter(([title]) => title !== 'Enfermedades');
  assert.ok(others.every(([, , isKnown]) => !isKnown));
});

test('a sheet that could not be read does not say that nobody wrote it, and the rest stays', () => {
  const model = emergencyModel(summary, failed(), ready(labs), 'Persona b');
  assert.equal(model.isRead, false);
  for (const [title, lines, isKnown] of factsOf(model)) {
    assert.match((lines as string[]).join(), /^No se pudo leer: pregunta/, String(title));
    assert.equal(isKnown, false);
  }
  assert.equal(model.signed, null);
  assert.equal(model.pills.rows.length, 10);
  assert.ok(model.tests.rows.length > 0);
});

test('the instructions stay whole, however long', () => {
  const sickDay = `${'Una instrucción de ejemplo. '.repeat(21)}Fin.`;
  const askBefore = Array.from({ length: 20 }, (_, index) => `Medicina de ejemplo ${index}`);
  const model = sheet({ sickDay, askBefore });
  assert.deepEqual(model.care.map((fact) => fact.lines), [askBefore, [sickDay]]);
});

test('the pills of the plan in force, each with its dose and its moment', () => {
  const { pills } = emergencyModel(summary, ready(known), ready(labs), 'Persona b');
  assert.equal(pills.problem, null);
  assert.deepEqual(pills.rows.map(({ name, dose, when }) => [name, dose, when]), [
    ['Pastilla a', '1 tableta', 'Desayuno'], ['Pastilla b', '1 tableta', 'Desayuno'], ['Pastilla c', '1 tableta', 'Desayuno'],
    ['Pastilla d', '1 tableta', 'Mediodía'], ['Pastilla e', '1 tableta', 'Almuerzo'], ['Pastilla f', '1 tableta', '6 p. m.'],
    ['Pastilla g', '1 tableta', 'Cena'], ['Pastilla h', '1 tableta', 'Noche'], ['Pastilla i', '1 tableta', 'Noche'],
    ['Medicina x', '1 dosis', 'No es diaria, última vez 8 ene'],
  ]);
  // One that left the plan today is not in force any more.
  const [first, ...rest] = summary.today!.doses;
  const changed: HealthSummary = { ...summary, today: { ...summary.today!, doses: [{ ...first, stopped: true }, ...rest] } };
  assert.equal(emergencyModel(changed, ready(known), ready(labs), 'Persona b').pills.rows.some((row) => row.name === 'Pastilla a'), false);
});

test('a pill that was last taken in another year says the year', () => {
  const doses = summary.today!.doses.map((dose) => (dose.moment === 'NOT_DAILY' ? { ...dose, lastTakenOn: '2026-12-28' } : dose));
  const { pills } = emergencyModel({ ...summary, today: { ...summary.today!, doses } }, ready(known), ready(labs), 'Persona b');
  assert.equal(pills.rows.at(-1)!.when, 'No es diaria, última vez 28 dic 2026');
});

test('a name that could not be read is said, because a stranger has to know whose sheet it is', () => {
  for (const name of [null, '', ' ']) {
    assert.equal(emergencyModel(summary, ready(known), ready(labs), name).name, 'No se pudo leer el nombre');
  }
});

test('no list of pills is not "takes nothing"', () => {
  const without = (today: HealthSummary['today']) => emergencyModel({ ...summary, today }, ready(known), ready(labs), 'Persona b').pills;
  // Without settings nobody can say what the list of today is, and there may be pills.
  assert.deepEqual(without(null), { rows: [], problem: 'No se puede saber qué pastillas toma: falta elegir el perfil en Olin. Pregunta a la familia.' });
  assert.deepEqual(without({ ...summary.today!, doses: [] }), { rows: [], problem: 'No hay pastillas anotadas: pregunta a la familia.' });
});

test('the last result of every test has its unit and its own date, the ones that ask for something first', () => {
  const { tests } = emergencyModel(summary, ready(known), ready(labs), 'Persona b');
  assert.equal(tests.problem, null);
  assert.deepEqual(tests.rows.map(({ title, value, on, word }) => [title, value, on, word?.text ?? null]), [
    ['Potasio', '5,9 mmol/L', '11 ene', 'llama al médico'], ['Sodio', '150 mmol/L', '7 dic 2026', 'fuera del rango del lab.'],
    ['Creatinina', '1,0 mg/dL', '11 ene', null], ['Fósforo', '3,5 mg/dL', '9 nov 2026', null], ['Urea', '32 mg/dL', '11 ene', null],
    ['Hemoglobina', '13,8 g/dL', '11 ene', null], ['Calcio', '9,5 mg/dL', '9 nov 2026', null], ['Prueba x', '<0,5 mg/L', '7 dic 2026', 'sin verificar'],
  ]);
});

test('an older open call and the word of the newest result are both said', () => {
  const [report] = labs.slice(-1);
  const result = { ...report.payload.results[0], test: 'POTASSIUM' as const, label: null, valueText: '5,1', unit: null, refLow: null, refHigh: null, checked: false };
  const newer = { ...report, key: 'newer', alerts: [], payload: { ...report.payload, takenOn: '2027-01-14', results: [result] } };
  const [potassium] = emergencyModel(summary, ready(known), ready([...labs, newer]), 'Persona b').tests.rows;
  assert.deepEqual([potassium.value, potassium.on, potassium.word?.text], ['5,1 sin unidad', '14 ene', 'sin verificar']);
  assert.deepEqual(potassium.open, { tone: 'urgent', text: '5,9 mmol/L del 11 ene: llama al médico' });
});

test('no word on the sheet is only for the family: what to ask about says what it is', () => {
  const ask = (refHigh: string | null) => {
    const [report] = labs.slice(-1);
    const result = { ...report.payload.results[0], test: 'SODIUM' as const, label: null, valueText: '150', unit: 'mmol/L', refLow: null, refHigh, checked: true };
    const other = { ...result, test: 'OTHER' as const, label: 'Prueba y' };
    const newer = {
      ...report, key: 'newer', alerts: [{ code: 'ASK_SPECIALIST' as const, field: 'SODIUM' }, { code: 'ASK_SPECIALIST' as const, field: 'OTHER' }],
      payload: { ...report.payload, takenOn: '2027-01-14', results: [result, other] },
    };
    return emergencyModel(summary, ready(known), ready([...labs, newer]), 'Persona b').tests.rows
      .filter((row) => ['Sodio', 'Prueba y'].includes(row.title)).map((row) => [row.word?.tone, row.word?.text]);
  };
  assert.deepEqual(ask('145'), Array(2).fill(['missing', 'fuera del rango del lab.']));
  assert.deepEqual(ask(null), Array(2).fill(['missing', 'para preguntar al médico']));
});

test('without the list of tests the sheet has the newest ones, and says that some may be missing', () => {
  const partial = emergencyModel(summary, ready(known), failed(), 'Persona b').tests;
  assert.equal(partial.rows[0].value, '5,9 mmol/L');
  assert.equal(partial.problem, 'No se pudieron leer todos los exámenes: puede faltar alguno.');
  const bare: HealthSummary = { ...summary, latestLabs: [], openLabCalls: [] };
  assert.deepEqual(emergencyModel(bare, ready(known), failed(), 'Persona b').tests, { rows: [], problem: 'No se pudieron leer los exámenes.' });
  assert.deepEqual(emergencyModel(bare, ready(known), ready([]), 'Persona b').tests, { rows: [], problem: 'No hay exámenes anotados.' });
});
