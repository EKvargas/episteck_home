import {
  LAB_TESTS, type DayView, type HealthRecord, type HealthSummary, type LabTest, type Pressure, type PressureReading, type Profile,
} from '../../../integration/health/health-contract.ts';
import { longDate, weekdayDay } from '../../../integration/nutrition/nutrition-format.ts';
import type { DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { NO_NAME, pillsOf, type EmergencyModel, type Fact, type PillRow } from './emergency-model.ts';
import {
  callDoctor, clock, dated, dayName, decimalText, kilos, labLabel, litres, millilitres, READING_LABELS, saludPath,
  type SheetName,
} from './health-format.ts';
import { labSeries, otherTests, type LabPoint, type LabSeries, type Limit, type OtherTest } from './labs-model.ts';
import { factRows, notedRows, questionRows, sheetPages, VALUES_IN_LINE, type Column, type Pages, type Part, type Row } from './print-pages.ts';
import type { QuestionsPart } from './question-model.ts';
import type { StoryModel } from './story-model.ts';
import { daysBefore, isDaily, localClock, NO_DATA, symptomsTile } from './today-model.ts';

// What the sheets to print say: the same facts as the screens, for somebody who has no screen. Pure. A sheet says
// what nobody wrote down, or what could not be read, because whoever holds it cannot look further; and what it leaves out.

/** `name` and `printed` are on every page. */
export type Sheet = Pages & { title: string; name: string; printed: string };
/** Of whom, and when it was read. `name` is null when nobody could read it. */
export type About = { summary: HealthSummary; name: string | null; now: Date };

type Sections = Pick<Profile, 'sections'>;
const LABELS: Record<SheetName, string> = { tarjetas: 'Tarjetas', urgencias: 'Urgencias', medico: 'Para el médico' };
const hasCards = ({ sections }: Sections): boolean => sections.includes('EXPLANATION');

/** The sheets there are for this person. */
export const sheetsOf = (profile: Sections): { name: SheetName; label: string }[] => (
  (['tarjetas', 'urgencias', 'medico'] as const)
    .filter((name) => name !== 'tarjetas' || hasCards(profile)).map((name) => ({ name, label: LABELS[name] }))
);

/** The sheet the address asks for, or null. */
export const askedSheet = (asked: unknown, profile: Sections): SheetName | null => (
  sheetsOf(profile).find(({ name }) => name === asked)?.name ?? null
);

/** The screen with the same facts. Urgencias is in Entender, which not everyone has. */
export function backOf(sheet: SheetName, profile: Sections, person: string | null): { label: string; href: string } {
  if (sheet === 'medico') return { label: 'Exámenes', href: saludPath('/health/examenes', person) };
  if (!hasCards(profile)) return { label: 'Hoy', href: saludPath('/health', person) };
  return { label: 'Entender', href: saludPath('/health/entender', person, sheet === 'urgencias' ? { parte: 'urgencias' } : {}) };
}

const DAYS = 14;

/** The days to ask for: "today" of the person is at most one day away from the UTC date. */
export function printRange(now: Date): { start: string; end: string } {
  const today = now.toISOString().slice(0, 10);
  return { start: daysBefore(today, DAYS), end: daysBefore(today, -1) };
}

// --- what every sheet has ---

/** Where the person lives. Without settings nobody knows which day it is there, so the clock is the one of UTC and says so. */
function clockOf({ summary, now }: About): { date: string; time: string; zone: string | null } {
  const timeZone = summary.settings?.payload.timezone;
  return timeZone ? { ...localClock(now, timeZone), zone: null } : { ...localClock(now, 'UTC'), zone: 'hora UTC' };
}

function sheetOf(sheet: SheetName, parts: Part[], about: About, again: string | null = null): Sheet {
  const { date, time, zone } = clockOf(about);
  const name = about.name?.trim() || NO_NAME;
  return {
    title: LABELS[sheet], name,
    // Of the reading and not of the printer: a page can be open for hours before somebody prints it.
    printed: `Impreso con lo anotado hasta el ${[longDate(date), clock(time), zone].filter(Boolean).join(', ')}`,
    ...sheetPages(parts, name, again),
  };
}

const partOf = (rows: Row[], layout: Part['layout'], words: Partial<Pick<Part, 'title' | 'problem' | 'notes' | 'columns'>> = {}): Part => (
  { title: null, problem: null, notes: [], columns: [], ...words, layout, rows, isContinued: false }
);

/** A name or a value has one line of its own, however it was written. */
const oneLine = (text: string): string => text.trim().split(/\s+/).join(' ');

/** Without a phone its place says so, as on the screen. */
function phoneFacts({ targets, profile }: HealthSummary): Fact[] {
  const fact = (title: string, phone: string | null | undefined, missing: string): Fact => (
    phone?.trim() ? { title, lines: [phone], isKnown: true } : { title, lines: [missing], isKnown: false }
  );
  return [
    fact('Llamar a emergencias', targets?.payload.emergencyPhone, 'Falta el teléfono de emergencias'),
    fact(callDoctor(profile), targets?.payload.doctorPhone, 'Falta el teléfono del médico'),
  ];
}
const phones = (summary: HealthSummary): Part => partOf(phoneFacts(summary).flatMap(factRows), 'ACROSS');
/** The same in one line. */
const phoneLine = (summary: HealthSummary): string => (
  phoneFacts(summary).map(({ title, lines: [line], isKnown }) => `${isKnown ? `${title}: ` : ''}${line}.`).join(' ')
);

const pillRow = ({ name, dose, when }: PillRow): Row => ({ kind: 'PILL', name: oneLine(name), dose: oneLine(dose), when });

// --- the cards ---

/** The cards in short. Their longer text stays on the screen, and the sheet says so. */
export function cardsSheet(story: Extract<StoryModel, { kind: 'STORY' }>, about: About): Sheet {
  const rows = story.cards.map(({ picture, title, line, tone, word, isOld }): Row => (
    { kind: 'CARD', picture, title: oneLine(title), line: oneLine(line), tone, word, isOld }
  ));
  const notes = [`Explicación del ${story.asOf}. Cada tarjeta tiene más en Olin, en Entender.`];
  return sheetOf('tarjetas', [
    partOf(rows, 'ACROSS', { problem: story.note, notes }),
    ...(story.cards.some(({ tone }) => tone === 'URGENT') ? [phones(about.summary)] : []),
  ], about);
}

// --- the emergency sheet ---

/** Everything of the screen at once: there a tab hides what paper has to show. The phones are on every page. */
export function emergencySheet(model: EmergencyModel, about: About): Sheet {
  const { pills, tests, facts, care, signed } = model;
  const today = about.summary.today?.date;
  return sheetOf('urgencias', [
    phones(about.summary),
    partOf([...facts, ...care].flatMap(factRows), 'ACROSS', { notes: signed ? [signed] : [] }),
    partOf(pills.rows.map(pillRow), 'DOWN', {
      // Of the plan that was read: paper is older than the next change.
      title: today ? `Pastillas al ${longDate(today)}` : 'Pastillas', problem: pills.problem,
    }),
    partOf(tests.rows.map((row) => ({ kind: 'TEST', ...row, title: oneLine(row.title), value: oneLine(row.value) })), 'DOWN', {
      title: 'Último resultado de cada examen', problem: tests.problem,
    }),
  ], about, phoneLine(about.summary));
}

// --- the sheet for the doctor: what was noted, and no opinion about it ---

/** '8 de 9, 1 sin marcar'. The ones that nobody marked are never said as not taken. */
function pillsText({ doses }: DayView): string {
  const daily = doses.filter((dose) => !dose.stopped && isDaily(dose.moment));
  if (daily.length === 0) return 'sin pastillas en la lista';
  const count = (state: DayView['doses'][number]['state']) => daily.filter((dose) => dose.state === state).length;
  const [taken, skipped, unmarked] = [count('TAKEN'), count('SKIPPED'), count('UNMARKED')];
  return [
    taken > 0 && `${taken} de ${daily.length}`, skipped > 0 && `${skipped} no ${skipped === 1 ? 'tomada' : 'tomadas'}`, unmarked > 0 && `${unmarked} sin marcar`,
  ].filter(Boolean).join(', ');
}

const pairText = ({ systolic, diastolic }: Pick<PressureReading, 'systolic' | 'diastolic'>): string => `${systolic ?? '—'}/${diastolic ?? '—'}`;
const pressureText = ({ bp }: DayView): string => (bp ?? []).map((one) => (
  `${pairText(one)} ${READING_LABELS[one.moment]}${one.systolic === null || one.diastolic === null ? ', falta un número' : ''}`
)).join(', ') || NO_DATA;

function waterText({ water }: DayView): string {
  if (!water || water.total.status === 'NO_DATA') return NO_DATA;
  return water.total.status === 'INCOMPLETE' || water.total.ml === null ? 'incompleto' : litres(water.total.ml);
}

function urineText({ urine }: DayView): string {
  if (!urine || urine.total.status === 'NO_DATA') return NO_DATA;
  const { ml, count, status } = urine.total;
  return [
    status !== 'UNMEASURED' && ml !== null && millilitres(ml), count === 1 ? '1 vez' : `${count} veces`,
    status === 'UNMEASURED' ? 'sin medir' : status === 'PARTIAL' && 'incompleto',
  ].filter(Boolean).join(', ');
}

type DayColumn = { title: string; width: number; textOf: (day: DayView) => string };
const PILLS: DayColumn = { title: 'Pastillas diarias', width: 22, textOf: pillsText };
const PRESSURE: DayColumn = { title: 'Presión, mmHg', width: 23, textOf: pressureText };
const WATER: DayColumn = { title: 'Agua', width: 12, textOf: waterText };
const URINE: DayColumn = { title: 'Orina, más o menos', width: 17, textOf: urineText };
const WEIGHT: DayColumn = { title: 'Peso', width: 10, textOf: ({ weightG }) => (weightG === null ? NO_DATA : kilos(weightG)) };

/** They share the whole line, in these proportions. */
function inPercent(columns: Column[]): Column[] {
  const whole = columns.reduce((sum, { width }) => sum + width, 0);
  return columns.map(({ title, width }) => ({ title, width: Math.round((width / whole) * 1000) / 10 }));
}

/** What the doctor said for a day, and nothing where that is not recorded. The amount of water is no limit: see `waterTile`. */
function dayLimits({ targets }: HealthSummary): string[] {
  if (!targets) return [];
  const { bpCallAbove, bpCallBelow, waterMl } = targets.payload;
  const side = (word: string, limit: Pressure | null) => limit && `${word} de ${pairText(limit)}`;
  const pressure = [side('más', bpCallAbove), side('menos', bpCallBelow)].filter(Boolean);
  return [
    ...(pressure.length === 0 ? [] : [`${pressure.length === 1 ? 'Límite' : 'Límites'} del médico: presión ${pressure.join(' o ')} mmHg.`]),
    ...(waterMl === null ? [] : [`Agua, según el médico: ${litres(waterMl)} al día.`]),
  ];
}

type PrintedDay = { date: string; day: DayView | undefined };

/** 'el 8 ene', or several of them. */
const onDates = (dates: string[], today: string): string => new Intl.ListFormat('es').format(dates.map((date) => `el ${dated(date, today)}`));

/** One row for each day, and one for several in a row that nobody saved. Today always has its own. */
function dayRows(days: PrintedDay[], today: string, cellsOf: (day: DayView) => string[]): Row[] {
  const runs: PrintedDay[][] = [];
  for (const one of days) {
    const isNoData = !one.day && one.date !== today;
    if (isNoData && runs.at(-1)?.every(({ day }) => !day)) runs.at(-1)!.push(one);
    else runs.push([one]);
  }
  return runs.map((run): Row => {
    const [{ date, day }, last] = [run[0], run.at(-1)!.date];
    const first = date.slice(0, 7) === last.slice(0, 7) ? weekdayDay(date) : dayName(date, today);
    const name = run.length > 1 ? `${first} a ${dayName(last, today).toLowerCase()}` : `${dayName(date, today)}${date === today ? ', hoy' : ''}`;
    return { kind: 'DAY', name, cells: day ? cellsOf(day) : null };
  });
}

/** The days, and what else was noted on them. */
function dayParts(read: DayView[] | null, about: About): Part[] {
  const { summary } = about;
  const title = `Últimos ${DAYS} días`;
  // The column of the pills counts the daily ones. The others come from the list of today, so they are there without the days too.
  const notDaily = pillsOf(summary, ({ moment }) => !isDaily(moment)).map(pillRow);
  // One alone has the whole line, so that its date does not need a second one.
  const others = notDaily.length > 0 ? [partOf(notDaily, notDaily.length === 1 ? 'LIST' : 'DOWN')] : [];
  if (read === null) return [partOf([], 'TABLE', { title, problem: 'No se pudieron leer los últimos días.' }), ...others];
  const today = summary.today?.date ?? clockOf(about).date;
  const all = [...read.filter(({ date }) => date !== summary.today?.date), ...(summary.today ? [summary.today] : [])];
  const dates = Array.from({ length: DAYS }, (_, index) => daysBefore(today, DAYS - 1 - index));
  const days = dates.map((date): PrintedDay => ({ date, day: all.find((one) => one.date === date && one.version > 0) }));
  const saved = days.flatMap(({ day }) => day ?? []);
  if (saved.length === 0) return [partOf([], 'TABLE', { title, problem: `No hay nada anotado en los últimos ${DAYS} días.` }), ...others];

  // As on the screens: a section that is off still shows what somebody saved.
  const has = (section: 'WATER' | 'URINE', column: DayColumn) => (
    summary.profile.sections.includes(section) || saved.some((day) => column.textOf(day) !== NO_DATA) ? [column] : []
  );
  const columns = [PILLS, PRESSURE, ...has('WATER', WATER), ...has('URINE', URINE), WEIGHT];
  // There the count can lack some: a pill that was taken and then left the list is not in it, and a past day keeps the
  // list that it was last saved with. The list of today can change before anybody marks something.
  const counted = summary.today?.version === 0 ? [...saved, summary.today] : saved;
  const changed = counted.filter((day) => day.planChanged || day.doses.some((dose) => dose.stopped)).map(({ date }) => date);
  const symptoms = saved.flatMap((day) => notedRows(dayName(day.date, today), symptomsTile(day).value ?? '')).filter(({ text }) => text !== '');
  return [
    partOf(dayRows(days, today, (day) => columns.map(({ textOf }) => textOf(day))), 'TABLE', {
      title, columns: inPercent([{ title: 'Día', width: 16 }, ...columns]),
      notes: [
        ['Anotado por la familia.', ...(saved.at(-1)?.date === today ? ['Hoy no ha terminado.'] : [])].join(' '),
        ...dayLimits(summary),
        ...(changed.length > 0 ? [
          `La lista de pastillas cambió ${onDates(changed, today)}: la cuenta de ${changed.length === 1 ? 'ese día' : 'esos días'} puede no traer todas.`,
        ] : []),
        ...(symptoms.length === 0 ? ['Síntomas: nada anotado.'] : []),
      ],
    }),
    ...others,
    ...(symptoms.length > 0 ? [partOf(symptoms, 'LIST', { title: 'Síntomas' })] : []),
  ];
}

const NO_RANGE = 'sin rango';
type LabRow = Extract<Row, { kind: 'LAB' }>;

const sidesText = ({ above, below }: Limit, unit: string | null): string => [
  [above && `más de ${decimalText(above)}`, below && `menos de ${decimalText(below)}`].filter(Boolean).join(' o '), unit,
].filter(Boolean).join(' ');

/** The limits of the doctor for a test, always with their unit: the results may be in another one, or in none. */
function limitText({ targets }: HealthSummary, test: LabTest, series?: LabSeries): string {
  if (series?.limit) return [sidesText(series.limit, series.unit), series.limitNote && 'falta para un valor alto'].filter(Boolean).join(', ');
  return (targets?.payload.labCall ?? []).filter((one) => one.test === test).map((one) => sidesText(one, one.unit)).join(', ');
}

/** The last results as the laboratory printed them, and apart from them any older one that still asks for a call. Each one that does says so. */
function labRow(title: string, limit: string, points: LabPoint[], today: string | undefined): LabRow {
  const last = points.slice(-VALUES_IN_LINE);
  const rangeOf = ({ range }: LabPoint) => range ?? NO_RANGE;
  const isOneRange = new Set(last.map(rangeOf)).size === 1;
  const ownRange = (point: LabPoint) => (isOneRange && rangeOf(point) === rangeOf(last[0]) ? null : rangeOf(point));
  const valueText = ({ text, otherUnit }: LabPoint) => oneLine([text, otherUnit].filter(Boolean).join(' '));
  return {
    kind: 'LAB', title, limit, range: isOneRange ? rangeOf(last[0]) : 'en cada valor',
    values: last.map((point) => ({
      text: valueText(point), on: dated(point.on, today), range: ownRange(point), call: point.urgent ? point.word!.text : null,
    })),
    calls: points.slice(0, -VALUES_IN_LINE).filter(({ urgent }) => urgent).map((point) => {
      const range = ownRange(point);
      return `${valueText(point)}${range ? ` (lab.: ${range})` : ''} del ${dated(point.on, today)}: ${point.word!.text}`;
    }),
  };
}

/** A test without a name of its own. Its values are in the unit of the newest one, or say theirs. */
function otherRow({ name, points }: OtherTest, today: string | undefined): LabRow {
  const unit = points.at(-1)!.otherUnit;
  return labRow(oneLine([name, unit].filter(Boolean).join(', ')), '', points.map((point) => (
    { ...point, otherUnit: point.otherUnit === unit ? null : point.otherUnit }
  )), today);
}

function labsPart(labs: DataEnvelope<HealthRecord<'LAB'>[]>, summary: HealthSummary): Part {
  const isRead = labs.delivery === 'READY' && labs.data !== undefined;
  // As the emergency sheet: the summary has the newest reports too.
  const reports = isRead ? labs.data! : summary.latestLabs;
  const today = summary.today?.date;
  const named = LAB_TESTS.filter((test) => test !== 'OTHER').flatMap((test): LabRow[] => {
    const title = labLabel({ test, label: null });
    const all = labSeries(reports, test, summary);
    if (all.length > 0) return all.map((series) => labRow(`${title}, ${series.unit ?? 'sin unidad'}`, limitText(summary, test, series), series.points, today));
    // The doctor set a limit, and there is no result for it.
    const limit = limitText(summary, test);
    return limit === '' ? [] : [{ kind: 'LAB', title, range: '', limit, values: [], calls: [] }];
  });
  // The sheet has no place for every one of these: it names the ones that the laboratory marked, and counts the rest.
  const all = otherTests(reports, summary);
  const marked = all.filter(({ points }) => points.slice(-VALUES_IN_LINE).some(({ isOutside }) => isOutside));
  const others = all.length - marked.length;
  const rows = [...named, ...marked.map((one) => otherRow(one, today))];
  const isNothing = rows.every(({ values }) => values.length === 0) && others === 0;
  const hasLimit = rows.some(({ limit }) => limit !== '');
  return partOf(rows, 'TABLE', {
    title: 'Exámenes',
    problem: isRead ? (isNothing ? 'No hay exámenes anotados.' : null)
      : isNothing ? 'No se pudieron leer los exámenes.' : 'No se pudieron leer todos los exámenes: puede faltar alguno.',
    notes: others === 0 ? [] : [`Hay ${others} ${others === 1 ? 'examen' : 'exámenes'} más en Olin, en Otros.`],
    columns: inPercent([
      { title: 'Examen', width: 18 }, { title: 'Rango del lab.', width: 14 }, ...(hasLimit ? [{ title: 'Límite del médico', width: 15 }] : []),
      { title: `Últimos resultados, hasta ${VALUES_IN_LINE}: el más nuevo a la derecha`, width: 53 },
    ]),
  });
}

const asSaid = (text: string): string => oneLine(text).toLowerCase();

/** What somebody wrote in the next appointment, without what is printed already. */
function visitRows({ nextAppointment, today }: HealthSummary, printed: string[]): Row[] {
  if (!nextAppointment) return [];
  const { on, questions } = nextAppointment.payload;
  const isNew = (text: string) => !printed.map(asSaid).includes(asSaid(text));
  const own = (questions ?? '').split('\n').filter(isNew).join('\n');
  return own.trim() && isNew(own) ? questionRows(own, null, `Para la cita del ${dated(on, today?.date)}:`) : [];
}

/** The open questions and the ones of the next appointment: the sheet goes to that one, and the family writes in both places. */
function questionsOnPaper(questions: QuestionsPart, summary: HealthSummary): Part {
  const open = questions.kind === 'READY' ? questions.open.map(({ payload }) => payload) : [];
  const rows = [...open.flatMap(({ text, asks }) => questionRows(text, asks)), ...visitRows(summary, open.map(({ text }) => text))];
  const problem = (): string | null => {
    if (questions.kind === 'UNREADABLE') {
      return rows.length === 0 ? 'No se pudieron leer las preguntas.' : 'No se pudieron leer todas las preguntas: puede faltar alguna.';
    }
    // Without the day where the person lives svc-health names no next appointment.
    if (!summary.today) return 'Falta elegir el perfil en Olin: no se sabe cuál es la próxima cita, y pueden faltar sus preguntas.';
    return rows.length === 0 ? 'No hay preguntas sin respuesta.' : null;
  };
  return partOf(rows, 'LIST', { title: 'Preguntas para el médico', problem: problem() });
}

/** `days` is null when they could not be read. */
export function doctorSheet({ days, labs, questions }: {
  days: DayView[] | null; labs: DataEnvelope<HealthRecord<'LAB'>[]>; questions: QuestionsPart;
}, about: About): Sheet {
  return sheetOf('medico', [...dayParts(days, about), labsPart(labs, about.summary), questionsOnPaper(questions, about.summary)], about);
}
