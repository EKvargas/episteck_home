import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { HealthRecord, HealthSummary, Lab, Story, StoryCard } from '../../../integration/health/health-contract.ts';
import { parseRecords, parseSummary } from '../../../integration/health/health-parsers.ts';
import { EnvelopeFactory, type DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { cardAt, storyModel, storyOutcome, type Block, type CardView, type StoryModel } from './story-model.ts';
import { urgentAlerts } from './today-model.ts';

const { care } = JSON.parse(
  readFileSync(new URL('../../../../test-support/health-fixture.json', import.meta.url), 'utf8'),
) as { care: Record<'summary' | 'labs' | 'story', unknown> };
const summary = parseSummary(care.summary)!;
const labs = parseRecords('LAB', care.labs)!;
const story = parseRecords('STORY', care.story)!;

const ready = <T>(data: T): DataEnvelope<T> => EnvelopeFactory.ready(data, 'LIVE');
const failed = <T>(): DataEnvelope<T> => EnvelopeFactory.error<T>('SERVICE_UNAVAILABLE', 'LIVE');
type Given = {
  areDaysRead?: boolean;
  records?: HealthRecord<'STORY'>[]; reports?: DataEnvelope<HealthRecord<'LAB'>[]>; urgent?: ReturnType<typeof urgentAlerts>; of?: HealthSummary;
};
const model = ({ records = story, reports = ready(labs), urgent = [], of = summary, areDaysRead = true }: Given = {}) => (
  storyModel(ready(records), reports, urgent, of, areDaysRead)
);
type Ready = Extract<StoryModel, { kind: 'STORY' }>;
function readyModel(given: Given = {}): Ready {
  const made = model(given);
  assert.equal(made.kind, 'STORY');
  return made as Ready;
}
/** The first card of the fixture with something else in it, as the only one. */
const withCard = (change: Partial<StoryCard>, given: Given = {}): CardView => {
  const [record] = story;
  const card: StoryCard = {
    picture: 'HEART', title: 'Un título', line: 'Una frase.', tone: 'PLAIN', text: null, items: [], known: [], think: [], ask: [], chart: null, ...change,
  };
  return readyModel({ ...given, records: [{ ...record, payload: { ...record.payload, cards: [card] } satisfies Story }] }).cards[0];
};
const report = (takenOn: string, change: Partial<Lab> = {}): HealthRecord<'LAB'> => ({
  ...labs[0], key: `report ${takenOn}`, alerts: [], payload: { ...labs[0].payload, takenOn, ...change },
});
const blocks = (card: CardView): Block[] => card.pages.flat();
const only = <K extends Block['kind']>(card: CardView, kind: K) => (
  blocks(card).filter((block): block is Extract<Block, { kind: K }> => block.kind === kind)
);

test('six cards in the order of the explanation, each with a picture, a title and one line', () => {
  const { asOf, note, cards } = readyModel();
  assert.equal(asOf, '12 ene');
  assert.equal(note, null);
  assert.deepEqual(cards.map(({ number, picture, title }) => [number, picture, title]), [
    [1, 'GAUGE_HIGH', 'El potasio salió alto'], [2, 'GAUGE_OK', 'La creatinina sigue igual'], [3, 'PILLS', 'Cambió una pastilla de la noche'],
    [4, 'LOW_WATER', 'Falta el límite de agua'], [5, 'PLATE', 'Qué puede comer'], [6, 'BREATH', 'Cuándo pedir ayuda'],
  ]);
});

test('a tone is a word and a mark besides its color, and a plain card has none', () => {
  assert.deepEqual(readyModel().cards.map(({ tone, word }) => [tone, word?.tone ?? null, word?.text ?? null]), [
    ['URGENT', 'urgent', 'Importante'], ['GOOD', 'taken', 'Buena noticia'], ['PLAIN', null, null], ['PLAIN', null, null], ['PLAIN', null, null],
    ['URGENT', 'urgent', 'Importante'],
  ]);
});

test('no story and one that cannot be read are two things', () => {
  assert.deepEqual(model({ records: [] }), { kind: 'EMPTY' });
  assert.deepEqual(storyModel(failed(), ready(labs), [], summary, true), { kind: 'UNREADABLE' });
});

test('a report after the day of the explanation is said, and good news is no longer green', () => {
  const NOTE = 'Hay un examen del 14 ene que esta explicación todavía no incluye.';
  const newer = readyModel({ reports: ready([...labs, report('2027-01-14')]) });
  assert.equal(newer.note, NOTE);
  assert.deepEqual(newer.cards.map(({ tone, word }) => [tone, word?.text ?? null]), [
    ['URGENT', 'Importante'], ['PLAIN', null], ['PLAIN', null], ['PLAIN', null], ['PLAIN', null], ['URGENT', 'Importante'],
  ]);
  // The drawing of the good news has a green check: it is the one that loses it.
  assert.deepEqual(newer.cards.map((card) => card.isOld), [false, true, false, false, false, false]);
  assert.ok(readyModel().cards.every((card) => !card.isOld));
  // Two of them: the newest one.
  assert.equal(readyModel({ reports: ready([...labs, report('2027-01-14'), report('2027-01-13')]) }).note, NOTE);
  // The summary knows the newest report, also when the list could not be read.
  const of = { ...summary, latestLabs: [report('2027-01-14'), ...summary.latestLabs] };
  assert.equal(readyModel({ reports: failed(), of }).note, NOTE);
  // Another year says so.
  assert.match(readyModel({ records: [{ ...story[0], payload: { ...story[0].payload, asOf: '2026-12-01' } }], reports: ready([report('2026-12-07')]), of: { ...summary, latestLabs: [] } }).note!, /del 7 dic 2026/);
});

test('with an old explanation no drawing says that all is well, whatever the tone of its card, but an urgent card stays', () => {
  const isOld = (change: Partial<StoryCard>, reports = [...labs, report('2027-01-14')]) => withCard(change, { reports: ready(reports) }).isOld;
  assert.equal(isOld({ picture: 'GAUGE_OK' }), true);
  assert.equal(isOld({ picture: 'HEART', tone: 'GOOD' }), true);
  assert.equal(isOld({ picture: 'HEART' }), false);
  assert.equal(isOld({ picture: 'GAUGE_OK', tone: 'URGENT' }), false);
  assert.equal(isOld({ picture: 'GAUGE_OK' }, labs), false);
  const inside = (tone: StoryCard['tone']) => only(withCard(
    { tone, items: [{ picture: 'GAUGE_OK', label: 'Algo', text: null }, { picture: 'FOOD', label: 'Algo', text: null }] },
    { reports: ready([...labs, report('2027-01-14')]) },
  ), 'ITEM').map((item) => item.isOld);
  assert.deepEqual([inside('PLAIN'), inside('URGENT')], [[true, false], [false, false]]);
});

test('a food with one of the three words of the list of the doctor has the mark of that word', () => {
  const foodOf = (text: string | null, picture: StoryCard['picture'] = 'FOOD') => only(withCard({ items: [{ picture, label: 'Algo', text }] }), 'ITEM')[0].food;
  assert.deepEqual(['Permitido', 'puede', 'Poco: una porción', 'Evitar'].map((text) => foodOf(text)), ['ALLOWED', 'ALLOWED', 'LIMITED', 'AVOID']);
  // Any other text keeps the drawing: no mark is guessed.
  assert.deepEqual([null, 'Poco a poco', 'No evitar', 'Con cuidado'].map((text) => foodOf(text)), [null, null, null, null]);
  assert.equal(foodOf('Evitar', 'PILLS'), null);
});

test('with an old explanation a food that may be eaten loses its check, and a warning keeps its mark', () => {
  const words = ['Permitido', 'Poco', 'Evitar'];
  const foods = (tone: StoryCard['tone'], reports: typeof labs) => only(withCard(
    { tone, items: words.map((text) => ({ picture: 'FOOD', label: 'Algo', text })) }, { reports: ready(reports) },
  ), 'ITEM').map(({ food, text }) => [food, text]);
  const marks = (...food: (string | null)[]) => food.map((one, index) => [one, words[index]]);
  for (const tone of ['PLAIN', 'GOOD', 'URGENT'] as const) {
    assert.deepEqual(foods(tone, labs), marks('ALLOWED', 'LIMITED', 'AVOID'), tone);
    assert.deepEqual(foods(tone, [...labs, report('2027-01-14')]), marks(null, 'LIMITED', 'AVOID'), tone);
  }
});

/** The explanation of the fixture was saved on 15 January at 17:30. */
const late = (takenOn: string, change: Partial<Lab> = {}) => ({ ...report(takenOn, change), savedAt: '2027-01-15T17:30:01.000000+00:00' });

test('a report saved after the explanation is said too, a late one and a corrected one, and good news is no longer green', () => {
  const cases: [HealthRecord<'LAB'>[], string][] = [
    [[...labs, late('2027-01-12')], '12 ene'],
    // The report of the 11th, which the explanation knew, with another value.
    [[...labs.slice(0, -1), { ...late('2027-01-11'), key: labs.at(-1)!.key, version: 2 }], '11 ene'],
    [[...labs, late('2026-12-20'), late('2027-01-10')], '10 ene'],
    [[...labs, late('2026-12-20')], '20 dic 2026'],
  ];
  for (const [reports, day] of cases) {
    const { note, cards } = readyModel({ reports: ready(reports) });
    assert.equal(note, `El examen del ${day} se anotó después de esta explicación.`);
    assert.deepEqual([cards[1].tone, cards[1].word, cards[1].isOld], ['PLAIN', null, true]);
  }
  // The summary knows it when the list could not be read.
  const of = { ...summary, latestLabs: [late('2027-01-11'), ...summary.latestLabs] };
  assert.equal(readyModel({ reports: failed(), of }).note, 'El examen del 11 ene se anotó después de esta explicación.');
  // A newer one says more: it wins, whenever it was saved.
  for (const newer of [report('2027-01-14'), late('2027-01-14')]) {
    assert.match(readyModel({ reports: ready([...labs, late('2027-01-11'), newer]) }).note!, /^Hay un examen del 14 ene que/);
  }
  // Another explanation, saved after them, knows them all.
  const again = { ...story[0], version: 2, savedAt: '2027-01-15T18:00:00.000000+00:00' };
  assert.equal(readyModel({ records: [again], reports: ready([...labs, late('2027-01-11')]) }).note, null);
});

test('a report saved before the explanation never does that, nor a withdrawn one, nor one of the same day', () => {
  const entered = { ...report('2027-01-11'), savedAt: '2027-01-15T17:30:00.000000+00:00' };
  for (const reports of [[entered], [report('2027-01-14', { withdrawn: true })], [late('2027-01-11', { withdrawn: true })], [report('2027-01-12')], []]) {
    const { note, cards } = readyModel({ reports: ready([...labs, ...reports]) });
    assert.equal(note, null);
    assert.equal(cards[1].tone, 'GOOD');
  }
});

test('an urgent card brings every call that the warnings over it do not', () => {
  const calls = (urgent: Given['urgent']) => readyModel({ urgent }).cards.map((card) => card.calls);
  assert.deepEqual(calls([]), ['BOTH', null, null, null, null, 'BOTH']);
  const doctor = urgentAlerts(summary, []);
  assert.deepEqual(doctor.map((one) => one.code), ['CALL_DOCTOR']);
  assert.deepEqual(calls(doctor), ['EMERGENCY', null, null, null, null, 'EMERGENCY']);
  assert.deepEqual(calls([{ code: 'CALL_NOW', text: 'Falta de aire: llama al médico o a emergencias ahora', when: 'today' }, ...doctor]), Array(6).fill(null));
});

test('what is known, believed and still open never mixes: three groups, each with its words and its mark', () => {
  const card = readyModel().cards[0];
  assert.deepEqual(only(card, 'POINTS').map(({ group, title, mark, texts }) => [group, title, mark, texts.length]), [
    ['known', 'Lo que sabemos', '✓', 2], ['think', 'Lo que creemos, sin comprobar', '?', 1], ['ask', 'Lo que falta saber', '…', 2],
  ]);
  const theory = 'Quizás subió por la comida de esos días.';
  const [believed] = only(card, 'POINTS').filter((block) => block.texts.includes(theory));
  assert.equal(believed.group, 'think');
  // What the tile and "En corto" show does not carry it.
  const { pages, ...short } = card;
  assert.ok(pages.length > 0);
  assert.doesNotMatch(JSON.stringify(short), /Quizás/);
});

test('"Saber más" has everything of the card, in pages, and none when there is nothing more', () => {
  const [first, , , , , last] = readyModel().cards;
  assert.ok(first.pages.length >= 2, 'a long one has several pages');
  assert.deepEqual(blocks(first).map((block) => block.kind), ['TEXT', 'ITEM', 'ITEM', 'ITEM', 'POINTS', 'POINTS', 'POINTS', 'CHART', 'RESULTS']);
  assert.deepEqual(only(first, 'RESULTS')[0].texts, ['11 ene: 5,9, llama al médico']);
  assert.deepEqual(only(last, 'ITEM').map(({ picture, label, text }) => [picture, label, text]), [
    ['BREATH', 'Falta de aire', null], ['CHEST_PAIN', 'Dolor en el pecho', null], ['FAINT', 'Desmayo', null],
  ]);
  assert.equal(last.pages.length, 1);
  assert.deepEqual(withCard({}).pages, []);
});

test('a group that goes on in the next page says there again what it is, and loses nothing', () => {
  const long = (name: string) => Array.from({ length: 4 }, (_, index) => `${name} ${index + 1}: ${'palabra '.repeat(23)}fin`);
  const given = { text: 'Una frase larga. '.repeat(35).trim(), known: long('Dato'), think: long('Idea'), ask: long('Duda') };
  const card = withCard(given);
  assert.ok(card.pages.length >= 5);
  assert.ok(card.pages.every((page) => page.length > 0));
  for (const page of card.pages) {
    for (const block of page) if (block.kind === 'POINTS' && block.group === 'think') assert.equal(block.title, 'Lo que creemos, sin comprobar');
  }
  for (const group of ['known', 'think', 'ask'] as const) {
    assert.deepEqual(only(card, 'POINTS').filter((block) => block.group === group).flatMap((block) => block.texts), given[group]);
  }
  // Whole, however long.
  assert.equal(only(card, 'TEXT').map((block) => block.text).join(''), given.text);
});

test('the calls of an urgent card take room from its pages, and only from its', () => {
  // Twelve lines: one page, when nothing else is on it.
  const text = 'Una frase de ejemplo con ocho palabras. '.repeat(11).trim();
  const pages = (tone: 'PLAIN' | 'URGENT', given: Given = {}) => withCard({ text, tone }, given).pages.length;
  assert.deepEqual([pages('PLAIN'), pages('URGENT')], [1, 2]);
  // Falta de aire: the warning over it has both calls, and the card none.
  const now: Given = { urgent: [{ code: 'CALL_NOW', text: 'Falta de aire: llama al médico o a emergencias ahora', when: 'today' }] };
  assert.equal(pages('URGENT', now), pages('PLAIN', now));
});

test('whatever stands over a card takes room from its pages', () => {
  // Twelve lines: one page, when nothing is over it.
  const text = 'Una frase de ejemplo con ocho palabras. '.repeat(11).trim();
  const pages = (given: Given) => withCard({ text }, given).pages.length;
  assert.equal(pages({}), 1);
  assert.equal(pages({ urgent: urgentAlerts(summary, []) }), 2);
  assert.equal(pages({ reports: ready([...labs, report('2027-01-14')]) }), 2);
  assert.equal(pages({ areDaysRead: false }), 2);
  const [calm, warned] = [{}, { urgent: urgentAlerts(summary, []), reports: ready([...labs, report('2027-01-14')]), areDaysRead: false }]
    .map((given) => readyModel(given).cards[0].pages.length);
  assert.ok(warned > calm, `${calm} pages, and ${warned} with everything over them`);
});

test('a chart stands alone on a page and is drawn smaller when the warnings leave little room', () => {
  const small = (given: Given) => readyModel(given).cards.flatMap((card) => only(card, 'CHART')).map((chart) => chart.isSmall);
  const warning = { code: 'CALL_DOCTOR', text: 'Un aviso corto: llama al médico', when: 'today' } as const;
  const now = { ...warning, code: 'CALL_NOW', text: 'Un aviso que no cabe en una línea: llama al médico o a emergencias ahora' } as const;
  assert.deepEqual(small({}), [false, false, false]);
  // The first one has words under it: see the next tests.
  assert.deepEqual(small({ urgent: [warning] }), [true, false, false]);
  assert.deepEqual(small({ urgent: [now, warning] }), [true, true, true]);
  for (const page of readyModel({ urgent: [now, warning] }).cards.flatMap((card) => card.pages)) {
    if (page.some((block) => block.kind === 'CHART')) assert.equal(page.length, 1);
  }
});

test('a chart is lower by what its page has too little, and no other is', () => {
  const lower = (given: Given) => readyModel(given).cards.flatMap((card) => only(card, 'CHART')).map((chart) => chart.lower);
  assert.deepEqual(lower({}), [0, 0, 0]);
  // The first card is an urgent one: its own call is over the chart too.
  const [alert] = urgentAlerts(summary, []);
  const [urgent, ...others] = lower({ urgent: [alert] });
  assert.ok(urgent > 0);
  assert.deepEqual(others, [0, 0]);
  // In January the day of a warning may have its year, and then the warning has another line.
  const [withYear] = lower({ urgent: [{ ...alert, text: 'Potasio 5,9 del 28 dic 2026: llama al médico' }] });
  assert.equal(withYear - urgent, 19);
});

test('only the results that the drawing shows make a chart lower', () => {
  const [alert] = urgentAlerts(summary, []);
  const lower = (values: [string, string][]) => (
    only(withCard({ chart: potassiumChart }, { reports: potassium(values), of: quiet, urgent: [alert, alert, alert] }), 'CHART')[0].lower
  );
  const five: [string, string][] = [['2026-10-05', '4,8'], ['2026-11-09', '5,0'], ['2026-11-30', '5,0'], ['2026-12-07', '5,1'], ['2027-01-11', '5,2']];
  const usual = lower(five);
  assert.ok(usual > 0);
  // No number for sure, and the same value of the same day once more: neither has a point of its own.
  assert.equal(lower([...five, ['2026-12-20', '<3,0']]), usual);
  assert.equal(lower([...five, ['2027-01-11', '5,2']]), usual);
  // A sixth point needs a higher drawing.
  assert.ok(lower([...five, ['2026-12-20', '4,9']]) > usual);
});

test('a chart has the results of its span, the limit of the doctor, and each unit by itself', () => {
  const [potassium] = only(readyModel().cards[0], 'CHART');
  assert.equal(potassium.title, 'Potasio');
  assert.deepEqual(potassium.series?.points.map((point) => [point.on, point.text]), [
    ['2026-10-05', '4,8'], ['2026-11-09', '5,0'], ['2026-12-07', '5,1'], ['2027-01-11', '5,9'],
  ]);
  assert.equal(potassium.series?.limit?.above, '5.5');
  assert.deepEqual(only(readyModel().cards[1], 'CHART').map((block) => block.title), ['Creatinina', 'Urea']);

  // Both ends of the span count.
  const chart = { tests: ['POTASSIUM' as const], start: '2026-11-09', end: '2026-12-07', marks: [] };
  assert.deepEqual(only(withCard({ chart }), 'CHART')[0].series?.points.map((point) => point.text), ['5,0', '5,1']);
  const milligrams = report('2027-01-05', { results: [{ ...labs[0].payload.results[0], test: 'POTASSIUM', valueText: '19', unit: 'mg/dL' }] });
  const two = only(withCard({ chart: { ...chart, end: null } }, { reports: ready([...labs, milligrams]) }), 'CHART');
  assert.deepEqual(two.map((block) => block.title).sort(), ['Potasio, mg/dL', 'Potasio, mmol/L']);
});

const potassiumChart = { tests: ['POTASSIUM' as const], start: '2026-10-01', end: null, marks: [] };
/** Results of potassium, one report each. */
const potassium = (values: [string, string][], change: Partial<Lab['results'][number]> = {}) => ready(values.map(([on, valueText]) => (
  report(on, { results: [{ ...labs[0].payload.results[0], test: 'POTASSIUM', unit: 'mmol/L', valueText, refLow: null, refHigh: null, ...change }] })
)));
const quiet: HealthSummary = { ...summary, openLabCalls: [], latestLabs: [] };

test('a title says the unit once: beside the name, or in it when there are two', () => {
  // Two results so close together that the words under the chart have to say something.
  const crowded = (unit: string | null, days: string[]) => days.map((on) => (
    report(on, { results: [{ ...labs[0].payload.results[0], test: 'POTASSIUM', valueText: '4,8', unit, refLow: null, refHigh: null }] })
  ));
  const titles = (reports: HealthRecord<'LAB'>[]) => (
    withCard({ chart: potassiumChart }, { reports: ready(reports), of: quiet }).pages.flat()
      .flatMap((block) => (block.kind === 'CHART' || block.kind === 'RESULTS' ? [[block.kind, block.title, block.unit]] : []))
  );
  const near = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-12-28'];
  assert.deepEqual(titles(crowded('mmol/L', near)), [['CHART', 'Potasio', 'mmol/L'], ['RESULTS', 'Potasio', 'mmol/L']]);
  const both = titles([...crowded('mmol/L', near), ...crowded('mg/dL', near), ...crowded(null, ['2026-12-01'])]);
  assert.ok(both.some(([kind]) => kind === 'RESULTS'));
  assert.deepEqual([...new Set(both.map(([, title]) => title))].sort(), ['Potasio, mg/dL', 'Potasio, mmol/L', 'Potasio, sin unidad']);
  assert.deepEqual(both.map(([, , unit]) => unit), both.map(() => null));
  // Without a unit in the report the title says so, as in Exámenes: the name alone would leave it open.
  assert.deepEqual(titles(crowded(null, near)), [['CHART', 'Potasio', 'sin unidad'], ['RESULTS', 'Potasio', 'sin unidad']]);
});

test('under the chart of a card, in words: what its drawing alone would not say, right after it and with its title', () => {
  const pages = (reports: DataEnvelope<HealthRecord<'LAB'>[]>, given: Given = {}) => (
    withCard({ chart: potassiumChart }, { reports, of: quiet, ...given }).pages
  );
  const wordsOf = (reports: DataEnvelope<HealthRecord<'LAB'>[]>) => pages(reports).flat().flatMap((block) => (block.kind === 'RESULTS' ? block.texts : []));
  // Every value and date is written in the drawing, and there is nothing to say about any of them.
  assert.deepEqual(wordsOf(potassium([['2026-10-05', '4,8'], ['2027-01-11', '5,0']])), []);
  // A result with a word of its status.
  assert.deepEqual(wordsOf(potassium([['2026-10-05', '4,8'], ['2027-01-11', '5,0']], { checked: false })), [
    '5 oct 2026: 4,8, sin verificar', '11 ene: 5,0, sin verificar',
  ]);
  // Two days side by side: only one of the dates fits under the line.
  assert.deepEqual(wordsOf(potassium([['2026-10-05', '4,8'], ['2027-01-09', '5,0'], ['2027-01-11', '5,1']])), ['9 ene: 5,0']);
  // What is not surely a number has no point.
  assert.deepEqual(wordsOf(potassium([['2026-10-05', '4,8'], ['2026-11-09', '<3,0'], ['2027-01-11', '5,1']])), ['9 nov 2026: <3,0, no se puede dibujar']);
  assert.deepEqual(wordsOf(potassium([['2026-11-09', '<3,0']])), ['9 nov 2026: <3,0, no se puede dibujar']);

  const wide = potassium([['2026-10-05', '4,8'], ['2027-01-11', '5,0']], { checked: false });
  // With room, on the page of the chart and without its title again.
  assert.deepEqual(pages(wide).map((page) => page.map((block) => [block.kind, 'isUnder' in block && block.isUnder])), [[['CHART', false], ['RESULTS', true]]]);
  // Without it, the page after the chart, which says what it is about.
  const now = { code: 'CALL_NOW', text: 'Un aviso que no cabe en una línea: llama al médico o a emergencias ahora', when: 'today' } as const;
  const [first, second, ...more] = pages(wide, { urgent: [now, { ...now, code: 'CALL_DOCTOR' }] });
  assert.deepEqual([first.map((block) => block.kind), second.map((block) => block.kind), more], [['CHART'], ['RESULTS'], []]);
  const [results] = second;
  assert.ok(results.kind === 'RESULTS' && !results.isUnder);
  assert.deepEqual([results.title, results.unit], ['Potasio', 'mmol/L']);
});

test('a chart that is not drawn takes the line that says so, and what it says stays on the page', () => {
  // Nine lines of text: a drawing would not fit under them, the sentence and the result do.
  const text = Array.from({ length: 9 }, () => 'Una frase que llena la línea entera.  ').join('');
  const kinds = (reports: DataEnvelope<HealthRecord<'LAB'>[]>) => (
    withCard({ text, chart: potassiumChart }, { reports, of: quiet }).pages.map((page) => page.map((block) => block.kind))
  );
  assert.deepEqual(kinds(potassium([['2026-11-09', '<3,0']])), [['TEXT', 'CHART', 'RESULTS']]);
  assert.deepEqual(kinds(potassium([['2026-10-05', '4,8'], ['2027-01-11', '5,0']])), [['TEXT'], ['CHART']]);
});

test('the words stay under their chart when a smaller drawing of it makes the room for them', () => {
  // One warning over the card, as on most days: what asks for a call is said under the drawing that shows it.
  const { chart } = story[0].payload.cards[0];
  const drawn = (tone: 'PLAIN' | 'URGENT') => withCard({ chart, tone }, { urgent: urgentAlerts(summary, []) }).pages
    .map((page) => page.map((block) => [block.kind, 'title' in block && block.title, 'isSmall' in block && block.isSmall]));
  assert.deepEqual(drawn('PLAIN'), [[['CHART', 'Potasio', true], ['RESULTS', 'Potasio', false]]]);
  // The call of an urgent card takes that room: the words come right after it then, again with their title.
  assert.deepEqual(drawn('URGENT'), [[['CHART', 'Potasio', true]], [['RESULTS', 'Potasio', false]]]);
  // Nothing else makes a chart smaller.
  assert.equal(only(readyModel().cards[0], 'CHART')[0].isSmall, false);
});

test('no word of a card sends anybody to a list that is only in Exámenes', () => {
  const days = Array.from({ length: 16 }, (_, index): [string, string] => [`2027-01-${String(index % 14 + 1).padStart(2, '0')}`, `${4 + (index % 5) / 10}`.replace('.', ',')]);
  const card = withCard({ chart: potassiumChart }, { reports: potassium([...days, ['2026-12-01', '1,234']]), of: quiet });
  assert.match(JSON.stringify(card.pages), /1 dic 2026: 1,234, no se puede dibujar/);
  assert.doesNotMatch(JSON.stringify(card.pages), /lista/);
});

test('a mark is drawn only between the drawn results, and every one of them is in words', () => {
  const marks = [
    { on: '2026-09-01', text: 'Antes del gráfico' }, { on: '2026-12-20', text: 'En medio' }, { on: '2027-01-11', text: 'El mismo día' },
    { on: '2027-01-12', text: 'Un día después' },
  ];
  const [chart] = only(withCard({ chart: { tests: ['POTASSIUM'], start: '2026-10-01', end: null, marks } }), 'CHART');
  assert.deepEqual(chart.marks.map((mark) => mark.text), ['En medio', 'El mismo día']);
  assert.deepEqual(chart.otherMarks, ['1 sept 2026: Antes del gráfico', '12 ene: Un día después']);
  // With two charts a mark that one of them draws is not repeated, and one that none draws is said once, at the end.
  const pair = only(withCard({ chart: { tests: ['CREATININE', 'UREA'], start: '2026-10-01', end: '2027-01-11', marks } }), 'CHART');
  assert.deepEqual(pair.map((block) => block.otherMarks.length), [0, 2]);
  // No result at all: the marks stay.
  const [none] = only(withCard({ chart: { tests: ['POTASSIUM'], start: '2026-10-01', end: null, marks } }, { reports: ready([]) , of: { ...summary, openLabCalls: [] } }), 'CHART');
  assert.equal(none.otherMarks.length, 4);
});

test('a chart without results says so in words, and so does one whose tests could not be read', () => {
  const chart = { tests: ['PHOSPHORUS' as const], start: '2027-01-01', end: null, marks: [] };
  const [none] = only(withCard({ chart }), 'CHART');
  assert.deepEqual([none.series, none.problem], [null, 'No hay ningún resultado de Fósforo desde el 1 ene.']);
  const [between] = only(withCard({ chart: { ...chart, end: '2027-01-10' } }), 'CHART');
  assert.equal(between.problem, 'No hay ningún resultado de Fósforo entre el 1 ene y el 10 ene.');
  const [unread] = only(withCard({ chart }, { reports: failed() }), 'CHART');
  assert.deepEqual([unread.series, unread.problem], [null, 'No se pudieron leer los exámenes, así que falta este gráfico.']);
});

test('the address opens a card by its number, and anything else the six of them', () => {
  const { cards } = readyModel();
  assert.equal(cardAt(cards, '3')?.title, 'Cambió una pastilla de la noche');
  for (const asked of [null, '', '0', '7', '1.0', 'x', '-1', ' 1']) assert.equal(cardAt(cards, asked), undefined, String(asked));
});

test('the log says which parts failed in fixed words', () => {
  const parts = { story: 'STORY', questions: 'READY', isEmergencyRead: true, areLabsRead: true } as const;
  assert.equal(storyOutcome(parts), 'STORY');
  assert.equal(storyOutcome({ ...parts, areLabsRead: false }), 'STORY_WITHOUT_LABS');
  assert.equal(storyOutcome({ story: 'UNREADABLE', questions: 'UNREADABLE', isEmergencyRead: false, areLabsRead: false }), 'UNREADABLE_WITHOUT_QUESTIONS_WITHOUT_EMERGENCY_WITHOUT_LABS');
});
