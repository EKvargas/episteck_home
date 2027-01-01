import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type {
  CareSection, DayView, DoseRow, HealthSummary, OpenLabCall, PressureReading, Settings,
} from '../../../integration/health/health-contract.ts';
import { parseDays, parseSummary } from '../../../integration/health/health-parsers.ts';
import { EnvelopeFactory } from '../../../integration/state/DataEnvelope.ts';
import {
  outcomeWord, readLine, readRange, savedNote, summaryFailure, todayModel, todayState, urgentAlerts, weekKnown, type TodayModel,
} from './today-model.ts';

const people = JSON.parse(
  readFileSync(new URL('../../../../test-support/health-fixture.json', import.meta.url), 'utf8'),
) as Record<'standard' | 'pregnancy' | 'care', { summary: unknown; days: unknown }>;

type Input = { summary: HealthSummary; days: DayView[]; now: Date };
/** 14:20 of 15 January 2027 in Bogota, where the three people live. */
const NOW = new Date('2027-01-15T19:20:00Z');
const input = (name: keyof typeof people): Input => ({
  summary: parseSummary(people[name].summary)!, days: parseDays(people[name].days)!, now: NOW,
});

const withToday = (o: Input, change: Partial<DayView>): Input => (
  { ...o, summary: { ...o.summary, today: { ...o.summary.today!, ...change } } }
);
const withSettings = (o: Input, change: Partial<Settings>): Input => {
  const settings = o.summary.settings!;
  return { ...o, summary: { ...o.summary, settings: { ...settings, payload: { ...settings.payload, ...change } } } };
};
const withSections = (o: Input, sections: CareSection[]): Input => (
  { ...o, summary: { ...o.summary, profile: { ...o.summary.profile, sections } } }
);
const withDose = (o: Input, itemId: string, change: Partial<DoseRow>): Input => withToday(o, {
  doses: o.summary.today!.doses.map((dose) => (dose.itemId === itemId ? { ...dose, ...change } : dose)),
});
const states = (model: TodayModel) => Object.fromEntries(model.moments.map((one) => [one.moment, one.state]));
const words = (model: TodayModel) => Object.fromEntries(model.moments.map((one) => [one.moment, one.word.text]));
const tile = (model: TodayModel, title: string) => model.tiles.find((one) => one.title === title);
const titles = (model: TodayModel) => model.tiles.map((one) => one.title);

// ------------------------------------------------------------------ the action

test('only somebody who may write has the form of the day; nothing else on the screen changes', () => {
  for (const name of ['standard', 'pregnancy', 'care'] as const) {
    const o = input(name);
    const seenBy = (mayWrite: boolean, mayManage: boolean) => todayModel({ ...o, summary: { ...o.summary, mayWrite, mayManage } });
    const full = seenBy(true, true);
    assert.equal(full.canFill, true, name);
    assert.deepEqual(seenBy(true, false), full, name);
    // Choosing the limits and the profile of somebody is another permission than filling the day.
    for (const mayManage of [true, false]) assert.deepEqual(seenBy(false, mayManage), { ...full, canFill: false }, name);
  }
});

// ------------------------------------------------------------------ pills

test('the first line counts the taken pills of the daily plan and nothing else', () => {
  const care = input('care');
  assert.equal(todayModel(care).verdict, 'Van 3 de 9 pastillas.');
  const more = withToday(care, {
    doses: [
      ...care.summary.today!.doses,
      { ...care.summary.today!.doses[0], itemId: 'old', name: 'Pastilla z', stopped: true, inCurrentPlan: false },
    ],
    otherPills: [{ itemId: 'other', name: 'Pastilla y', dose: '1 tableta', moment: 'NIGHT', inCurrentPlan: false }],
  });
  assert.equal(todayModel(more).verdict, 'Van 3 de 9 pastillas.');
  assert.equal(todayModel(withDose(care, 'x', { state: 'TAKEN' })).verdict, 'Van 3 de 9 pastillas.');
  assert.equal(todayModel(input('standard')).verdict, 'Va 1 de 2 pastillas.');
});

test('a skipped pill is not a taken one, and an unmarked one is never "no la tomó"', () => {
  const care = withDose(input('care'), 'd', { state: 'SKIPPED', time: null });
  const model = todayModel(care);
  assert.equal(model.verdict, 'Van 2 de 9 pastillas.');
  assert.equal(states(model).MIDDAY, 'DONE');
  assert.equal(words(model).MIDDAY, 'no la tomó');
  const breakfast = model.moments[0].pills;
  assert.deepEqual(breakfast.map((pill) => pill.word?.text), ['8:05', '8:05', 'sin marcar']);
});

test('nothing marked and no list are said in words, never as 0', () => {
  const care = input('care');
  const unmarked = withToday(care, {
    doses: care.summary.today!.doses.map((dose) => ({ ...dose, state: 'UNMARKED', time: null })),
  });
  assert.equal(todayModel(unmarked).verdict, 'Hay 9 pastillas sin marcar.');
  assert.equal(todayModel(withToday(care, { doses: [], planVersion: null })).verdict, 'Todavía no hay lista de pastillas.');
  // A day that nobody saved yet has no plan version, but the rows of the plan are there.
  for (const planVersion of [2, null]) {
    const doses = care.summary.today!.doses.filter((dose) => dose.moment === 'NOT_DAILY');
    assert.equal(
      todayModel(withToday(care, { doses, version: 0, planVersion })).verdict, 'La lista no tiene pastillas de todos los días.',
    );
  }
});

test('with the times of the moments, the last one begun is now; before it "sin marcar", after it "más tarde"', () => {
  const model = todayModel(input('care'));
  assert.deepEqual(states(model), {
    BREAKFAST: 'UNMARKED', MIDDAY: 'DONE', LUNCH: 'NOW', EVENING_18: 'LATER', DINNER: 'LATER', NIGHT: 'LATER',
  });
  assert.deepEqual(words(model), {
    BREAKFAST: 'sin marcar', MIDDAY: '12:02 p. m.', LUNCH: 'ahora', EVENING_18: 'más tarde', DINNER: 'más tarde',
    NIGHT: 'más tarde',
  });
  assert.equal(model.now, 'LUNCH');
  assert.deepEqual(model.moments.map((one) => one.label), ['Desayuno', 'Mediodía', 'Almuerzo', '6 p. m.', 'Cena', 'Noche']);
});

test('a moment begins exactly at its time, and before the first one everything is later', () => {
  const at = (now: string) => states(todayModel({ ...input('care'), now: new Date(now) }));
  assert.equal(at('2027-01-15T18:00:00Z').LUNCH, 'NOW');
  assert.equal(at('2027-01-15T17:59:00Z').LUNCH, 'LATER');
  assert.equal(at('2027-01-15T12:00:00Z').BREAKFAST, 'LATER');
});

test('a moment that is finished is not "now", and an earlier one does not become it', () => {
  const model = todayModel(withDose(input('care'), 'e', { state: 'TAKEN', time: '13:10' }));
  assert.equal(states(model).LUNCH, 'DONE');
  assert.equal(states(model).BREAKFAST, 'UNMARKED');
  assert.equal(model.now, null);
});

test('without the times of the moments every open one is "sin marcar" and nothing is now or missed', () => {
  const model = todayModel(withSettings(input('care'), { momentTimes: null }));
  assert.deepEqual(new Set(Object.values(states(model))), new Set(['UNMARKED', 'DONE']));
  assert.equal(model.now, null);
  assert.ok(!Object.values(words(model)).includes('ahora'));
  assert.deepEqual(model.notes, []);
  // One moment without a time among others with one: nobody can say whether it is late.
  const { NIGHT: _night, ...rest } = input('care').summary.settings!.payload.momentTimes!;
  void _night;
  const partial = todayModel(withSettings(input('care'), { momentTimes: rest }));
  assert.equal(states(partial).NIGHT, 'UNMARKED');
  assert.deepEqual(partial.notes.map((note) => note.name), ['Pastilla c']);
});

test('the clock is the one of the person: 04:30 UTC of the 16th is 23:30 of the 15th in Bogota', () => {
  const late: Input = { ...input('care'), now: new Date('2027-01-16T04:30:00Z') };
  const model = todayModel(late);
  assert.equal(model.now, 'NIGHT');
  assert.equal(states(model).DINNER, 'UNMARKED');
  // Once that day is over there, it has no "now" and nothing is still to come.
  const over = todayModel({ ...late, now: new Date('2027-01-16T05:10:00Z') });
  assert.equal(over.now, null);
  assert.equal(states(over).NIGHT, 'UNMARKED');
});

test('an unmarked earlier pill shows its own instruction, or to ask before giving it', () => {
  assert.deepEqual(todayModel(input('care')).notes, [
    { name: 'Pastilla c', text: 'sin marcar. Llamar antes de darla tarde.' },
  ]);
  assert.deepEqual(todayModel(withDose(input('care'), 'c', { missedInstruction: null })).notes, [
    { name: 'Pastilla c', text: 'sin marcar. Pregunta antes de darla.' },
  ]);
});

test('a missed pill that the day has at another moment too is named with its moment, and no other is', () => {
  const care = input('care');
  const [c, d] = ['c', 'd'].map((id) => care.summary.today!.doses.find((dose) => dose.itemId === id)!);
  const notes = (...doses: DoseRow[]) => todayModel(withToday(care, { doses })).notes.map(({ name, text }) => `${name} ${text}`);
  const open = { ...c, itemId: 'c2', moment: 'MIDDAY' } as const;
  const missed = { ...d, state: 'UNMARKED', time: null } as const;
  assert.deepEqual(notes(c, open, missed), [
    'Pastilla c, desayuno: sin marcar. Llamar antes de darla tarde.', 'Pastilla c, mediodía: sin marcar. Llamar antes de darla tarde.',
    'Pastilla d sin marcar. Pregunta antes de darla.',
  ]);
  // The other one may be marked, still to come, or written another way: without the moment nobody knows which one is meant.
  const one = ['Pastilla c, desayuno: sin marcar. Llamar antes de darla tarde.'];
  assert.deepEqual(notes(c, { ...open, state: 'TAKEN', time: '12:05' }), one);
  assert.deepEqual(notes(c, { ...open, moment: 'DINNER' }), one);
  assert.deepEqual(notes(c, { ...open, moment: 'DINNER', name: ' pastilla  C', dose: '2 tabletas' }), one);
  // So does one that left the list after it was marked, and one that is not daily.
  assert.deepEqual(notes(c, { ...open, state: 'SKIPPED', stopped: true, inCurrentPlan: false }), one);
  assert.deepEqual(notes(c, { ...open, moment: 'NOT_DAILY' }), one);
  // One that left the list without a mark is nowhere on this screen, and another strength at the same moment is none.
  const alone = ['Pastilla c sin marcar. Llamar antes de darla tarde.'];
  const { itemId, name, dose, moment: at } = open;
  const gone = withToday(care, { doses: [c], otherPills: [{ itemId, name, dose, moment: at, inCurrentPlan: false }] });
  assert.deepEqual(todayModel(gone).notes.map((note) => `${note.name} ${note.text}`), alone);
  assert.deepEqual(notes(c, { ...open, moment: 'BREAKFAST', dose: '2 tabletas', state: 'TAKEN', time: '08:05' }), alone);
});

test('a pill that left the list at one moment is never called gone while the list has it at another', () => {
  const care = input('care');
  const c = care.summary.today!.doses.find((dose) => dose.itemId === 'c')!;
  const midday = { ...c, itemId: 'c2', moment: 'MIDDAY', state: 'SKIPPED', stopped: true, inCurrentPlan: false } as const;
  const changes = (doses: DoseRow[], change: Partial<DayView> = {}) => (
    todayModel(withToday(care, { doses, ...change })).changes.map(({ name, text }) => `${name} ${text}`)
  );
  const gone = ['Pastilla c 1 tableta, mediodía: ya no está en la lista. Hoy: no la tomó.'];
  assert.deepEqual(changes([c, midday]), gone);
  // Both are marked, or the one that stays is of another strength, or not daily.
  const taken = { state: 'TAKEN', time: '08:05' } as const;
  assert.deepEqual(changes([{ ...c, ...taken }, { ...midday, state: 'TAKEN', time: '12:05' }]), [
    'Pastilla c 1 tableta, mediodía: ya no está en la lista. Hoy: tomada 12:05 p. m.',
  ]);
  assert.deepEqual(changes([{ ...c, dose: '2 tabletas' }, midday]), gone);
  assert.deepEqual(changes([{ ...c, moment: 'NOT_DAILY' }, midday]), gone);
  assert.deepEqual(changes([c, { ...midday, moment: 'NOT_DAILY' }]), ['Pastilla c 1 tableta, no diaria: ya no está en la lista. Hoy: no la tomó.']);
  // Nobody marked it: there is nothing to say on Hoy.
  const { itemId, name, dose, moment: at } = midday;
  assert.deepEqual(changes([c], { otherPills: [{ itemId, name, dose, moment: at, inCurrentPlan: false }] }), []);
  // All of it left the list: each line says which one it is about.
  assert.deepEqual(changes([{ ...c, ...taken, stopped: true, inCurrentPlan: false }, midday]), [
    'Pastilla c 1 tableta, desayuno: ya no está en la lista. Hoy: tomada 8:05.', ...gone,
  ]);
  // It stands once, or its new strength is at the same moment: as before.
  assert.deepEqual(changes([midday]), ['Pastilla c ya no está en la lista. Hoy: no la tomó.']);
  assert.deepEqual(changes([{ ...midday, itemId: 'c3', dose: '2 tabletas', state: 'UNMARKED', stopped: false, inCurrentPlan: true }, midday]), [
    'Pastilla c 1 tableta ya no está en la lista. Hoy: no la tomó.',
  ]);
});

test('pills no longer in the list and a changed list stand apart from the missed pills', () => {
  const care = input('care');
  const doses = care.summary.today!.doses;
  const model = todayModel(withToday(care, {
    doses: [
      ...doses,
      { ...doses[0], itemId: 'old', name: 'Pastilla z', state: 'TAKEN', time: '08:00', stopped: true, inCurrentPlan: false },
      { ...doses[0], itemId: 'older', name: 'Pastilla y', state: 'SKIPPED', time: null, stopped: true, inCurrentPlan: false },
    ],
    planChanged: true,
  }));
  assert.deepEqual(model.changes, [
    { name: 'Pastilla z', text: 'ya no está en la lista. Hoy: tomada 8:00.' },
    { name: 'Pastilla y', text: 'ya no está en la lista. Hoy: no la tomó.' },
    { name: 'La lista de pastillas cambió hoy', text: null },
  ]);
  assert.deepEqual(model.notes, [{ name: 'Pastilla c', text: 'sin marcar. Llamar antes de darla tarde.' }]);
  assert.ok(model.moments.every((one) => one.pills.every((pill) => pill.name !== 'Pastilla z')));
  const afternoon = todayModel(withToday(care, {
    doses: [{ ...doses[0], itemId: 'old', name: 'Pastilla z', state: 'TAKEN', time: '13:10', stopped: true, inCurrentPlan: false }, ...doses],
  }));
  assert.equal(afternoon.changes[0].text, 'ya no está en la lista. Hoy: tomada 1:10 p. m.');
});

/** Lunch was taken at 13:10; then the dose changed, so the list has a new row that nobody marked. */
const doseChanged = (o: Input, old: Partial<DoseRow> = {}, fresh: Partial<DoseRow> = {}): Input => withToday(o, {
  doses: o.summary.today!.doses.flatMap((dose) => (dose.itemId === 'e' ? [
    { ...dose, state: 'TAKEN', time: '13:10', stopped: true, inCurrentPlan: false, ...old },
    { ...dose, itemId: 'e2', dose: '2 tabletas', ...fresh },
  ] : [dose])),
  planChanged: true,
});
const moment = (model: TodayModel, name: string) => model.moments.find((one) => one.moment === name)!;

test('the old dose of a pill that is still in the list is named with that dose', () => {
  const [change] = todayModel(doseChanged(input('care'))).changes;
  assert.deepEqual(change, { name: 'Pastilla e 1 tableta', text: 'ya no está en la lista. Hoy: tomada 1:10 p. m.' });
});

test('a pill already taken today under an older row never reads as due', () => {
  const lunch = moment(todayModel(doseChanged(input('care'))), 'LUNCH');
  assert.equal(lunch.state, 'NOW');
  assert.equal(lunch.panelWord, null);
  assert.deepEqual(lunch.pills, [{
    itemId: 'e2', name: 'Pastilla e', dose: '2 tabletas', word: null,
    note: 'Hoy ya tomada a la 1:10 p. m. con otra dosis. Pregunta antes de darla.',
  }]);
  const note = (old: Partial<DoseRow>, fresh?: Partial<DoseRow>) => (
    moment(todayModel(doseChanged(input('care'), old, fresh)), 'LUNCH').pills[0].note
  );
  assert.equal(note({ time: '08:05' }), 'Hoy ya tomada a las 8:05 con otra dosis. Pregunta antes de darla.');
  assert.equal(note({ time: null }), 'Hoy ya tomada con otra dosis. Pregunta antes de darla.');
  // The same dose under a new row, for example at another moment of the day.
  assert.equal(note({}, { dose: '1 tableta' }), 'Hoy ya tomada a la 1:10 p. m. Pregunta antes de darla.');
  // The service compares medicines without case or spacing.
  assert.equal(note({ name: ' PASTILLA  e ' }), 'Hoy ya tomada a la 1:10 p. m. con otra dosis. Pregunta antes de darla.');
  assert.equal(note({ name: 'Pastilla z' }), null);
  assert.equal(note({ state: 'SKIPPED', time: null }), null);
  assert.equal(note({}, { state: 'TAKEN', time: '13:40' }), null);
});

test('in a moment with a pill that is due and one already taken, each says its own', () => {
  const care = doseChanged(input('care'));
  const due = { ...care.summary.today!.doses.find((dose) => dose.itemId === 'e2')!, itemId: 'n', name: 'Pastilla n' };
  const lunch = moment(todayModel(withToday(care, { doses: [...care.summary.today!.doses, due] })), 'LUNCH');
  assert.equal(lunch.panelWord, null);
  assert.deepEqual(lunch.pills.map((pill) => [pill.name, pill.word?.text ?? null, pill.note !== null]), [
    ['Pastilla e', null, true], ['Pastilla n', 'toca', false],
  ]);
  assert.deepEqual(moment(todayModel(input('care')), 'LUNCH').panelWord, { tone: 'now', text: 'toca' });
  assert.deepEqual(moment(todayModel(input('care')), 'BREAKFAST').panelWord, { tone: 'missing', text: 'sin marcar' });
});

test('a missed pill that was already taken today does not quote what to do when it is missed', () => {
  const late = { ...doseChanged(input('care'), {}, { missedInstruction: 'Darla en cuanto se recuerde.' }), now: new Date('2027-01-15T23:30:00Z') };
  const model = todayModel(late);
  assert.deepEqual(model.notes.find((note) => note.name === 'Pastilla e'), {
    name: 'Pastilla e', text: 'sin marcar. Hoy ya tomada a la 1:10 p. m. con otra dosis. Pregunta antes de darla.',
  });
  assert.equal(moment(model, 'LUNCH').pills[0].word?.text, 'sin marcar');
});

test('a medicine that is not daily is one line with its last date', () => {
  assert.deepEqual(todayModel(input('care')).footnotes, ['Medicina x: última vez 8 ene']);
  // The year is there when it was another one: "28 dic" in January could be three weeks or a year ago.
  assert.deepEqual(todayModel(withDose(input('care'), 'x', { lastTakenOn: '2026-12-28' })).footnotes, ['Medicina x: última vez 28 dic 2026']);
  assert.deepEqual(todayModel(withDose(input('care'), 'x', { lastTakenOn: null })).footnotes, ['Medicina x: sin fecha anotada']);
  assert.deepEqual(todayModel(withDose(input('care'), 'x', { state: 'TAKEN', lastTakenOn: '2027-01-15' })).footnotes, [
    'Medicina x: última vez hoy',
  ]);
});

// ------------------------------------------------------------------ tiles

test('water says the amount of the doctor as it was recorded, else what is in the bottle, and when something is missing', () => {
  const care = input('care');
  // A level, another drink without its ml or the size of the bottle: the total does not say which.
  assert.deepEqual(tile(todayModel(care), 'Agua'), { title: 'Agua', value: null, note: 'falta una medida' });
  const measured = withToday(care, {
    water: { ...care.summary.today!.water!, closingMl: 500, total: { ml: 1500, status: 'COMPLETE' } },
  });
  assert.deepEqual(tile(todayModel(measured), 'Agua'), { title: 'Agua', value: '1,5\u00a0L', note: 'en la botella: 0,5\u00a0L' });
  // The record does not say whether it is the most or the least.
  const withAmount: Input = {
    ...measured,
    summary: {
      ...measured.summary,
      targets: { ...measured.summary.targets!, payload: { ...measured.summary.targets!.payload, waterMl: 2000 } },
    },
  };
  assert.deepEqual(tile(todayModel(withAmount), 'Agua'), { title: 'Agua', value: '1,5\u00a0L', note: 'según el médico: 2\u00a0L' });
  assert.deepEqual(tile(todayModel(withToday(care, { water: null })), 'Agua'), { title: 'Agua', value: null, note: 'sin datos' });
});

test('urine that was not measured shows the times and no ml', () => {
  const care = input('care');
  const urine = (total: NonNullable<DayView['urine']>['total']) => tile(
    todayModel(withToday(care, { urine: { voids: [], elsewhere: null, total } })), 'Orina',
  );
  assert.deepEqual(tile(todayModel(care), 'Orina'), { title: 'Orina', value: '2 veces', note: 'unos 750 ml' });
  assert.deepEqual(urine({ ml: null, count: 3, status: 'UNMEASURED' }), { title: 'Orina', value: '3 veces', note: 'sin medir' });
  assert.deepEqual(urine({ ml: 750, count: 3, status: 'PARTIAL' }), { title: 'Orina', value: '3 veces', note: '750 ml medidos' });
  assert.deepEqual(urine({ ml: null, count: 1, status: 'PARTIAL' }), { title: 'Orina', value: '1 vez', note: 'sin medir' });
  assert.deepEqual(urine({ ml: null, count: 0, status: 'NO_DATA' }), { title: 'Orina', value: null, note: 'sin datos' });
});

test('pressure shows the newest reading of today and one bar per day of the last seven', () => {
  const care = input('care');
  const pressure = tile(todayModel(care), 'Presión');
  assert.equal(pressure?.value, '121/79');
  assert.deepEqual(pressure?.bars?.map((bar) => bar.slot), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(pressure?.bars?.[0], { slot: 0, on: '2027-01-09', systolic: 121, diastolic: 79 });
  const gap = { ...care, days: care.days.filter((day) => day.date !== '2027-01-11') };
  assert.deepEqual(tile(todayModel(gap), 'Presión')?.bars?.map((bar) => bar.slot), [0, 1, 3, 4, 5, 6]);
  const [morning] = care.summary.today!.bp!;
  const both = withToday(care, {
    bp: [{ ...morning, moment: 'NIGHT', systolic: 130, diastolic: 84 }, morning],
  });
  assert.equal(tile(todayModel(both), 'Presión')?.value, '130/84');
  const bp = (...readings: Partial<PressureReading>[]) => {
    const { value, note } = tile(todayModel(withToday(care, { bp: readings.map((one) => ({ ...morning, ...one })) })), 'Presión')!;
    return [value, note];
  };
  assert.deepEqual(bp({ moment: 'NIGHT', systolic: null }, {}), ['121/79', 'noche: falta un número']);
  assert.deepEqual(bp({ diastolic: null }, { moment: 'NIGHT', systolic: 130, diastolic: 84 }), ['130/84', 'mañana: falta un número']);
  assert.deepEqual(bp({ diastolic: null }), [null, 'falta un número']);
  const missing = tile(todayModel(withToday(care, { bp: null })), 'Presión');
  assert.deepEqual([missing?.value, missing?.note, missing?.bars?.length], [null, 'sin datos', 6]);
  const half = tile(todayModel(withToday(care, { bp: [{ ...morning, diastolic: null }] })), 'Presión');
  assert.deepEqual([half?.value, half?.note], [null, 'falta un número']);
  // The read asks for more days than seven, so that it holds seven in any time zone.
  const older = { ...care.days[0], date: '2027-01-08' };
  assert.equal(tile(todayModel({ ...care, days: [older, ...care.days] }), 'Presión')?.bars?.length, 7);
});

test('the standard screen: its five tiles and nothing of water, urine or limits', () => {
  const model = todayModel(input('standard'));
  assert.deepEqual(titles(model), ['Presión', 'Peso', 'Síntomas', 'Próxima cita', 'Último examen']);
  assert.equal(model.compact, false);
  assert.deepEqual(tile(model, 'Peso'), { title: 'Peso', value: '70,5 kg', note: 'hace 2 días: 70,4 kg' });
  assert.deepEqual(tile(model, 'Síntomas'), { title: 'Síntomas', value: null, note: 'nada anotado' });
  assert.deepEqual(tile(model, 'Próxima cita'), { title: 'Próxima cita', value: '20 ene', note: '9:00, Dr X' });
  assert.deepEqual(tile(model, 'Último examen'), { title: 'Último examen', value: '11 ene', note: '2 resultados' });
  assert.equal(model.missingLimits, null);
  assert.equal(model.pregnancy, null);
});

test('an appointment and a test of another year have it', () => {
  const o = input('standard');
  const { nextAppointment, latestLabs: [lab, ...rest] } = o.summary;
  const model = todayModel({ ...o, summary: {
    ...o.summary,
    nextAppointment: { ...nextAppointment!, payload: { ...nextAppointment!.payload, on: '2028-01-08' } },
    latestLabs: [{ ...lab, payload: { ...lab.payload, takenOn: '2026-12-07' } }, ...rest],
  } });
  assert.deepEqual(['Próxima cita', 'Último examen'].map((title) => tile(model, title)?.value), ['8 ene 2028', '7 dic 2026']);
});

test('a weight is compared with the oldest of these days; without one today the newest shows', () => {
  const o = input('standard');
  const weighed = (date: string, weightG: number): DayView => ({ ...o.days[0], date, weightG });
  const days = [weighed('2027-01-10', 71000), weighed('2027-01-14', 70600)];
  assert.equal(tile(todayModel({ ...o, days }), 'Peso')?.note, 'hace 5 días: 71 kg');
  assert.deepEqual(tile(todayModel({ ...withToday(o, { weightG: null }), days }), 'Peso'), {
    title: 'Peso', value: null, note: 'ayer: 70,6 kg',
  });
});

test('the standard tiles say what is missing in words', () => {
  const o = input('standard');
  const model = todayModel({
    ...withToday(o, { weightG: null, symptoms: { flags: ['DIZZINESS', 'NAUSEA'], text: 'Un momento' } }),
    summary: {
      ...withToday(o, { weightG: null, symptoms: { flags: ['DIZZINESS', 'NAUSEA'], text: 'Un momento' } }).summary,
      nextAppointment: null, latestLabs: [],
    },
  });
  assert.deepEqual(tile(model, 'Peso'), { title: 'Peso', value: null, note: 'hace 2 días: 70,4 kg' });
  assert.equal(tile(model, 'Síntomas')?.value, 'Mareo, náuseas. Un momento');
  assert.deepEqual(tile(model, 'Próxima cita'), { title: 'Próxima cita', value: null, note: 'sin cita anotada' });
  assert.deepEqual(tile(model, 'Último examen'), { title: 'Último examen', value: null, note: 'sin exámenes' });
});

test('the tiles follow the sections, whatever the profile is called', () => {
  const care = todayModel(input('care'));
  assert.deepEqual(titles(care), ['Agua', 'Orina', 'Presión']);
  assert.equal(care.compact, true);
  const nothingSaved = withToday(input('care'), { water: null, urine: null });
  assert.deepEqual(titles(todayModel(withSections(nothingSaved, ['WATER']))), ['Agua', 'Presión']);
  assert.deepEqual(titles(todayModel(withSections(nothingSaved, []))), [
    'Presión', 'Peso', 'Síntomas', 'Próxima cita', 'Último examen',
  ]);
  assert.deepEqual(titles(todayModel(withSections(input('standard'), ['URINE']))), ['Orina', 'Presión']);
});

test('a section that is off still shows what was saved that day', () => {
  const { water, urine } = input('care').summary.today!;
  const model = todayModel(withToday(input('standard'), { water, urine }));
  assert.deepEqual(titles(model), ['Presión', 'Peso', 'Síntomas', 'Próxima cita', 'Último examen', 'Agua', 'Orina']);
});

test('water or urine that was saved without anything in it is not a tile of the standard screen', () => {
  const { water, urine } = input('care').summary.today!;
  const model = todayModel(withToday(input('standard'), {
    water: { ...water!, openingMl: null, total: { ml: null, status: 'NO_DATA' } },
    urine: { ...urine!, voids: [], total: { ml: null, count: 0, status: 'NO_DATA' } },
  }));
  assert.deepEqual(titles(model), ['Presión', 'Peso', 'Síntomas', 'Próxima cita', 'Último examen']);
});

test('where water or urine is followed, the weight and the symptoms of the day are one line', () => {
  const care = input('care');
  assert.equal(todayModel(care).alsoToday, 'Peso 70,5 kg');
  const line = (weightG: number | null, symptoms: DayView['symptoms']) => (
    todayModel(withToday(care, { weightG, symptoms })).alsoToday
  );
  assert.equal(line(70500, { flags: ['SWELLING'], text: '' }), 'Peso 70,5 kg · hinchazón');
  assert.equal(line(null, { flags: ['DIZZINESS', 'NAUSEA'], text: 'Un momento' }), 'Mareo, náuseas · Un momento');
  // Breathlessness is a warning at the top of the screen.
  assert.equal(line(null, { flags: ['BREATHLESSNESS'], text: '' }), null);
  assert.equal(line(null, null), null);
  // The standard screen has a tile for each.
  assert.equal(todayModel(input('standard')).alsoToday, null);
});

test('missing limits are one line that names them, as the service counts them', () => {
  assert.equal(todayModel(input('care')).missingLimits, 'Falta 1 dato del médico: agua');
  const care = input('care');
  assert.equal(
    todayModel({ ...care, summary: { ...care.summary, missingLimits: ['BP', 'WATER'] } }).missingLimits,
    'Faltan 2 datos del médico: presión y agua',
  );
});

test('pregnancy is the standard screen with the weeks and the due date on top', () => {
  const o = input('pregnancy');
  const model = todayModel(o);
  assert.deepEqual(model.pregnancy, { weeks: '24 semanas', dueDate: '7 may 2027' });
  assert.deepEqual({ ...model, pregnancy: null }, todayModel(input('standard')));
  const profile = (change: Partial<HealthSummary['profile']>) => todayModel(
    { ...o, summary: { ...o.summary, profile: { ...o.summary.profile, ...change } } },
  ).pregnancy;
  assert.equal(profile({ dueDate: null, weeks: null }), null);
  assert.deepEqual(profile({ weeks: null }), { weeks: null, dueDate: '7 may 2027' });
  assert.deepEqual(profile({ weeks: 1 }), { weeks: '1 semana', dueDate: '7 may 2027' });
});

// ------------------------------------------------------------------ warnings

const alertsOf = (o: Input) => urgentAlerts(o.summary, o.days);
const pressureDay = (day: DayView, systolic: number, diastolic: number): DayView => ({
  ...day,
  bp: [{ moment: 'MORNING', systolic, diastolic, pulse: 70, time: '08:10' }],
  alerts: [{ code: 'CALL_DOCTOR', field: 'bp.MORNING' }],
});

test('a lab result beyond the limit of the doctor asks to call', () => {
  assert.deepEqual(alertsOf(input('care')), [
    { code: 'CALL_DOCTOR', text: 'Potasio 5,9 del 11 ene: llama al médico', when: '2027-01-11' },
  ]);
  assert.deepEqual(alertsOf(input('standard')), []);
});

test('the most serious warning is first: breathlessness, then today, then yesterday, then the tests', () => {
  const care = input('care');
  const yesterday = pressureDay(care.days.find((day) => day.date === '2027-01-14')!, 162, 101);
  const older = pressureDay(care.days.find((day) => day.date === '2027-01-13')!, 170, 102);
  const today: DayView = {
    ...pressureDay(care.summary.today!, 160, 100),
    alerts: [{ code: 'CALL_DOCTOR', field: 'bp.MORNING' }, { code: 'CALL_NOW', field: 'symptoms' }],
  };
  const alerts = alertsOf({ ...withToday(care, today), days: [older, yesterday, today] });
  assert.deepEqual(alerts.map(({ code, text, when }) => [code, text, when]), [
    ['CALL_NOW', 'Falta de aire: llama al médico o a emergencias ahora', 'today'],
    ['CALL_DOCTOR', 'Presión 160/100: llama al médico', 'today'],
    ['CALL_DOCTOR', 'Presión 162/101 ayer: llama al médico', 'yesterday'],
    ['CALL_DOCTOR', 'Potasio 5,9 del 11 ene: llama al médico', '2027-01-11'],
  ]);
});

const withCalls = (o: Input, ...calls: Partial<OpenLabCall>[]): Input => ({
  ...o, summary: { ...o.summary, openLabCalls: calls.map((call) => ({ ...o.summary.openLabCalls[0], ...call })) },
});
const textsOf = (o: Input) => alertsOf(o).map((alert) => alert.text);

test('the service says which results are still to call about, also from a report the summary does not carry', () => {
  const care = input('care');
  const old = withCalls(care, { key: 'older than the newest', takenOn: '2027-01-02', valueText: '6,1' });
  assert.ok(old.summary.latestLabs.every((lab) => lab.key !== 'older than the newest'));
  assert.deepEqual(textsOf(old), ['Potasio 6,1 del 2 ene: llama al médico']);
  assert.deepEqual(
    textsOf(withCalls(care, { takenOn: '2027-01-15' }, { takenOn: '2027-01-14', test: 'SODIUM', valueText: '155' }, {})),
    ['Potasio 5,9: llama al médico', 'Sodio 155 ayer: llama al médico', 'Potasio 5,9 del 11 ene: llama al médico'],
  );
  // A name the laboratory printed is the one the family reads on the paper.
  assert.deepEqual(textsOf(withCalls(care, { label: 'Potasio en suero' })), ['Potasio en suero 5,9 del 11 ene: llama al médico']);
});

test('a newest report warns of nothing by itself: a call that is settled, or for the specialist only, is not in the list', () => {
  const settled = withCalls(input('care'));
  const codes = settled.summary.latestLabs.flatMap((lab) => lab.alerts.map((alert) => alert.code));
  assert.deepEqual(codes.sort(), ['ASK_SPECIALIST', 'CALL_DOCTOR']);
  assert.deepEqual(alertsOf(settled), []);
});

test('a warning about a test of another year shows the year', () => {
  const from = (takenOn: string, change: Partial<HealthSummary> = {}) => {
    const o = withCalls(input('care'), { takenOn });
    return textsOf({ ...o, summary: { ...o.summary, ...change } });
  };
  assert.deepEqual(from('2026-12-28'), ['Potasio 5,9 del 28 dic 2026: llama al médico']);
  assert.deepEqual(from('2027-01-02'), ['Potasio 5,9 del 2 ene: llama al médico']);
  // Without settings nobody knows which day it is for the person, so the year is always there.
  assert.deepEqual(from('2027-01-02', { settings: null, today: null }), ['Potasio 5,9 del 2 ene 2027: llama al médico']);
});

test('two results that give the same sentence are one warning', () => {
  const care = input('care');
  // The same sheet saved twice, and one value printed in two equivalent units.
  const twice = withCalls(care, {}, { key: 'the same sheet again' }, { unit: 'mEq/L' }, { valueText: '6,1' });
  assert.deepEqual(textsOf(twice), ['Potasio 5,9 del 11 ene: llama al médico', 'Potasio 6,1 del 11 ene: llama al médico']);
});

test('the profile never changes what warns, and a person without settings is warned too', () => {
  const care = input('care');
  const expected = alertsOf(care);
  const standard = { ...care.summary, profile: input('standard').summary.profile };
  assert.deepEqual(urgentAlerts(standard, care.days), expected);
  const unset = urgentAlerts({ ...care.summary, settings: null, today: null }, []);
  assert.deepEqual(unset.map(({ code, when }) => ({ code, when })), expected.map(({ code, when }) => ({ code, when })));
});

// ------------------------------------------------------------------ what the page shows

test('the read asks for the last seven days in any time zone, before that zone is known', () => {
  assert.deepEqual(readRange(new Date('2027-01-15T23:59:00Z')), { start: '2027-01-08', end: '2027-01-16' });
  assert.deepEqual(readRange(new Date('2027-01-01T00:00:00Z')), { start: '2026-12-25', end: '2027-01-02' });
});

test('the page shows the day, says when nothing is set up, and maps every failure', () => {
  const care = input('care');
  const ready = EnvelopeFactory.ready(care.summary, 'LIVE');
  const days = EnvelopeFactory.ready(care.days, 'LIVE');
  const shown = todayState(ready, days, NOW);
  assert.equal(shown.kind, 'TODAY');
  assert.equal(weekKnown(care.summary, days), true);

  // Without settings the service refuses the days: that is a Salud without a start, not an error.
  const refused = EnvelopeFactory.error<DayView[]>('INVALID_RESPONSE', 'LIVE');
  const nobody = (kept: Partial<HealthSummary>): HealthSummary => ({
    ...care.summary, settings: null, today: null, latestLabs: [], openLabCalls: [], latestNotes: [], targets: null, nextAppointment: null, ...kept,
  });
  const kindOf = (kept: Partial<HealthSummary>) => todayState(EnvelopeFactory.ready(nobody(kept), 'LIVE'), refused, NOW).kind;
  assert.equal(kindOf({}), 'EMPTY');
  assert.equal(weekKnown(nobody({}), refused), true);
  // Something is there already, so "nothing yet" would be false.
  for (const one of ['latestLabs', 'latestNotes', 'targets', 'nextAppointment'] as const) {
    assert.equal(kindOf({ [one]: care.summary[one] }), 'NOT_SET_UP', one);
  }

  // The day still shows when only the week failed, and the page knows that it did.
  const failed = EnvelopeFactory.error<DayView[]>('SERVICE_UNAVAILABLE', 'LIVE');
  assert.equal(todayState(ready, failed, NOW).kind, 'TODAY');
  assert.equal(weekKnown(care.summary, failed), false);

  const failure = (code: Parameters<typeof EnvelopeFactory.error>[0]) => (
    todayState(EnvelopeFactory.error(code, 'LIVE'), days, NOW).kind
  );
  assert.equal(failure('ACCESS_DENIED'), 'DENIED');
  assert.equal(failure('SESSION_INVALID'), 'SESSION');
  assert.equal(failure('SERVICE_UNAVAILABLE'), 'UNAVAILABLE');
  assert.equal(failure('INVALID_RESPONSE'), 'INVALID');
});

test('the log line says when the last days are missing', () => {
  assert.equal(outcomeWord('TODAY', true), 'TODAY');
  assert.equal(outcomeWord('TODAY', false), 'TODAY_WITHOUT_WEEK');
});

test('a record that could not be read is a failure, and one that was read is not', () => {
  assert.equal(summaryFailure(EnvelopeFactory.ready(input('care').summary, 'LIVE')), null);
  assert.equal(summaryFailure(EnvelopeFactory.error('ACCESS_DENIED', 'LIVE')), 'DENIED');
  assert.equal(summaryFailure(EnvelopeFactory.error('SERVICE_UNAVAILABLE', 'LIVE')), 'UNAVAILABLE');
});

test('the screen names the day it is about and when it was read, on the clock of the person', () => {
  const { summary } = input('care');
  assert.equal(readLine(summary, NOW), '15 ene, leído 2:20 p. m.');
  assert.equal(readLine({ ...summary, settings: null, today: null }, NOW), null);
});

test('"Guardado" is about the version that was just saved, at the time of the person', () => {
  const saved = { version: 3, savedAt: '2027-01-15T18:15:40Z' };
  assert.equal(savedNote(saved, '3', 'America/Bogota'), 'Guardado a la 1:15 p. m.');
  assert.equal(savedNote({ ...saved, savedAt: '2027-01-15T13:40:00Z' }, '3', 'America/Bogota'), 'Guardado a las 8:40');
  for (const other of ['2', '03', '', 'x', undefined, ['3', '3']]) assert.equal(savedNote(saved, other, 'America/Bogota'), null);
  assert.equal(savedNote({ version: 0, savedAt: null }, '0', 'America/Bogota'), null);
});
