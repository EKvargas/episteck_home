import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { DayView, DoseRow, HealthRecord, HealthSummary, Lab, LabResult, Question, Story, Targets } from '../../../integration/health/health-contract.ts';
import { parseDays, parseRecords, parseSummary } from '../../../integration/health/health-parsers.ts';
import { EnvelopeFactory, type DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { emergencyModel } from './emergency-model.ts';
import { askedSheet, backOf, cardsSheet, doctorSheet, emergencySheet, printRange, sheetsOf, type Sheet } from './print-model.ts';
import type { Part, Row } from './print-pages.ts';
import { questionsPart, type QuestionsPart } from './question-model.ts';
import { storyModel, type StoryModel } from './story-model.ts';

type Lists = 'summary' | 'days' | 'labs' | 'story' | 'questions' | 'emergency' | 'emergency_unknown';
const fixture = JSON.parse(
  readFileSync(new URL('../../../../test-support/health-fixture.json', import.meta.url), 'utf8'),
) as { care: Record<Lists, unknown>; standard: Record<'summary', unknown> };
const care = parseSummary(fixture.care.summary)!;
const standard = parseSummary(fixture.standard.summary)!;
const days = parseDays(fixture.care.days)!;
const labs = parseRecords('LAB', fixture.care.labs)!;
const [story] = parseRecords('STORY', fixture.care.story)!;
const questions = parseRecords('QUESTION', fixture.care.questions)!;
const emergency = parseRecords('EMERGENCY', fixture.care.emergency)!;
const unknown = parseRecords('EMERGENCY', fixture.care.emergency_unknown)!;

const ready = <T>(data: T): DataEnvelope<T> => EnvelopeFactory.ready(data, 'LIVE');
const failed = <T>(): DataEnvelope<T> => EnvelopeFactory.error<T>('SERVICE_UNAVAILABLE', 'LIVE');
/** 14:20 in Bogota. */
const now = new Date('2027-01-15T19:20:00Z');
const aboutOf = (summary: HealthSummary = care, name: string | null = 'Persona b') => ({ summary, name, now });

const partsOf = (sheet: Sheet): Part[] => sheet.pages.flat();
const rows = <K extends Row['kind']>(sheet: Sheet, kind: K): Extract<Row, { kind: K }>[] => (
  partsOf(sheet).flatMap((part) => part.rows).filter((row): row is Extract<Row, { kind: K }> => row.kind === kind)
);
const facts = (sheet: Sheet) => rows(sheet, 'FACT').map(({ title, lines, isKnown }) => [title, lines, isKnown]);
const partWith = (sheet: Sheet, kind: Row['kind']): Part => partsOf(sheet).find((part) => part.rows.some((row) => row.kind === kind))!;
const text = (value: unknown): string => JSON.stringify(value);
const targetsWith = (change: Partial<Targets>, summary = care): HealthSummary => (
  { ...summary, targets: { ...care.targets!, payload: { ...care.targets!.payload, ...change } } }
);

// --- which sheets there are ---

test('everyone has the sheets for an emergency and for the doctor; the cards only with an explanation', () => {
  assert.deepEqual(sheetsOf(care.profile).map(({ name }) => name), ['tarjetas', 'urgencias', 'medico']);
  assert.deepEqual(sheetsOf(standard.profile).map(({ name }) => name), ['urgencias', 'medico']);
  assert.equal(askedSheet('tarjetas', care.profile), 'tarjetas');
  assert.equal(askedSheet('tarjetas', standard.profile), null);
  assert.equal(askedSheet('medico', standard.profile), 'medico');
  for (const asked of [undefined, '', 'otra', ['urgencias', 'medico'], 'toString']) assert.equal(askedSheet(asked, care.profile), null, String(asked));
});

test('the way back goes to where the same facts are on the screen', () => {
  assert.deepEqual(backOf('tarjetas', care.profile, null), { label: 'Entender', href: '/health/entender' });
  assert.deepEqual(backOf('urgencias', care.profile, 'PSN-00007'), { label: 'Entender', href: '/health/entender?person=PSN-00007&parte=urgencias' });
  // Without the explanation that screen is not there.
  assert.deepEqual(backOf('urgencias', standard.profile, 'PSN-00007'), { label: 'Hoy', href: '/health?person=PSN-00007' });
  assert.deepEqual(backOf('medico', standard.profile, null), { label: 'Exámenes', href: '/health/examenes' });
});

test('the read holds fourteen days wherever the person lives', () => {
  // On the other side of the date line "today" is the 14th or the 16th.
  assert.deepEqual(printRange(now), { start: '2027-01-01', end: '2027-01-16' });
});

// --- whose it is and of when ---

test('a sheet says whose it is, and up to when what it says was written down', () => {
  const sheet = emergencySheet(emergencyModel(care, ready(emergency), ready(labs), 'Persona b'), aboutOf());
  assert.equal(sheet.name, 'Persona b');
  assert.equal(sheet.printed, 'Impreso con lo anotado hasta el 15 ene 2027, 2:20 p. m.');
  const doctor = doctorSheet({ days, labs: ready(labs), questions: questionsPart(ready(questions)) }, aboutOf(care, ' '));
  assert.equal(doctor.name, 'No se pudo leer el nombre');
  // Without a time zone nobody knows the day there: in the evening in America it is already tomorrow in UTC.
  const unset = { ...care, settings: null, today: null };
  assert.equal(
    emergencySheet(emergencyModel(unset, ready(emergency), ready(labs), 'b'), aboutOf(unset)).printed,
    'Impreso con lo anotado hasta el 15 ene 2027, 7:20 p. m., hora UTC',
  );
});

// --- the cards ---

type ReadyStory = Extract<StoryModel, { kind: 'STORY' }>;
const storyWith = (change: Partial<Story> = {}, reports = labs): ReadyStory => (
  storyModel(ready([{ ...story, payload: { ...story.payload, ...change } }]), ready(reports), [], care, true) as ReadyStory
);

test('the six cards as they are in short, each with its word', () => {
  const sheet = cardsSheet(storyWith(), aboutOf());
  assert.deepEqual(rows(sheet, 'CARD').map(({ title, line, word }) => [title, line, word?.text ?? null]), [
    ['El potasio salió alto', 'El último examen dio 5,9 y el anterior 5,1.', 'Importante'],
    ['La creatinina sigue igual', 'Los tres exámenes dieron 1,0.', 'Buena noticia'],
    ['Cambió una pastilla de la noche', 'La Pastilla i reemplazó a la Pastilla z.', null],
    ['Falta el límite de agua', 'El médico todavía no lo ha dicho.', null],
    ['Qué puede comer', 'La lista del médico dice qué sí y qué no.', null],
    ['Cuándo pedir ayuda', 'Si le falta el aire, llamen ya.', 'Importante'],
  ]);
  assert.ok(text(sheet).includes('Explicación del 12 ene.'));
  assert.equal(sheet.pages.length, 1);
  // A theory never leaves its own group, and that is not on this sheet.
  assert.doesNotMatch(text(sheet), /Quizás/);
  assert.match(text(sheet), /Cada tarjeta tiene más en Olin/);
});

test('a card that asks for a call brings the phones, and without one nobody asks for them', () => {
  assert.deepEqual(facts(cardsSheet(storyWith(), aboutOf())), [
    ['Llamar a emergencias', ['000'], true], ['Llamar al médico de cabecera', ['000 111 222'], true],
  ]);
  const plain = storyWith({ cards: story.payload.cards.filter((card) => card.tone !== 'URGENT') });
  assert.deepEqual(facts(cardsSheet(plain, aboutOf())), []);
});

test('an explanation that is older than the newest report says so on paper too', () => {
  const [first, ...rest] = labs.toReversed();
  const corrected = [...rest.reverse(), { ...first, version: 2, savedAt: '2027-01-16T10:00:00Z' }];
  for (const [model, note] of [
    [storyWith({ asOf: '2026-12-01' }), /Hay un examen del 11 ene que esta explicación todavía no incluye\./],
    [storyWith({}, corrected), /El examen del 11 ene se anotó después de esta explicación\./],
  ] as const) {
    const sheet = cardsSheet(model, aboutOf());
    assert.match(text(sheet), note);
    const [, creatinine] = rows(sheet, 'CARD');
    assert.deepEqual([creatinine.isOld, creatinine.word], [true, null]);
  }
});

// --- the emergency sheet ---

test('the emergency sheet has the phones and everything of the screen, and nothing says whose word it is', () => {
  const model = emergencyModel(care, ready(emergency), ready(labs), 'Persona b');
  const sheet = emergencySheet(model, aboutOf());
  assert.deepEqual(facts(sheet), [
    ['Llamar a emergencias', ['000'], true], ['Llamar al médico de cabecera', ['000 111 222'], true],
    ...[...model.facts, ...model.care].map(({ title, lines, isKnown }) => [title, lines, isKnown]),
  ]);
  assert.deepEqual(rows(sheet, 'PILL').map(({ name }) => name), model.pills.rows.map(({ name }) => name));
  assert.deepEqual(rows(sheet, 'TEST'), model.tests.rows.map((row) => ({ kind: 'TEST', ...row })));
  assert.equal(partWith(sheet, 'PILL').title, 'Pastillas al 15 ene 2027');
  assert.ok(text(sheet).includes('Anotado el 12 ene por Dr X'));
  assert.doesNotMatch(text(sheet), /según/i);
  assert.equal(sheet.pages.length, 1);
});

test('what nobody wrote down stays a sentence on paper, also a phone', () => {
  const nobody = targetsWith({ doctorPhone: ' ', emergencyPhone: null }, { ...care, profile: { ...care.profile, label: null } });
  const sheet = emergencySheet(emergencyModel(nobody, ready(unknown), ready(labs), 'Persona b'), aboutOf(nobody));
  assert.deepEqual(facts(sheet), [
    ['Llamar a emergencias', ['Falta el teléfono de emergencias'], false],
    ['Llamar al médico de cabecera', ['Falta el teléfono del médico'], false],
    ['Alergias', ['No está anotado: pregunta a la familia'], false],
    ['Brazo sin agujas ni tensiómetro', ['Pregunta qué brazo'], false],
    ['Enfermedades', ['No está anotado'], false],
    ['Hospital', ['No está anotado'], false],
    ['Preguntar antes de dar', ['No está anotado'], false],
    ['En un día de enfermedad', ['No está anotado'], false],
  ]);
  assert.doesNotMatch(text(sheet), /Anotado el/);
  const named = emergencySheet(emergencyModel(care, ready([]), ready(labs), 'Persona b'), aboutOf());
  // The gap beside it is no item of a list: in a hurry it would read as one more illness.
  assert.deepEqual(rows(named, 'FACT').find(({ title }) => title === 'Enfermedades'), {
    kind: 'FACT', title: 'Enfermedades', lines: ['Una condición de ejemplo, según el perfil'], isKnown: true, gap: 'Otras: no está anotado', isList: false,
  });
});

test('a test with an older open call keeps both of its words', () => {
  const later: HealthRecord<'LAB'> = {
    ...labs[3], key: '00000000-0000-4000-8000-000000000099', alerts: [],
    payload: { ...labs[3].payload, takenOn: '2027-01-14', results: [{ ...labs[3].payload.results[0], valueText: '<3,0', checked: false }] },
  };
  const sheet = emergencySheet(emergencyModel(care, ready(emergency), ready([...labs, later]), 'b'), aboutOf());
  const potassium = rows(sheet, 'TEST').find(({ title }) => title === 'Potasio')!;
  assert.equal(potassium.word?.text, 'sin verificar');
  assert.equal(potassium.open?.text, '5,9 del 11 ene: llama al médico');
});

test('no pills and no tests are said on the sheet, and so is a list that could not be read', () => {
  const empty = { ...care, today: null, latestLabs: [], openLabCalls: [] };
  const none = emergencySheet(emergencyModel(empty, ready(emergency), ready([]), 'b'), aboutOf(empty));
  assert.match(text(none), /No se puede saber qué pastillas toma: falta elegir el perfil en Olin\. Pregunta a la familia\./);
  assert.match(text(none), /No hay exámenes anotados\./);
  // Nobody knows of which day a plan is that is not there.
  assert.ok(partsOf(none).some(({ title }) => title === 'Pastillas'));
  const lost = emergencySheet(emergencyModel(care, failed(), failed(), 'b'), aboutOf());
  assert.match(text(lost), /No se pudo leer: pregunta a la familia/);
  assert.match(text(lost), /No se pudieron leer todos los exámenes: puede faltar alguno\./);
  assert.ok(rows(lost, 'TEST').length > 0);
});

// --- the sheet for the doctor ---

const doctor = (change: { days?: DayView[] | null; labs?: HealthRecord<'LAB'>[]; questions?: HealthRecord<'QUESTION'>[]; summary?: HealthSummary } = {}) => {
  const summary = change.summary ?? care;
  return doctorSheet({
    days: change.days === undefined ? days : change.days, labs: ready(change.labs ?? labs), questions: questionsPart(ready(change.questions ?? questions)),
  }, aboutOf(summary));
};
const asked = (sheet: Sheet) => rows(sheet, 'QUESTION').map(({ visit, text: question, asks }) => [visit, question, asks]);
const noVisit: HealthSummary = { ...care, nextAppointment: null };
const visitWith = (questions: string | null, on = '2027-01-20'): HealthSummary => (
  { ...care, nextAppointment: { ...care.nextAppointment!, payload: { ...care.nextAppointment!.payload, on, questions } } }
);
const columns = (sheet: Sheet, kind: Row['kind']) => partWith(sheet, kind).columns.map(({ title }) => title);
const withDoses = (day: DayView, states: DoseRow['state'][]): DayView => ({
  ...day, doses: states.map((state, index) => ({ ...day.doses[0], itemId: String(index), state })),
});

test('the last fourteen days with today, and the days that nobody saved are "sin datos"', () => {
  const sheet = doctor();
  const found = rows(sheet, 'DAY');
  // Seven days in a row that nobody saved are one line.
  assert.deepEqual(found.map(({ name, cells }) => [name, cells === null]), [
    ['Sáb 2 a vie 8 ene', true], ['Sáb 9 ene', false], ['Dom 10 ene', false], ['Lun 11 ene', false], ['Mar 12 ene', false],
    ['Mié 13 ene', false], ['Jue 14 ene', false], ['Vie 15 ene, hoy', false],
  ]);
  assert.deepEqual(columns(sheet, 'DAY'), ['Día', 'Pastillas diarias', 'Presión, mmHg', 'Agua', 'Orina, más o menos', 'Peso']);
  assert.deepEqual(found.slice(-5).map(({ cells }) => cells), [
    ['9 de 9', '123/80 mañana', '2,2\u00a0L', '1.125 ml, 3 veces', 'sin datos'],
    ['9 de 9', '122/80 mañana', '1,4\u00a0L', '625 ml, 3 veces, incompleto', 'sin datos'],
    ['8 de 9, 1 no tomada', '121/79 mañana, 118/77 noche', '1,5\u00a0L', '1.125 ml, 3 veces', 'sin datos'],
    ['8 de 9, 1 sin marcar', '120/78 mañana', '1,3\u00a0L', '1.125 ml, 3 veces', 'sin datos'],
    ['3 de 9, 6 sin marcar', '121/79 mañana', 'incompleto', '750 ml, 2 veces', '70,5 kg'],
  ]);
  assert.match(text(partWith(sheet, 'DAY').notes), /Hoy no ha terminado\./);
  assert.match(text(sheet), /Anotado por la familia/);
});

test('days without data are in one line only where they follow one another, and today has its own', () => {
  const on = (date: string): DayView => ({ ...days[0], date });
  const names = (read: DayView[], summary = care) => rows(doctor({ days: read, summary }), 'DAY').map(({ name, cells }) => `${name}${cells ? '' : ': sin datos'}`);
  const unsaved = { ...care, today: { ...care.today!, version: 0 } };
  assert.deepEqual(names([on('2027-01-03'), on('2027-01-12')], unsaved), [
    'Sáb 2 ene: sin datos', 'Dom 3 ene', 'Lun 4 a lun 11 ene: sin datos', 'Mar 12 ene', 'Mié 13 a jue 14 ene: sin datos', 'Vie 15 ene, hoy: sin datos',
  ]);
  // Over the end of a month, or of a year, both have theirs.
  const early = { ...care, today: { ...care.today!, date: '2027-01-05' } };
  assert.equal(names([on('2027-01-04')], early)[0], 'Mié 23 dic 2026 a dom 3 ene: sin datos');
});

test('a pill that nobody marked is never one that was not taken', () => {
  const [day] = days.slice(-2);
  const pills = (states: DoseRow['state'][]) => rows(doctor({ days: [withDoses(day, states)] }), 'DAY').at(-2)!.cells![0];
  assert.equal(pills(['TAKEN', 'UNMARKED']), '1 de 2, 1 sin marcar');
  assert.equal(pills(['UNMARKED', 'UNMARKED']), '2 sin marcar');
  assert.equal(pills(['SKIPPED', 'UNMARKED']), '1 no tomada, 1 sin marcar');
  assert.equal(pills(['SKIPPED', 'SKIPPED']), '2 no tomadas');
  assert.equal(pills([]), 'sin pastillas en la lista');
  assert.doesNotMatch(text(doctor()), /no tomó/);
  // As on the screens: a pill that left the list, and one that is not for every day, are no part of the count.
  const other = withDoses(day, ['TAKEN', 'TAKEN', 'TAKEN']);
  other.doses[1].stopped = true;
  other.doses[2].moment = 'NOT_DAILY';
  assert.equal(rows(doctor({ days: [other] }), 'DAY').at(-2)!.cells![0], '1 de 1');
});

test('a medicine that is not for every day is on the sheet, in the words of the emergency sheet', () => {
  assert.deepEqual(rows(doctor(), 'PILL').map(({ name, dose, when }) => [name, dose, when]), [['Medicina x', '1 dosis', 'No es diaria, última vez 8 ene']]);
  // Also when nobody could read the days: it comes from the list of today.
  assert.equal(rows(doctor({ days: null }), 'PILL').length, 1);
  const onlyDaily = { ...care, today: { ...care.today!, doses: care.today!.doses.filter(({ moment }) => moment !== 'NOT_DAILY') } };
  assert.equal(rows(doctor({ summary: onlyDaily }), 'PILL').length, 0);
  // One alone has the whole line; several stand side by side.
  assert.equal(partWith(doctor(), 'PILL').layout, 'LIST');
  const two = { ...care, today: { ...care.today!, doses: [...care.today!.doses, { ...care.today!.doses.find(({ moment }) => moment === 'NOT_DAILY')!, itemId: 'y' }] } };
  assert.equal(partWith(doctor({ summary: two }), 'PILL').layout, 'DOWN');
});

test('the days on which the list of pills changed are named, because their count can lack some', () => {
  const plain = days.map((day) => ({ ...day, planChanged: false }));
  const notes = (read: DayView[], today = { ...care.today!, planChanged: false }) => text(partWith(doctor({ days: read, summary: { ...care, today } }), 'DAY').notes);
  assert.doesNotMatch(notes(plain), /cambió/);
  const taken = (day: DayView): DayView => ({ ...day, doses: [{ ...day.doses[0], itemId: 'old', state: 'TAKEN', stopped: true, inCurrentPlan: false }, ...day.doses] });
  const on = (date: string, change: (day: DayView) => DayView) => plain.map((day) => (day.date === date ? change(day) : day));
  // Nobody saved this day again after the change, so the service still answers with the old list.
  const oldList = (day: DayView): DayView => ({ ...withDoses(day, ['TAKEN', 'TAKEN']), planChanged: true });
  const [old, stopped] = [notes(on('2027-01-11', oldList)), notes(on('2027-01-13', taken))];
  assert.match(old, /La lista de pastillas cambió el 11 ene: la cuenta de ese día puede no traer todas\./);
  assert.match(stopped, /La lista de pastillas cambió el 13 ene: la cuenta de ese día puede no traer todas\./);
  const both = plain.map((day) => (day.date === '2027-01-11' ? oldList(day) : day.date === '2027-01-13' ? taken(day) : day));
  assert.match(notes(both), /La lista de pastillas cambió el 11 ene y el 13 ene: la cuenta de esos días puede no traer todas\./);
  // Nothing says which list was counted: the sheet does not know it.
  for (const said of [old, stopped, notes(both)]) assert.doesNotMatch(said, /lista nueva|lista vieja/);
});

test('a change of the list of today is named, also before anybody marked something', () => {
  const plain = days.map((day) => ({ ...day, planChanged: false }));
  const sheetWith = (change: Partial<DayView>) => doctor({ days: plain.slice(0, -1), summary: { ...care, today: { ...care.today!, planChanged: false, ...change } } });
  const notes = (sheet: Sheet) => text(partWith(sheet, 'DAY').notes);
  assert.match(notes(sheetWith({ planChanged: true })), /La lista de pastillas cambió el 15 ene: la cuenta de ese día puede no traer todas\./);
  const unsaved = sheetWith({ planChanged: true, version: 0 });
  assert.match(notes(unsaved), /La lista de pastillas cambió el 15 ene: /);
  assert.equal(rows(unsaved, 'DAY').at(-1)!.cells, null);
  assert.doesNotMatch(notes(sheetWith({ version: 0 })), /cambió/);
});

test('a reading that lacks a number, and bottles without a size, say what is missing', () => {
  const day: DayView = {
    ...days.at(-2)!, bp: [{ moment: 'NIGHT', systolic: 130, diastolic: null, pulse: null, time: null }], water: null,
    urine: { voids: [], elsewhere: 2, total: { ml: null, count: 2, status: 'PARTIAL' } },
  };
  const cells = (one: DayView) => rows(doctor({ days: [one] }), 'DAY').at(-2)!.cells!;
  assert.deepEqual(cells(day).slice(1, 4), ['130/— noche, falta un número', 'sin datos', '2 veces, incompleto']);
  assert.equal(cells({ ...day, bp: null, urine: { voids: [], elsewhere: null, total: { ml: null, count: 1, status: 'UNMEASURED' } } })[3], '1 vez, sin medir');
});

test('what is not followed has no column, unless somebody noted it', () => {
  const plain = { ...care, profile: standard.profile, targets: null };
  const dry = days.map((day) => ({ ...day, water: null, urine: null }));
  const summary = { ...plain, today: dry.at(-1)! };
  const sheet = doctor({ summary, days: dry });
  assert.deepEqual(columns(sheet, 'DAY'), ['Día', 'Pastillas diarias', 'Presión, mmHg', 'Peso']);
  assert.ok(rows(sheet, 'DAY').every(({ cells }) => cells === null || cells.length === 3));
  assert.deepEqual(columns(doctor({ summary: plain }), 'DAY'), columns(doctor(), 'DAY'));
});

test('today is there also when the list of days came without it', () => {
  assert.deepEqual(rows(doctor({ days: days.slice(0, -1) }), 'DAY').at(-1)!.cells?.[0], '3 de 9, 6 sin marcar');
  const unsaved = { ...care, today: { ...care.today!, version: 0 } };
  assert.equal(rows(doctor({ days: days.slice(0, -1), summary: unsaved }), 'DAY').at(-1)!.cells, null);
});

test('a limit is there only where the doctor set one, and the amount of water is none', () => {
  const notes = (summary: HealthSummary) => partWith(doctor({ summary }), 'DAY').notes.filter((note) => note.includes('del médico') || note.includes('Agua'));
  const PRESSURE = 'Límite del médico: presión más de 150/95 mmHg.';
  // The record does not say whether it is the most or the least, so it is apart from the limits and says whose it is.
  const WATER = 'Agua, según el médico: 1,5\u00a0L al día.';
  assert.deepEqual(notes(care), [PRESSURE]);
  assert.deepEqual(notes(targetsWith({ waterMl: 1500 })), [PRESSURE, WATER]);
  assert.deepEqual(notes(targetsWith({ bpCallAbove: null, waterMl: 1500 })), [WATER]);
  assert.deepEqual(notes(targetsWith({ bpCallBelow: { systolic: 90, diastolic: 60 } })), ['Límites del médico: presión más de 150/95 o menos de 90/60 mmHg.']);
  for (const summary of [targetsWith({ bpCallAbove: null }), { ...care, targets: null }]) assert.doesNotMatch(text(doctor({ summary })), /L[ií]mites? del médico: |Falta/);
  const limits = (sheet: Sheet) => Object.fromEntries(rows(sheet, 'LAB').map(({ title, limit }) => [title.split(',')[0], limit]));
  assert.deepEqual(limits(doctor()), {
    Potasio: 'más de 5,5 mmol/L', Creatinina: '', Fósforo: '', Urea: '', Hemoglobina: '', Sodio: '', Calcio: '',
  });
  const low = targetsWith({ labCall: [{ test: 'SODIUM', unit: 'mmol/L', above: '150', below: '130' }, { test: 'CALCIUM', unit: 'mmol/L', above: '3', below: null }] });
  // The one of calcium is in another unit than its results: it stays, and its unit says so.
  assert.deepEqual([limits(doctor({ summary: low })).Sodio, limits(doctor({ summary: low })).Calcio], ['más de 150 o menos de 130 mmol/L', 'más de 3 mmol/L']);
  assert.ok(!columns(doctor({ summary: { ...care, targets: null } }), 'LAB').includes('Límite del médico'));
});

const report = (number: number, takenOn: string, change: Partial<LabResult> = {}, alerts: HealthRecord<'LAB'>['alerts'] = []): HealthRecord<'LAB'> => ({
  ...labs[0], key: `00000000-0000-4000-8000-0000000002${String(number).padStart(2, '0')}`, alerts,
  payload: { ...labs[0].payload, takenOn, results: [{ ...labs[0].payload.results[0], ...change }] } satisfies Lab,
});

test('a limit that the doctor set never goes away without a word', () => {
  const quiet = { ...care, openLabCalls: [] };
  const only = (labs: HealthRecord<'LAB'>[], summary: HealthSummary = quiet) => {
    const sheet = doctor({ labs, summary });
    assert.ok(columns(sheet, 'LAB').includes('Límite del médico'));
    return rows(sheet, 'LAB').map(({ title, limit, values }) => [title, limit, values.length]);
  };
  // The report has no unit, or another one.
  assert.deepEqual(only([report(1, '2026-12-01', { unit: null })]), [['Potasio, sin unidad', 'más de 5,5 mmol/L', 1]]);
  assert.deepEqual(only([report(1, '2026-12-01', { unit: 'mg/dL' }), report(2, '2026-12-02')]), [['Potasio, mmol/L', 'más de 5,5 mmol/L', 1], ['Potasio, mg/dL', 'más de 5,5 mmol/L', 1]]);
  // There is no result of that test at all.
  assert.deepEqual(only([report(1, '2026-12-01', { test: 'SODIUM' })]), [['Potasio', 'más de 5,5 mmol/L', 0], ['Sodio, mmol/L', '', 1]]);
  const none = doctor({ labs: [], summary: { ...quiet, latestLabs: [] } });
  assert.deepEqual(rows(none, 'LAB').map(({ title, values }) => [title, values]), [['Potasio', []]]);
  assert.match(text(none), /No hay exámenes anotados\./);
  // Two in units that are not the one of the result, and the side that is still missing.
  const two = targetsWith({ labCall: [{ test: 'POTASSIUM', unit: 'mmol/L', above: '5.5', below: null }, { test: 'POTASSIUM', unit: 'mg/dL', above: '21', below: null }] }, quiet);
  assert.equal(only([report(1, '2026-12-01', { unit: null })], two)[0][1], 'más de 5,5 mmol/L, más de 21 mg/dL');
  const low = { ...targetsWith({ labCall: [{ test: 'POTASSIUM', unit: 'mmol/L', above: null, below: '3.5' }] }, quiet), missingLimits: ['POTASSIUM'] } as HealthSummary;
  assert.equal(only([report(1, '2026-12-01')], low)[0][1], 'menos de 3,5 mmol/L, falta para un valor alto');
});

const callOf = ({ key, payload: { takenOn, results: [{ test, label, valueText, unit }] } }: HealthRecord<'LAB'>) => ({ key, takenOn, test, label, valueText, unit });

test('the last four values of each test, oldest first, as the laboratory printed them', () => {
  const sheet = doctor();
  const [potassium, creatinine] = rows(sheet, 'LAB');
  assert.deepEqual(potassium, {
    kind: 'LAB', title: 'Potasio, mmol/L', range: '3,5 a 5,1', limit: 'más de 5,5 mmol/L', calls: [],
    values: [['4,8', '5 oct 2026'], ['5,0', '9 nov 2026'], ['5,1', '7 dic 2026'], ['5,9', '11 ene']]
      .map(([value, on]) => ({ text: value, on, range: null, call: value === '5,9' ? 'llama al médico' : null })),
  });
  assert.equal(creatinine.values.length, 3);
  const many = [1, 2, 3, 4, 5, 6].map((number) => report(number, `2026-12-0${number}`, { valueText: `4,${number}` }));
  const quiet = { ...care, openLabCalls: [] };
  const [row] = rows(doctor({ labs: many, summary: quiet }), 'LAB');
  assert.deepEqual(row.values.map((value) => value.text), ['4,3', '4,4', '4,5', '4,6']);
  // An older one that still asks for a call is the one thing that may not be missing.
  const unread = many.map((one, index) => report(index + 10, `2027-01-1${index === 0 ? 1 : 2}`, { valueText: `<${index}`, checked: false }));
  const old = rows(doctor({ labs: [...labs.slice(3), ...unread] }), 'LAB')[0];
  assert.deepEqual(old.values.map((value) => value.text), ['<2', '<3', '<4', '<5']);
  assert.deepEqual(old.calls, ['5,9 del 11 ene: llama al médico']);
  // All of them, with what is not as in the rest of the row.
  const first = report(30, '2026-12-20', { valueText: '24', unit: 'mmol/Lt', refHigh: '5.0' });
  const both = { ...care, openLabCalls: [callOf(first), ...care.openLabCalls] };
  assert.deepEqual(rows(doctor({ labs: [...labs.slice(3), first, ...unread], summary: both }), 'LAB')[0].calls, [
    '24 mmol/Lt (lab.: 3,5 a 5,0) del 20 dic 2026: llama al médico', '5,9 del 11 ene: llama al médico',
  ]);
});

test('every result that still asks for a call says so once, wherever it stands', () => {
  const CALL = 'llama al médico';
  const found = (labs: HealthRecord<'LAB'>[], summary: HealthSummary = care) => {
    const sheet = doctor({ labs, summary });
    const [{ values, calls }] = rows(sheet, 'LAB');
    assert.equal(text(sheet).split(CALL).length - 1, summary.openLabCalls.length);
    return { values: values.map(({ text: value, call }) => [value, call]), calls };
  };
  const unread = (number: number, on: string) => report(number, on, { valueText: '<3,0', checked: false });
  // The newest one.
  assert.deepEqual(found(labs), { values: [['4,8', null], ['5,0', null], ['5,1', null], ['5,9', CALL]], calls: [] });
  // One of the last four: the one after it could not be compared, so it settles nothing.
  assert.deepEqual(found([...labs, unread(40, '2027-01-14')]), { values: [['5,0', null], ['5,1', null], ['5,9', CALL], ['<3,0', null]], calls: [] });
  // Three in one row, one of them before the last four. Nobody knows which one of a day came later.
  const three = ['5,7', '5,8', '6,0'].map((valueText, index) => report(41 + index, '2027-01-11', { valueText }));
  const open = { ...care, openLabCalls: three.toReversed().map(callOf) };
  assert.deepEqual(found([...labs.slice(0, 3), ...three, unread(44, '2027-01-12'), unread(45, '2027-01-13')], open), {
    values: [['5,8', CALL], ['6,0', CALL], ['<3,0', null], ['<3,0', null]], calls: ['5,7 del 11 ene: llama al médico'],
  });
  // The service says which ones are open. A value over the limit that a later one settled has no mark, and nothing explains one.
  const quiet = { ...care, openLabCalls: [] };
  assert.ok(found(labs, quiet).values.every(([, call]) => call === null));
  assert.doesNotMatch(text(doctor({ summary: quiet })), /llama|▲/);
});

test('what stands over the values is true for every row', () => {
  const sheet = doctor();
  const heading = columns(sheet, 'LAB').at(-1)!;
  assert.ok(rows(sheet, 'LAB').some(({ values }) => values.length < 4));
  assert.equal(heading, 'Últimos resultados, hasta 4: el más nuevo a la derecha');
});

test('another range or another unit is beside the value it belongs to', () => {
  const quiet = { ...care, openLabCalls: [] };
  const mixed = [report(1, '2026-12-01'), report(2, '2026-12-02', { refHigh: '5.0' }), report(3, '2026-12-03', { refLow: null, refHigh: null, unit: 'mEq/L' })];
  const [row] = rows(doctor({ labs: mixed, summary: quiet }), 'LAB');
  assert.equal(row.range, 'en cada valor');
  assert.deepEqual(row.values.map(({ text: value, range }) => [value, range]), [['4,8 mmol/L', '3,5 a 5,1'], ['4,8 mmol/L', '3,5 a 5,0'], ['4,8', 'sin rango']]);
  const two = rows(doctor({ labs: [report(1, '2026-12-01'), report(2, '2026-12-02', { unit: null, refLow: null, refHigh: null })], summary: quiet }), 'LAB');
  assert.deepEqual(two.map(({ title, range, limit }) => [title, range, limit]), [['Potasio, sin unidad', 'sin rango', 'más de 5,5 mmol/L'], ['Potasio, mmol/L', '3,5 a 5,1', 'más de 5,5 mmol/L']]);
});

test('the symptoms are on the sheet, each day in the words of the app and of the family', () => {
  const noted = (symptoms: (DayView['symptoms'])[]) => doctor({ days: days.map((day, index) => ({ ...day, symptoms: symptoms[index] ?? null })) });
  const sheet = noted([{ flags: ['BREATHLESSNESS', 'SWELLING'], text: 'Al subir la escalera.' }, null, { flags: [], text: ' ' }, { flags: [], text: 'Cansancio' }]);
  assert.deepEqual(rows(sheet, 'NOTED').map(({ title, text: words }) => [title, words]), [
    ['Sáb 9 ene', 'Falta de aire, hinchazón. Al subir la escalera.'], ['Mar 12 ene', 'Cansancio'],
  ]);
  assert.equal(partWith(sheet, 'NOTED').title, 'Síntomas');
  assert.doesNotMatch(text(sheet), /en Días/);
  // That nobody noted any is said too, and it is not "none".
  const quiet = noted([]);
  assert.equal(rows(quiet, 'NOTED').length, 0);
  assert.match(text(partWith(quiet, 'DAY').notes), /Síntomas: nada anotado\./);
  assert.doesNotMatch(text(sheet), /nada anotado/);
});

test('that there are tests without a name of their own is said', () => {
  assert.match(text(partWith(doctor(), 'LAB').notes), /Hay 1 examen más en Olin, en Otros\./);
  assert.doesNotMatch(text(doctor({ labs: labs.slice(0, 2) })), /en Otros/);
});

test('one of those with a result outside the range of its laboratory has its own row', () => {
  const other = (label: string, valueText: string, refHigh: string | null, unit: string | null = 'mg/L'): LabResult => (
    { test: 'OTHER', label, valueText, unit, refLow: null, refHigh, checked: refHigh !== null }
  );
  const report = (key: string, takenOn: string, results: LabResult[], alerts: HealthRecord<'LAB'>['alerts'] = []): HealthRecord<'LAB'> => (
    { ...labs[0], key, alerts, payload: { ...labs[0].payload, takenOn, results } }
  );
  const sheet = doctor({ labs: [
    report('a', '2026-12-07', [other('Prueba x', '0,7', '0.5'), other('Prueba y', '8', '5'), other('Prueba z', '9', '5', null), other('Prueba v', '1', '5')]),
    report('b', '2027-01-11', [other('Prueba x', '0,4', '0.5'), other('Prueba y', '8000', '5000', 'ug/L'), other('Prueba w', 'negativo', null)], [{ code: 'ASK_SPECIALIST', field: 'OTHER' }]),
  ] });
  const own = rows(sheet, 'LAB').filter(({ title }) => title.startsWith('Prueba'));
  assert.deepEqual(own.map(({ title, range, limit, values }) => [title, range, limit, values.map((one) => `${one.text}, ${one.on}`)]), [
    // Two units are never one row without saying which is which.
    ['Prueba y, ug/L', 'en cada valor', '', ['8 mg/L, 7 dic 2026', '8000, 11 ene']],
    ['Prueba x, mg/L', 'hasta 0,5', '', ['0,7, 7 dic 2026', '0,4, 11 ene']],
    ['Prueba z, sin unidad', 'hasta 5', '', ['9, 7 dic 2026']],
  ]);
  assert.match(text(partWith(sheet, 'LAB').notes), /Hay 2 exámenes más en Olin, en Otros\./);
  // All of them have a row: there is no more to look for.
  const all = doctor({ labs: [report('a', '2027-01-11', [other('Prueba x', '0,7', '0.5')])] });
  assert.doesNotMatch(text(all), /en Otros/);
});

test('the questions that nobody answered, each with who asks it, and then the ones of the next appointment', () => {
  assert.deepEqual(asked(doctor()), [
    [null, '¿Cuánta agua puede tomar al día?', null], [null, '¿Hay que repetir el examen de potasio?', 'Luz'],
    ['Para la cita del 20 ene:', '¿Qué hago si olvido una pastilla?', null],
  ]);
  // The sheet is for that visit: with nothing else written it has these.
  assert.deepEqual(asked(doctor({ questions: [] })), [['Para la cita del 20 ene:', '¿Qué hago si olvido una pastilla?', null]]);
  assert.doesNotMatch(text(doctor({ questions: [] })), /No hay preguntas/);
  assert.match(asked(doctor({ summary: visitWith('Algo', '2028-02-03') })).at(-1)![0]!, /del 3 feb 2028:/);
});

test('a question that is in both is printed once', () => {
  const same = '  ¿Hay que repetir  el examen de Potasio? ';
  for (const summary of [visitWith(same), visitWith(`${same}\n\n¿Cuánta agua puede tomar al día?`), visitWith(null), visitWith(' '), noVisit]) {
    assert.deepEqual(asked(doctor({ summary })).map(([visit]) => visit), [null, null]);
  }
  // Of several lines only the one that is there already is left out.
  assert.deepEqual(asked(doctor({ summary: visitWith(`Una\n${same}\nOtra`) })).at(-1), ['Para la cita del 20 ene:', 'Una\nOtra', null]);
});

test('"No hay preguntas" only when there are none of both kinds, and both could be read', () => {
  const problem = (summary: HealthSummary, questions: QuestionsPart) => (
    partsOf(doctorSheet({ days, labs: ready(labs), questions }, aboutOf(summary))).find((part) => part.title === 'Preguntas para el médico')!.problem
  );
  const [none, lost, some] = [questionsPart(ready([])), questionsPart(failed()), questionsPart(ready(questions))];
  const unset = { ...care, settings: null, today: null, nextAppointment: null };
  assert.equal(problem(noVisit, none), 'No hay preguntas sin respuesta.');
  assert.equal(problem(care, none), null);
  assert.equal(problem(care, some), null);
  assert.equal(problem(noVisit, lost), 'No se pudieron leer las preguntas.');
  assert.equal(problem(care, lost), 'No se pudieron leer todas las preguntas: puede faltar alguna.');
  // Which appointment is the next one is not known without the person's own day.
  const NO_DAY = 'Falta elegir el perfil en Olin: no se sabe cuál es la próxima cita, y pueden faltar sus preguntas.';
  assert.equal(problem(unset, none), NO_DAY);
  assert.equal(problem(unset, some), NO_DAY);
  assert.equal(problem(unset, lost), 'No se pudieron leer las preguntas.');
});

test('what could not be read says so, and never that there is nothing', () => {
  const sheet = doctorSheet({ days: null, labs: failed(), questions: { kind: 'UNREADABLE' } }, aboutOf());
  assert.match(text(sheet), /No se pudieron leer los últimos días\./);
  assert.match(text(sheet), /No se pudieron leer todos los exámenes: puede faltar alguno\./);
  assert.match(text(sheet), /No se pudieron leer todas las preguntas: puede faltar alguna\./);
  assert.doesNotMatch(text(sheet), /No hay|sin datos/);
  assert.equal(rows(sheet, 'LAB').length, 7);
  const none = doctorSheet({ days: null, labs: failed(), questions: { kind: 'UNREADABLE' } }, aboutOf({ ...care, latestLabs: [], openLabCalls: [] }));
  assert.match(text(none), /No se pudieron leer los exámenes\./);
  const empty = { ...care, settings: null, today: null, latestLabs: [], openLabCalls: [] };
  const nothing = doctorSheet({ days: [], labs: ready([]), questions: questionsPart(ready([])) }, aboutOf(empty));
  assert.match(text(nothing), /No hay nada anotado en los últimos 14 días\./);
  assert.match(text(nothing), /No hay exámenes anotados\./);
});

test('the sheet for the doctor has no word of ours that judges', () => {
  // The questions are the words of the family, and which result still asks for a call is what the service says.
  const ours = (sheet: Sheet) => text(partsOf(sheet).filter((part) => part.rows.every((row) => row.kind !== 'QUESTION')))
    .replace('"call":"llama al médico"', '');
  for (const sheet of [doctor(), doctor({ summary: targetsWith({ bpCallAbove: { systolic: 100, diastolic: 60 } }) })]) {
    assert.doesNotMatch(ours(sheet), /\b(alt[oa]s?|baj[oa]s?|normal|bien|mal|buen[oa]?|peor|mejor|consulta|llam[ae]|fuera|urgente|importante|ojo)\b/i);
  }
});

// --- long lists ---

const longer = (count: number, name = 'Pastilla'): HealthSummary => ({
  ...care, today: { ...care.today!, doses: Array.from({ length: count }, (_, index) => ({ ...care.today!.doses[0], itemId: String(index), name: `${name} ${index + 1}` })) },
});
const pillSheet = (summary: HealthSummary, change = emergency) => emergencySheet(emergencyModel(summary, ready(change), ready(labs), 'b'), aboutOf(summary));

test('25 pills fit on one page', () => {
  const sheet = pillSheet(longer(25));
  assert.equal(sheet.pages.length, 1);
  assert.equal(rows(sheet, 'PILL').length, 25);
});

test('what does not fit goes on on the next page, whole, in its order and under its title', () => {
  const summary = longer(40, 'Una medicina de ejemplo con un nombre muy largo, de liberación prolongada');
  const sheet = pillSheet(summary);
  assert.ok(sheet.pages.length > 1);
  assert.deepEqual(rows(sheet, 'PILL').map(({ name }) => name), summary.today!.doses.map(({ name }) => name));
  assert.equal(rows(sheet, 'TEST').length, 8);
  const [before, after] = partsOf(sheet).filter((part) => part.rows.some((row) => row.kind === 'PILL'));
  assert.deepEqual([before.title, before.isContinued], ['Pastillas al 15 ene 2027', false]);
  assert.deepEqual([after.title, after.isContinued], ['Pastillas al 15 ene 2027', true]);
});

test('a fact longer than a page is cut between two lines of it, and none is lost', () => {
  const conditions = Array.from({ length: 20 }, (_, index) => `Condición ${index + 1}: ${'unas palabras de ejemplo '.repeat(4)}`.trim());
  const sheet = pillSheet(care, [{ ...emergency[0], payload: { ...emergency[0].payload, conditions, askBefore: conditions } }]);
  const shown = (title: string) => rows(sheet, 'FACT').filter((fact) => fact.title.startsWith(title)).flatMap(({ lines }) => lines);
  assert.deepEqual(shown('Enfermedades'), conditions);
  assert.deepEqual(shown('Preguntar antes de dar'), conditions);
});

test('a hundred questions of the family are all there', () => {
  const many = Array.from({ length: 100 }, (_, index): HealthRecord<'QUESTION'> => ({
    ...questions[1], key: `q${index}`, askedAt: new Date(Date.UTC(2026, 0, 1 + index)).toISOString(),
    payload: { ...questions[1].payload, text: `¿Pregunta ${index}?` } satisfies Question,
  }));
  assert.deepEqual(asked(doctor({ questions: many, summary: noVisit })).map(([, question]) => question), many.map((one) => one.payload.text));
});

test('every page of the emergency sheet has the phones: the first one large, the others in one line', () => {
  const sheet = pillSheet(longer(120));
  assert.ok(sheet.pages.length > 1);
  assert.equal(sheet.again, 'Llamar a emergencias: 000. Llamar al médico de cabecera: 000 111 222.');
  const nobody = targetsWith({ doctorPhone: null }, longer(120));
  assert.equal(pillSheet(nobody).again, 'Llamar a emergencias: 000. Falta el teléfono del médico.');
  assert.equal(doctor().again, null);
});

test('a text with many short lines is cut between two of them, on every sheet', () => {
  const lines = Array.from({ length: 60 }, (_, index) => `l${index}`);
  const long = lines.join('\n');
  const facts = rows(pillSheet(care, [{ ...emergency[0], payload: { ...emergency[0].payload, allergies: long } }]), 'FACT').filter(({ title }) => title.startsWith('Alergias'));
  assert.ok(facts.length > 1);
  assert.deepEqual(facts.flatMap((fact) => fact.lines), lines);
  const own = rows(doctor({ questions: [{ ...questions[1], payload: { ...questions[1].payload, text: long, asks: 'Luz' } }], summary: noVisit }), 'QUESTION');
  assert.ok(own.length > 1);
  assert.deepEqual(own.flatMap((row) => row.text.replace('(sigue) ', '').split('\n')), lines);
  assert.deepEqual(own.map(({ asks }) => asks), [...Array(own.length - 1).fill(null), 'Luz']);
  const visit = rows(doctor({ questions: [], summary: visitWith(long) }), 'QUESTION');
  assert.ok(visit.length > 1);
  assert.deepEqual(visit.flatMap((row) => row.text.replace('(sigue) ', '').split('\n')), lines);
  assert.ok(visit.every((row) => row.visit === 'Para la cita del 20 ene:'));
  // One line can be higher than a page too: an appointment takes 4,000 letters.
  const words = Array.from({ length: 570 }, (_, index) => `pal${String(index).padStart(3, '0')}`).join(' ');
  const whole = doctor({ questions: [], summary: visitWith(words) });
  assert.ok(rows(whole, 'QUESTION').length > 2);
  assert.equal(rows(whole, 'QUESTION').map((row) => row.text.replace('(sigue) ', '')).join(' '), words);
  const noted = rows(doctor({ days: days.map((day, index) => ({ ...day, symptoms: index === 0 ? { flags: [], text: long } : null })) }), 'NOTED');
  assert.ok(noted.length > 1);
  assert.deepEqual(noted.flatMap((row) => row.text.split('\n')), lines);
  assert.deepEqual(noted.map(({ title }) => title), ['Sáb 9 ene', ...Array(noted.length - 1).fill('Sáb 9 ene (sigue)')]);
});
