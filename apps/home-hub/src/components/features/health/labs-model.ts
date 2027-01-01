import {
  LAB_TESTS, type HealthRecord, type HealthSummary, type LabResult, type LabTest,
} from '../../../integration/health/health-contract.ts';
import type { DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { askDoctor, dated, decimalText, labLabel, rangeText } from './health-format.ts';
import type { StatusWord } from './today-model.ts';

// What Exámenes shows, from the reports the service keeps. Pure. What still asks for a call comes only from
// `openLabCalls`, and what to ask the doctor about only from the alerts of each report: neither is worked out here.

type LabRecord = HealthRecord<'LAB'>;
/** One printed result with what the service said about it. */
type Entry = {
  key: string;
  on: string;
  result: LabResult;
  /** It still asks for a call. */
  open: boolean;
  /** Beyond a limit of the doctor; a later result may have settled it. */
  beyond: boolean;
  /** Outside the range of the laboratory, where the doctor has no limit: something to ask about. */
  asks: boolean;
  /** Outside that range at all. Where a limit of the doctor counts instead, nothing is asked, but the fact is said. */
  outside: boolean;
};

// --- units and numbers, read as svc-health reads them ---

const plainUnit = (unit: string | null): string => (unit ?? '').replace(/\s+/g, '').toLowerCase();
/** One charge per ion: for these two the same number in both units. */
const ONE_CHARGE: readonly LabTest[] = ['POTASSIUM', 'SODIUM'];
const SAME_UNIT = ['mmol/l', 'meq/l', 'mmol/lt', 'meq/lt'];

/** Results with the same key can share one line and one limit. */
function unitKey(test: LabTest, unit: string | null): string {
  const plain = plainUnit(unit);
  return ONE_CHARGE.includes(test) && SAME_UNIT.includes(plain) ? SAME_UNIT[0] : plain;
}

const NUMBER = /^[+-]?\d+(?:[.,]\d+)?$/;
/** "1,234" is a thousand to one laboratory and one and a bit to another. */
const AMBIGUOUS = /^[+-]?(?!0[.,])\d{1,3}[.,]\d{3}$/;

/** The number a printed value surely is, or null: "<0,5" is not a point on a line. */
export function labNumber(text: string): number | null {
  const printed = text.trim();
  return NUMBER.test(printed) && !AMBIGUOUS.test(printed) ? Number(printed.replace(',', '.')) : null;
}

// --- the results, oldest first ---

/** The limits of the doctor for one test, as plain decimals. */
export type Limit = { above: string | null; below: string | null };

/** The strictest limit on each side for results in this unit, or null. */
function limitOf({ targets }: HealthSummary, test: LabTest, unit: string | null): Limit | null {
  const own = (targets?.payload.labCall ?? []).filter((one) => one.test === test && unitKey(test, one.unit) === unitKey(test, unit));
  const strictest = (values: (string | null)[], sign: 1 | -1) => (
    values.filter((value) => value !== null).sort((a, b) => sign * (Number(a) - Number(b)))[0] ?? null
  );
  return own.length === 0
    ? null
    : { above: strictest(own.map((one) => one.above), 1), below: strictest(own.map((one) => one.below), -1) };
}

function isOutside(value: number | null, low: string | null, high: string | null): boolean {
  return value !== null && ((low !== null && value < Number(low)) || (high !== null && value > Number(high)));
}

/** An alert names a test, not a result. Where a report has the test twice, it is about the one that is outside. */
function warned(record: LabRecord, code: 'CALL_DOCTOR' | 'ASK_SPECIALIST', outside: (result: LabResult) => boolean) {
  return (result: LabResult): boolean => {
    if (!record.alerts.some((alert) => alert.code === code && alert.field === result.test)) return false;
    const twins = record.payload.results.filter((one) => one.test === result.test);
    return outside(result) || !twins.some(outside);
  };
}

/** Every result that counts, oldest first. An open call is there also when its report was not in this read. */
function entriesOf(labs: LabRecord[], summary: HealthSummary): Entry[] {
  const calls = summary.openLabCalls;
  const isCall = (call: (typeof calls)[number], key: string, { test, label, valueText, unit }: LabResult) => (
    call.key === key && call.test === test && call.label === label && call.valueText === valueText && call.unit === unit
  );
  const entries = labs
    .filter((record) => !record.payload.withdrawn)
    .sort((a, b) => a.payload.takenOn.localeCompare(b.payload.takenOn) || a.savedAt.localeCompare(b.savedAt))
    .flatMap((record): Entry[] => {
      const beyond = warned(record, 'CALL_DOCTOR', ({ test, unit, valueText }) => {
        const limit = limitOf(summary, test, unit);
        return limit !== null && isOutside(labNumber(valueText), limit.below, limit.above);
      });
      const isOutOfRange = ({ valueText, refLow, refHigh }: LabResult) => isOutside(labNumber(valueText), refLow, refHigh);
      const asks = warned(record, 'ASK_SPECIALIST', isOutOfRange);
      return record.payload.results.map((result) => ({
        key: record.key, on: record.payload.takenOn, result,
        open: calls.some((call) => isCall(call, record.key, result)), beyond: beyond(result), asks: asks(result),
        outside: isOutOfRange(result),
      }));
    });
  const missing = calls.filter((call) => !entries.some((entry) => isCall(call, entry.key, entry.result)));
  return [
    ...entries,
    ...missing.map(({ key, takenOn, ...printed }): Entry => ({
      key, on: takenOn, result: { ...printed, refLow: null, refHigh: null, checked: true }, open: true, beyond: true, asks: false,
      outside: false,
    })),
  ].sort((a, b) => a.on.localeCompare(b.on));
}

const CALL: StatusWord = { tone: 'urgent', text: 'llama al médico' };
const BEYOND: StatusWord = { tone: 'plain', text: 'fuera del límite del médico' };
const OUTSIDE = 'fuera del rango del lab.';
/** What to call a result that is something to ask the doctor about. */
type Ask = (isOutside: boolean) => string;
/** For the sheet of a stranger, to whom "consulta" says nothing. */
export const PLAIN_ASK: Ask = (isOutside) => (isOutside ? OUTSIDE : 'para preguntar al médico');
const NOT_CHECKED = 'sin verificar';
const NO_UNIT = 'sin unidad';

/** What to say about one result, or null. */
function wordOf({ open, beyond, asks, outside, result }: Entry, ask: Ask): StatusWord | null {
  if (open) return CALL;
  if (beyond) return BEYOND;
  const text = [asks ? ask(outside) : outside && OUTSIDE, !result.checked && NOT_CHECKED].filter(Boolean).join(', ');
  return text ? { tone: asks ? 'missing' : 'plain', text } : null;
}

/** What says most comes first: a call, beyond the limit of the doctor, something to ask about, outside the range. */
const rankOf = ({ open, beyond, asks, outside }: Entry): number => (open ? 0 : beyond ? 1 : asks ? 2 : outside ? 3 : 4);

// --- the tiles ---

/** One test with its newest result. `range` shows where there is no word; `open` is an older result that still asks for a call. */
export type LabTile = {
  test: LabTest;
  title: string;
  value: string;
  /** 'sin unidad' where the report has none; null for the tile of several tests. */
  unit: string | null;
  on: string;
  word: StatusWord | null;
  range: string | null;
  open: string | null;
  urgent: boolean;
};

/** Of the newest report the result that says most. */
function newestOf(entries: Entry[]): Entry {
  const { key } = entries.at(-1)!;
  return entries.filter((entry) => entry.key === key)
    .sort((a, b) => rankOf(a) - rankOf(b) || Number(b.result.checked) - Number(a.result.checked))[0];
}

const labRange = ({ refLow, refHigh }: LabResult): string | null => {
  const range = rangeText(refLow, refHigh);
  return range && `lab.: ${range}`;
};

type Ranked = { tile: LabTile; rank: number };

function tileOf(test: LabTest, entries: Entry[], today: string | undefined, ask: Ask): Ranked {
  const newest = newestOf(entries);
  const { valueText, unit } = newest.result;
  const word = wordOf(newest, ask);
  const older = newest.open ? undefined : entries.filter((entry) => entry.open).at(-1);
  const unitOf = (entry: Entry) => (entry.result.unit === null || entry.result.unit === unit ? '' : ` ${entry.result.unit}`);
  const tile: LabTile = {
    test, title: labLabel({ test, label: null }), value: valueText, unit: unit ?? NO_UNIT, on: dated(newest.on, today), word,
    range: word === null ? labRange(newest.result) : null,
    open: older ? `${older.result.valueText}${unitOf(older)} del ${dated(older.on, today)}: ${CALL.text}` : null,
    urgent: newest.open || older !== undefined,
  };
  return { tile, rank: tile.urgent ? 0 : rankOf(newest) };
}

/** One word for all of them, and the date of the newest one that the word is about. */
function othersTile(entries: Entry[], today: string | undefined): Ranked {
  const newest = byName(entries).map((group) => newestOf(group));
  const asking = newest.filter((entry) => entry.asks);
  const unread = newest.filter((entry) => !entry.result.checked);
  const text = [
    asking.length > 0 && 'consulta',
    unread.length > 0 && (unread.length === newest.length ? NOT_CHECKED : `${unread.length} ${NOT_CHECKED}`),
  ].filter(Boolean).join(', ');
  const about = [asking, unread, newest].find((some) => some.length > 0)!;
  const tile: LabTile = {
    test: 'OTHER', title: 'Otros', value: newest.length === 1 ? '1 examen' : `${newest.length} exámenes`, unit: null,
    on: dated(about.map((entry) => entry.on).sort().at(-1)!, today),
    word: text ? { tone: asking.length > 0 ? 'missing' : 'plain', text } : null, range: null, open: null, urgent: false,
  };
  return { tile, rank: Math.min(...newest.map(rankOf)) };
}

/** What says most first (see `rankOf`), then the order of LAB_TESTS. */
export function labTiles(labs: LabRecord[], summary: HealthSummary, ask: Ask = () => 'consulta'): LabTile[] {
  const entries = entriesOf(labs, summary);
  const today = summary.today?.date;
  return LAB_TESTS.flatMap((test) => {
    const own = entries.filter((entry) => entry.result.test === test);
    if (own.length === 0) return [];
    return [test === 'OTHER' ? othersTile(own, today) : tileOf(test, own, today, ask)];
  }).sort((a, b) => a.rank - b.rank).map(({ tile }) => tile);
}

// --- one test ---

export type LabPoint = {
  on: string;
  /** As printed. */
  text: string;
  /** Null when it is not surely a number: then it is in the list and not in the chart. */
  value: number | null;
  word: StatusWord | null;
  /** It still asks for a call. */
  urgent: boolean;
  /** The unit to write beside it, where that is not the one of the series. */
  otherUnit: string | null;
  range: string | null;
  /** Outside that range, whatever else is said about it. */
  isOutside: boolean;
};
/** Results in one unit, oldest first. Two units are never one line. */
export type LabSeries = {
  unit: string | null;
  points: LabPoint[];
  limit: Limit | null;
  /** Why there is no limit here, for a test that can have one. */
  limitNote: string | null;
  /** How many older results are left out. */
  hidden: number;
};

function pointOf(entry: Entry, isNewest: boolean, otherUnit: string | null, ask: Ask): LabPoint {
  const { result, on, open } = entry;
  return {
    on, text: result.valueText, value: labNumber(result.valueText),
    word: wordOf(entry, isNewest ? ask : () => OUTSIDE), urgent: open,
    otherUnit, range: rangeText(result.refLow, result.refHigh), isOutside: entry.outside || entry.asks,
  };
}

function limitNoteOf(summary: HealthSummary, test: LabTest, limit: Limit | null): string | null {
  // Only svc-health decides which limits are missing, and it counts this test and no other one.
  const isMissing = test === 'POTASSIUM' && summary.missingLimits.includes('POTASSIUM');
  if (limit) return isMissing ? 'Falta el límite del médico para un valor alto' : null;
  const units = (summary.targets?.payload.labCall ?? []).filter((one) => one.test === test).map((one) => one.unit);
  if (units.length > 0) return `El límite del médico está en ${[...new Set(units)].join(' y ')}`;
  return isMissing ? 'Falta el límite del médico' : null;
}

/** The lines of a chart, each with its name. */
export function limitLines(limit: Limit | null): { value: number; text: string }[] {
  const line = (value: string | null | undefined, name: string) => (
    value ? [{ value: Number(value), text: `${name} ${decimalText(value)}` }] : []
  );
  return [
    ...line(limit?.above, limit?.below ? 'Límite alto del médico' : 'Límite del médico'),
    ...line(limit?.below, 'Límite bajo del médico'),
  ];
}

/** One series per unit, the one with the newest result first. */
export function labSeries(labs: LabRecord[], test: LabTest, summary: HealthSummary): LabSeries[] {
  const entries = entriesOf(labs, summary).filter((entry) => entry.result.test === test);
  const keyOf = (entry: Entry) => unitKey(test, entry.result.unit);
  const newest = entries.at(-1)?.key;
  const keys = [...new Set(entries.toReversed().map(keyOf))];
  return keys.map((key) => {
    const own = entries.filter((entry) => keyOf(entry) === key);
    const { unit } = own.at(-1)!.result;
    const limit = limitOf(summary, test, unit);
    return {
      unit, limit, limitNote: limitNoteOf(summary, test, limit), hidden: 0,
      points: own.map((entry) => (
        pointOf(entry, entry.key === newest, plainUnit(entry.result.unit) === plainUnit(unit) ? null : entry.result.unit, () => askDoctor(summary.profile))
      )),
    };
  });
}

// --- the tests without a name of their own ---

export type OtherTest = { name: string; points: LabPoint[] };

const nameOf = (entry: Entry): string => labLabel(entry.result);

/** One group per name, in the order in which the names came. Case and spacing do not make another test. */
function byName(entries: Entry[]): Entry[][] {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const name = nameOf(entry).trim().split(/\s+/).join(' ').toLowerCase();
    groups.set(name, [...(groups.get(name) ?? []), entry]);
  }
  return [...groups.values()];
}

/** Nothing else on the screen has the unit of these, so each has its own. A word such as "negativo" never had one. */
const ownUnit = ({ unit, valueText }: LabResult): string | null => unit ?? (/\d/.test(valueText) ? NO_UNIT : null);

/** What to ask the doctor about first. */
export function otherTests(labs: LabRecord[], summary: HealthSummary, ask: Ask = () => askDoctor(summary.profile)): OtherTest[] {
  return byName(entriesOf(labs, summary).filter((entry) => entry.result.test === 'OTHER'))
    .map((entries) => ({
      asks: newestOf(entries).asks,
      name: nameOf(entries.at(-1)!),
      points: entries.map((entry) => pointOf(entry, entry.key === entries.at(-1)!.key, ownUnit(entry.result), ask)),
    }))
    .sort((a, b) => Number(b.asks) - Number(a.asks))
    .map(({ name, points }) => ({ name, points }));
}

// --- what the page shows ---

export type LabsState =
  | { kind: 'TILES'; tiles: LabTile[] }
  /** `all` is what the address asked for: every result, not only the last ones. */
  | { kind: 'ONE_TEST'; test: LabTest; title: string; all: boolean; series: LabSeries[] }
  | { kind: 'OTHER_TESTS'; all: boolean; tests: OtherTest[]; hidden: number }
  | { kind: 'EMPTY' | 'UNREADABLE' };

const LAST = 5;

/** The last results, and any older one that still asks for a call. */
function lastOf(series: LabSeries): LabSeries {
  const points = series.points.filter((point, index) => point.urgent || index >= series.points.length - LAST);
  return { ...series, points, hidden: series.points.length - points.length };
}

export function labsState(
  summary: HealthSummary, labs: DataEnvelope<LabRecord[]>, params: Record<string, string | string[] | undefined>,
): LabsState {
  if (labs.delivery !== 'READY' || !labs.data) return { kind: 'UNREADABLE' };
  const tiles = labTiles(labs.data, summary);
  if (tiles.length === 0) return { kind: 'EMPTY' };
  const chosen = tiles.find((tile) => tile.test === params.examen);
  if (!chosen) return { kind: 'TILES', tiles };
  const all = params.todos === '1';
  if (chosen.test === 'OTHER') {
    const tests = otherTests(labs.data, summary);
    const shown = all ? tests : tests.map((one) => ({ ...one, points: one.points.slice(-1) }));
    const count = (some: OtherTest[]) => some.reduce((sum, one) => sum + one.points.length, 0);
    return { kind: 'OTHER_TESTS', all, tests: shown, hidden: count(tests) - count(shown) };
  }
  const series = labSeries(labs.data, chosen.test, summary);
  return { kind: 'ONE_TEST', test: chosen.test, title: chosen.title, all, series: all ? series : series.map(lastOf) };
}
