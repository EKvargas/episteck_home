import assert from 'node:assert/strict';
import test from 'node:test';
import { gramsText, readGrams, readMl, readPressure, readPulse, readSystolic, readDiastolic, type ReadNumber } from './fill-numbers.ts';

const value = (read: ReadNumber) => (read && 'value' in read ? read.value : read);
const error = (read: ReadNumber) => (read && 'error' in read ? read.error : read);

test('weight is typed in kilos with a comma or a point and read as whole grams', () => {
  for (const [text, grams] of [
    ['70,5', 70_500], ['70.5', 70_500], [' 70,5 ', 70_500], ['70', 70_000], ['70,25', 70_250], ['20', 20_000], ['300', 300_000],
    // 64,35 * 1000 is 64349.99999999999 for a computer.
    ['64,35', 64_350], ['70,50', 70_500], ['070,5', 70_500],
  ] as const) assert.equal(value(readGrams(text)), grams, text);
});

test('a weight without its comma, or that could mean two things, is refused and never guessed', () => {
  assert.equal(error(readGrams('705')), 'El peso va de 20 a 300 kg. ¿Falta la coma?');
  assert.equal(error(readGrams('7,05')), 'El peso va de 20 a 300 kg.');
  assert.equal(error(readGrams('300,01')), 'El peso va de 20 a 300 kg.');
  // 70.500 is 70 kilos and a half for one person and seventy thousand for another.
  for (const text of ['70,500', '70.500', '70,5,0', '1.070,5', '70,', ',5', '70 5', '70,5 kg', '-70', '+70', '7e1', '0x46', 'NaN', 'Infinity', '٧٠', 'setenta']) {
    assert.equal(error(readGrams(text)), 'Escribe el peso en kg: solo números, y como mucho una coma y dos decimales.', text);
  }
});

test('millilitres are whole digits: a point there means two things', () => {
  assert.equal(value(readMl('1500')), 1500);
  assert.equal(value(readMl('0')), 0);
  assert.equal(value(readMl('10000')), 10_000);
  assert.equal(error(readMl('10001')), 'Va de 0 a 10000 ml.');
  for (const text of ['1.500', '1,5', '1 500', '-1', '1e3', 'NaN', 'Infinity', '500 ml']) {
    assert.equal(error(readMl(text)), 'Escribe los ml solo con números, sin puntos ni comas.', text);
  }
});

test('the ranges of a pressure are the ones of the service, in plain words', () => {
  assert.equal(value(readSystolic('121')), 121);
  assert.equal(value(readDiastolic('79')), 79);
  assert.equal(value(readPulse('70')), 70);
  assert.equal(value(readSystolic('50')), 50);
  assert.equal(value(readSystolic('300')), 300);
  assert.equal(error(readSystolic('49')), 'La alta va de 50 a 300.');
  assert.equal(error(readSystolic('12')), 'La alta va de 50 a 300.');
  assert.equal(error(readDiastolic('201')), 'La baja va de 20 a 200.');
  assert.equal(error(readPulse('251')), 'El pulso va de 20 a 250.');
  assert.equal(error(readSystolic('12,1')), 'Escribe solo números, sin puntos ni comas.');
});

test('a blank field is nothing, never 0', () => {
  for (const read of [readGrams, readMl, readSystolic, readDiastolic, readPulse]) {
    assert.equal(read(''), null);
    assert.equal(read('   '), null);
  }
});

test('the low number has to be under the high one', () => {
  assert.deepEqual(readPressure({ systolic: '121', diastolic: '79', pulse: '' }), {
    systolic: { value: 121 }, diastolic: { value: 79 }, pulse: null,
  });
  for (const [systolic, diastolic] of [['79', '121'], ['120', '120']]) {
    const read = readPressure({ systolic, diastolic, pulse: '' });
    assert.equal(error(read.diastolic), 'La baja tiene que ser menor que la alta.');
  }
  assert.equal(value(readPressure({ systolic: '', diastolic: '121', pulse: '' }).diastolic), 121);
});

test('a saved weight is written so that reading it again gives the same grams', () => {
  assert.equal(gramsText(70_500), '70,5');
  assert.equal(gramsText(70_000), '70');
  assert.equal(gramsText(70_123), '70,123');
  assert.equal(gramsText(70_050), '70,05');
});
