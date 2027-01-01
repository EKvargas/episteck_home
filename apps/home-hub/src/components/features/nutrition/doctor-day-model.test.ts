import assert from 'node:assert/strict';
import test from 'node:test';
import type { HealthSummary } from '../../../integration/health/health-contract.ts';
import { doctorDay } from './doctor-day-model.ts';

type Given = Parameters<typeof doctorDay>[0];
const FOODS = { allowed: ['Alimento a', 'Alimento b'], limited: ['Alimento c'], avoid: ['Alimento d'] };
const given = ({ sections = ['MEALS'], meals = null, foods = FOODS }: {
  sections?: Given['profile']['sections']; meals?: NonNullable<HealthSummary['today']>['meals'];
  foods?: NonNullable<HealthSummary['targets']>['payload']['foods'];
}): Given => ({ profile: { sections }, today: { meals }, targets: { payload: { foods } } }) as Given;

test('the meals of today as they were noted, in the order of the day', () => {
  const { meals } = doctorDay(given({ meals: { DINNER: 'Sopa', BREAKFAST: 'Pan', OTHER: 'Fruta' } }));
  assert.deepEqual(meals, [{ name: 'Desayuno', text: 'Pan' }, { name: 'Cena', text: 'Sopa' }, { name: 'Algo más', text: 'Fruta' }]);
});

test('nothing noted yet is an empty list, and meals that nobody notes in Salud are none at all', () => {
  assert.deepEqual(doctorDay(given({})).meals, []);
  assert.deepEqual(doctorDay({ ...given({}), today: null }).meals, []);
  assert.equal(doctorDay(given({ sections: ['WATER'], meals: { LUNCH: 'Arroz' } })).meals, null);
});

test('the list of the doctor starts with what to avoid, and has only the parts that say something', () => {
  assert.deepEqual(doctorDay(given({})).foods, [
    { kind: 'AVOID', items: 'Alimento d' }, { kind: 'LIMITED', items: 'Alimento c' }, { kind: 'ALLOWED', items: 'Alimento a, Alimento b' },
  ]);
  assert.deepEqual(doctorDay(given({ foods: { ...FOODS, allowed: [], limited: [] } })).foods, [{ kind: 'AVOID', items: 'Alimento d' }]);
});

test('without limits, without a list and with an empty one, the list is missing', () => {
  assert.equal(doctorDay({ ...given({}), targets: null }).foods, null);
  assert.equal(doctorDay(given({ foods: null })).foods, null);
  assert.equal(doctorDay(given({ foods: { allowed: [], limited: [], avoid: [] } })).foods, null);
});
