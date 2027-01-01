import type {
  HealthRecord, HealthSummary, LabTest, PictureName, StoryCard, StoryChart, StoryItem,
} from '../../../integration/health/health-contract.ts';
import type { DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import type { FoodKind } from '../nutrition/doctor-day-model.ts';
import { chartLayout, plotHeight } from './chart-layout.ts';
import { dated, labLabel } from './health-format.ts';
import { labSeries, limitLines, type LabSeries } from './labs-model.ts';
import type { StatusWord, UrgentAlert } from './today-model.ts';
import { trendNotes, trendPoints, trendWords } from './trend-model.ts';

// What La historia shows: the explanation that somebody said yes to in the chat, card by card. Pure. It shortens
// nothing, and a theory never leaves its own group: the tiles and "En corto" have only what the card says as a fact.

type LabRecord = HealthRecord<'LAB'>;

export type PointGroup = 'known' | 'think' | 'ask';
/** One part of "Saber más". */
export type Block =
  | { kind: 'TEXT'; text: string }
  /** `isOld`: as for a card. `food`: its mark stands in the place of the drawing, which is the same for all of them. */
  | ({ kind: 'ITEM'; isOld: boolean; food: FoodKind | null } & StoryItem)
  | { kind: 'POINTS'; group: PointGroup; title: string; mark: string; texts: string[] }
  | {
    kind: 'CHART'; title: string;
    /** Null when there is none, and when the title has it already. */
    unit: string | null;
    /** Null when there is nothing to draw, and then `problem` says why. */
    series: LabSeries | null;
    problem: string | null;
    /** Between the first and the last drawn result: they are lines in the chart, with their words under it. */
    marks: StoryChart['marks'];
    /** Every mark that no chart of the card can draw, in words. */
    otherMarks: string[];
    /** Drawn as small as it can be read: the warnings over the card, or the words under it, leave little room. */
    isSmall: boolean;
    /** How much less high it is, because even a small one would be too high for its page. */
    lower: number;
  }
  /**
   * What the chart before it does not say, one line for each result: there is no list of them here as in Exámenes.
   * `isUnder`: it goes on under that chart, or under the same words, and does not say its title again.
   */
  | { kind: 'RESULTS'; title: string; unit: string | null; texts: string[]; isUnder: boolean };

export type CardView = {
  /** Its place in the explanation, from 1. */
  number: number;
  picture: PictureName;
  title: string;
  line: string;
  /** How it looks: good news of an old explanation is a plain card. */
  tone: StoryCard['tone'];
  word: StatusWord | null;
  /** Its drawing says that all is well, and a newer report may have changed that: it is there without its check and its needle. */
  isOld: boolean;
  /** For a card that asks for a call: the ones that no warning over it brings. */
  calls: 'BOTH' | 'EMERGENCY' | null;
  /** "Saber más", one screen after the other. Empty when the card has nothing more. */
  pages: Block[][];
};

export type StoryModel =
  /** `note` is for a report that the explanation does not know. */
  | { kind: 'STORY'; asOf: string; note: string | null; cards: CardView[] }
  | { kind: 'EMPTY' | 'UNREADABLE' };

// --- a report that the explanation does not know ---

/**
 * The explanation does not know a report of a later day, nor one that was saved after it: an older one that came late,
 * or one with another value now. The summary has the newest reports too, so this is known also without the list.
 */
function noteOf({ savedAt, payload: { asOf } }: HealthRecord<'STORY'>, labs: LabRecord[], { latestLabs, today }: HealthSummary): string | null {
  const reports = [...labs, ...latestLabs].filter((one) => !one.payload.withdrawn);
  const newestOf = (some: LabRecord[]) => some.map((one) => one.payload.takenOn).sort().at(-1);
  const newest = newestOf(reports);
  if (newest !== undefined && newest > asOf) return `Hay un examen del ${dated(newest, today?.date)} que esta explicación todavía no incluye.`;
  const late = newestOf(reports.filter((one) => Date.parse(one.savedAt) > Date.parse(savedAt)));
  return late === undefined ? null : `El examen del ${dated(late, today?.date)} se anotó después de esta explicación.`;
}

// --- the parts of a card ---

const GROUPS: { group: PointGroup; title: string; mark: string }[] = [
  { group: 'known', title: 'Lo que sabemos', mark: '✓' },
  { group: 'think', title: 'Lo que creemos, sin comprobar', mark: '?' },
  { group: 'ask', title: 'Lo que falta saber', mark: '…' },
];

type ChartBlock = Extract<Block, { kind: 'CHART' }>;

function chartsOf(chart: StoryChart, labs: DataEnvelope<LabRecord[]>, summary: HealthSummary, room: number): Block[] {
  const today = summary.today?.date;
  const size = { isSmall: room < CHART_ROOM, lower: 0 };
  const isInside = ({ on }: { on: string }) => on >= chart.start && (chart.end === null || on <= chart.end);
  const nothing = (title: string, problem: string): ChartBlock => (
    { kind: 'CHART', title, unit: null, series: null, problem, marks: [], otherMarks: [], ...size }
  );
  const span = chart.end === null
    ? `desde el ${dated(chart.start, today)}` : `entre el ${dated(chart.start, today)} y el ${dated(chart.end, today)}`;

  const chartsFor = (test: LabTest): ChartBlock[] => {
    const name = labLabel({ test, label: null });
    if (labs.delivery !== 'READY' || !labs.data) return [nothing(name, 'No se pudieron leer los exámenes, así que falta este gráfico.')];
    const drawn = labSeries(labs.data, test, summary)
      .map((series) => ({ ...series, points: series.points.filter(isInside) }))
      .filter((series) => series.points.length > 0);
    if (drawn.length === 0) return [nothing(name, `No hay ningún resultado de ${name} ${span}.`)];
    return drawn.map((series): ChartBlock => {
      const dates = trendPoints(series.points).map((point) => point.on);
      const marks = chart.marks.filter(({ on }) => dates.length > 0 && on >= dates[0] && on <= dates.at(-1)!);
      // Two units are two charts: a line from one to the other would say something false.
      const unit = series.unit ?? 'sin unidad';
      const named = drawn.length === 1 ? { title: name, unit } : { title: `${name}, ${unit}`, unit: null };
      return { kind: 'CHART', ...named, series, problem: null, marks, otherMarks: [], ...size };
    });
  };

  const charts = chart.tests.flatMap(chartsFor);
  const others = chart.marks.filter((mark) => !charts.some((one) => one.marks.includes(mark)));
  charts.at(-1)!.otherMarks = others.map((mark) => `${dated(mark.on, today)}: ${mark.text}`);
  const fitted = charts.map((one) => ({ ...one, lower: Math.max(0, Math.ceil((heightOf(one) - room) / scaleOf(one))) }));
  return fitted.flatMap((one): Block[] => {
    const texts = wordsOf(one, today);
    return texts.length > 0 ? [one, { kind: 'RESULTS', title: one.title, unit: one.unit, texts, isUnder: false }] : [one];
  });
}

/** What the drawing of a chart leaves unsaid. The same facts always make the same drawing (see TrendChart). */
function wordsOf({ series, marks, lower }: ChartBlock, today: string | undefined): string[] {
  if (!series) return [];
  const points = trendPoints(series.points);
  return trendWords(series.points, points.length > 0 ? chartLayout({ points, limits: limitLines(series.limit), marks, today, lower }) : null, today);
}

/** A drawing with a check mark: good news, whatever the tone of its card. */
const isGoodNews = (picture: PictureName): boolean => picture === 'GAUGE_OK';

/** The words of the list of the doctor, alone or before more about that food. Nothing else is guessed. */
const FOODS: [RegExp, FoodKind][] = [[/^(permitid[oa]s?|puede)(?![^.,:;])/i, 'ALLOWED'], [/^poco(?![^.,:;])/i, 'LIMITED'], [/^evitar(?![^.,:;])/i, 'AVOID']];
const foodOf = ({ picture, text }: StoryItem): FoodKind | null => (
  picture === 'FOOD' ? FOODS.find(([word]) => word.test(text?.trim() ?? ''))?.[1] ?? null : null
);

/** `hasNewer`: a report came after the explanation. What a card says is important stays as it is, and so does a warning about a food. */
function blocksOf(card: StoryCard, labs: DataEnvelope<LabRecord[]>, summary: HealthSummary, room: number, hasNewer: boolean): Block[] {
  return [
    ...(card.text === null ? [] : [{ kind: 'TEXT' as const, text: card.text }]),
    ...card.items.map((item) => {
      const food = foodOf(item);
      return {
        kind: 'ITEM' as const, ...item, food: hasNewer && food === 'ALLOWED' ? null : food,
        isOld: hasNewer && card.tone !== 'URGENT' && isGoodNews(item.picture),
      };
    }),
    ...GROUPS.flatMap(({ group, ...words }) => (
      card[group].length === 0 ? [] : [{ kind: 'POINTS' as const, group, ...words, texts: card[group] }]
    )),
    ...(card.chart ? chartsOf(card.chart, labs, summary, room) : []),
  ];
}

// --- pages: a long card is several screens and no scroll ---

/** Pixels for one page on a phone of 390 x 740, with nothing over the card. */
const ROOM = 305;
const NOTE_ROOM = 54;
/** "No se pudieron leer los días anteriores", with its button. */
const DAYS_ROOM = 62;
/** Never less: many warnings would make a page per sentence, and two rows of numbers. Such a page scrolls a little. */
const LEAST_ROOM = 150;
/** With less than this a chart is a small one. */
const CHART_ROOM = 200;
/** The calls of an urgent card, over every page of it: two side by side need another line. */
const CALLS_ROOM = { BOTH: 68, EMERGENCY: 52 };

const lines = (text: string, perLine: number): number => Math.ceil(text.length / perLine);
/** The warnings over the card with their calls: two of them side by side need another line. */
const bannerRoom = (urgent: UrgentAlert[]): number => (urgent.length === 0 ? 0 : (
  (urgent[0].code === 'CALL_NOW' ? 83 : 67) + urgent.reduce((sum, { text }) => sum + 5 + lines(text, 42) * 19, 0)
));
const TEXT_LINE = 22;
const TEXT_CHARS = 38;
const POINT_TITLE = 18;
const RESULTS_TITLE = 30;
const pointHeight = (text: string): number => lines(text, 34) * 21 + 22;

/** Pixels for one unit of the drawing. */
const scaleOf = (chart: ChartBlock): number => (chart.isSmall ? 1 : 1.125);

function heightOf(block: Block): number {
  switch (block.kind) {
    case 'TEXT': return lines(block.text, TEXT_CHARS) * TEXT_LINE + 6;
    case 'ITEM': return Math.max(48, 21 + (block.text ? lines(block.text, 32) * 20 : 0)) + 8;
    case 'POINTS': return POINT_TITLE + block.texts.reduce((sum, text) => sum + pointHeight(text), 0);
    case 'CHART': {
      const marks = (block.marks.length + block.otherMarks.length) * 18;
      if (!block.series) return 70 + marks;
      const points = trendPoints(block.series.points);
      // Nothing to draw: one sentence says so (see TrendChart).
      if (points.length === 0) return 30 + 18 + marks;
      const notes = trendNotes(block.series.points, 0, false).reduce((sum, note) => sum + lines(note, 48) * 18, 0);
      const drawing = plotHeight(points, block.lower) + (block.marks.length > 0 ? 70 : 55);
      return drawing * scaleOf(block) + 30 + marks + notes;
    }
    case 'RESULTS': return RESULTS_TITLE + 8 + block.texts.reduce((sum, text) => sum + lines(text, 44) * 18, 0);
  }
}

/** The start of `text` that fits in `height`, up to the end of a sentence or at least of a word, and the rest. */
function cutText(text: string, height: number): [string, string] {
  const most = Math.floor(height / TEXT_LINE) * TEXT_CHARS;
  const start = text.slice(0, most);
  const end = start.match(/^[\s\S]*[.!?]\s+/)?.[0].length ?? start.match(/^[\s\S]*\s/)?.[0].length ?? most;
  return [text.slice(0, end), text.slice(end)];
}

/** `block` as pieces that each fit on a page of their own. A group stays together while one page can hold it. */
function pieces(block: Block, room: number): Block[] {
  if (heightOf(block) <= room) return [block];
  if (block.kind === 'POINTS' || block.kind === 'RESULTS') return block.texts.map((text) => ({ ...block, texts: [text] }));
  if (block.kind !== 'TEXT') return [block];
  const [start, rest] = cutText(block.text, room - 6);
  return [{ ...block, text: start }, ...pieces({ ...block, text: rest }, room)];
}

/** The height of its title, when `block` goes on under the same words and says them only once. */
function sharedTitle(before: Block | undefined, block: Block): number {
  if (block.kind === 'POINTS') return before?.kind === 'POINTS' && before.group === block.group ? POINT_TITLE : 0;
  const isAbout = (before?.kind === 'CHART' || before?.kind === 'RESULTS') && block.kind === 'RESULTS' && before.title === block.title;
  return isAbout ? RESULTS_TITLE : 0;
}

/** `block` under `before`, which has the same title. */
function under(before: Block, block: Block): Block[] {
  if (before.kind === 'POINTS' && block.kind === 'POINTS') return [{ ...before, texts: [...before.texts, ...block.texts] }];
  if (before.kind === 'RESULTS' && block.kind === 'RESULTS') return [{ ...before, texts: [...before.texts, ...block.texts] }];
  return [before, block.kind === 'RESULTS' ? { ...block, isUnder: true } : block];
}

/** The same chart drawn smaller, for the words that go under it. */
const smaller = (block: Block | undefined): Block | null => (block?.kind === 'CHART' && !block.isSmall ? { ...block, isSmall: true } : null);

function pagesOf(blocks: Block[], room: number): Block[][] {
  const pages: Block[][] = [];
  let used = Infinity;
  for (const piece of blocks.flatMap((block) => pieces(block, room))) {
    const page = pages.at(-1);
    const before = page?.at(-1);
    // What belongs to the block before it goes under the same words, unless a new page begins with it.
    const title = sharedTitle(before, piece);
    const height = heightOf(piece) - title;
    const small = title > 0 ? smaller(before) : null;
    const saved = small ? heightOf(before!) - heightOf(small) : 0;
    if (page && small && used + height > room && used + height - saved <= room) {
      page.splice(-1, 1, ...under(small, piece));
      used += height - saved;
    } else if (!page || used + height > room) {
      pages.push([piece]);
      used = heightOf(piece);
    } else {
      if (title > 0) page.splice(-1, 1, ...under(before!, piece));
      else page.push(piece);
      used += height;
    }
  }
  return pages;
}

// --- the explanation ---

const WORDS: Record<StoryCard['tone'], StatusWord | null> = {
  PLAIN: null, GOOD: { tone: 'taken', text: 'Buena noticia' }, URGENT: { tone: 'urgent', text: 'Importante' },
};

/**
 * `urgent` are the warnings that the page already shows over the cards, the most serious first, with their calls.
 * Without `areDaysRead` it also says there that one may be missing.
 */
export function storyModel(
  story: DataEnvelope<HealthRecord<'STORY'>[]>, labs: DataEnvelope<LabRecord[]>, urgent: UrgentAlert[], summary: HealthSummary,
  areDaysRead: boolean,
): StoryModel {
  if (story.delivery !== 'READY' || !story.data) return { kind: 'UNREADABLE' };
  const record = story.data.at(-1);
  if (!record) return { kind: 'EMPTY' };
  const { payload } = record;
  const note = noteOf(record, labs.data ?? [], summary);
  const room = ROOM - (note ? NOTE_ROOM : 0) - (areDaysRead ? 0 : DAYS_ROOM) - bannerRoom(urgent);
  const missingCalls = urgent.length === 0 ? 'BOTH' : urgent[0].code === 'CALL_NOW' ? null : 'EMERGENCY';
  return {
    kind: 'STORY', asOf: dated(payload.asOf, summary.today?.date), note,
    cards: payload.cards.map((card, index) => {
      const isOld = note !== null && card.tone !== 'URGENT' && (card.tone === 'GOOD' || isGoodNews(card.picture));
      const tone = isOld ? 'PLAIN' : card.tone;
      const calls = tone === 'URGENT' ? missingCalls : null;
      const pageRoom = room - (calls ? CALLS_ROOM[calls] : 0);
      return {
        number: index + 1, picture: card.picture, title: card.title, line: card.line, tone, word: WORDS[tone], isOld, calls,
        pages: pagesOf(blocksOf(card, labs, summary, pageRoom, note !== null), Math.max(LEAST_ROOM, pageRoom)),
      };
    }),
  };
}

/** The card that the address opens, or none. */
export const cardAt = <Card extends { number: number }>(cards: Card[], asked: string | null): Card | undefined => (
  cards.find((card) => String(card.number) === asked)
);

/** For the log: which part could not be read, never a value. */
export function storyOutcome({ story, questions, isEmergencyRead, areLabsRead }: {
  story: StoryModel['kind']; questions: 'READY' | 'UNREADABLE'; isEmergencyRead: boolean; areLabsRead: boolean;
}): string {
  return [
    story, questions === 'UNREADABLE' && 'WITHOUT_QUESTIONS', !isEmergencyRead && 'WITHOUT_EMERGENCY', !areLabsRead && 'WITHOUT_LABS',
  ].filter(Boolean).join('_');
}
