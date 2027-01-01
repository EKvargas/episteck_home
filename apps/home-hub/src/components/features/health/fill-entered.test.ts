import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseSummary } from '../../../integration/health/health-parsers.ts';
import { chooseLevel, countElsewhere, addVoid } from './fill-drinks.ts';
import { enteredLines, listedLines } from './fill-entered.ts';
import { startFill, toggleSymptom, write, type FillState } from './fill-model.ts';
import { hourGroups, markDose, openDose, setHour } from './fill-pills.ts';

const { care } = JSON.parse(readFileSync(new URL('../../../../test-support/health-fixture.json', import.meta.url), 'utf8')) as { care: { summary: unknown } };
const summary = parseSummary(care.summary)!;
const START = startFill(summary.today!, summary.settings!.payload);
/** 'what | value | antes: …' */
const lines = (state: FillState) => enteredLines(state)
  .map(({ what, value, before }) => [what, value, ...(before === null ? [] : [`antes: ${before}`])].join(' | '));

test('what somebody entered is said in the words of the review, without asking the service', () => {
  const marked = markDose(START, 'e', 'TAKEN');
  let state = setHour(marked, hourGroups(marked, 'LUNCH', new Date('2027-01-15T19:20:00Z'))[0], '13:15');
  state = markDose(openDose(state, 'a'), 'a', 'SKIPPED');
  state = countElsewhere(addVoid(chooseLevel(state, 'closing', 1000), 'HALF'), 1);
  state = write(state, 'bp', { NIGHT: { systolic: '119', diastolic: '78', pulse: '' } });
  state = toggleSymptom(write(write(state, 'weight', '70,1'), 'meals', { LUNCH: 'Arroz' }), 'DIZZINESS');
  assert.deepEqual(lines(state), [
    'Pastilla a, desayuno | no la tomó | antes: tomada 8:05',
    'Pastilla e, almuerzo | tomada 1:15 p. m.',
    'Agua en la botella | 1\u00a0L',
    'Orina | media',
    'Orina, en otro sitio | 1 vez',
    'Presión, noche | 119/78',
    'Peso | 70,1 kg | antes: 70,5 kg',
    'Comida, almuerzo | Arroz',
    'Síntomas | mareo',
  ]);
  assert.deepEqual(lines(START), []);
});

test('a number that cannot be read is shown as it was typed, never lost and never sent', () => {
  let state = write(START, 'weight', '705');
  state = write(state, 'water', { closing: '1.500' });
  state = write(state, 'bp', { NIGHT: { systolic: '78', diastolic: '119', pulse: '' } });
  state = write(state, 'meals', { DINNER: 'Sopa' });
  assert.deepEqual(lines(state), [
    'Comida, cena | Sopa', 'Agua en la botella | 1.500', 'Presión, noche | 78/119', 'Peso | 705',
  ]);
});

test('a text is listed whole, with its lines', () => {
  const long = `Le dolió la cabeza.\n${'Durmió mal. '.repeat(30).trim()}`;
  assert.deepEqual(lines(write(START, 'symptoms', { text: long })), [`Nota de síntomas | ${long}`]);
});

test('a second list joins the first, and says no line of it again', () => {
  const first = toggleSymptom(write(START, 'weight', '70,1'), 'BREATHLESSNESS');
  const second = write(write(START, 'weight', '70,1'), 'meals', { LUNCH: 'Arroz' });
  const shown = (...earlier: FillState[]) => listedLines(earlier).map(({ what, value }) => `${what} | ${value}`);
  assert.deepEqual(shown(), []);
  assert.deepEqual(shown(first), ['Peso | 70,1 kg', 'Síntomas | falta de aire']);
  assert.deepEqual(shown(first, second), ['Peso | 70,1 kg', 'Síntomas | falta de aire', 'Comida, almuerzo | Arroz']);
  // Another value for the same field is not the same line: nobody knows here which one is right.
  assert.deepEqual(shown(first, write(START, 'weight', '70,2')), ['Peso | 70,1 kg', 'Síntomas | falta de aire', 'Peso | 70,2 kg']);
});
