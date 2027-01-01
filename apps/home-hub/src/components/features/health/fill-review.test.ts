import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { DayView, HealthChange, HealthDraft, HealthSummary } from '../../../integration/health/health-contract.ts';
import { parseDays, parseSummary } from '../../../integration/health/health-parsers.ts';
import { startFill } from './fill-model.ts';
import { dayAfter, reviewLines, reviewModel } from './fill-review.ts';

const people = JSON.parse(readFileSync(new URL('../../../../test-support/health-fixture.json', import.meta.url), 'utf8')) as (
  Record<'standard' | 'care', { summary: unknown; days: unknown }>
);
const summaryOf = (name: keyof typeof people): HealthSummary => parseSummary(people[name].summary)!;
/** 14:20 of 15 January 2027 in Bogota. */
const NOW = new Date('2027-01-15T19:20:00Z');
const TODAY = summaryOf('care').today!;

const change = (field: string, after: HealthChange['after'], before: HealthChange['before'] = null): HealthChange => ({ field, before, after });
const draft = (changes: HealthChange[], more: Partial<HealthDraft> = {}): HealthDraft => (
  { draftId: '0'.repeat(32), key: TODAY.date, changes, alerts: [], totals: { water: null, urine: null }, ...more }
);
/** 'what | value', and ' | antes: …' where something was there. */
const lines = (changes: HealthChange[], view: DayView = TODAY) => reviewLines(view, draft(changes))
  .map(({ what, value, before }) => [what, value, before === null ? [] : `antes: ${before}`].flat().join(' | '));
function review(changes: HealthChange[], more: Partial<HealthDraft> = {}, view: DayView = TODAY, now = NOW) {
  const summary = summaryOf('care');
  return reviewModel({ state: startFill(view, summary.settings!.payload), draft: draft(changes, more), facts: summary, sections: summary.profile.sections, now });
}

// ------------------------------------------------------------------ "Vas a guardar"

test('a pill is said with its moment, whether it was taken and at what time', () => {
  assert.deepEqual(lines([change('doses.e.state', 'TAKEN'), change('doses.e.time', '13:15')]), ['Pastilla e, almuerzo | tomada 1:15 p. m.']);
  assert.deepEqual(lines([change('doses.e.state', 'TAKEN')]), ['Pastilla e, almuerzo | tomada, sin hora']);
  assert.deepEqual(lines([change('doses.e.state', 'SKIPPED')]), ['Pastilla e, almuerzo | no la tomó']);
  assert.deepEqual(lines([change('doses.x.state', 'TAKEN')]), ['Medicina x | tomada, sin hora']);
});

test('pills of one moment with the same mark are one line', () => {
  assert.deepEqual(lines([
    change('doses.h.state', 'TAKEN'), change('doses.h.time', '22:05'), change('doses.i.state', 'TAKEN'), change('doses.i.time', '22:05'),
    change('doses.g.state', 'TAKEN'),
  ]), ['Pastilla g, cena | tomada, sin hora', 'Pastilla h, Pastilla i, noche | tomadas 10:05 p. m.']);
  assert.deepEqual(lines([change('doses.h.state', 'SKIPPED'), change('doses.i.state', 'SKIPPED')]), ['Pastilla h, Pastilla i, noche | no las tomó']);
});

test('a mark that replaces a saved one says what was there, and one that is taken back says so', () => {
  assert.deepEqual(lines([change('doses.a.state', 'SKIPPED', 'TAKEN'), change('doses.a.time', null, '08:05')]), [
    'Pastilla a, desayuno | no la tomó | antes: tomada 8:05',
  ]);
  assert.deepEqual(lines([change('doses.a.time', '08:15', '08:05')]), ['Pastilla a, desayuno | tomada 8:15 | antes: tomada 8:05']);
  assert.deepEqual(lines([change('doses.a.state', null, 'TAKEN'), change('doses.a.time', null, '08:05')]), [
    'Pastilla a, desayuno | se borra | antes: tomada 8:05',
  ]);
});

test('two rows of the same medicine are told apart by their dose', () => {
  const view: DayView = { ...TODAY, otherPills: [{ itemId: 'old', name: 'Pastilla e', dose: '2 tabletas', moment: 'LUNCH', inCurrentPlan: false }] };
  assert.deepEqual(lines([change('doses.old.state', 'TAKEN'), change('doses.old.time', '13:10')], view), [
    'Pastilla e 2 tabletas, almuerzo | tomada 1:10 p. m.',
  ]);
});

test('water, urine, pressure, weight, food and symptoms in the words of the form', () => {
  assert.deepEqual(lines([
    change('bp', [
      { moment: 'MORNING', systolic: 121, diastolic: 79, pulse: 70, time: '08:10' }, { moment: 'NIGHT', systolic: 119, diastolic: 78, pulse: null, time: null },
    ], [{ moment: 'MORNING', systolic: 121, diastolic: 79, pulse: 70, time: '08:10' }]),
    change('water.closing_ml', 1000),
    change('water.refills_left_ml', [500, null]),
    change('water.other_ml', 200), change('water.other_text', 'Jugo'),
    change('urine.voids', [{ fill: 'FULL', time: '07:00' }, { fill: 'HALF', time: null }, { fill: 'QUARTER', time: null }], [
      { fill: 'FULL', time: '07:00' }, { fill: 'HALF', time: null },
    ]),
    change('urine.elsewhere', 1),
    change('meals.LUNCH', 'Arroz'),
    change('symptoms.flags', ['SWELLING', 'DIZZINESS']), change('symptoms.text', 'Por la tarde'),
    change('weight_g', 70_100, 70_500),
  ]), [
    'Agua en la botella | 1\u00a0L', 'Agua rellenada, quedaba | medio L, sin medir', 'Otro líquido | Jugo, 200 ml',
    'Orina | un cuarto', 'Orina, en otro sitio | 1 vez',
    'Presión, noche | 119/78', 'Peso | 70,1 kg | antes: 70,5 kg',
    'Comida, almuerzo | Arroz', 'Síntomas | hinchazón, mareo', 'Nota de síntomas | Por la tarde',
  ]);
});

test('a value that is not a round level is said in ml, digit by digit', () => {
  assert.deepEqual(lines([change('water.opening_ml', 1234), change('water.closing_ml', 0)]), ['Agua al empezar | 1.234 ml', 'Agua en la botella | vacía']);
});

test('what is taken back is said as such, never left out', () => {
  assert.deepEqual(lines([
    change('water.opening_ml', null, 2000), change('weight_g', null, 70_500), change('bp', null, [{ moment: 'MORNING', systolic: 121, diastolic: 79, pulse: 70, time: '08:10' }]),
    change('urine.voids', [{ fill: 'FULL', time: '07:00' }], [{ fill: 'FULL', time: '07:00' }, { fill: 'HALF', time: null }]),
    change('meals.BREAKFAST', '', 'Pan'), change('symptoms.flags', [], ['DIZZINESS']),
  ]), [
    'Agua al empezar | se borra | antes: 2\u00a0L', 'Orina | se borra | antes: media',
    'Presión, mañana | se borra | antes: 121/79, pulso 70, 8:10',
    'Peso | se borra | antes: 70,5 kg', 'Comida, desayuno | se borra | antes: Pan', 'Síntomas | se borra | antes: mareo',
  ]);
});

test('another list of urine shows both lists', () => {
  assert.deepEqual(lines([change('urine.voids', [{ fill: 'HALF', time: null }], [{ fill: 'FULL', time: '07:00' }])]), ['Orina | media | antes: llena']);
});

test('the same amount of urine with another hour says the hours, or it would look like no change', () => {
  assert.deepEqual(lines([change('urine.voids', [{ fill: 'FULL', time: null }], [{ fill: 'FULL', time: '07:00' }])]), [
    'Orina | llena sin hora | antes: llena a las 7:00',
  ]);
  assert.deepEqual(lines([change('urine.voids', [{ fill: 'FULL', time: '07:00' }, { fill: 'HALF', time: '13:05' }, { fill: 'FULL' }], [
    { fill: 'FULL', time: '07:00' }, { fill: 'HALF', time: null },
  ])]), ['Orina | llena a las 7:00, media a la 1:05 p. m., llena sin hora | antes: llena a las 7:00, media sin hora']);
});

test('a changed field without words here is "Otro dato", never hidden', () => {
  assert.deepEqual(lines([
    change('sleep.hours', 7), change('water.salt_g', null, 2), change('doses.zz.state', 'TAKEN'), change('doses.e.by', 'x'), change('meals.SNACK', 'Pan'),
  ]), ['Otro dato | cambia', 'Otro dato | se borra', 'Otro dato | cambia', 'Otro dato | cambia', 'Otro dato | cambia']);
});

test('a text is whole, with its lines: whoever says yes to it has seen it', () => {
  const long = `Arroz con verduras.\n${'Y una fruta. '.repeat(20).trim()}`;
  const [lunch, other, note] = reviewLines(TODAY, draft([
    change('meals.LUNCH', long, `${long}\nY pan.`), change('water.other_text', long), change('symptoms.text', long),
  ])).toSorted((a, b) => (a.what < b.what ? -1 : 1)).map(({ value, before }) => ({ value, before }));
  assert.deepEqual([lunch, other, note], [
    { value: long, before: `${long}\nY pan.` }, { value: long, before: null }, { value: `${long}, sin medir`, before: null },
  ]);
});

test('an hour of a pressure alone is a change too', () => {
  assert.deepEqual(lines([change('bp', [{ moment: 'MORNING', systolic: 121, diastolic: 79, pulse: 70, time: '08:20' }], [
    { moment: 'MORNING', systolic: 121, diastolic: 79, pulse: 70, time: '08:10' },
  ])]), ['Presión, mañana | 121/79, pulso 70, 8:20 | antes: 121/79, pulso 70, 8:10']);
});

test('a pressure that is corrected says the hour that will be saved with it', () => {
  const reading = { moment: 'MORNING', systolic: 121, diastolic: 79, pulse: 70, time: '08:10' };
  assert.deepEqual(lines([change('bp', [{ ...reading, systolic: 131, diastolic: 82 }], [reading])]), [
    'Presión, mañana | 131/82, pulso 70, 8:10 | antes: 121/79, pulso 70, 8:10',
  ]);
});

// ------------------------------------------------------------------ "El día queda así"

test('the day after a yes has the marks of the changes and the totals of the service', () => {
  const after = dayAfter(TODAY, draft([
    change('doses.e.state', 'TAKEN'), change('water.closing_ml', 1000), change('urine.elsewhere', 1),
  ], { totals: { water: { ml: 1000, status: 'COMPLETE' }, urine: { ml: 750, count: 3, status: 'PARTIAL' } } }));
  assert.equal(after.doses.find((dose) => dose.itemId === 'e')!.state, 'TAKEN');
  assert.deepEqual(after.water, { ...TODAY.water, closingMl: 1000, total: { ml: 1000, status: 'COMPLETE' } });
  assert.deepEqual(after.urine, { ...TODAY.urine, elsewhere: 1, total: { ml: 750, count: 3, status: 'PARTIAL' } });
  assert.equal(TODAY.doses.find((dose) => dose.itemId === 'e')!.state, 'UNMARKED');
});

test('the totals are the ones of the service, also where the app would count another way', () => {
  const { day } = review([change('doses.e.state', 'TAKEN'), change('water.closing_ml', 1000)], {
    totals: { water: { ml: 1234, status: 'COMPLETE' }, urine: { ml: 700, count: 5, status: 'PARTIAL' } },
  });
  assert.deepEqual(day, [
    { title: 'Pastillas', value: '4 de 9' }, { title: 'Agua', value: '1,23\u00a0L' }, { title: 'Orina', value: '5 veces, 700 ml medidos' },
    { title: 'Presión', value: '121/79' }, { title: 'Peso', value: '70,5 kg' },
  ]);
});

test('what is missing in a total is said in words', () => {
  const { day } = review([change('doses.e.state', 'TAKEN')], { totals: { water: { ml: null, status: 'INCOMPLETE' }, urine: null } });
  assert.deepEqual(day.slice(1, 3), [{ title: 'Agua', value: 'falta una medida' }, { title: 'Orina', value: 'sin datos' }]);
});

test('a pill of an earlier moment that stays unmarked is said with what to do about it', () => {
  assert.deepEqual(review([change('doses.e.state', 'TAKEN')]).missed, [{ names: 'Pastilla c sigue sin marcar', advice: 'Llamar antes de darla tarde.' }]);
  assert.deepEqual(review([change('doses.c.state', 'TAKEN')]).missed, []);
});

test('one pill that stays unmarked at two moments is said with each of them', () => {
  const doses = TODAY.doses.flatMap((dose) => (dose.itemId === 'c' ? [dose, { ...dose, itemId: 'c2', moment: 'MIDDAY' as const }] : [dose]));
  const advice = 'Llamar antes de darla tarde.';
  assert.deepEqual(review([change('doses.e.state', 'TAKEN')], {}, { ...TODAY, doses }).missed, [
    { names: 'Pastilla c 1 tableta, desayuno: sigue sin marcar', advice }, { names: 'Pastilla c 1 tableta, mediodía: sigue sin marcar', advice },
  ]);
});

test('a pill that left the list at one moment and is marked there does not hide which one stays unmarked', () => {
  const gone = { itemId: 'c2', name: 'Pastilla c', dose: '1 tableta', moment: 'MIDDAY' as const, inCurrentPlan: false };
  const mark = [change('doses.c2.state', 'TAKEN'), change('doses.c2.time', '12:05')];
  const view: DayView = { ...TODAY, otherPills: [gone] };
  assert.deepEqual(lines(mark, view), ['Pastilla c 1 tableta, mediodía | tomada 12:05 p. m.']);
  assert.deepEqual(review(mark, {}, view).missed, [
    { names: 'Pastilla c 1 tableta, desayuno: sigue sin marcar', advice: 'Hoy ya tomada a las 12:05 p. m. Pregunta antes de darla.' },
  ]);
  assert.deepEqual(review([...mark, change('doses.c.state', 'TAKEN')], {}, view).missed, []);
  // The same on a past day, also for a moment that came into the list later.
  const past = parseDays(people.care.days)!.at(-2)!;
  for (const inCurrentPlan of [false, true]) {
    const day: DayView = { ...past, otherPills: [{ ...gone, inCurrentPlan }] };
    assert.deepEqual(review(mark, {}, day).missed, [{ names: 'Pastilla c 1 tableta (desayuno) sigue sin marcar', advice: null }]);
  }
});

test('on a past day it is said which ones stay unmarked, and nothing about giving them', () => {
  const past = parseDays(people.care.days)!.at(-2)!;
  const day: DayView = { ...past, doses: past.doses.map((dose) => (['c', 'd'].includes(dose.itemId) ? { ...dose, state: 'UNMARKED', time: null } : { ...dose, state: 'TAKEN' })) };
  assert.deepEqual(review([change('weight_g', 70_000)], {}, day).missed, [{ names: 'Pastilla c, Pastilla d siguen sin marcar', advice: null }]);
  assert.deepEqual(review([change('doses.d.state', 'TAKEN')], {}, day).missed, [{ names: 'Pastilla c sigue sin marcar', advice: null }]);
});

test('the warnings are the ones of the service and no other', () => {
  const flags = change('symptoms.flags', ['BREATHLESSNESS']);
  assert.deepEqual(review([flags]).alerts, []);
  const { alerts } = review([flags, change('bp', [{ moment: 'NIGHT', systolic: 185, diastolic: 79, pulse: null, time: null }])], {
    alerts: [{ code: 'CALL_NOW', field: 'symptoms' }, { code: 'CALL_DOCTOR', field: 'bp.NIGHT' }],
  });
  assert.deepEqual(alerts.map((alert) => alert.text), [
    'Falta de aire: llama al médico o a emergencias ahora', 'Presión 185/79: llama al médico',
  ]);
});

test('a warning of a day that is over follows the rule of that day', () => {
  // The form of the 15th, reviewed on the 17th.
  const { alerts } = review([change('symptoms.flags', ['BREATHLESSNESS'])], { alerts: [{ code: 'CALL_NOW', field: 'symptoms' }] }, TODAY, new Date('2027-01-17T15:00:00Z'));
  assert.deepEqual(alerts.map((alert) => [alert.code, alert.text]), [['CALL_DOCTOR', 'Falta de aire del 15 ene: llama al médico']]);
});
