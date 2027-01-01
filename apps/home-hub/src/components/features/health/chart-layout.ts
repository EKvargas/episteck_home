import { dated } from './health-format.ts';

// Where everything in a trend chart goes. Pure: it draws nothing. The points stand at their true distance
// in time, so two dates can be close; then a value moves away from its point and a thin line leads to it.
// No text is ever on another text or on a point. Whatever the data, the work and the width are bounded: a
// value that finds no place is left out and counted, but never the newest one or one that asks for a call.

/** In units of the drawing: one unit is one pixel on a phone 320 pixels wide. */
export const CHART_WIDTH = 264;
export const VALUE_SIZE = 12.5;
export const SMALL_SIZE = 10.5;

export type ChartInput = {
  /** Oldest first. `text` is the value as printed; `urgent` still asks for a call. */
  points: { on: string; value: number; text: string; urgent: boolean }[];
  limits: { value: number; text: string }[];
  marks: { on: string; text: string }[];
  /** Dates of the year of `today` go without it. */
  today: string | undefined;
  /** For a page with little room: how many units less high, up to MOST_LOWER, with its texts as large as ever. */
  lower?: number;
};
type Box = { left: number; right: number; top: number; bottom: number };
type Spot = { x: number; y: number };
type Segment = [Spot, Spot];
type Dot = Spot & { urgent: boolean };
export type ChartText = Box & { text: string };
export type ChartLayout = {
  width: number;
  height: number;
  /** Where the drawing begins: at 0, or higher (below 0) when values need rows of their own over it. */
  start: number;
  /** The plot itself, where the lines of the marks begin and end. */
  top: number;
  bottom: number;
  /** Null for one point: one value is no trend. */
  line: Spot[] | null;
  /** One for each date and value: results with the same ones are one point. */
  dots: Dot[];
  /** In the order of the points, one each at most. `leader` goes from the point to a value that is not beside it. */
  values: (ChartText & { dot: Dot; leader: Segment | null })[];
  /** How many results have no text, for want of room. */
  leftOut: number;
  /** Those results. */
  bare: { on: string; value: number }[];
  ticks: number[];
  /** `days` are the ones that this text names. */
  dates: (ChartText & { days: string[] })[];
  /** `inLegend`: there was no room on the line, so its name is above the chart, beside a piece of the line. */
  limits: { y: number; label: ChartText; inLegend: boolean }[];
  /** A dated text: a line with a number; the text itself is a list under the chart. */
  marks: { on: string; text: string; x: number; label: ChartText }[];
};

const DAY_MS = 86_400_000;
const VALUE_HEIGHT = 13;
const SMALL_HEIGHT = 12;
/** From the middle of a point to its value. */
const NEAR = 7;
const SIDE = 10;
const LEGEND_KEY = 22;

// Wide enough for the fonts of every theme; the browser test measures the real ones.
const NARROW = /[.,:;' ]/;
const textWidth = (text: string, size: number): number => (
  [...text].reduce((sum, char) => sum + (NARROW.test(char) ? 0.34 : 0.63), 0) * size
);

const box = (left: number, top: number, width: number, height: number): Box => (
  { left, right: left + width, top, bottom: top + height }
);
const overlaps = (a: Box, b: Box, gap = 0): boolean => (
  a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap
);
const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);
const nearest = (to: Spot, { left, right, top, bottom }: Box): Spot => ({ x: clamp(to.x, left, right), y: clamp(to.y, top, bottom) });
const distance = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Does the segment go through the box? (Liang and Barsky) */
function passes([from, to]: Segment, { left, right, top, bottom }: Box): boolean {
  let [enters, leaves] = [0, 1];
  for (const [step, room] of [
    [from.x - to.x, from.x - left], [to.x - from.x, right - from.x], [from.y - to.y, from.y - top], [to.y - from.y, bottom - from.y],
  ]) {
    if (step === 0) {
      if (room < 0) return false;
    } else if (step < 0) enters = Math.max(enters, room / step);
    else leaves = Math.min(leaves, room / step);
  }
  return enters < leaves;
}

function crosses([a, b]: Segment, [c, d]: Segment): boolean {
  const side = (from: Spot, to: Spot, spot: Spot) => (to.x - from.x) * (spot.y - from.y) - (to.y - from.y) * (spot.x - from.x);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/** Boxes in one row, each as near to its place as the others allow. */
function inRow(places: { x: number; width: number }[], width: number, gap: number): number[] {
  const lefts: number[] = [];
  let free = 0;
  for (const place of places) {
    lefts.push(Math.max(free, place.x - place.width / 2));
    free = lefts.at(-1)! + place.width + gap;
  }
  let last = width;
  for (let index = lefts.length - 1; index >= 0; index -= 1) {
    lefts[index] = Math.min(lefts[index], last - places[index].width);
    last = lefts[index] - gap;
  }
  return lefts;
}

// --- the values ---

/** The text of one point. `keep`: it may not be left out. */
type Value = { dot: Spot; width: number; keep: boolean };
type Placed = { box: Box; leader: Segment | null; cost: number };
type Plan = { placed: Placed[]; cost: number };

const ROW = VALUE_HEIGHT + 2;
const COLUMN = 11;
/** The work has a bound: how many values look for a place, how often, how many plans go on, and how many free places each tries. */
const SEARCHED = 24;
const TRIES = 8;
const PLANS = 10;
const CHOICES = 24;

/** Every place that is free of points and names, the best first. */
function choicesFor({ dot, width }: Value, area: Box, dots: Spot[], names: Box[], lines: Segment[]): Placed[] {
  const near = ([left, top, cost]: number[]): Placed => (
    { box: box(clamp(left, area.left, area.right - width), top, width, VALUE_HEIGHT), leader: null, cost }
  );
  const [over, under, middle] = [dot.y - NEAR - VALUE_HEIGHT, dot.y + NEAR, dot.y - VALUE_HEIGHT / 2];
  const places = [
    [dot.x - width / 2, over, 0], [dot.x - width / 2, under, 0.5], [dot.x + NEAR, middle, 1.5], [dot.x - NEAR - width, middle, 1.5],
    [dot.x + 1, over, 1], [dot.x - 1 - width, over, 1], [dot.x + 1, under, 1.5], [dot.x - 1 - width, under, 1.5],
  ].map(near);
  for (let top = area.top; top + VALUE_HEIGHT <= area.bottom; top += ROW) {
    for (let left = area.left; left + width <= area.right; left += COLUMN) {
      const place = box(left, top, width, VALUE_HEIGHT);
      const end = nearest(dot, place);
      places.push({ box: place, leader: [dot, end], cost: 8 + distance(dot, end) * 0.15 });
    }
  }
  // Without a line to its point a value belongs to the nearest one, so no other point may be nearer.
  const room = (place: Placed) => (place.leader ? 5 : Math.max(5, distance(dot, nearest(dot, place.box))));
  return places
    .filter((place) => place.box.top >= area.top && place.box.bottom <= area.bottom
      && names.every((name) => !overlaps(place.box, name, 1)) && dots.every((one) => distance(one, nearest(one, place.box)) >= room(place)))
    .map((place) => ({
      ...place,
      cost: place.cost + lines.filter((line) => passes(line, place.box)).length * 2
        + (place.leader ? dots.filter((one) => one !== dot && distance(one, nearestOn(place.leader!, one)) < 4).length * 2 : 0),
    }))
    .sort((a, b) => a.cost - b.cost);
}

function nearestOn([from, to]: Segment, spot: Spot): Spot {
  const length = distance(from, to) ** 2;
  const part = length === 0 ? 0 : clamp(((spot.x - from.x) * (to.x - from.x) + (spot.y - from.y) * (to.y - from.y)) / length, 0, 1);
  return { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part };
}

/**
 * The cheapest places found together, and null for a value that has none. Those that may not be left out look
 * first, then the newest ones. A value that finds no place goes first in the next try; the try that leaves
 * out least counts.
 */
function placeValues(values: Value[], area: Box, names: Box[], lines: Segment[]): (Placed | null)[] {
  const dots = values.map((value) => value.dot);
  const byKeep = (a: number, b: number) => Number(values[b].keep) - Number(values[a].keep);
  let order = values.map((_, index) => index).sort((a, b) => byKeep(a, b) || b - a).slice(0, SEARCHED).sort((a, b) => a - b);
  const choices = new Map(order.map((index) => [index, choicesFor(values[index], area, dots, names, lines)]));
  let best: { placed: (Placed | null)[]; loss: number } | null = null;
  for (let tries = 0; tries < TRIES; tries += 1) {
    let plans: Plan[] = [{ placed: [], cost: 0 }];
    const [found, stuck]: number[][] = [[], []];
    for (const index of order) {
      const next = plans.flatMap((plan) => withChoice(plan, choices.get(index)!)).sort((a, b) => a.cost - b.cost).slice(0, PLANS);
      if (next.length > 0) plans = next;
      (next.length > 0 ? found : stuck).push(index);
    }
    const loss = stuck.reduce((sum, index) => sum + (values[index].keep ? values.length + 1 : 1), 0);
    if (!best || loss < best.loss) {
      best = { loss, placed: values.map((_, index) => plans[0].placed[found.indexOf(index)] ?? null) };
    }
    if (loss === 0) break;
    order = [...stuck, ...found].sort(byKeep);
  }
  return best!.placed;
}

function withChoice({ placed, cost }: Plan, choices: Placed[]): Plan[] {
  const plans: Plan[] = [];
  for (const choice of choices) {
    const { leader } = choice;
    const isFree = placed.every((other) => !overlaps(choice.box, other.box, 2)
      && !(other.leader && passes(other.leader, choice.box)) && !(leader && passes(leader, other.box)));
    if (!isFree) continue;
    const tangled = leader ? placed.filter((other) => other.leader && crosses(leader, other.leader)).length * 6 : 0;
    plans.push({ placed: [...placed, choice], cost: cost + choice.cost + tangled });
    if (plans.length === CHOICES) break;
  }
  return plans;
}

/** Rows over the whole drawing, for the values that found no place in it and may not be left out. */
function placeAbove(values: Value[], width: number): Map<Value, Placed> {
  const rows: Value[][] = [];
  let free = 0;
  for (const value of values.toSorted((a, b) => a.dot.x - b.dot.x)) {
    if (value.width > free) {
      rows.push([]);
      free = width;
    }
    rows.at(-1)!.push(value);
    free -= value.width + 4;
  }
  return new Map(rows.flatMap((row, index) => {
    const lefts = inRow(row.map((value) => ({ x: value.dot.x, width: value.width })), width, 4);
    return row.map((value, place): [Value, Placed] => {
      const own = box(lefts[place], -(index + 1) * ROW, value.width, VALUE_HEIGHT);
      return [value, { box: own, leader: [value.dot, nearest(value.dot, own)], cost: 0 }];
    });
  }));
}

// --- the dates ---

/** The first and the last one always, and between them the newest ones that fit over their own tick. */
function placeDates(days: string[], xOf: (on: string) => number, width: number, top: number, today: string | undefined): ChartLayout['dates'] {
  const textOf = (on: string) => dated(on, today);
  const label = (names: string[], text: string, x: number, low: number, high: number): ChartLayout['dates'][number] | null => {
    const own = textWidth(text, SMALL_SIZE);
    const left = clamp(x - own / 2, low, Math.max(low, high - own));
    return left + own > high + 0.01 || x < left || x > left + own ? null : { text, days: names, ...box(left, top, own, SMALL_HEIGHT) };
  };
  const [first, last] = [days[0], days.at(-1)!];
  const start = label([first], textOf(first), xOf(first), 0, width)!;
  if (first === last) return [start];
  const end = label([last], textOf(last), xOf(last), start.right + 4, width);
  // Two days side by side while a dated text is far away: one name for both.
  if (!end) return [label([first, last], `${textOf(first)} a ${textOf(last)}`, xOf(first), 0, width)!];
  const between: ChartLayout['dates'] = [];
  for (const day of days.slice(1, -1).reverse()) {
    const next = label([day], textOf(day), xOf(day), start.right + 4, (between[0] ?? end).left - 4);
    if (next) between.unshift(next);
  }
  return [start, ...between, end];
}

// --- the whole ---

/**
 * On its line where that is free of points and other names, and off the drawn line and the lines of the marks
 * (`uprights`) if it can; else null.
 */
function nameOnLine(
  text: string, y: number, width: number, dots: Spot[], names: Box[], line: Segment[], uprights: number[],
): ChartText | null {
  const own = textWidth(text, SMALL_SIZE);
  let best: { place: Box; cost: number } | null = null;
  for (const top of [y - SMALL_HEIGHT - 2, y + 2]) {
    for (let left = 0; left + own <= width; left += 6) {
      const place = box(left, top, own, SMALL_HEIGHT);
      const isFree = dots.every((dot) => distance(dot, nearest(dot, place)) >= 6) && names.every((name) => !overlaps(place, name, 1));
      if (!isFree) continue;
      const cost = line.filter((part) => passes(part, place)).length
        + uprights.filter((x) => x > place.left && x < place.right).length;
      if (!best || cost < best.cost) best = { place, cost };
    }
  }
  return best && { text, ...best.place };
}

type Point = ChartInput['points'][number];
/** The results of one date with one value. */
type Place = Point & { count: number; keep: boolean };
type OnPlot = Pick<Point, 'on' | 'value'>;

const isSame = (a: OnPlot, b: OnPlot): boolean => a.on === b.on && a.value === b.value;
/** The first of the results at each place: those of one date with one value share a point. */
const firstsOf = <P extends OnPlot>(points: P[]): P[] => (
  points.filter((point, index) => points.findIndex((other) => isSame(point, other)) === index)
);

export const MOST_LOWER = 44;
/** More points need more height; more width would scroll sideways on a phone. One point alone is low already. */
export function plotHeight(points: OnPlot[], lower: number): number {
  const count = firstsOf(points).length;
  return count <= 1 ? 40 : (count <= 5 ? 84 : 132) - Math.min(lower, MOST_LOWER);
}

/** Each date and value once. Its text is the one of an open call, or else the newest one. */
function placesOf(points: Point[]): Place[] {
  return firstsOf(points).map((first) => {
    const own = points.filter((point) => isSame(first, point));
    const call = own.findLast((point) => point.urgent);
    return { ...(call ?? own.at(-1)!), count: own.length, keep: call !== undefined || own.includes(points.at(-1)!) };
  });
}

/** As wide as a small phone, and wider only for one number that is longer than that. */
export function chartLayout({ points, limits, marks, today, lower = 0 }: ChartInput): ChartLayout {
  const places = placesOf(points);
  const widths = places.map((place) => textWidth(place.text, VALUE_SIZE));
  const width = Math.max(CHART_WIDTH, ...widths.map(Math.ceil));

  const time = (on: string) => Date.parse(on) / DAY_MS;
  const times = [...points, ...marks].map((one) => time(one.on));
  const [from, to] = [Math.min(...times), Math.max(...times)];
  const xOf = (on: string) => (from === to ? width / 2 : SIDE + ((time(on) - from) / (to - from)) * (width - 2 * SIDE));

  const amounts = [...points, ...limits].map((one) => one.value);
  const [low, high] = [Math.min(...amounts), Math.max(...amounts)];
  const tall = plotHeight(points, lower);
  const flagRow = marks.length > 0 ? SMALL_HEIGHT + 4 : 0;
  // The line goes through the points in their order, also back to an earlier one of the same day.
  const path = points.map((point) => places.findIndex((place) => isSame(place, point)))
    .filter((place, index, all) => place !== all[index - 1]);
  const shape = (legendRows: number) => {
    const top = flagRow + legendRows * (SMALL_HEIGHT + 3) + VALUE_HEIGHT + NEAR;
    const yOf = (value: number) => top + (high === low ? tall / 2 : ((high - value) / (high - low)) * tall);
    const dots = places.map(({ on, value, urgent }): Dot => ({ x: xOf(on), y: yOf(value), urgent }));
    return { top, yOf, dots, line: path.slice(1).map((place, index): Segment => [dots[path[index]], dots[place]]) };
  };

  // The names of the limits first: they decide how much room there is over the plot.
  const uprights = marks.map((mark) => xOf(mark.on));
  const nameLimits = ({ yOf, dots, line }: ReturnType<typeof shape>) => {
    const names: ChartText[] = [];
    return limits.map((limit) => {
      const y = yOf(limit.value);
      const label = nameOnLine(limit.text, y, width, dots, names, line, uprights);
      if (label) names.push(label);
      return { y, label, text: limit.text };
    });
  };
  const rows = nameLimits(shape(0)).filter((limit) => !limit.label).length;
  const plot = shape(rows);
  let row = 0;
  const named = nameLimits(plot).map(({ y, label, text }) => {
    if (label) return { y, label, inLegend: false };
    const top = flagRow + row * (SMALL_HEIGHT + 3);
    row += 1;
    return { y, label: { text, ...box(LEGEND_KEY, top, textWidth(text, SMALL_SIZE), SMALL_HEIGHT) }, inLegend: true };
  });

  const { top, dots } = plot;
  const bottom = top + tall + VALUE_HEIGHT + NEAR;
  const byDay = marks.toSorted((a, b) => a.on.localeCompare(b.on));
  const flags = byDay.map((mark, index) => ({ x: xOf(mark.on), width: textWidth(String(index + 1), SMALL_SIZE) + 6 }));
  const flagLefts = inRow(flags, width, 2);
  const flagged = byDay.map((mark, index) => ({
    ...mark, x: flags[index].x, label: { text: String(index + 1), ...box(flagLefts[index], 0, flags[index].width, SMALL_HEIGHT) },
  }));

  const area = { left: 0, right: width, top: top - VALUE_HEIGHT - NEAR, bottom };
  const lines: Segment[] = [
    ...plot.line,
    ...named.map(({ y }): Segment => [{ x: 0, y }, { x: width, y }]),
    ...flagged.map(({ x }): Segment => [{ x, y: area.top }, { x, y: bottom }]),
  ];
  const texts = places.map(({ keep }, index): Value => ({ dot: dots[index], width: widths[index], keep }));
  const inside = placeValues(texts, area, named.map((one) => one.label), lines);
  const above = placeAbove(texts.filter((text, index) => text.keep && !inside[index]), width);
  const values = places.flatMap(({ text }, index) => {
    const placed = inside[index] ?? above.get(texts[index]);
    return placed ? [{ text, ...placed.box, dot: dots[index], leader: placed.leader }] : [];
  });

  const bare = places.filter((_, index) => !inside[index] && !above.has(texts[index]));
  const days = [...new Set(points.map((point) => point.on))].sort();
  const start = Math.min(0, ...values.map((value) => value.top));
  return {
    width, start, height: bottom + 6 + SMALL_HEIGHT + 1 - start, top: area.top, bottom, dots, values, limits: named, marks: flagged,
    line: path.length > 1 ? path.map((place) => dots[place]) : null,
    leftOut: bare.reduce((sum, { count }) => sum + count, 0), bare,
    dates: placeDates(days, xOf, width, bottom + 6, today),
    ticks: days.map(xOf),
  };
}
