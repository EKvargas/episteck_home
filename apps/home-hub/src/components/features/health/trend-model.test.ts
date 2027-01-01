import assert from 'node:assert/strict';
import test from 'node:test';
import type { LabPoint } from './labs-model.ts';
import { trendNotes, trendPoints } from './trend-model.ts';

const point = (value: number | null, change: Partial<LabPoint> = {}): LabPoint => ({
  on: '2027-01-04', text: value === null ? '1,234' : String(value), value, otherUnit: null, word: null, range: null, isOutside: false, urgent: false, ...change,
});
const many = (count: number, calls: number[] = []) => (
  Array.from({ length: count }, (_, index) => point(index, { urgent: calls.includes(index) }))
);
const valuesOf = (points: LabPoint[]) => trendPoints(points).map((one) => one.value);

test('a result that is not surely a number is said to be only in the list, in words that are also true of "1,234"', () => {
  assert.deepEqual(valuesOf([point(5), point(null), point(6)]), [5, 6]);
  assert.deepEqual(trendNotes([point(5), point(null), point(6)], 0), ['1 resultado no se puede dibujar: está solo en la lista.']);
  assert.deepEqual(trendNotes([point(null), point(null, { text: '<0,5' })], 0), ['2 resultados no se pueden dibujar: están solo en la lista.']);
  assert.deepEqual(trendNotes([point(5)], 0), []);
});

test('the chart shows the 12 newest results, and never leaves out an older one that still asks for a call', () => {
  assert.deepEqual(valuesOf(many(14)), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.deepEqual(trendNotes(many(14), 0), ['El gráfico muestra los 12 más recientes.']);
  assert.deepEqual(valuesOf(many(15, [0, 14])), [0, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  assert.deepEqual(trendNotes(many(15, [0, 14]), 0), ['El gráfico muestra los 12 más recientes y los que todavía piden llamar al médico.']);
  // Nothing is missing, so nothing is said.
  assert.deepEqual(trendNotes(many(13, [0]), 0), []);
});

test('where no list is near, the notes speak of none', () => {
  assert.deepEqual(trendNotes([point(5), point(null)], 3, false), []);
  assert.deepEqual(trendNotes([...many(14), point(null)], 1, false), ['El gráfico muestra los 12 más recientes.']);
});

test('a value without room beside its point is said to be only in the list', () => {
  assert.deepEqual(trendNotes([point(5)], 1), ['1 valor no cabe en el gráfico: está solo en la lista.']);
  assert.deepEqual(trendNotes([point(5), point(null)], 3), [
    '1 resultado no se puede dibujar: está solo en la lista.', '3 valores no caben en el gráfico: están solo en la lista.',
  ]);
});
