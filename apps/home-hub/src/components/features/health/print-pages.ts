import type { Fact, PillRow, TestRow } from './emergency-model.ts';
import type { CardView } from './story-model.ts';

// How a printed sheet goes on its pages. Pure. Nothing is left out to make it fit: everything is printed one step
// smaller where that saves a page, and else there is another page. The breaks are made here and not by the browser, so
// that every page can say whose it is and that there is another one.

/** One result. `range` only where the results of a row were not all printed with the same one; `call` while it still asks for one. */
export type PrintedValue = { text: string; on: string; range: string | null; call: string | null };
export type Row =
  /** `isList`: it has more than one line, and each of them has a mark. */
  | ({ kind: 'FACT'; isList: boolean } & Fact)
  | ({ kind: 'CARD' } & Pick<CardView, 'picture' | 'title' | 'line' | 'tone' | 'word' | 'isOld'>)
  | ({ kind: 'PILL' } & PillRow)
  | ({ kind: 'TEST' } & TestRow)
  /** `cells` is null for a day that nobody saved, or for several in a row. */
  | { kind: 'DAY'; name: string; cells: string[] | null }
  /** The newest one is the last of `values`. `calls` are older results that still ask for a call, as sentences. */
  | { kind: 'LAB'; title: string; range: string; limit: string; values: PrintedValue[]; calls: string[] }
  /** Something that somebody noted, in their own words. */
  | { kind: 'NOTED'; title: string; text: string }
  /** `visit` is for what was written in an appointment and not as a question of its own. */
  | { kind: 'QUESTION'; visit: string | null; text: string; asks: string | null };

/** `width` is its share of the line, in percent. */
export type Column = { title: string; width: number };
export type Part = {
  title: string | null;
  /** What could not be read, or that there is nothing. */
  problem: string | null;
  notes: string[];
  /** ACROSS and DOWN have two columns: read from left to right, or the left one first. TABLE has `columns`. */
  layout: 'LIST' | 'ACROSS' | 'DOWN' | 'TABLE';
  columns: Column[];
  rows: Row[];
  /** It began on the page before, where its problem and its notes are. */
  isContinued: boolean;
};
/** `again` is said on every page but the first one, which has it in its own way. */
export type Pages = { isSmall: boolean; pages: Part[][]; again: string | null };

// --- millimetres on paper: the sizes of print.module.css ---

/** Letter, 215.9 x 279.4, with margins of 12. Some of it stays free: letters are counted here, not measured. */
const PAGE = { width: 191.3, height: 255.4 - 4 };
/** As --step in the CSS. */
const SMALL = 0.84;
/** The heights of letters, which one step makes smaller, but not for the title of a card: that one is always 20 pt. */
const TEXT = { page: 3.5, name: 6.4, title: 4.9, body: 3.7, small: 3.2, list: 4.4, large: 5.3, card: 7.06 } as const;
const LINE = 1.3;
const GAP = 5;
/** Before each of several lines of a fact. */
const MARK = 4;
const COLUMN = (PAGE.width - GAP) / 2;
const PICTURE = 22;
/** How many results stand side by side. */
export const VALUES_IN_LINE = 4;

const SPACE = 0.18;
/** For a letter of height 1 in the bold of the sheet, each group by its widest one. Any other letter counts as the widest. */
const WIDTHS: [RegExp, number][] = [
  [/[iíjlI]/, 0.28], [/[rft.,:;!¡()']/, 0.41], [/[aáceéhknñsuúüvxyz\d/¿?-]/, 0.61], [/[bdgoópq]/, 0.67], [/[A-FHJ-LNP-VX-ZÁÉÍÚÑ+<>]/, 0.78],
];
const letterWidth = (letter: string): number => WIDTHS.find(([letters]) => letters.test(letter))?.[1] ?? 1.05;

/** How many lines of `width` a text takes in letters of `size`: as many as it really does, or more. */
export function linesIn(text: string, width: number, size: number): number {
  const room = width / size;
  return text.split('\n').reduce((sum, paragraph) => {
    let [lines, used] = [1, 0];
    for (const word of paragraph.trim().split(/\s+/)) {
      const length = [...word].reduce((total, letter) => total + letterWidth(letter), 0);
      if (used > 0 && used + SPACE + length > room) [lines, used] = [lines + 1, 0];
      used += (used > 0 ? SPACE : 0) + length;
      // A word that is longer than a line goes on on the next one.
      for (; used > room; used -= room) lines += 1;
    }
    return sum + lines;
  }, 0);
}

const heightOf = (text: string, width: number, size: number, line = LINE): number => linesIn(text, width, size) * size * line;
const highest = (heights: number[]): number => Math.max(0, ...heights);
const total = (heights: number[]): number => heights.reduce((sum, height) => sum + height, 0);

/** Two texts at the two ends of one line, or one under the other where they do not fit. */
function endsHeight(left: string, right: string, width: number): number {
  const isOneLine = linesIn(`${left} ${right}`, width - GAP, TEXT.list) === 1;
  return (isOneLine ? 1 : linesIn(left, width, TEXT.list) + linesIn(right, width, TEXT.list)) * TEXT.list * LINE;
}

function valuesHeight(values: PrintedValue[], width: number): number {
  const each = values.map(({ text, on, range, call }) => (
    heightOf(text, width - 1, TEXT.body) + total([on, range, call].map((one) => (one ? heightOf(one, width - 1, TEXT.small) : 0)))
  ));
  return total(each.map((_, index) => (index % VALUES_IN_LINE === 0 ? highest(each.slice(index, index + VALUES_IN_LINE)) + 0.8 : 0)));
}

/** Who asks a question at the next visit, if somebody said so. */
export const asksText = ({ asks }: Pick<Extract<Row, { kind: 'QUESTION' }>, 'asks'>): string | null => asks && `Lo pregunta ${asks}`;

/** `step` makes everything smaller, so that more fits; a width and a height are here as they are before that. */
function rowHeight(row: Row, width: number, columns: Column[], step: number): number {
  const cell = (index: number) => (width * columns[index].width) / 100 - 2;
  switch (row.kind) {
    case 'FACT':
      return 3 + heightOf(row.title, width, TEXT.body) + total(row.lines.map((line) => heightOf(line, width - (row.isList ? MARK : 0), TEXT.large)))
        + (row.gap ? heightOf(row.gap, width, TEXT.large) : 0);
    case 'CARD': {
      const beside = heightOf(row.title, width - 7 - PICTURE - 3, TEXT.card / step, 1.15) + (row.word ? TEXT.list * LINE : 0);
      return 11 + Math.max(PICTURE, beside) + heightOf(row.line, width - 7, TEXT.large);
    }
    case 'PILL':
      return 1.8 + endsHeight(`${row.name} ${row.dose}`, row.when, width);
    case 'TEST':
      return 1.8 + endsHeight(`${row.title} ${row.value}`, row.on, width)
        + total([row.word, row.open].map((word) => (word ? heightOf(word.text, width, TEXT.body) : 0)));
    case 'DAY':
      return 1.8 + highest([row.name, ...(row.cells ?? [])].map((text, index) => heightOf(text, cell(index), TEXT.body)));
    case 'LAB':
      return 1.8 + highest([
        ...[row.title, row.range, row.limit].slice(0, columns.length - 1).map((text, index) => heightOf(text, cell(index), TEXT.body)),
        Math.max(TEXT.body * LINE, valuesHeight(row.values, cell(columns.length - 1) / VALUES_IN_LINE))
          + total(row.calls.map((call) => 1 + heightOf(call, cell(columns.length - 1), TEXT.body))),
      ]);
    case 'QUESTION':
      return 1.8 + heightOf([row.visit, row.text, asksText(row)].filter(Boolean).join(' '), width, TEXT.list);
    case 'NOTED':
      return 1.8 + heightOf(`${row.title} ${row.text}`, width, TEXT.body);
  }
}

function partHeight({ title, problem, notes, layout, columns, rows }: Part, step: number): number {
  const width = PAGE.width / step;
  const head = 3 + (title === null ? 0 : 2 + heightOf(`${title} (sigue)`, width, TEXT.title))
    + total([problem, ...notes].map((text) => (text ? heightOf(text, width, TEXT.body) : 0))) + (problem || notes.length > 0 ? 1.5 : 0)
    + (layout === 'TABLE' && rows.length > 0
      ? 2 + highest(columns.map((column) => heightOf(column.title, (width * column.width) / 100 - 2, TEXT.small))) : 0);
  if (layout === 'LIST' || layout === 'TABLE') return head + total(rows.map((row) => rowHeight(row, width, columns, step)));
  const heights = rows.map((row) => rowHeight(row, (width - GAP) / 2, columns, step));
  const count = Math.ceil(rows.length / 2);
  return head + total(Array.from({ length: count }, (_, line) => highest(
    layout === 'DOWN' ? [heights[line], heights[line + count] ?? 0] : heights.slice(line * 2, line * 2 + 2),
  )));
}

/** Whose it is, of when, and which page of how many: on every page. */
const headHeight = (name: string, step: number): number => 5 + 2 * TEXT.page * LINE + heightOf(name, PAGE.width / step, TEXT.name);

/** Each page takes as many rows as it holds. A row that is higher than a page has one of its own: it is never cut off. */
function pagesOf(parts: Part[], name: string, again: string | null, step: number): Part[][] {
  const pages: Part[][] = [[]];
  let room = PAGE.height / step - headHeight(name, step);
  let used = 0;
  const fits = (part: Part) => used + partHeight(part, step) <= room;
  for (const part of parts) {
    let rest = part;
    while (!fits(rest)) {
      const isEmptyPage = pages.at(-1)!.length === 0;
      if (isEmptyPage && rest.rows.length <= 1) break;
      const start = (count: number): Part => ({ ...rest, rows: rest.rows.slice(0, count) });
      let count = Math.max(0, rest.rows.length - 1);
      while (count > 0 && !fits(start(count))) count -= 1;
      if (isEmptyPage) count = Math.max(1, count);
      if (count > 0) {
        pages.at(-1)!.push(start(count));
        rest = { ...rest, problem: null, notes: [], rows: rest.rows.slice(count), isContinued: true };
      }
      // Every page after the first one has this line too.
      if (pages.length === 1 && again !== null) room -= heightOf(again, PAGE.width / step, TEXT.body);
      pages.push([]);
      used = 0;
    }
    pages.at(-1)!.push(rest);
    used += partHeight(rest, step);
  }
  return pages;
}

/** In letters of the normal size, unless small ones need fewer pages. */
export function sheetPages(parts: Part[], name: string, again: string | null = null): Pages {
  const normal = pagesOf(parts, name, again, 1);
  const small = normal.length === 1 ? normal : pagesOf(parts, name, again, SMALL);
  return small.length < normal.length ? { isSmall: true, pages: small, again } : { isSmall: false, pages: normal, again };
}

// --- long texts: a page can only end between two rows, so they are several ---

/** As many lines as are together on one page. */
const MOST_LINES = 16;

/** The lines that a text has of its own. An empty one says nothing. */
const ownLines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** A line that alone takes more than MOST_LINES on paper is cut between two words. */
function piecesOf(line: string, width: number, size: number): string[] {
  if (linesIn(line, width, size) <= MOST_LINES) return [line];
  const pieces: string[] = [];
  for (const word of line.split(/\s+/)) {
    const longer = pieces.length > 0 ? `${pieces.at(-1)} ${word}` : word;
    if (pieces.length > 0 && linesIn(longer, width, size) <= MOST_LINES) pieces.splice(-1, 1, longer);
    else pieces.push(word);
  }
  return pieces;
}

/** Lines in groups of at most MOST_LINES on paper, one group when there are fewer. */
function groupsOf(lines: string[], width: number, size: number): string[][] {
  const groups: string[][] = [[]];
  let used = 0;
  for (const line of lines.flatMap((one) => piecesOf(one, width, size))) {
    const count = linesIn(line, width, size);
    if (used > 0 && used + count > MOST_LINES) {
      groups.push([]);
      used = 0;
    }
    groups.at(-1)!.push(line);
    used += count;
  }
  return groups;
}

const goesOn = (title: string, index: number): string => (index === 0 ? title : `${title} (sigue)`);

/** The items of a list, or the lines of a text: to whoever reads them both are one thing under the other. */
export function factRows({ gap, ...fact }: Fact): Extract<Row, { kind: 'FACT' }>[] {
  const all = fact.lines.flatMap(ownLines);
  const isList = all.length > 1;
  return groupsOf(all, COLUMN - (isList ? MARK : 0), TEXT.large).map((lines, index, groups) => (
    { kind: 'FACT', ...fact, title: goesOn(fact.title, index), lines, isList, ...(gap && index === groups.length - 1 && { gap }) }
  ));
}

export function notedRows(title: string, text: string): Extract<Row, { kind: 'NOTED' }>[] {
  return groupsOf(ownLines(text), PAGE.width, TEXT.body).map((lines, index) => ({ kind: 'NOTED', title: goesOn(title, index), text: lines.join('\n') }));
}

export function questionRows(text: string, asks: string | null, visit: string | null = null): Extract<Row, { kind: 'QUESTION' }>[] {
  return groupsOf(ownLines(text), PAGE.width, TEXT.list).map((lines, index, all) => (
    { kind: 'QUESTION', visit, text: `${index === 0 ? '' : '(sigue) '}${lines.join('\n')}`, asks: index === all.length - 1 ? asks : null }
  ));
}
