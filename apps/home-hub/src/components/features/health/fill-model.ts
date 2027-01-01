import type {
  DailyMoment, DayView, Meal, Moment, Profile, Settings, Symptom, UrineDay,
} from '../../../integration/health/health-contract.ts';
import { gramsText, readGrams, readMl, readPressure, type PressureEntry, type ReadNumber } from './fill-numbers.ts';
import { tooLong } from './health-format.ts';

// What somebody enters into "Llenar el día", and the day that is sent for it. Pure. A blank is left out and never 0,
// and everything nobody touched goes back exactly as it was saved, also what this app does not know.

export type FillTabId = 'PILLS' | 'WATER' | 'URINE' | 'PRESSURE' | 'MEALS' | 'SYMPTOMS';
/** `note` is a line under what the tab asks. */
export type FillTab = { id: FillTabId; label: string; note: string | null };

export function fillTabs({ sections }: Pick<Profile, 'sections'>, hasPills: boolean): FillTab[] {
  const tab = (id: FillTabId, label: string, note: string | null = null): FillTab => ({ id, label, note });
  return [
    ...(hasPills ? [tab('PILLS', 'Pastillas')] : []),
    ...(sections.includes('WATER') ? [tab('WATER', 'Agua')] : []),
    ...(sections.includes('URINE') ? [tab('URINE', 'Orina')] : []),
    tab('PRESSURE', 'Presión'),
    sections.includes('MEALS') ? tab('MEALS', 'Comida') : tab('SYMPTOMS', 'Síntomas', 'La comida se anota en Nutrición'),
  ];
}

export type DoseMark = { state: 'TAKEN' | 'SKIPPED'; time: string | null };
export type ReadingMoment = 'MORNING' | 'NIGHT';
/** Numbers are the text in their field, until the day is sent. */
export type Entries = {
  /** By item id. A pill without a mark is not here. */
  marks: Record<string, DoseMark>;
  /** `refills` is what was left at each refill; '' is a refill nobody measured. */
  water: { opening: string; closing: string; refills: string[]; other: string; otherText: string };
  urine: { voids: UrineDay['voids']; elsewhere: number | null };
  bp: Record<ReadingMoment, PressureEntry>;
  /** In kilos. */
  weight: string;
  meals: Record<Meal, string>;
  symptoms: { flags: Symptom[]; text: string };
};

export type FillState = {
  /** The day as it was read: its date, its version and what was saved. */
  view: DayView;
  timezone: string;
  momentTimes: Partial<Record<DailyMoment, string>>;
  bottleMl: number | null;
  urineBottleMl: number | null;
  /** What the form showed when it opened, and what it shows now. */
  start: Entries;
  now: Entries;
  /** Saved pills that somebody opened with "Cambiar". */
  opened: string[];
  /** By moment, the pills that were marked together: they get one hour. None of them was saved as taken. */
  timing: Partial<Record<Moment, string[]>>;
};

const text = (value: number | null | undefined): string => (value === null || value === undefined ? '' : String(value));

function entriesOf(view: DayView): Entries {
  const reading = (moment: ReadingMoment): PressureEntry => {
    const row = view.bp?.find((one) => one.moment === moment);
    return { systolic: text(row?.systolic), diastolic: text(row?.diastolic), pulse: text(row?.pulse) };
  };
  const { water, urine, meals, symptoms, weightG } = view;
  return {
    marks: Object.fromEntries(view.doses.flatMap(({ itemId, state, time }) => (state === 'UNMARKED' ? [] : [[itemId, { state, time }]]))),
    water: {
      opening: text(water?.openingMl), closing: text(water?.closingMl), refills: (water?.refillsLeftMl ?? []).map(text),
      other: text(water?.otherMl), otherText: water?.otherText ?? '',
    },
    urine: { voids: urine?.voids ?? [], elsewhere: urine?.elsewhere ?? null },
    bp: { MORNING: reading('MORNING'), NIGHT: reading('NIGHT') },
    weight: weightG === null ? '' : gramsText(weightG),
    meals: { BREAKFAST: meals?.BREAKFAST ?? '', LUNCH: meals?.LUNCH ?? '', DINNER: meals?.DINNER ?? '', OTHER: meals?.OTHER ?? '' },
    symptoms: { flags: symptoms?.flags ?? [], text: symptoms?.text ?? '' },
  };
}

/** What the form needs of the settings; the rest stays on the server. */
export type FillSettings = Pick<Settings, 'timezone' | 'momentTimes' | 'waterBottleMl' | 'urineBottleMl'>;

export function startFill(view: DayView, settings: FillSettings): FillState {
  const start = entriesOf(view);
  return {
    view, start, now: start, opened: [], timing: {},
    timezone: settings.timezone, momentTimes: settings.momentTimes ?? {},
    bottleMl: settings.waterBottleMl, urineBottleMl: settings.urineBottleMl,
  };
}

/** Puts `value` into one part of what is entered; the fields it does not name stay. Pills have `markDose`. */
export function write<Part extends Exclude<keyof Entries, 'marks'>>(
  state: FillState, part: Part, value: Entries[Part] extends string ? string : Partial<Entries[Part]>,
): FillState {
  const before = state.now[part];
  const after = typeof value === 'string' ? value : { ...before as object, ...value as object };
  return { ...state, now: { ...state.now, [part]: after } };
}

/** On or off. The same symptoms as before are the same list. */
export function toggleSymptom(state: FillState, symptom: Symptom): FillState {
  const { flags } = state.now.symptoms;
  const next = flags.includes(symptom) ? flags.filter((flag) => flag !== symptom) : [...flags, symptom];
  const before = state.start.symptoms.flags;
  const isAsBefore = next.length === before.length && next.every((flag) => before.includes(flag));
  return write(state, 'symptoms', { flags: isAsBefore ? before : next });
}

// --- what cannot be read ---

/** `field` is the name of the field in the form: 'water.opening', 'bp.NIGHT.systolic', 'weight'. */
export type FieldProblem = { tab: FillTabId; field: string; text: string };

const isSame = (before: string, after: string): boolean => before.trim() === after.trim();
export const READING_MOMENTS = ['MORNING', 'NIGHT'] as const satisfies ReadingMoment[];
const PRESSURE_FIELDS = ['systolic', 'diastolic', 'pulse'] as const;
const hasChanged = (state: FillState, moment: ReadingMoment): boolean => (
  PRESSURE_FIELDS.some((name) => !isSame(state.start.bp[moment][name], state.now.bp[moment][name]))
);

/** What the service takes for one text of a day (services/health/app/domain/day.py). */
const MOST_TEXT = 1000;

/**
 * Every number and every text that cannot be sent, in the order of the tabs. What nobody touched was already saved.
 * `symptomsTab`: where this form has the symptoms.
 */
export function problemsOf(state: FillState, symptomsTab: 'MEALS' | 'SYMPTOMS' = 'MEALS'): FieldProblem[] {
  const { start, now } = state;
  const found = (tab: FillTabId, field: string, read: ReadNumber): FieldProblem[] => (
    read && 'error' in read ? [{ tab, field, text: read.error }] : []
  );
  const ml = (field: string, before: string, after: string) => (isSame(before, after) ? [] : found('WATER', field, readMl(after)));
  const long = (tab: FillTabId, field: string, before: string, after: string): FieldProblem[] => {
    const text = isSame(before, after) ? null : tooLong(after, MOST_TEXT);
    return text === null ? [] : [{ tab, field, text }];
  };
  return [
    ...ml('water.opening', start.water.opening, now.water.opening),
    ...now.water.refills.flatMap((left, index) => ml(`water.refills.${index}`, start.water.refills[index] ?? '', left)),
    ...ml('water.closing', start.water.closing, now.water.closing),
    ...ml('water.other', start.water.other, now.water.other),
    ...long('WATER', 'water.otherText', start.water.otherText, now.water.otherText),
    ...READING_MOMENTS.filter((moment) => hasChanged(state, moment)).flatMap((moment) => {
      const read = readPressure(now.bp[moment]);
      return PRESSURE_FIELDS.flatMap((name) => found('PRESSURE', `bp.${moment}.${name}`, read[name]));
    }),
    ...(isSame(start.weight, now.weight) ? [] : found('PRESSURE', 'weight', readGrams(now.weight))),
    ...(Object.keys(now.meals) as Meal[]).flatMap((meal) => long('MEALS', `meals.${meal}`, start.meals[meal], now.meals[meal])),
    ...long(symptomsTab, 'symptoms.text', start.symptoms.text, now.symptoms.text),
  ];
}

export const fieldText = (problems: FieldProblem[], field: string): string | null => (
  problems.find((one) => one.field === field)?.text ?? null
);

// --- what is sent ---

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Fields : {});
const isBlank = (value: unknown): boolean => (
  value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)
);

/** The number of a field that `problemsOf` found nothing against. NaN would be null in JSON, and null clears a value. */
function numberOf(read: ReadNumber): number | null {
  if (read && 'error' in read) throw new TypeError('fill: a number that cannot be read');
  return read && read.value;
}

/** `saved` with these fields in place of its own: a blank one is left out, and nothing at all is no section. */
function withFields(saved: unknown, changed: Fields): Fields | null {
  const next = { ...fieldsOf(saved) };
  for (const [name, value] of Object.entries(changed)) {
    if (isBlank(value)) delete next[name];
    else next[name] = value;
  }
  return Object.values(next).every(isBlank) ? null : next;
}

/** Only the texts that are not the ones the form opened with. */
function changedTexts(before: Record<string, string>, after: Record<string, string>, names: Record<string, string>): Fields {
  return Object.fromEntries(Object.entries(names)
    .filter(([name]) => !isSame(before[name], after[name])).map(([name, field]) => [field, after[name].trim()]));
}

const asJson = (value: unknown): string => JSON.stringify(value);

function dosesOf({ start, now, view }: FillState): Fields {
  const ids = [...new Set([...Object.keys(start.marks), ...Object.keys(now.marks)])];
  const saved = fieldsOf(view.payload.doses);
  return Object.fromEntries(ids.filter((id) => asJson(start.marks[id]) !== asJson(now.marks[id])).map((id) => (
    [id, now.marks[id] ? withFields(saved[id], now.marks[id]) : null]
  )));
}

function waterOf({ start: { water: before }, now: { water: after } }: FillState): Fields {
  const levels = { opening: 'opening_ml', closing: 'closing_ml', other: 'other_ml' } as const;
  const changed = (Object.keys(levels) as (keyof typeof levels)[]).filter((name) => !isSame(before[name], after[name]));
  return {
    ...Object.fromEntries(changed.map((name) => [levels[name], numberOf(readMl(after[name]))])),
    ...(asJson(before.refills) !== asJson(after.refills) && { refills_left_ml: after.refills.map((left) => numberOf(readMl(left))) }),
    ...(!isSame(before.otherText, after.otherText) && { other_text: after.otherText.trim() }),
  };
}

function urineOf({ start: { urine: before }, now: { urine: after }, view }: FillState): Fields {
  const saved = fieldsOf(view.payload.urine).voids;
  const savedVoids = Array.isArray(saved) ? saved : [];
  return {
    ...(asJson(before.voids) !== asJson(after.voids) && {
      voids: after.voids.map((one, index) => (one === before.voids[index] ? savedVoids[index] ?? one : { fill: one.fill })),
    }),
    ...(before.elsewhere !== after.elsewhere && { elsewhere: after.elsewhere }),
  };
}

/** The rows of the day, or null when no number is left. A row keeps the hour it was saved with. */
function pressuresOf(state: FillState): Fields[] | null {
  const saved = Array.isArray(state.view.payload.bp) ? state.view.payload.bp.map(fieldsOf) : [];
  const rows = READING_MOMENTS.flatMap((moment) => {
    const row = saved.find((one) => one.moment === moment);
    if (!hasChanged(state, moment)) return row ? [row] : [];
    const read = readPressure(state.now.bp[moment]);
    const numbers = Object.fromEntries(PRESSURE_FIELDS.map((name) => [name, numberOf(read[name])]));
    return Object.values(numbers).every(isBlank) ? [] : [withFields({ moment, ...row }, numbers)!];
  });
  return rows.length > 0 ? rows : null;
}

const MEAL_FIELDS: Record<Meal, string> = { BREAKFAST: 'BREAKFAST', LUNCH: 'LUNCH', DINNER: 'DINNER', OTHER: 'OTHER' };

/** The saved payload with the edited sections in place of their own. Throws for a number that cannot be read. */
export function toPayload(state: FillState): Record<string, unknown> {
  const { start, now, view } = state;
  const next = { ...view.payload };
  const put = (section: string, value: unknown) => {
    if (value === null) delete next[section];
    else next[section] = value;
  };
  const putFields = (section: string, changed: Fields) => {
    if (Object.keys(changed).length > 0) put(section, withFields(view.payload[section], changed));
  };
  putFields('doses', dosesOf(state));
  putFields('water', waterOf(state));
  putFields('urine', urineOf(state));
  if (READING_MOMENTS.some((moment) => hasChanged(state, moment))) put('bp', pressuresOf(state));
  if (!isSame(start.weight, now.weight)) put('weight_g', numberOf(readGrams(now.weight)));
  putFields('meals', changedTexts(start.meals, now.meals, MEAL_FIELDS));
  putFields('symptoms', {
    ...(asJson(start.symptoms.flags) !== asJson(now.symptoms.flags) && { flags: now.symptoms.flags }),
    ...changedTexts({ text: start.symptoms.text }, { text: now.symptoms.text }, { text: 'text' }),
  });
  return next;
}

/** Whether something would be lost by leaving. Spaces are nothing, and the order of the marks says nothing. */
export function hasEntries({ start, now }: FillState): boolean {
  const tidy = ({ marks, ...rest }: Entries) => JSON.stringify(
    [Object.entries(marks).toSorted(([a], [b]) => (a < b ? -1 : 1)), rest],
    (_key, value: unknown) => (typeof value === 'string' ? value.trim() : value),
  );
  return tidy(start) !== tidy(now);
}
