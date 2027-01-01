import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { DayView, DoseRow, HealthSummary, Moment } from '../../../integration/health/health-contract.ts';
import { parseDay, parseDays, parseSummary } from '../../../integration/health/health-parsers.ts';
import {
  addVoid, chooseLevel, countElsewhere, drunk, hasUnexplainedWater, levelOptions, levelsFor, levelWord, refill,
  removeLastVoid, removeRefill, savedLevel,
} from './fill-drinks.ts';
import {
  fieldText, fillTabs, hasEntries, problemsOf, startFill, toggleSymptom, toPayload, write, type FillState,
} from './fill-model.ts';
import {
  firstMoment, hourGroups, markDose, momentCards, openDose, setHour, timeProblems, timesFor, type MomentCard,
} from './fill-pills.ts';

const read = (name: string) => JSON.parse(readFileSync(new URL(`../../../../test-support/${name}`, import.meta.url), 'utf8'));
type Name = 'standard' | 'pregnancy' | 'care';
const people = read('health-fixture.json') as Record<Name, { summary: unknown; days: unknown }> & { added: { yesterday: unknown } };
const cases = read('health-day-cases.json') as {
  views: { name: string; person: string; view: Record<string, unknown> }[];
};
/** A view of the service as it goes over the wire; these cases leave out who saved it. */
const dayOf = (view: Record<string, unknown>): DayView => parseDay({ saved_by: null, saved_by_name: null, saved_at: null, ...view })!;
const summaryOf = (name: Name): HealthSummary => parseSummary(people[name].summary)!;

/** 14:20 of 15 January 2027 in Bogota. */
const NOW = new Date('2027-01-15T19:20:00Z');
type Change = (day: DayView) => DayView;
function start(name: Name = 'care', change: Change = (day) => day): FillState {
  const summary = summaryOf(name);
  return startFill(change(summary.today!), summary.settings!.payload);
}
/** A day that nobody saved. */
const blank: Change = (day) => ({
  ...day, version: 0, savedBy: null, savedByName: null, savedAt: null, payload: {}, bp: null, weightG: null, water: null, urine: null,
  meals: null, symptoms: null, alerts: [],
  doses: day.doses.map((dose) => ({ ...dose, state: 'UNMARKED', time: null })),
});
const row = (day: DayView, itemId: string, change: Partial<DoseRow>): DayView => ({
  ...day, doses: day.doses.map((dose) => (dose.itemId === itemId ? { ...dose, ...change } : dose)),
});
const sectionOf = (state: FillState, name: string) => (toPayload(state) as Record<string, unknown>)[name];
const card = (state: FillState, moment: string, now = NOW): MomentCard => momentCards(state, now).find((one) => one.moment === moment)!;
const pill = (state: FillState, itemId: string, now = NOW) => (
  momentCards(state, now).flatMap((one) => [...one.pills, ...one.gone]).find((one) => one.itemId === itemId)!
);

/** 'Pastilla a, Pastilla b @ 08:10' for each question about an hour. */
const hours = (state: FillState, moment: Moment, now = NOW): string[] => (
  hourGroups(state, moment, now).map(({ names, time }) => `${names} @ ${time ?? '—'}`)
);
/** Answers the question about the hour of `itemId`, if there is one. */
function atHour(state: FillState, moment: Moment, time: string | null, itemId?: string): FillState {
  const group = hourGroups(state, moment, NOW).find(({ pills }) => itemId === undefined || pills.some((one) => one.itemId === itemId));
  return group ? setHour(state, group, time) : state;
}

/** Today the dose of Pastilla a changed: the row that was saved, and a new one with the same name. */
const twoDoses: Change = (day) => ({
  ...day, doses: day.doses.flatMap((dose) => (
    dose.itemId === 'a' ? [dose, { ...dose, itemId: 'a2', dose: 'media tableta', state: 'UNMARKED', time: null }] : [dose]
  )),
});

// ------------------------------------------------------------------ the tabs

test('the tabs are the sections of the person, and the symptoms are under the food where the food is noted', () => {
  const labels = (name: Name, hasPills = true) => fillTabs(summaryOf(name).profile, hasPills).map((tab) => tab.label);
  assert.deepEqual(labels('standard'), ['Pastillas', 'Presión', 'Síntomas']);
  assert.deepEqual(labels('pregnancy'), ['Pastillas', 'Presión', 'Síntomas']);
  assert.deepEqual(labels('care'), ['Pastillas', 'Agua', 'Orina', 'Presión', 'Comida']);
  assert.deepEqual(labels('standard', false), ['Presión', 'Síntomas']);
  assert.equal(fillTabs(summaryOf('standard').profile, true).at(-1)!.note, 'La comida se anota en Nutrición');
  assert.ok(fillTabs(summaryOf('care').profile, true).every((tab) => tab.note === null));
});

test('a section that is on without the others brings only its own tab', () => {
  const profile = { ...summaryOf('care').profile, sections: ['WATER' as const] };
  assert.deepEqual(fillTabs(profile, true).map((tab) => tab.id), ['PILLS', 'WATER', 'PRESSURE', 'SYMPTOMS']);
});

// ------------------------------------------------------------------ what is not touched

test('nothing touched sends back the saved day, also what this app does not know', () => {
  for (const name of ['standard', 'pregnancy', 'care'] as const) {
    const state = start(name);
    assert.deepEqual(toPayload(state), state.view.payload);
    assert.equal(hasEntries(state), false);
  }
  for (const { view } of cases.views) {
    const state = startFill(dayOf(view), summaryOf('care').settings!.payload);
    assert.deepEqual(toPayload(state), state.view.payload);
  }
  for (const day of parseDays(people.care.days)!) {
    assert.deepEqual(toPayload(startFill(day, summaryOf('care').settings!.payload)), day.payload);
  }
});

test('an edited section keeps the fields this app does not know, and so do the sections beside it', () => {
  const later = (day: DayView): DayView => ({
    ...day,
    payload: {
      ...day.payload,
      sleep: { hours: 7 },
      water: { ...day.payload.water as object, salt_g: 2 },
      symptoms: { flags: [], text: '', scale: 3 },
      doses: { ...day.payload.doses as object, a: { state: 'TAKEN', time: '08:05', by: 'x' } },
    },
  });
  const state = markDose(write(start('care', later), 'water', { closing: '1000' }), 'e', 'TAKEN');
  assert.deepEqual(toPayload(state), {
    ...later(summaryOf('care').today!).payload,
    water: { ...summaryOf('care').today!.payload.water as object, salt_g: 2, closing_ml: 1000 },
    doses: { ...(later(summaryOf('care').today!).payload.doses as object), e: { state: 'TAKEN' } },
  });
});

test('the day, its version and what was saved stay the ones that were read', () => {
  const state = start();
  assert.equal(state.view.date, '2027-01-15');
  assert.equal(state.view.version, 1);
  assert.equal(markDose(state, 'e', 'TAKEN').view, state.view);
});

test('blank fields are left out, never 0', () => {
  const state = start('care', blank);
  assert.deepEqual(toPayload(state), {});
  const some = write(write(state, 'water', { opening: '2000', closing: '  ', otherText: ' ' }), 'bp', {
    MORNING: { systolic: '121', diastolic: '', pulse: '' }, NIGHT: { systolic: '', diastolic: ' ', pulse: '' },
  });
  assert.deepEqual(toPayload(some), { water: { opening_ml: 2000 }, bp: [{ moment: 'MORNING', systolic: 121 }] });
  assert.equal(hasEntries(write(state, 'water', { closing: ' ' })), false);
});

test('0 is a level somebody chose, not a blank', () => {
  assert.deepEqual(toPayload(write(start('care', blank), 'water', { closing: '0' })), { water: { closing_ml: 0 } });
});

test('clearing a saved value takes it out, and the section with its last one', () => {
  const state = start();
  assert.equal(sectionOf(write(state, 'weight', ''), 'weight_g'), undefined);
  assert.equal('weight_g' in toPayload(write(state, 'weight', '')), false);
  assert.equal('bp' in toPayload(write(state, 'bp', { ...state.now.bp, MORNING: { systolic: '', diastolic: '', pulse: '' } })), false);
  assert.equal('meals' in toPayload(write(state, 'meals', { ...state.now.meals, BREAKFAST: '' })), false);
});

test('a number that cannot be read never becomes a payload', () => {
  const state = write(start(), 'weight', '705');
  assert.deepEqual(problemsOf(state), [{ tab: 'PRESSURE', field: 'weight', text: 'El peso va de 20 a 300 kg. ¿Falta la coma?' }]);
  assert.throws(() => toPayload(state));
});

test('every number that cannot be read is named with its field, in the order of the tabs', () => {
  const state = write(write(write(start(), 'bp', {
    MORNING: { systolic: '12', diastolic: '79', pulse: '7,0' }, NIGHT: { systolic: '110', diastolic: '121', pulse: '' },
  }), 'water', { opening: '1.500', closing: '20000', other: 'dos' }), 'weight', '70,500');
  assert.deepEqual(problemsOf(state).map((one) => `${one.tab} ${one.field}`), [
    'WATER water.opening', 'WATER water.closing', 'WATER water.other',
    'PRESSURE bp.MORNING.systolic', 'PRESSURE bp.MORNING.pulse', 'PRESSURE bp.NIGHT.diastolic', 'PRESSURE weight',
  ]);
  assert.equal(fieldText(problemsOf(state), 'bp.NIGHT.diastolic'), 'La baja tiene que ser menor que la alta.');
  assert.equal(fieldText(problemsOf(state), 'bp.NIGHT.systolic'), null);
});

test('a text longer than the service takes says by how much, in the order of the tabs', () => {
  const long = (over: number) => ` ${'ñ'.repeat(1000 + over)} `;
  const state = write(write(write(start(), 'symptoms', { text: long(12) }), 'meals', { LUNCH: long(1), DINNER: long(0) }), 'water', { otherText: long(2) });
  assert.deepEqual(problemsOf(state, 'SYMPTOMS'), [
    { tab: 'WATER', field: 'water.otherText', text: 'Es muy largo: quita 2 letras.' },
    { tab: 'MEALS', field: 'meals.LUNCH', text: 'Es muy largo: quita 1 letra.' },
    { tab: 'SYMPTOMS', field: 'symptoms.text', text: 'Es muy largo: quita 12 letras.' },
  ]);
  assert.equal(problemsOf(state).at(-1)?.tab, 'MEALS');
});

test('a saved value that this app would refuse is no problem while nobody touches it', () => {
  const state = start('care', (day) => ({ ...day, weightG: 70_123, payload: { ...day.payload, weight_g: 70_123 } }));
  assert.equal(state.now.weight, '70,123');
  assert.deepEqual(problemsOf(state), []);
  assert.equal(sectionOf(markDose(state, 'e', 'TAKEN'), 'weight_g'), 70_123);
});

// ------------------------------------------------------------------ pressure, weight, food, symptoms

test('the weight is typed in kilos and saved in grams', () => {
  assert.equal(sectionOf(write(start('care', blank), 'weight', '70,5'), 'weight_g'), 70_500);
  assert.equal(start().now.weight, '70,5');
});

test('a corrected pressure keeps the hour it was saved with, and the other one stays', () => {
  const state = start();
  const corrected = write(state, 'bp', { ...state.now.bp, MORNING: { ...state.now.bp.MORNING, systolic: '131' } });
  assert.deepEqual(sectionOf(corrected, 'bp'), [{ moment: 'MORNING', systolic: 131, diastolic: 79, pulse: 70, time: '08:10' }]);
  const night = write(state, 'bp', { ...state.now.bp, NIGHT: { systolic: '119', diastolic: '78', pulse: '' } });
  assert.deepEqual(sectionOf(night, 'bp'), [
    { moment: 'MORNING', systolic: 121, diastolic: 79, pulse: 70, time: '08:10' },
    { moment: 'NIGHT', systolic: 119, diastolic: 78 },
  ]);
});

test('food and symptoms are kept as they were written, without the spaces around them', () => {
  const state = start('care', blank);
  const written = write(write(state, 'meals', { ...state.now.meals, LUNCH: ' Arroz ' }), 'symptoms', { flags: ['DIZZINESS'], text: ' Por la tarde ' });
  assert.deepEqual(toPayload(written), { meals: { LUNCH: 'Arroz' }, symptoms: { flags: ['DIZZINESS'], text: 'Por la tarde' } });
  assert.equal(hasEntries(write(start(), 'meals', { ...start().now.meals, BREAKFAST: 'Pan ' })), false);
});

test('a symptom goes on and off, and the same ones as before are no change', () => {
  const state = start('care', (day) => ({ ...day, symptoms: { flags: ['SWELLING', 'NAUSEA'], text: '' } }));
  const off = toggleSymptom(state, 'SWELLING');
  assert.deepEqual(off.now.symptoms.flags, ['NAUSEA']);
  assert.equal(hasEntries(toggleSymptom(off, 'SWELLING')), false);
  assert.deepEqual(toggleSymptom(state, 'DIZZINESS').now.symptoms.flags, ['SWELLING', 'NAUSEA', 'DIZZINESS']);
});

// ------------------------------------------------------------------ pills

test('a new mark has no hour until somebody taps "Ahora" or picks one', () => {
  const marked = markDose(start(), 'e', 'TAKEN');
  assert.deepEqual(marked.now.marks.e, { state: 'TAKEN', time: null });
  assert.deepEqual((sectionOf(marked, 'doses') as Record<string, unknown>).e, { state: 'TAKEN' });
  const timed = atHour(marked, 'LUNCH', '14:20');
  assert.deepEqual((sectionOf(timed, 'doses') as Record<string, unknown>).e, { state: 'TAKEN', time: '14:20' });
  assert.equal(atHour(timed, 'LUNCH', null).now.marks.e.time, null);
});

test('tapping a chosen button again clears the mark, and a pill that was not taken has no hour', () => {
  const marked = atHour(markDose(start(), 'e', 'TAKEN'), 'LUNCH', '13:10');
  assert.equal(markDose(marked, 'e', null).now.marks.e, undefined);
  assert.equal(hasEntries(markDose(marked, 'e', null)), false);
  const skipped = markDose(marked, 'e', 'SKIPPED');
  assert.deepEqual(skipped.now.marks.e, { state: 'SKIPPED', time: null });
  assert.deepEqual(atHour(skipped, 'LUNCH', '13:10').now.marks.e, { state: 'SKIPPED', time: null });
});

test('an hour is for the pills marked now, never for one that was already saved', () => {
  const state = markDose(start(), 'c', 'TAKEN');
  const timed = atHour(state, 'BREAKFAST', '14:20');
  assert.equal(timed.now.marks.c.time, '14:20');
  assert.deepEqual([timed.now.marks.a, timed.now.marks.b], [state.start.marks.a, state.start.marks.b]);
  assert.deepEqual(atHour(start(), 'BREAKFAST', '14:20'), start());
});

test('an hour is for the pills marked together, not for the ones that got theirs before', () => {
  let state = markDose(markDose(start('care', blank), 'a', 'TAKEN'), 'b', 'TAKEN');
  assert.deepEqual(hours(state, 'BREAKFAST'), ['Pastilla a, Pastilla b @ —']);
  state = markDose(atHour(state, 'BREAKFAST', '08:10'), 'c', 'TAKEN');
  assert.deepEqual(hours(state, 'BREAKFAST'), ['Pastilla c @ —']);
  state = atHour(state, 'BREAKFAST', '08:40');
  assert.deepEqual(['a', 'b', 'c'].map((id) => state.now.marks[id].time), ['08:10', '08:10', '08:40']);
  state = atHour(state, 'BREAKFAST', '08:45');
  assert.deepEqual(['a', 'b', 'c'].map((id) => state.now.marks[id].time), ['08:10', '08:10', '08:45']);
});

test('a saved hour is a question of its own, whichever pill was touched first', () => {
  const marked = markDose(start(), 'c', 'TAKEN');
  const orders = { 'c, then "Cambiar" on a': openDose(marked, 'a'), '"Cambiar" on a, then c': markDose(openDose(start(), 'a'), 'c', 'TAKEN') };
  for (const [order, state] of Object.entries(orders)) {
    assert.deepEqual(hours(state, 'BREAKFAST'), ['Pastilla c @ —', 'Pastilla a @ 08:05'], order);
    const times = (after: FillState) => [after.now.marks.a.time, after.now.marks.c.time];
    assert.deepEqual(times(atHour(state, 'BREAKFAST', '14:20', 'c')), ['08:05', '14:20'], order);
    assert.deepEqual(times(atHour(state, 'BREAKFAST', '08:15', 'a')), ['08:15', null], order);
    assert.deepEqual(times(atHour(state, 'BREAKFAST', null, 'a')), [null, null], order);
  }
});

test('"No tomó" and then "Tomada" on a saved pill is the saved hour again, and still its own', () => {
  const back = (state: FillState) => markDose(markDose(state, 'a', 'SKIPPED'), 'a', 'TAKEN');
  const state = back(markDose(openDose(start(), 'a'), 'c', 'TAKEN'));
  assert.deepEqual(hours(state, 'BREAKFAST'), ['Pastilla c @ —', 'Pastilla a @ 08:05']);
  assert.equal(atHour(state, 'BREAKFAST', '14:20', 'c').now.marks.a.time, '08:05');
  assert.deepEqual(hours(markDose(back(openDose(start(), 'a')), 'c', 'TAKEN'), 'BREAKFAST'), ['Pastilla c @ —', 'Pastilla a @ 08:05']);
  // Taken without an hour is what was saved too, so a new hour of another pill is not for it.
  const without = openDose(markDose(start('care', (day) => row(day, 'a', { time: null })), 'c', 'TAKEN'), 'a');
  assert.deepEqual(hours(without, 'BREAKFAST'), ['Pastilla c @ —', 'Pastilla a @ —']);
});

test('a pill that was saved as "No tomó" and was taken after all is asked with the ones marked now', () => {
  const state = openDose(start('care', (day) => row(day, 'a', { state: 'SKIPPED', time: null })), 'a');
  assert.deepEqual(hours(markDose(markDose(state, 'c', 'TAKEN'), 'a', 'TAKEN'), 'BREAKFAST'), ['Pastilla a, Pastilla c @ —']);
});

test('an hour that has not come keeps its question until it is corrected, also when another pill was marked after it', () => {
  const late = markDose(atHour(markDose(start(), 'h', 'TAKEN'), 'NIGHT', '23:30'), 'i', 'TAKEN');
  assert.deepEqual(hours(late, 'NIGHT'), ['Pastilla i @ —', 'Pastilla h @ 23:30']);
  assert.deepEqual(timeProblems(late, NOW).map((one) => one.field), ['time.NIGHT.h']);
  assert.deepEqual(hours(atHour(late, 'NIGHT', '14:00', 'h'), 'NIGHT'), ['Pastilla i @ —']);
});

test('two questions about the hour of one medicine say the dose of each', () => {
  const both = markDose(openDose(start('care', twoDoses), 'a'), 'a2', 'TAKEN');
  assert.deepEqual(hours(both, 'BREAKFAST'), ['Pastilla a media tableta @ —', 'Pastilla a 1 tableta @ 08:05']);
  // Marked with another one, the new row still says which it is.
  assert.deepEqual(hours(markDose(both, 'c', 'TAKEN'), 'BREAKFAST'), ['Pastilla a media tableta, Pastilla c @ —', 'Pastilla a 1 tableta @ 08:05']);
});

test('a saved pill says that it was taken, never who gave it, and changes only through "Cambiar"', () => {
  const state = start();
  assert.equal(pill(state, 'a').saved, 'ya tomada 8:05');
  assert.deepEqual(markDose(state, 'a', 'SKIPPED'), state);
  assert.deepEqual(markDose(state, 'a', null), state);
  const open = openDose(state, 'a');
  assert.equal(pill(open, 'a').saved, null);
  assert.equal(hasEntries(open), false);
  assert.deepEqual(markDose(open, 'a', 'SKIPPED').now.marks.a, { state: 'SKIPPED', time: null });
  assert.equal('a' in (sectionOf(markDose(open, 'a', null), 'doses') as object), false);
  // Back to what was saved, with its hour.
  assert.equal(hasEntries(markDose(markDose(open, 'a', 'SKIPPED'), 'a', 'TAKEN')), false);
  assert.equal(atHour(open, 'BREAKFAST', '08:15').now.marks.a.time, '08:15');
});

test('a saved pill in words: without an hour, and one that was not taken', () => {
  assert.equal(pill(start('care', (day) => row(day, 'a', { state: 'SKIPPED', time: null })), 'a').saved, 'no la tomó');
  assert.equal(pill(start('care', (day) => row(day, 'a', { time: null })), 'a').saved, 'ya tomada');
});

test('a pill of the other list of that day can be marked, under "Ya no está en la lista"', () => {
  const state = start('care', (day) => ({ ...day, otherPills: [{ itemId: 'old', name: 'Pastilla z', dose: '1 tableta', moment: 'LUNCH', inCurrentPlan: false }] }));
  assert.deepEqual(card(state, 'LUNCH').gone.map((one) => one.name), ['Pastilla z']);
  assert.deepEqual(card(state, 'LUNCH').pills.map((one) => one.name), ['Pastilla e']);
  const marked = markDose(state, 'old', 'TAKEN');
  assert.deepEqual((sectionOf(marked, 'doses') as Record<string, unknown>).old, { state: 'TAKEN' });
  assert.equal(card(marked, 'LUNCH').gone[0].mark, 'TAKEN');
  // It does not count: the list has one pill at that moment.
  assert.equal(card(marked, 'LUNCH').word.text, 'ahora');
});

test('a moment with only pills that left the list still has its card', () => {
  const state = start('standard', (day) => ({ ...day, otherPills: [{ itemId: 'old', name: 'Pastilla z', dose: '1 tableta', moment: 'DINNER', inCurrentPlan: false }] }));
  assert.deepEqual(card(state, 'DINNER').pills, []);
  assert.equal(card(state, 'DINNER').gone.length, 1);
  assert.equal(card(state, 'DINNER').word.text, 'fuera de la lista');
  assert.deepEqual(momentCards(state, NOW).map((one) => one.moment), ['BREAKFAST', 'DINNER', 'NIGHT']);
});

test('a pill that came into the list after the last save can be marked, and is never called gone', () => {
  const view = parseDay(people.added.yesterday)!;
  const state = start('care', () => view);
  const night = (one: FillState) => card(one, 'NIGHT');
  assert.deepEqual(night(state).later.map((one) => one.name), ['Pastilla n']);
  assert.deepEqual(night(state).gone, []);
  assert.deepEqual(night(state).pills.map((one) => one.name), ['Pastilla h', 'Pastilla i']);
  const marked = markDose(state, 'n', 'TAKEN');
  assert.deepEqual((sectionOf(marked, 'doses') as Record<string, unknown>).n, { state: 'TAKEN' });
  assert.equal(night(marked).later[0].mark, 'TAKEN');
  assert.deepEqual(night(marked).gone, []);
  // The count is the one of the list that the day keeps.
  assert.equal(night(marked).word.text, night(state).word.text);
  // At a moment that had no pill that day the tile does not say that it is out of the list.
  const alone = start('care', () => ({ ...view, doses: view.doses.filter((dose) => dose.moment !== 'NIGHT') }));
  assert.equal(night(alone).word.text, 'entró después');
});

test('a pill under "Ya no está en la lista" or "Entró en la lista después" has its moment when the day has it at another too', () => {
  const at = (moment: Moment, inCurrentPlan: boolean, dose = '1 tableta'): Change => (day) => (
    { ...day, otherPills: [{ itemId: 'c2', name: 'Pastilla c', dose, moment, inCurrentPlan }] }
  );
  const midday = (state: FillState) => card(state, 'MIDDAY');
  const gone = start('care', at('MIDDAY', false));
  assert.deepEqual(midday(gone).gone.map((one) => one.moment), ['mediodía']);
  assert.deepEqual(midday(markDose(gone, 'c2', 'TAKEN')).gone.map((one) => one.moment), ['mediodía']);
  assert.deepEqual(midday(start('care', at('MIDDAY', true))).later.map((one) => one.moment), ['mediodía']);
  assert.deepEqual(card(start('care', at('NOT_DAILY', false)), 'NOT_DAILY').gone.map((one) => one.moment), ['no diaria']);
  // Nothing is said about the list of the ones in it, and another strength at the same moment stands once.
  assert.deepEqual(card(gone, 'BREAKFAST').pills.map((one) => one.moment), [null, null, null]);
  assert.deepEqual(card(start('care', at('BREAKFAST', false, '2 tabletas')), 'BREAKFAST').gone.map((one) => one.moment), [null]);
});

test('the same medicine marked as taken warns at once on its new row', () => {
  const state = start('care', (day) => ({
    ...row(day, 'e', { itemId: 'e2', dose: '2 tabletas' }),
    otherPills: [{ itemId: 'e', name: 'Pastilla e', dose: '1 tableta', moment: 'LUNCH', inCurrentPlan: false }],
  }));
  assert.equal(pill(state, 'e2').note, null);
  const marked = atHour(markDose(state, 'e', 'TAKEN'), 'LUNCH', '13:10');
  assert.equal(pill(marked, 'e2').note, 'Hoy ya tomada a la 1:10 p. m. con otra dosis. Pregunta antes de darla.');
  assert.equal(pill(markDose(marked, 'e2', 'TAKEN'), 'e2').note, 'Hoy ya tomada a la 1:10 p. m. con otra dosis. Pregunta antes de darla.');
});

test('pills that are not daily have their own chip with the last date', () => {
  const state = start();
  const own = card(state, 'NOT_DAILY');
  assert.equal(own.label, 'No diarias');
  assert.equal(own.word.text, 'última vez 8 ene');
  assert.equal(own.pills[0].last, 'última vez 8 ene');
  assert.equal(card(markDose(state, 'x', 'TAKEN'), 'NOT_DAILY').word.text, 'tomada');
  assert.equal(card(start('care', (day) => row(day, 'x', { lastTakenOn: null })), 'NOT_DAILY').word.text, 'sin fecha anotada');
});

test('"última vez hoy" is only about the person\'s today, and only while the mark stands', () => {
  const taken: Change = (day) => row(day, 'x', { state: 'TAKEN', time: '09:00', lastTakenOn: '2027-01-15' });
  const both = (state: FillState, now = NOW) => [pill(state, 'x', now).last, card(state, 'NOT_DAILY', now).word.text];
  const saved = start('care', taken);
  assert.deepEqual(both(saved), ['última vez hoy', '9:00']);
  assert.deepEqual(both(openDose(saved, 'x')), ['última vez hoy', '9:00']);
  // The mark is taken back: when it was taken before that, nobody knows here.
  assert.deepEqual(both(markDose(openDose(saved, 'x'), 'x', null)), [null, 'sin marcar']);
  assert.deepEqual(both(markDose(openDose(saved, 'x'), 'x', 'SKIPPED')), [null, 'no la tomó']);
  // The next day, with the same form: that day is over, and what came after it is not in it.
  const next = new Date('2027-01-16T15:00:00Z');
  assert.deepEqual([pill(saved, 'x', next).saved, ...both(saved, next)], ['ya tomada 9:00', null, '9:00']);
  assert.deepEqual(both(start(), next), [null, 'sin marcar']);
});

const skipped = (...ids: string[]) => ids.reduce((state, id) => markDose(state, id, 'SKIPPED'), start('care', blank));

test('a tile says "no tomó" until the time of the moment is over', () => {
  assert.deepEqual(card(skipped('h'), 'NIGHT').word, { tone: 'plain', text: 'no tomó 1 de 2' });
  assert.deepEqual(card(skipped('a', 'b'), 'BREAKFAST', new Date('2027-01-15T13:30:00Z')).word, { tone: 'now', text: 'ahora, no tomó 2 de 3' });
});

test('once the time of a moment is over, its tile says only how many are unmarked, until none is', () => {
  assert.deepEqual(card(skipped('a'), 'BREAKFAST').word, { tone: 'missing', text: '2 sin marcar' });
  assert.deepEqual(card(skipped('a', 'b', 'c'), 'BREAKFAST').word, { tone: 'plain', text: 'no tomó 3 de 3' });
  // The open card still says it at the pill.
  assert.equal(pill(skipped('a'), 'a').mark, 'SKIPPED');
});

test('the word of a moment says how many are marked, and never that something is missing before its time', () => {
  const words = Object.fromEntries(momentCards(start(), NOW).map((one) => [one.moment, `${one.word.tone}: ${one.word.text}`]));
  assert.equal(words.LUNCH, 'now: ahora');
  assert.equal(words.EVENING_18, 'plain: 0 de 1');
  assert.equal(words.NIGHT, 'plain: 0 de 2');
  const full = markDose(start(), 'e', 'TAKEN');
  assert.equal(card(full, 'LUNCH').word.text, '1 de 1');
  assert.equal(card(full, 'LUNCH').word.tone, 'taken');
  const late = new Date('2027-01-16T02:30:00Z'); // 21:30 there
  assert.deepEqual(card(start('care', blank), 'BREAKFAST', late).word, { tone: 'missing', text: 'sin marcar' });
  assert.deepEqual(card(markDose(start('care', blank), 'a', 'TAKEN'), 'BREAKFAST', late).word, { tone: 'missing', text: '2 sin marcar' });
  assert.deepEqual(card(markDose(markDose(start('care', blank), 'h', 'SKIPPED'), 'i', 'TAKEN'), 'NIGHT').word, { tone: 'plain', text: 'no tomó 1 de 2' });
});

test('Pastillas opens at the moment that is due now, else at the first that nobody marked', () => {
  assert.equal(firstMoment(start(), NOW), 'LUNCH');
  assert.equal(firstMoment(markDose(start(), 'e', 'TAKEN'), NOW), 'BREAKFAST'); // Pastilla c
  const yesterday = parseDays(people.care.days)!.at(-2)!;
  const past = startFill({ ...yesterday, doses: yesterday.doses.map((dose) => (
    dose.moment === 'BREAKFAST' ? { ...dose, state: 'TAKEN' } : { ...dose, state: 'UNMARKED', time: null }
  )) }, summaryOf('care').settings!.payload);
  assert.equal(firstMoment(past, NOW), 'MIDDAY');
  assert.equal(firstMoment(start('standard'), NOW), 'NIGHT');
});

test('"Ahora" is the hour where the person lives, and only while it is still that day there', () => {
  assert.deepEqual(timesFor(start(), NOW), { now: '14:20', isToday: true });
  // Past midnight in Bogota with the form of the 15th still open.
  assert.deepEqual(timesFor(start(), new Date('2027-01-16T05:10:00Z')), { now: null, isToday: false });
  // The 16th already began in UTC, not in Bogota.
  assert.deepEqual(timesFor(start(), new Date('2027-01-16T04:50:00Z')), { now: '23:50', isToday: true });
});

test('an hour that has not come yet is refused, on the day of today only', () => {
  const at = (time: string, now = NOW) => timeProblems(atHour(markDose(start(), 'e', 'TAKEN'), 'LUNCH', time), now);
  assert.deepEqual(at('14:21'), [{ tab: 'PILLS', field: 'time.LUNCH', text: 'Esa hora todavía no ha llegado.' }]);
  assert.deepEqual(at('14:20'), []);
  // The next day every hour of that day has come.
  assert.deepEqual(at('23:00', new Date('2027-01-16T15:00:00Z')), []);
  // Nobody touched it, so it is not asked again.
  assert.deepEqual(timeProblems(start('care', (day) => row(day, 'a', { time: '19:00' })), NOW), []);
});

// ------------------------------------------------------------------ water and urine

test('the levels go down from a full bottle in half litres', () => {
  assert.deepEqual(levelOptions(2000), [2000, 1500, 1000, 500, 0]);
  assert.deepEqual(levelOptions(1800), [1800, 1500, 1000, 500, 0]);
  assert.deepEqual(levelOptions(500), [500, 0]);
  assert.deepEqual(levelOptions(null), []);
  assert.deepEqual([2000, 1500, 500, 1800, 0].map(levelWord), ['2\u00a0L', '1,5\u00a0L', 'medio L', '1,8\u00a0L', 'vacía']);
  // A saved level between two of them is one more button, or it could not be seen, nor found again after a wrong tap.
  assert.deepEqual(levelsFor(2000, '1700', '1500'), [2000, 1700, 1500, 1000, 500, 0]);
  assert.deepEqual(levelsFor(2000, '1700', ''), [2000, 1700, 1500, 1000, 500, 0]);
  assert.deepEqual(levelsFor(null, '1700'), []);
  assert.deepEqual(levelsFor(2000, '1700'), [2000, 1700, 1500, 1000, 500, 0]);
  assert.deepEqual(levelsFor(2000, '1500'), [2000, 1500, 1000, 500, 0]);
  assert.deepEqual(levelsFor(2000, ''), [2000, 1500, 1000, 500, 0]);
});

test('water starts empty, and a tap chooses a level or takes it back', () => {
  const state = start('care', blank);
  assert.deepEqual(state.now.water, { opening: '', closing: '', refills: [], other: '', otherText: '' });
  const chosen = chooseLevel(state, 'closing', 1000);
  assert.equal(chosen.now.water.closing, '1000');
  assert.equal(hasEntries(chooseLevel(chosen, 'closing', 1000)), false);
});

test('the saved level is still known after another one was chosen', () => {
  const state = start('care', (day) => ({ ...day, water: { ...day.water!, closingMl: 1700, refillsLeftMl: [300] } }));
  const wrong = chooseLevel(chooseLevel(state, 'closing', 1500), 0, 500);
  assert.deepEqual([savedLevel(wrong, 'closing'), savedLevel(wrong, 0), savedLevel(refill(wrong), 1)], ['1700', '300', '']);
});

test('"La rellené" counts at once, and how much was left stays unknown until somebody says it', () => {
  const state = refill(start('care', blank));
  assert.deepEqual(toPayload(state), { water: { refills_left_ml: [null] } });
  const said = chooseLevel(state, 0, 500);
  assert.deepEqual(toPayload(said), { water: { refills_left_ml: [500] } });
  assert.deepEqual(toPayload(removeRefill(refill(said), 0)), { water: { refills_left_ml: [null] } });
  assert.deepEqual(toPayload(removeRefill(state, 0)), {});
  let many = state;
  for (let count = 0; count < 20; count += 1) many = refill(many);
  assert.equal(many.now.water.refills.length, 10); // what the service takes
});

test('what was drunk is what the service will say, for every day it gave an answer to', () => {
  const service = (view: Record<string, unknown>) => dayOf(view).water?.total ?? { ml: null, status: 'NO_DATA' };
  const days = [...cases.views.map(({ person, view }) => ({ person, view })), ...(people.care.days as { days: Record<string, unknown>[] }).days.map((view) => ({ person: 'care', view }))];
  assert.ok(days.some(({ view }) => service(view).status === 'COMPLETE'));
  for (const { person, view } of days) {
    const settings = summaryOf(person === 'standard' ? 'standard' : 'care').settings!.payload;
    assert.deepEqual(drunk(startFill(dayOf(view), settings)), service(view));
  }
});

test('what was drunk counts refills and other drinks, and says nothing while something is unknown', () => {
  const day = (water: Partial<FillState['now']['water']>, bottle: number | null = 2000) => (
    drunk(write({ ...start('care', blank), bottleMl: bottle }, 'water', water))
  );
  assert.deepEqual(day({}), { ml: null, status: 'NO_DATA' });
  assert.deepEqual(day({ opening: '2000' }), { ml: null, status: 'INCOMPLETE' });
  assert.deepEqual(day({ opening: '2000', closing: '500' }), { ml: 1500, status: 'COMPLETE' });
  assert.deepEqual(day({ opening: '2000', closing: '1500', refills: ['500'], other: '200' }), { ml: 2200, status: 'COMPLETE' });
  assert.deepEqual(day({ opening: '2000', closing: '1500', refills: [''] }), { ml: null, status: 'INCOMPLETE' });
  assert.deepEqual(day({ opening: '2000', closing: '1500', otherText: 'Jugo' }), { ml: null, status: 'INCOMPLETE' });
  assert.deepEqual(day({ opening: '2000', closing: '1500', refills: ['500'] }, null), { ml: null, status: 'INCOMPLETE' });
  assert.deepEqual(day({ opening: '500', closing: '1500' }), { ml: null, status: 'INCOMPLETE' });
  assert.deepEqual(day({ opening: '2.000', closing: '1500' }), { ml: null, status: 'INCOMPLETE' });
});

test('more water than at the start needs an explanation, as in the service', () => {
  const isOdd = (water: Partial<FillState['now']['water']>) => hasUnexplainedWater(write(start('care', blank), 'water', water));
  assert.equal(isOdd({ opening: '1000', closing: '2000' }), true);
  assert.equal(isOdd({ opening: '1000', closing: '1000' }), false);
  assert.equal(isOdd({ opening: '1000', closing: '2000', refills: [''] }), false);
  assert.equal(isOdd({ opening: '1000', closing: '2000', otherText: 'Jugo' }), false);
  assert.equal(isOdd({ opening: '1000', closing: '2000', otherText: 'Jugo', other: '200' }), true);
  assert.equal(isOdd({ closing: '2000' }), false);
});

test('each tap of urine adds one, the last one can be taken back, and "En otro sitio" has no ml', () => {
  const state = addVoid(addVoid(start('care', blank), 'HALF'), 'FULL');
  assert.deepEqual(sectionOf(state, 'urine'), { voids: [{ fill: 'HALF' }, { fill: 'FULL' }] });
  assert.deepEqual(sectionOf(removeLastVoid(state), 'urine'), { voids: [{ fill: 'HALF' }] });
  assert.equal('urine' in toPayload(removeLastVoid(removeLastVoid(state))), false);
  const elsewhere = countElsewhere(countElsewhere(start('care', blank), 1), 1);
  assert.deepEqual(sectionOf(elsewhere, 'urine'), { elsewhere: 2 });
  assert.equal('urine' in toPayload(countElsewhere(countElsewhere(elsewhere, -1), -1)), false);
  assert.deepEqual(countElsewhere(start('care', blank), -1), start('care', blank));
});

test('the saved voids keep their hours, and no more than the service takes can be added', () => {
  const state = addVoid(start(), 'QUARTER');
  assert.deepEqual(sectionOf(state, 'urine'), {
    ...(start().view.payload.urine as object), voids: [{ fill: 'FULL', time: '07:00' }, { fill: 'HALF', time: null }, { fill: 'QUARTER' }],
  });
  let many = state;
  for (let count = 0; count < 40; count += 1) many = countElsewhere(addVoid(many, 'FULL'), 1);
  assert.equal(many.now.urine.voids.length, 30);
  assert.equal(many.now.urine.elsewhere, 30);
});
