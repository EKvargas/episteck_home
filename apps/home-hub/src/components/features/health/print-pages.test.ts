import assert from 'node:assert/strict';
import test from 'node:test';
import { factRows, linesIn, sheetPages, type Part, type Row } from './print-pages.ts';

const question = (index: number, words = 4): Row => ({ kind: 'QUESTION', visit: null, text: `Pregunta ${index} ${'palabra '.repeat(words)}`, asks: null });
const part = (rows: Row[], change: Partial<Part> = {}): Part => (
  { title: 'Preguntas', problem: null, notes: [], layout: 'LIST', columns: [], rows, isContinued: false, ...change }
);
const some = (count: number, words?: number): Row[] => Array.from({ length: count }, (_, index) => question(index, words));
const allRows = (pages: Part[][]): Row[] => pages.flat().flatMap((one) => one.rows);

test('a text takes as many lines as its words need, and a word without an end is not one line', () => {
  assert.equal(linesIn('uno dos', 60, 4), 1);
  assert.equal(linesIn('uno dos tres cuatro cinco seis siete ocho nueve diez', 60, 4), 2);
  assert.equal(linesIn('uno\ndos', 60, 4), 2);
  assert.ok(linesIn('a'.repeat(120), 60, 4) >= 4);
  // Capitals and numbers are wider.
  assert.ok(linesIn('ABCDEFGH '.repeat(10), 60, 4) > linesIn('abcdefgh '.repeat(10), 60, 4));
});

test('what fits has one page with letters of the normal size', () => {
  const sheet = sheetPages([part(some(3)), part(some(2), { title: 'Otra' })], 'Persona b');
  assert.equal(sheet.isSmall, false);
  assert.deepEqual(sheet.pages.map((page) => page.map(({ title }) => title)), [['Preguntas', 'Otra']]);
});

test('what nearly fits is printed one step smaller', () => {
  const most = Array.from({ length: 80 }, (_, count) => count).filter((count) => {
    const { isSmall, pages } = sheetPages([part(some(count))], 'b');
    return pages.length === 1 && !isSmall;
  }).at(-1)!;
  const sheet = sheetPages([part(some(most + 1))], 'b');
  assert.deepEqual([sheet.isSmall, sheet.pages.length], [true, 1]);
});

test('what does not fit goes on on another page: every row once, in its order, and under its title', () => {
  const rows = some(120);
  const sheet = sheetPages([part(rows, { problem: 'Falta algo.', notes: ['Una nota.'] }), part([question(200)], { title: 'Otra' })], 'b');
  assert.ok(sheet.pages.length > 1);
  assert.deepEqual(allRows(sheet.pages), [...rows, question(200)]);
  const parts = sheet.pages.flat().filter(({ title }) => title === 'Preguntas');
  assert.deepEqual(parts.map(({ isContinued }) => isContinued), [false, ...Array(parts.length - 1).fill(true)]);
  // They are said once.
  assert.deepEqual(parts.map(({ problem, notes }) => [problem, notes]), [['Falta algo.', ['Una nota.']], ...Array(parts.length - 1).fill([null, []])]);
});

test('small letters that save no page are not used', () => {
  const high = some(2, 700);
  const sheet = sheetPages([part(high)], 'b');
  assert.deepEqual([sheet.isSmall, sheet.pages.length], [false, 2]);
});

test('a row that is higher than a page is there whole, and so is what comes before and after it', () => {
  const rows = [question(1), question(2, 3000), question(3)];
  const sheet = sheetPages([part(rows)], 'b');
  assert.deepEqual(allRows(sheet.pages), rows);
  assert.ok(sheet.pages.every((page) => page.some((one) => one.rows.length > 0)));
});

test('a part without rows keeps its words', () => {
  const sheet = sheetPages([part([], { problem: 'No se pudo leer.' })], 'b');
  assert.deepEqual(sheet.pages, [[part([], { problem: 'No se pudo leer.' })]]);
});

test('a long fact is several rows that can go on two pages, and a short one is one', () => {
  const short = { title: 'Alergias', lines: ['Una', 'Dos'], isKnown: true };
  assert.deepEqual(factRows(short), [{ kind: 'FACT', ...short, isList: true }]);
  const lines = Array.from({ length: 20 }, (_, index) => `${index} ${'palabra '.repeat(14)}`.trim());
  const rows = factRows({ title: 'Enfermedades', lines, isKnown: true });
  assert.ok(rows.length > 1);
  assert.deepEqual(rows.flatMap((row) => row.lines), lines);
  assert.deepEqual(rows.map(({ title }) => title), ['Enfermedades', ...Array(rows.length - 1).fill('Enfermedades (sigue)')]);
  // What is not known beside it stands once, after the last line.
  const gaps = factRows({ title: 'Enfermedades', lines, isKnown: true, gap: 'Otras: no' }).map((row) => row.gap);
  assert.deepEqual(gaps, [...Array(rows.length - 1).fill(undefined), 'Otras: no']);
});

test('where a fact has more than one line, each has a mark, also on the next page; one alone has none', () => {
  const isList = (...lines: string[]) => factRows({ title: 'Preguntar antes de dar', lines, isKnown: true }).map((row) => row.isList);
  assert.deepEqual(isList('Una medicina'), [false]);
  assert.deepEqual(isList('Una medicina', 'Otra'), [true]);
  // A text with lines of its own is the same to whoever reads it. An empty line is no line.
  assert.deepEqual(factRows({ title: 'Alergias', lines: ['Una\n\n Otra '], isKnown: true }).map(({ lines }) => lines), [['Una', 'Otra']]);
  assert.deepEqual(isList('Una\nOtra'), [true]);
  assert.deepEqual(isList(...Array.from({ length: 17 }, (_, index) => `Medicina ${index}`)), [true, true]);
});

test('the line with the phones is on every page but the first, and the pages have room for it', () => {
  const rows = some(120);
  const without = sheetPages([part(rows)], 'b');
  const withLine = sheetPages([part(rows)], 'b', 'Llamar a emergencias: 000. '.repeat(40));
  assert.deepEqual(withLine.pages[0], without.pages[0]);
  assert.ok(withLine.pages[1][0].rows.length < without.pages[1][0].rows.length);
  assert.deepEqual(allRows(withLine.pages), rows);
});

test('the words under a value have their room', () => {
  const columns = [20, 16, 16, 48].map((width) => ({ title: 'Columna', width }));
  const firstPage = (call: string | null) => {
    const values = Array.from({ length: 4 }, () => ({ text: '5,9', on: '11 ene', range: null, call }));
    const rows = Array.from({ length: 80 }, (): Row => ({ kind: 'LAB', title: 'Potasio, mmol/L', range: '', limit: '', values, calls: [] }));
    return sheetPages([part(rows, { layout: 'TABLE', columns })], 'b').pages[0][0].rows.length;
  };
  assert.ok(firstPage('llama al médico') < firstPage(null));
});
