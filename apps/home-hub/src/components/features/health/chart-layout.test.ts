import assert from 'node:assert/strict';
import test from 'node:test';
import { chartLayout, CHART_WIDTH, MOST_LOWER, type ChartInput, type ChartText } from './chart-layout.ts';

const TODAY = '2027-01-15';
const DAY_MS = 86_400_000;
const later = (on: string, days: number) => new Date(Date.parse(on) + days * DAY_MS).toISOString().slice(0, 10);
const points = (values: number[], days: number[], from = '2026-09-01'): ChartInput['points'] => values.map((value, index) => (
  { on: later(from, days[index]), value, text: String(value).replace('.', ','), urgent: false }
));
const layout = (input: Partial<ChartInput> & Pick<ChartInput, 'points'>) => (
  chartLayout({ limits: [], marks: [], today: TODAY, ...input })
);
const textsOf = (chart: ReturnType<typeof layout>): ChartText[] => (
  [...chart.values, ...chart.dates, ...chart.limits.map((limit) => limit.label), ...chart.marks.map((mark) => mark.label)]
);
const overlap = (a: ChartText, b: ChartText) => (
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
);

function assertReadable(chart: ReturnType<typeof layout>, about: string) {
  const texts = textsOf(chart);
  for (const text of texts) {
    assert.ok(
      text.left >= -0.01 && text.right <= chart.width + 0.01 && text.top >= chart.start - 0.01 && text.bottom <= chart.start + chart.height + 0.01,
      `${about}: "${text.text}" leaves the chart`,
    );
  }
  for (const [index, a] of texts.entries()) {
    for (const b of texts.slice(index + 1)) assert.ok(!overlap(a, b), `${about}: "${a.text}" is on "${b.text}"`);
  }
  // A value is on no point, so that it can be read, and without a line to its point no other point is nearer.
  for (const value of chart.values) {
    for (const dot of chart.dots) {
      assert.ok(from(dot, value) > 3, `${about}: "${value.text}" covers a point`);
      assert.ok(value.leader || from(dot, value) >= from(value.dot, value), `${about}: "${value.text}" stands beside the point of another value`);
    }
  }
}

/** From a point to the nearest place of a text. */
const from = (dot: { x: number; y: number }, text: ChartText) => Math.hypot(
  dot.x - Math.max(text.left, Math.min(dot.x, text.right)), dot.y - Math.max(text.top, Math.min(dot.y, text.bottom)),
);

test('four tests as in the picture: the values beside their points, the dates below, the limit as a line with its name', () => {
  const chart = layout({
    points: points([4.8, 5.1, 4.9, 5.9], [0, 87, 188, 297], '2026-03-08'), limits: [{ value: 5.5, text: 'Límite del médico 5,5' }],
  });
  assertReadable(chart, 'four');
  assert.deepEqual(chart.values.map((value) => value.text), ['4,8', '5,1', '4,9', '5,9']);
  assert.ok(chart.values.every((value) => value.leader === null), 'every value fits right beside its point');
  assert.deepEqual(chart.dates.map((date) => date.text), ['8 mar 2026', '12 sept 2026', '30 dic 2026']);
  assert.equal(chart.limits[0].label.text, 'Límite del médico 5,5');
  assert.equal(chart.width, CHART_WIDTH);
  // Higher is up: 5,9 is over the limit and the others are under it.
  assert.deepEqual(chart.dots.map((dot) => dot.y < chart.limits[0].y), [false, false, false, true]);
});

test('a low chart is less high by what it says, with its texts as large and every value still there', () => {
  const given = { points: points([4.8, 5, 5.1, 5.9], [0, 35, 63, 98]), limits: [{ value: 5.5, text: 'Límite del médico 5,5' }] };
  const [usual, low, lowest] = [0, 20, 500].map((lower) => layout({ ...given, lower }));
  for (const chart of [low, lowest]) assertReadable(chart, 'low');
  assert.equal(usual.height - low.height, 20);
  // Lower than that nobody could read it.
  assert.equal(usual.height - lowest.height, MOST_LOWER);
  assert.deepEqual(lowest.values.map((value) => value.text), usual.values.map((value) => value.text));
  assert.equal(lowest.leftOut, 0);
});

test('the distance between two points is the time between them', () => {
  const { dots } = layout({ points: points([1, 2, 3, 4], [0, 10, 40, 100]) });
  const from = (index: number) => (dots[index].x - dots[0].x) / (dots[3].x - dots[0].x);
  assert.ok(Math.abs(from(1) - 0.1) < 0.005 && Math.abs(from(2) - 0.4) < 0.005);
});

test('one value is a point without a line, in the middle, with its date', () => {
  const chart = layout({ points: points([4.8], [0], '2027-01-04') });
  assertReadable(chart, 'one');
  assert.equal(chart.line, null);
  assert.deepEqual([chart.dots.length, chart.dots[0].x], [1, CHART_WIDTH / 2]);
  assert.deepEqual(chart.dates.map((date) => date.text), ['4 ene']);
  assert.ok(layout({ points: points([4.8, 4.9], [0, 9]) }).line);
});

test('the same value every time, and several values of one day, are readable', () => {
  assertReadable(layout({ points: points([5, 5, 5, 5, 5], [0, 30, 60, 90, 120]) }), 'flat');
  const oneDay = layout({ points: points([5.1, 5.2, 5.1], [0, 0, 0]) });
  assertReadable(oneDay, 'one day');
  assert.equal(oneDay.dates.length, 1);
});

/** Two results of one date with one value are the same place. */
const placesOf = (all: ChartInput['points']) => (
  all.filter((point, index) => all.findIndex((other) => other.on === point.on && other.value === point.value) === index)
);
const CROWD_LIMIT = [{ value: 5.5, text: 'Límite del médico 5,5' }];

/** Whatever the data: as wide as the phone, every point drawn, and the newest value and every open call written. */
function assertBounded(all: ChartInput['points'], about: string, lower = 0): ReturnType<typeof layout> {
  if (lower === 0) assertBounded(all, `${about}, low`, MOST_LOWER);
  const chart = layout({ points: all, limits: CROWD_LIMIT, lower });
  assertReadable(chart, about);
  assert.equal(chart.width, CHART_WIDTH, `${about}: the width`);
  const places = placesOf(all);
  assert.equal(chart.dots.length, places.length, `${about}: every point is there`);
  const written = (point: ChartInput['points'][number]) => {
    const dot = chart.dots[places.findIndex((place) => place.on === point.on && place.value === point.value)];
    return chart.values.some((value) => value.dot === dot && value.text === point.text);
  };
  for (const point of [all.at(-1)!, ...all.filter((one) => one.urgent)]) assert.ok(written(point), `${about}: "${point.text}" is written`);
  assert.equal(all.filter((point) => !written(point)).length, chart.leftOut, `${about}: how many are only in the list`);
  return chart;
}

test('results with the same date and the same value are one point with one text', () => {
  const chart = assertBounded(points(Array(8).fill(5), Array(8).fill(0)), 'eight');
  assert.deepEqual(chart.values.map((value) => value.text), ['5']);
  assert.equal(chart.line, null);
  assert.equal(chart.leftOut, 0);

  const twoDays = assertBounded(
    points(Array.from({ length: 12 }, (_, index) => 5 + (index % 2) / 10), Array.from({ length: 12 }, (_, index) => Math.floor(index / 6))),
    'twelve',
  );
  assert.deepEqual(twoDays.values.map((value) => value.text), ['5', '5,1', '5', '5,1']);

  // One of them still asks for a call: the point is urgent, and its text is the one of the call.
  const [one, two, three] = points([5.9, 5.9, 5.9], [0, 0, 0]);
  const call = layout({ points: [one, { ...two, text: '5,90', urgent: true }, three] });
  assert.deepEqual([call.dots.map((dot) => dot.urgent), call.values.map((value) => value.text)], [[true], ['5,90']]);
});

test('however many results there are, the chart stays as wide as the phone and keeps the newest value and every open call', () => {
  const many = Array.from({ length: 60 }, (_, index) => index);
  const crowds: [string, number[], number[]][] = [
    ['equal, on one day', many.map(() => 5), many.map(() => 0)],
    ['all different, on one day', many.map((index) => (500 + index) / 100), many.map(() => 0)],
    ['over a year', many.map((index) => (480 + ((index * 37) % 100)) / 100), many.map((index) => index * 6)],
    ['one a day', many.map((index) => (480 + ((index * 37) % 100)) / 100), many],
  ];
  for (const [about, values, days] of crowds) {
    for (const [calls, every] of [['no call', 0], ['some calls', 9], ['all calls', 1]] as const) {
      const all = points(values, days).map((point, index) => ({ ...point, urgent: every > 0 && index % every === 0 }));
      const chart = assertBounded(all, `${about}, ${calls}`);
      assert.ok(chart.height <= CHART_WIDTH * 1.5, `${about}, ${calls}: ${chart.height} high`);
    }
  }
  // Without one that has to be written the chart is not higher than any other, and says how many are left out.
  const quiet = assertBounded(points(crowds[1][1], crowds[1][2]), 'quiet');
  assert.ok(quiet.leftOut > 0 && quiet.start === 0, `${quiet.leftOut} left out, from ${quiet.start}`);
});

test('a value without a line to its point is nearest to its own point', () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const next = random(seed * 7);
    const days = Array.from({ length: 12 }, () => Math.floor(next() * [365, 60, 20][seed % 3])).sort((a, b) => a - b);
    assertReadable(layout({ points: points(days.map(() => Number((4 + next() * 2).toFixed(1))), days) }), `seed ${seed}`);
  }
});

/** A small generator with a seed, so that a failure can be repeated. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

test('no text is on another one or outside, for 1, 2, 5 and 12 values, close together or far apart', () => {
  for (let seed = 1; seed <= 400; seed += 1) {
    const next = random(seed);
    const count = [1, 2, 5, 12][seed % 4];
    const spread = [
      (index: number) => index * 30,
      // One test long before, then one a day.
      (index: number) => (index === 0 ? 0 : 200 + index),
      (index: number) => (index === count - 1 ? 300 : index),
      () => Math.floor(next() * 365),
      () => Math.floor(next() * 4),
    ][seed % 5];
    const days = Array.from({ length: count }, (_, index) => spread(index)).sort((a, b) => a - b);
    const digits = [1, 2, 0][seed % 3];
    const size = [6, 200, 1_500][seed % 3];
    const values = days.map(() => Number((next() * size).toFixed(digits)));
    const limits = [
      ...(next() < 0.6 ? [{ value: size * 0.8, text: `Límite del médico ${(size * 0.8).toFixed(1).replace('.', ',')}` }] : []),
      ...(next() < 0.3 ? [{ value: size * 0.78, text: `Límite del médico ${(size * 0.78).toFixed(1).replace('.', ',')}` }] : []),
    ];
    const marks = Array.from({ length: Math.floor(next() * 5) }, () => ({ on: later('2026-09-01', Math.floor(next() * 300)), text: 'Algo' }));
    const input = { points: points(values, days), limits, marks };
    const chart = layout(input);
    assertReadable(chart, `seed ${seed}`);
    assertReadable(layout({ ...input, lower: MOST_LOWER }), `seed ${seed}, low`);
    assert.deepEqual(chart.values.map((value) => value.text), placesOf(input.points).map((point) => point.text));
    assert.equal(chart.dots.length, chart.values.length);
    assert.equal(chart.leftOut, 0);
    assert.equal(chart.width, CHART_WIDTH, `seed ${seed} fits the phone`);
    const shown = chart.dates.map((date) => date.text);
    assert.equal(new Set(shown).size, shown.length);
  }
});

test('the first and the last date are always written, and each day has its tick', () => {
  const chart = layout({ points: points([5, 5.1, 5.2, 5.3, 5.4], [0, 90, 91, 92, 93]) });
  assertReadable(chart, 'cluster');
  assert.equal(chart.dates[0].text, '1 sept 2026');
  assert.equal(chart.dates.at(-1)!.text, '3 dic 2026');
  assert.equal(chart.ticks.length, 5);
});

test('a number that is longer than the phone makes the chart wider, and is never cut', () => {
  const values = Array.from({ length: 12 }, (_, index) => index);
  const long = points(values, values).map((point) => ({ ...point, text: `${'1'.repeat(38)}${point.value % 10}` }));
  const chart = layout({ points: long });
  assertReadable(chart, 'long');
  assert.ok(chart.width > CHART_WIDTH);
  assert.ok(chart.values.some((value) => value.text === long.at(-1)!.text), 'the newest one is written');
});

test('a dated text is a line at its date with a number, in the order of the dates', () => {
  const chart = layout({
    points: points([5, 5.6, 5.2], [0, 60, 100]),
    marks: [{ on: '2026-11-20', text: 'Texto de ejemplo dos' }, { on: '2026-11-10', text: 'Texto de ejemplo uno' }],
  });
  assertReadable(chart, 'marks');
  assert.deepEqual(chart.marks.map((mark) => [mark.label.text, mark.on, mark.text]), [
    ['1', '2026-11-10', 'Texto de ejemplo uno'], ['2', '2026-11-20', 'Texto de ejemplo dos'],
  ]);
  const at = (on: string) => (Date.parse(on) - Date.parse('2026-09-01')) / DAY_MS / 100;
  const { dots } = chart;
  for (const mark of chart.marks) {
    assert.ok(Math.abs((mark.x - dots[0].x) / (dots[2].x - dots[0].x) - at(mark.on)) < 0.01);
  }
  // A text of a day after the last test still has its place.
  const after = layout({ points: points([5, 5.6], [0, 60]), marks: [{ on: '2026-12-24', text: 'Después' }] });
  assert.ok(after.marks[0].x > after.dots[1].x);
  assertReadable(after, 'after');
});

test('the line of a dated text does not go through the name of the limit where there is room beside it', () => {
  const { limits: [{ label }], marks: [mark] } = layout({
    points: points([4.8, 5, 5.1, 5.9], [0, 35, 63, 98], '2026-09-20'), limits: [{ value: 5.5, text: 'Límite del médico 5,5' }],
    marks: [{ on: '2026-10-05', text: 'un texto' }],
  });
  assert.ok(mark.x <= label.left || mark.x >= label.right, `the line at ${mark.x} is in ${label.left} to ${label.right}`);
});
