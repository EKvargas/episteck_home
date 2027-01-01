import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { DayView, DoseRow, HealthSummary } from '../../../integration/health/health-contract.ts';
import { parseDay, parseDays, parseSummary } from '../../../integration/health/health-parsers.ts';
import { EnvelopeFactory } from '../../../integration/state/DataEnvelope.ts';
import { askedDays, daysModel, daysState, pastDayModel, weekLabel, type DayTile } from './days-model.ts';
import { urgentAlerts, type UrgentAlert } from './today-model.ts';

type Name = 'standard' | 'pregnancy' | 'care';
const people = JSON.parse(
  readFileSync(new URL('../../../../test-support/health-fixture.json', import.meta.url), 'utf8'),
) as Record<Name, { summary: unknown; days: unknown }> & { added: { yesterday: unknown } };
const input = (name: Name): { summary: HealthSummary; days: DayView[] } => (
  { summary: parseSummary(people[name].summary)!, days: parseDays(people[name].days)! }
);

const TODAY = '2027-01-15';
const NOW = new Date('2027-01-15T19:20:00Z');
const care = input('care');
const dayOf = (date: string, change: Partial<DayView> = {}): DayView => (
  { ...care.days.find((day) => day.date === date)!, ...change }
);
const HIGH: Partial<DayView> = {
  bp: [{ moment: 'MORNING', systolic: 162, diastolic: 101, pulse: 70, time: '08:10' }],
  alerts: [{ code: 'CALL_DOCTOR', field: 'bp.MORNING' }],
};
/** Breathless, and with a pressure beyond the limit. */
const BREATHLESS: Partial<DayView> = { ...HIGH, alerts: [...HIGH.alerts!, { code: 'CALL_NOW', field: 'symptoms' }] };
const word = (tile: DayTile) => (tile.state === 'NO_DATA' ? 'sin datos' : [tile.pills, tile.unmarked].filter(Boolean).join(', '));

// ------------------------------------------------------------------ the week

test('a week is seven days that end today, each with its taken pills', () => {
  const tiles = daysModel(care.days, TODAY);
  assert.deepEqual(tiles.map((tile) => tile.date), [
    '2027-01-09', '2027-01-10', '2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', TODAY,
  ]);
  assert.deepEqual(tiles.map((tile) => tile.name), [
    'Sáb 9 ene', 'Dom 10 ene', 'Lun 11 ene', 'Mar 12 ene', 'Mié 13 ene', 'Jue 14 ene', 'Vie 15 ene',
  ]);
  assert.deepEqual(tiles.map((tile) => tile.isToday), [false, false, false, false, false, false, true]);
  assert.deepEqual(tiles.map(word), [
    '9 de 9 pastillas', '8 de 9 pastillas, 1 sin marcar', '9 de 9 pastillas', '9 de 9 pastillas', '8 de 9, 1 no tomada',
    // Today is not over: what nobody marked yet may still come.
    '8 de 9 pastillas, 1 sin marcar', '3 de 9 pastillas',
  ]);
});

test('a day nobody saved is "sin datos", never a day without pills taken', () => {
  const tiles = daysModel([dayOf('2027-01-12')], TODAY);
  assert.deepEqual(tiles.map((tile) => tile.state), [
    'NO_DATA', 'NO_DATA', 'NO_DATA', 'SAVED', 'NO_DATA', 'NO_DATA', 'NO_DATA',
  ]);
  assert.deepEqual(daysModel([], TODAY).map(word), Array(7).fill('sin datos'));
});

test('a saved day without marks, without daily pills or without a list never says 0', () => {
  const blank = dayOf('2027-01-14');
  const unmarked = blank.doses.map((dose) => ({ ...dose, state: 'UNMARKED' as const, time: null }));
  const of = (day: DayView) => word(daysModel([day], TODAY)[5]);
  assert.equal(of({ ...blank, doses: unmarked }), '9 pastillas sin marcar');
  assert.equal(of({ ...blank, doses: unmarked.slice(0, 1) }), '1 pastilla sin marcar');
  assert.equal(of({ ...blank, doses: [] }), 'sin pastillas en la lista');
  assert.equal(of({ ...blank, doses: blank.doses.filter((dose) => dose.moment === 'NOT_DAILY') }), 'sin pastillas en la lista');
  // Only what somebody marked is known: none taken because each one was skipped.
  assert.equal(of({ ...blank, doses: unmarked.slice(0, 2).map((dose) => ({ ...dose, state: 'SKIPPED' as const })) }), 'no tomó 2 de 2 pastillas');
  // Somebody decided it, so it is not "sin marcar", and "7 de 9" alone would hide it.
  const some = (...states: DoseRow['state'][]) => of({ ...blank, doses: states.map((state) => ({ ...unmarked[0], state })) });
  assert.equal(some('TAKEN', 'SKIPPED', 'SKIPPED', 'UNMARKED'), '1 de 4, 2 no tomadas, 1 sin marcar');
});

test('a pill that left the list and one that is not daily do not count', () => {
  const day = dayOf('2027-01-12');
  const doses = [...day.doses, { ...day.doses[0], itemId: 'old', stopped: true }];
  assert.equal(word(daysModel([{ ...day, doses }], TODAY)[3]), '9 de 9 pastillas');
});

test('a day with a value to call about says what it was and what to do', () => {
  const warning = (change: Partial<DayView>, date = '2027-01-12') => {
    const tile = daysModel([dayOf(date, change)], TODAY).find((one) => one.date === date)!;
    return tile.state === 'SAVED' ? tile.warning : undefined;
  };
  assert.equal(warning({}), null);
  assert.equal(warning(HIGH), 'Presión 162/101: llama al médico');
  // "Ahora" and emergencies are for today and yesterday. Of an older day it asks for the doctor, and still goes first.
  for (const date of [TODAY, '2027-01-14']) {
    assert.equal(warning(BREATHLESS, date), 'Falta de aire: llama al médico o a emergencias ahora');
  }
  for (const date of ['2027-01-13', '2027-01-09']) assert.equal(warning(BREATHLESS, date), 'Falta de aire: llama al médico');
  // The alerts are the ones of the service: a high number alone is no warning here.
  assert.equal(warning({ ...HIGH, alerts: [] }), null);
});

test('an earlier week ends seven days before the next one, and none of it is today', () => {
  const tiles = daysModel(care.days, TODAY, 1);
  assert.deepEqual([tiles[0].date, tiles[6].date], ['2027-01-02', '2027-01-08']);
  assert.ok(tiles.every((tile) => !tile.isToday && tile.state === 'NO_DATA'));
  assert.equal(daysModel(care.days, TODAY, 3)[6].date, '2026-12-25');
});

test('the name of a week has the month once, and the year when it is another one', () => {
  assert.equal(weekLabel('2027-01-09', '2027-01-15', TODAY), '9 a 15 ene');
  assert.equal(weekLabel('2027-01-30', '2027-02-05', '2027-02-05'), '30 ene a 5 feb');
  assert.equal(weekLabel('2026-12-26', '2027-01-01', TODAY), '26 dic 2026 a 1 ene');
  assert.equal(weekLabel('2026-12-19', '2026-12-25', TODAY), '19 a 25 dic 2026');
});

// ------------------------------------------------------------------ a past day

const past = (date: string, change: Partial<DayView> = {}, name: Name = 'care') => {
  const { summary, days } = input(name);
  return pastDayModel({ summary, day: { ...days.find((one) => one.date === date)!, ...change }, days });
};
const tileOf = (model: ReturnType<typeof past>, title: string) => model.tiles.find((tile) => tile.title === title);

test('a past day has the layout of Hoy and nothing in it is about now', () => {
  for (const day of care.days.slice(0, -1)) {
    const model = past(day.date);
    assert.equal(model.now, null);
    assert.ok(model.moments.every((moment) => moment.state === 'DONE' || moment.state === 'UNMARKED'));
    assert.doesNotMatch(JSON.stringify(model), /ahora|toca|más tarde|hoy|ayer|botella|\bVan?\b/i);
  }
  assert.deepEqual(past('2027-01-14').moments.map((moment) => moment.word.text), [
    'sin marcar', 'tomada', 'tomada', 'tomada', 'tomada', 'tomadas',
  ]);
});

test('nothing on a day before yesterday is about now, its warnings included', () => {
  const older = care.days.map((day) => day.date).filter((date) => date < '2027-01-14');
  assert.equal(older.length, 5);
  for (const dia of older) {
    const state = stateOf({ dia }, [dayOf(dia, BREATHLESS)]);
    assert.ok(state.kind === 'DAY');
    assert.deepEqual(state.warnings.map((one) => [one.code, one.text]), [
      ['CALL_DOCTOR', `Falta de aire del ${Number(dia.slice(8))} ene: llama al médico`],
      ['CALL_DOCTOR', `Presión 162/101 del ${Number(dia.slice(8))} ene: llama al médico`],
    ]);
    assert.doesNotMatch(JSON.stringify([state, daysModel([dayOf(dia, BREATHLESS)], TODAY)]), /ahora|emergencia|CALL_NOW/i);
  }
  const yesterday = stateOf({ dia: '2027-01-14' }, [dayOf('2027-01-14', BREATHLESS)]);
  assert.deepEqual(yesterday.kind === 'DAY' && yesterday.warnings.map((one) => [one.code, one.text]), [
    ['CALL_NOW', 'Falta de aire ayer: llama al médico o a emergencias ahora'], ['CALL_DOCTOR', 'Presión 162/101 ayer: llama al médico'],
  ]);
});

test('the first line of a past day counts what was taken, and a pill without a mark is "sin marcar"', () => {
  const model = past('2027-01-14');
  assert.equal(model.verdict, '8 de 9 pastillas tomadas.');
  assert.deepEqual([model.notes, model.footnotes], [[], ['Sin marcar: Pastilla c']]);
  assert.deepEqual(model.moments[0].pills.map((pill) => pill.word?.text), ['tomada', 'tomada', 'sin marcar']);
  assert.equal(past('2027-01-13').verdict, '8 de 9 pastillas tomadas.');
  assert.deepEqual(past('2027-01-13').footnotes, []);
  const unmarked = care.days[0].doses.map((dose) => ({ ...dose, state: 'UNMARKED' as const, time: null }));
  assert.equal(past('2027-01-14', { doses: unmarked }).verdict, '9 pastillas sin marcar.');
  assert.deepEqual(past('2027-01-14', { doses: unmarked }).footnotes, []);
  const oneSkipped = unmarked.map((dose, index) => (index === 0 ? { ...dose, state: 'SKIPPED' as const } : dose));
  assert.equal(past('2027-01-14', { doses: oneSkipped }).verdict, 'No tomó 1 de 9 pastillas.');
  assert.equal(past('2027-01-14', { doses: [] }).verdict, 'Ese día no había pastillas de todos los días en la lista.');
});

test('a past day without the times of the moments says the same', () => {
  const { summary, days } = input('care');
  const settings = { ...summary.settings!, payload: { ...summary.settings!.payload, momentTimes: null } };
  const day = days.find((one) => one.date === '2027-01-14')!;
  assert.deepEqual(pastDayModel({ summary: { ...summary, settings }, day, days }), past('2027-01-14'));
});

test('a list that changed that day says so about that day, and never tells to give a pill now', () => {
  const day = dayOf('2027-01-14');
  const lunch = day.doses.find((dose) => dose.moment === 'LUNCH')!;
  const model = past('2027-01-14', {
    doses: [
      { ...lunch, state: 'TAKEN', time: '13:10', stopped: true, inCurrentPlan: false },
      ...day.doses.map((dose) => (dose === lunch ? { ...lunch, itemId: 'e2', dose: '2 tabletas', state: 'UNMARKED' as const, time: null } : dose)),
    ],
    planChanged: true,
  });
  assert.deepEqual(model.changes, [
    // The same medicine is in the list with another dose, so the name alone would call that one gone.
    { name: 'Pastilla e 1 tableta', text: 'ya no está en la lista. Ese día: tomada 1:10 p. m.' },
    { name: 'La lista de pastillas cambió ese día', text: null },
  ]);
  assert.doesNotMatch(JSON.stringify(model), /Pregunta antes|Llamar antes/);
});

test('a pill that came into the list after the day was saved is never called gone', () => {
  const day = parseDay(people.added.yesterday)!;
  const [{ inCurrentPlan, ...added }] = day.otherPills;
  const row = { ...added, missedInstruction: null, stopped: true, lastTakenOn: null };
  const changes = (change: Partial<DayView['doses'][number]>) => pastDayModel({
    summary: care.summary, days: care.days,
    day: { ...day, doses: [{ ...row, inCurrentPlan, state: 'TAKEN', time: '22:05', ...change }, ...day.doses], otherPills: [] },
  }).changes[0];
  assert.deepEqual(changes({}), { name: 'Pastilla n', text: 'entró en la lista después. Ese día: tomada 10:05 p. m.' });
  assert.deepEqual(changes({ state: 'SKIPPED', time: null }), { name: 'Pastilla n', text: 'entró en la lista después. Ese día: no la tomó.' });
  assert.deepEqual(changes({ inCurrentPlan: false }), { name: 'Pastilla n', text: 'ya no está en la lista. Ese día: tomada 10:05 p. m.' });
  // The day keeps the list it was saved with, and its count.
  assert.equal(pastDayModel({ summary: care.summary, days: care.days, day }).verdict, '8 de 9 pastillas tomadas.');
});

test('a moment that a pill got after the day was saved, or lost, is named', () => {
  const day = dayOf('2027-01-14');
  const c = day.doses.find((dose) => dose.itemId === 'c')!;
  const midday = { ...c, itemId: 'c2', moment: 'MIDDAY', state: 'TAKEN', time: '12:05', stopped: true } as const;
  const changes = (doses: DayView['doses'], change: Partial<DayView> = {}) => (
    past('2027-01-14', { doses, ...change }).changes.map(({ name, text }) => `${name} ${text}`)
  );
  assert.deepEqual(changes([midday, ...day.doses]), ['Pastilla c 1 tableta, mediodía: entró en la lista después. Ese día: tomada 12:05 p. m.']);
  const gone = { ...midday, inCurrentPlan: false };
  assert.deepEqual(changes([gone, ...day.doses]), ['Pastilla c 1 tableta, mediodía: ya no está en la lista. Ese día: tomada 12:05 p. m.']);
  // Nor does the line of the ones without a mark leave open which one it means.
  assert.deepEqual(past('2027-01-14', { doses: [gone, ...day.doses] }).footnotes, ['Sin marcar: Pastilla c (desayuno)']);
  // The list of now has it at dinner, which the list of that day did not have and nobody marked.
  const { itemId, name, dose } = c;
  assert.deepEqual(changes([gone], { otherPills: [{ itemId, name, dose, moment: 'DINNER', inCurrentPlan: true }] }), [
    'Pastilla c 1 tableta, mediodía: ya no está en la lista. Ese día: tomada 12:05 p. m.',
  ]);
});

test('a medicine that is not daily shows only when it was marked that day', () => {
  assert.deepEqual(past('2027-01-12').footnotes, []);
  const taken = dayOf('2027-01-12').doses.map((dose) => (
    dose.moment === 'NOT_DAILY' ? { ...dose, state: 'TAKEN' as const, time: '09:00' } : dose
  ));
  assert.deepEqual(past('2027-01-12', { doses: taken }).footnotes, ['Medicina x: tomada 9:00']);
});

test('the tiles are of that day: no amount of the doctor, nothing about the bottle, no next appointment and no newest test', () => {
  const model = past('2027-01-13');
  assert.deepEqual(model.tiles.map((tile) => tile.title), ['Agua', 'Orina', 'Presión']);
  assert.deepEqual(tileOf(model, 'Agua'), { title: 'Agua', value: '1,5\u00a0L', note: null });
  assert.equal(tileOf(model, 'Presión')!.value, '118/77');
  // The bars are the days up to that one.
  assert.deepEqual(tileOf(model, 'Presión')!.bars!.map((bar) => [bar.slot, bar.on]), [
    [2, '2027-01-09'], [3, '2027-01-10'], [4, '2027-01-11'], [5, '2027-01-12'], [6, '2027-01-13'],
  ]);
  const standard = past('2027-01-13', {}, 'standard');
  assert.deepEqual(standard.tiles.map((tile) => [tile.title, tile.value]), [
    ['Presión', '119/78'], ['Peso', '70,4 kg'], ['Síntomas', null],
  ]);
  assert.deepEqual(tileOf(past('2027-01-14', {}, 'standard'), 'Peso'), { title: 'Peso', value: null, note: 'sin datos' });
  assert.equal(past('2027-01-14').alsoToday, 'Hinchazón, mareo · Por la tarde');
  assert.equal(past('2027-01-14').missingLimits, 'Falta 1 dato del médico: agua');
  assert.equal(past('2027-01-13', {}, 'pregnancy').pregnancy, null);
});

// ------------------------------------------------------------------ what the address asks for

const asked = (params: Record<string, string | string[] | undefined>) => askedDays(params, NOW);

test('without a choice the days of the banner are enough; a week or a day before has its own read', () => {
  assert.deepEqual(asked({}), { kind: 'WEEK', back: 0, range: null });
  // The time zone of the person is not known yet, so one day more on each side.
  assert.deepEqual(asked({ semana: '1' }), { kind: 'WEEK', back: 1, range: { start: '2027-01-01', end: '2027-01-09' } });
  assert.deepEqual(asked({ semana: '12' }), { kind: 'WEEK', back: 12, range: { start: '2026-10-16', end: '2026-10-24' } });
  assert.deepEqual(asked({ dia: '2027-01-13' }), { kind: 'DAY', date: '2027-01-13', part: 'DAY', range: { start: '2027-01-05', end: '2027-01-13' } });
  assert.deepEqual(asked({ dia: '2027-01-13', semana: '4' }), asked({ dia: '2027-01-13' }));
});

test('an address that is not a week or a day until today shows this week', () => {
  const plain = asked({});
  for (const dia of [
    '', 'ayer', '2027-1-13', '2027-02-30', '2026-13-01', '2027-01-13T00:00', ' 2027-01-13', '2027-01-13\n', '2027-01-17',
    '2099-01-01', '0001-01-01', '1999-01-01', ['2027-01-13', '2027-01-12'],
  ]) assert.deepEqual(asked({ dia }), plain, JSON.stringify(dia));
  for (const semana of ['', '0', '-1', '01', '1.5', '1e2', ' 1', '521', '99999', 'x', ['1', '2']]) {
    assert.deepEqual(asked({ semana }), plain, JSON.stringify(semana));
  }
});

const stateOf = (params: Parameters<typeof asked>[0], days = care.days, summary = care.summary, onTop: UrgentAlert[] = []) => (
  daysState(summary, EnvelopeFactory.ready(days, 'LIVE'), asked(params), onTop)
);

test('the week, an earlier one, a day with a record and one without', () => {
  const week = stateOf({});
  assert.equal(week.kind, 'WEEK');
  assert.deepEqual(week.kind === 'WEEK' && [week.back, week.label, week.tiles.length], [0, '9 a 15 ene', 7]);
  const earlier = stateOf({ semana: '1' });
  assert.deepEqual(earlier.kind === 'WEEK' && [earlier.back, earlier.label], [1, '2 a 8 ene']);
  const day = stateOf({ dia: '2027-01-13' });
  assert.deepEqual(day.kind === 'DAY' && [day.date, day.name, day.back, day.saved.savedByName], ['2027-01-13', 'Mié 13 ene', 0, 'Luz']);
  // The week that holds the day is where its way back goes.
  const none = stateOf({ dia: '2027-01-08' });
  assert.deepEqual(none, { kind: 'DAY_NO_DATA', date: '2027-01-08', name: 'Vie 8 ene', back: 1, canFill: true });
  const oldest = stateOf({ dia: '2027-01-02' });
  assert.equal(oldest.kind === 'DAY_NO_DATA' && oldest.back, 1);
});

test('a past day, with a record or without, has the form only for somebody who may write', () => {
  for (const [mayWrite, mayManage] of [[true, true], [true, false], [false, true], [false, false]]) {
    const summary = { ...care.summary, mayWrite, mayManage };
    const saved = stateOf({ dia: '2027-01-13' }, care.days, summary);
    const full = stateOf({ dia: '2027-01-13' });
    assert.ok(saved.kind === 'DAY' && full.kind === 'DAY');
    assert.equal(full.model.canFill, true);
    assert.deepEqual(saved, { ...full, model: { ...full.model, canFill: mayWrite } });
    const none = stateOf({ dia: '2027-01-08' }, care.days, summary);
    assert.deepEqual(none, { ...stateOf({ dia: '2027-01-08' }), canFill: mayWrite });
  }
});

test('the address of the day after today shows this week', () => {
  // It has begun somewhere, but not where the person lives.
  assert.equal(stateOf({ dia: '2027-01-16' }).kind, 'WEEK');
  assert.equal(stateOf({ dia: '2027-01-14' }).kind, 'DAY');
  // It can have begun there and not yet in UTC, and the other way round. What was read holds this whole week in both.
  for (const now of ['2027-01-15T02:00:00Z', '2027-01-15T22:00:00Z', '2027-01-16T02:00:00Z']) {
    const { kind, range } = askedDays({ dia: '2027-01-16' }, new Date(now));
    assert.equal(kind, 'DAY');
    assert.ok(range!.start <= daysModel([], '2027-01-14')[0].date);
  }
});

test('the four meals are there by name with their whole text, when somebody noted one that day', () => {
  const noted = { BREAKFAST: 'Pan y queso', DINNER: 'Sopa.\nY fruta.' };
  const rows = [
    { name: 'Desayuno', text: 'Pan y queso' }, { name: 'Almuerzo', text: null }, { name: 'Cena', text: 'Sopa.\nY fruta.' }, { name: 'Algo más', text: null },
  ];
  const days = [dayOf('2027-01-13', { meals: noted }), dayOf('2027-01-12', { meals: null }), dayOf('2027-01-11', { meals: { OTHER: ' ' } })];
  // Whoever may only look and a profile without that section read it too.
  for (const summary of [care.summary, { ...care.summary, mayWrite: false, mayManage: false }, { ...care.summary, profile: { ...care.summary.profile, sections: [] } }]) {
    const day = stateOf({ dia: '2027-01-13' }, days, summary);
    assert.equal(day.kind === 'DAY' && day.hasMeals, true);
    const eaten = stateOf({ dia: '2027-01-13', parte: 'comidas' }, days, summary);
    assert.ok(eaten.kind === 'MEALS');
    assert.deepEqual([eaten.meals, eaten.name, eaten.back, eaten.isToday, eaten.canFill], [rows, 'Mié 13 ene', 0, false, summary.mayWrite]);
  }
  // Without one there is no such part, and its address shows the day.
  for (const dia of ['2027-01-12', '2027-01-11']) {
    const day = stateOf({ dia, parte: 'comidas' }, days);
    assert.equal(day.kind === 'DAY' && !day.hasMeals, true);
  }
});

test('the page of today has only what was eaten: the rest of it is Hoy', () => {
  const today = stateOf({ dia: TODAY });
  assert.ok(today.kind === 'MEALS');
  assert.deepEqual([today.name, today.isToday, today.meals[0]], ['Vie 15 ene, hoy', true, { name: 'Desayuno', text: 'Pan' }]);
  // It came with the summary, so it is there also when the days could not be read.
  const failed = EnvelopeFactory.error<DayView[]>('SERVICE_UNAVAILABLE', 'LIVE');
  assert.equal(daysState(care.summary, failed, asked({ dia: TODAY }), []).kind, 'MEALS');
  const unnoted = { ...care.summary, today: { ...care.summary.today!, meals: null } };
  assert.equal(stateOf({ dia: TODAY, parte: 'comidas' }, care.days, unnoted).kind, 'WEEK');
});

test('days that could not be read are said, and a person without a time zone has no days', () => {
  const failed = EnvelopeFactory.error<DayView[]>('SERVICE_UNAVAILABLE', 'LIVE');
  assert.deepEqual(daysState(care.summary, failed, asked({}), []), { kind: 'UNREADABLE', back: 0 });
  assert.deepEqual(daysState(care.summary, failed, asked({ semana: '2' }), []), { kind: 'UNREADABLE', back: 2 });
  assert.deepEqual(daysState(care.summary, failed, asked({ dia: '2027-01-05' }), []), { kind: 'UNREADABLE', back: 1 });
  const unset = { ...care.summary, settings: null, today: null };
  assert.equal(daysState(unset, failed, asked({}), []).kind, 'NOT_SET_UP');
  const empty = { ...unset, latestLabs: [], latestNotes: [], targets: null, nextAppointment: null };
  assert.equal(daysState(empty, failed, asked({}), []).kind, 'EMPTY');
});

test('a past day that warned shows it, unless the banner on top already does', () => {
  const warned = care.days.map((day) => (['2027-01-12', '2027-01-14'].includes(day.date) ? { ...day, ...HIGH } : day));
  const warnings = (dia: string, onTop: UrgentAlert[]) => {
    const state = stateOf({ dia }, warned, care.summary, onTop);
    return state.kind === 'DAY' && state.warnings.map((one) => one.text);
  };
  const onTop = urgentAlerts(care.summary, warned);
  assert.deepEqual(warnings('2027-01-12', onTop), ['Presión 162/101 del 12 ene: llama al médico']);
  assert.deepEqual(warnings('2027-01-14', onTop), []);
  // When the days of the banner could not be read, nothing on top says it.
  assert.deepEqual(warnings('2027-01-14', []), ['Presión 162/101 ayer: llama al médico']);
});

test('the call of a past warning is there unless the banner on top has the same one', () => {
  const isCallOnTop = (change: Partial<DayView>, onTop: UrgentAlert[], dia = '2027-01-12') => {
    const state = stateOf({ dia }, [dayOf(dia, change)], care.summary, onTop);
    return state.kind === 'DAY' && state.isCallOnTop;
  };
  const potassium = urgentAlerts(care.summary, []);
  assert.equal(isCallOnTop(HIGH, []), false);
  assert.equal(isCallOnTop(HIGH, potassium), true);
  // Breathlessness of an older day asks for the doctor, whom the banner calls already.
  assert.equal(isCallOnTop(BREATHLESS, []), false);
  assert.equal(isCallOnTop(BREATHLESS, potassium), true);
  // Yesterday it asks for emergencies too, and this banner calls only the doctor.
  assert.equal(isCallOnTop(BREATHLESS, potassium, '2027-01-14'), false);
  assert.equal(isCallOnTop(BREATHLESS, [{ ...potassium[0], code: 'CALL_NOW' }], '2027-01-14'), true);
});
