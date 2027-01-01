import type {
  ChangeValue, DayView, DoseRow, HealthChange, HealthDraft, Meal, PressureReading, Profile, Symptom, UrineDay,
} from '../../../integration/health/health-contract.ts';
import { FILL_WORDS, levelWord, type Fill } from './fill-drinks.ts';
import { READING_MOMENTS, type FillState } from './fill-model.ts';
import { nameIn, pillsOf } from './fill-pills.ts';
import {
  atClock, clock, kilos, MEAL_LABELS, millilitres, MOMENT_LABELS, READING_LABELS, SYMPTOM_LABELS,
} from './health-format.ts';
import {
  dayAlerts, drinkTilesOf, isDaily, localClock, missedPills, momentIn, momentsOf, nameAt, nameInRow, pressureTile, timeOn,
  waterTile, type AlertFacts, type UrgentAlert,
} from './today-model.ts';

// "¿Está bien?": what a yes would save, from the answer of the service to a proposal and never from the form.
// Pure. A change this app has no words for is shown as "Otro dato", and a value that goes away as "se borra".

/** `before` is what was saved there, or null when nothing was. */
export type ReviewLine = { what: string; value: string; before: string | null };

const REMOVED = 'se borra';
const isNothing = (value: ChangeValue | undefined): boolean => (
  value === null || value === undefined || value === '' || value === false || (Array.isArray(value) && value.length === 0)
);
const timesWord = (count: number): string => `${count} ${count === 1 ? 'vez' : 'veces'}`;

/** A round level in the words of the form; any other amount in ml, so that no digit is lost. */
const volume = (ml: number): string => (ml % 100 === 0 ? levelWord(ml) : millilitres(ml));

// --- one field ---

type Reading = Pick<PressureReading, 'systolic' | 'diastolic' | 'pulse' | 'time'>;
type Voids = UrineDay['voids'];

const listOf = (value: ChangeValue | undefined): Record<string, unknown>[] => (Array.isArray(value) ? value as Record<string, unknown>[] : []);
const numberOr = (value: unknown): number | null => (typeof value === 'number' ? value : null);
const textOr = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const readingsOf = (value: ChangeValue | undefined): PressureReading[] => listOf(value).map((row) => ({
  moment: row.moment === 'NIGHT' ? 'NIGHT' : 'MORNING',
  systolic: numberOr(row.systolic), diastolic: numberOr(row.diastolic), pulse: numberOr(row.pulse), time: textOr(row.time),
}));
const voidsOf = (value: ChangeValue | undefined): Voids => listOf(value).map((row) => ({ fill: row.fill as Fill, time: textOr(row.time) }));

/** With its hour: numbers that are corrected keep the one they were saved with. */
function readingWords({ systolic, diastolic, pulse, time }: Reading): string {
  const pressure = systolic === null && diastolic === null ? null : `${systolic ?? '—'}/${diastolic ?? '—'}`;
  return [pressure, pulse === null ? null : `pulso ${pulse}`, time && clock(time)].filter(Boolean).join(', ') || 'sin números';
}
const fillWords = (voids: Voids, hasTime = false): string => voids.map(({ fill, time }) => (
  `${FILL_WORDS[fill] ?? 'otra cantidad'}${hasTime ? ` ${time ? atClock(time) : 'sin hora'}` : ''}`
)).join(', ');
const flagWords = (value: ChangeValue | undefined): string => (
  Array.isArray(value) ? value.map((flag) => SYMPTOM_LABELS[flag as Symptom] ?? 'otro síntoma').join(', ') : ''
);

/** Every change by its field; what is taken out was said, and the rest is "Otro dato". */
class Changes {
  private readonly left: Map<string, HealthChange>;
  constructor(changes: HealthChange[]) {
    this.left = new Map(changes.map((change) => [change.field, change]));
  }
  take(field: string): HealthChange | undefined {
    const change = this.left.get(field);
    this.left.delete(field);
    return change;
  }
  get rest(): HealthChange[] {
    return [...this.left.values()];
  }
}

/** One line for one field that has a word for its value, or none when it did not change. */
function lineOf(what: string, change: HealthChange | undefined, words: (value: ChangeValue) => string): ReviewLine[] {
  if (!change) return [];
  return [{
    what,
    value: isNothing(change.after) ? REMOVED : words(change.after),
    before: isNothing(change.before) ? null : words(change.before),
  }];
}

// --- pills ---

type Mark = Pick<DoseRow, 'state' | 'time'>;
function markWords({ state, time }: Mark, isMany = false): string {
  if (state === 'SKIPPED') return isMany ? 'no las tomó' : 'no la tomó';
  return `${isMany ? 'tomadas' : 'tomada'}${time ? ` ${clock(time)}` : ', sin hora'}`;
}

function pillLines(view: DayView, after: DayView, changes: Changes): ReviewLine[] {
  const changed = pillsOf(view).flatMap((pill) => {
    const fields = [changes.take(`doses.${pill.itemId}.state`), changes.take(`doses.${pill.itemId}.time`)];
    if (fields.every((change) => change === undefined)) return [];
    const mark = after.doses.find((dose) => dose.itemId === pill.itemId);
    const before = view.doses.find((dose) => dose.itemId === pill.itemId && dose.state !== 'UNMARKED');
    return [{ pill, mark: mark && mark.state !== 'UNMARKED' ? mark : null, before }];
  });
  // Pills of one moment that say the same share a line, unless they replace something.
  const groups: (typeof changed)[] = [];
  for (const one of changed) {
    const twin = one.mark && !one.before && groups.find(([first]) => (
      first.mark && !first.before && first.pill.moment === one.pill.moment && markWords(first.mark) === markWords(one.mark!)
    ));
    if (twin) twin.push(one);
    else groups.push([one]);
  }
  return groups.map((group) => {
    const [{ pill, mark, before }] = group;
    const moment = isDaily(pill.moment) ? [MOMENT_LABELS[pill.moment].toLowerCase()] : [];
    return {
      what: [...group.map((one) => nameIn(view, one.pill)), ...moment].join(', '),
      value: mark ? markWords(mark, group.length > 1) : REMOVED,
      before: before ? markWords(before) : null,
    };
  });
}

// --- the other sections ---

function drinkLines(view: DayView, after: DayView, changes: Changes): ReviewLine[] {
  const ml = (value: ChangeValue) => volume(Number(value));
  const other = [changes.take('water.other_ml'), changes.take('water.other_text')].some(Boolean);
  const otherWords = (day: DayView) => {
    const text = day.water?.otherText || null;
    const amount = day.water?.otherMl ?? null;
    if (text === null && amount === null) return null;
    return [text, amount === null ? 'sin medir' : millilitres(amount)].filter(Boolean).join(', ');
  };
  return [
    ...lineOf('Agua al empezar', changes.take('water.opening_ml'), ml),
    ...lineOf('Agua en la botella', changes.take('water.closing_ml'), ml),
    ...lineOf('Agua rellenada, quedaba', changes.take('water.refills_left_ml'), (value) => (
      (value as (number | null)[]).map((left) => (left === null ? 'sin medir' : volume(left))).join(', ')
    )),
    ...(other ? [{ what: 'Otro líquido', value: otherWords(after) ?? REMOVED, before: otherWords(view) }] : []),
  ];
}

const isSameVoid = (a: Voids[number] | undefined, b: Voids[number] | undefined): boolean => a?.fill === b?.fill && a?.time === b?.time;

/** Only what is added or taken away at the end, as the form does it; for any other list, both. */
function urineLines(changes: Changes): ReviewLine[] {
  const voids = changes.take('urine.voids');
  const [before, after] = [voidsOf(voids?.before), voidsOf(voids?.after)];
  const isLonger = before.every((one, index) => isSameVoid(one, after[index]));
  const isShorter = after.every((one, index) => isSameVoid(one, before[index]));
  // The same amount with another hour would read as no change at all.
  const hasTime = after.some((one, index) => one.fill === before[index]?.fill && one.time !== before[index]?.time);
  const line = isLonger ? { value: fillWords(after.slice(before.length)), before: null }
    : isShorter ? { value: REMOVED, before: fillWords(before.slice(after.length)) }
      : { value: fillWords(after, hasTime), before: fillWords(before, hasTime) };
  return [
    ...(voids ? [{ what: 'Orina', ...line }] : []),
    ...lineOf('Orina, en otro sitio', changes.take('urine.elsewhere'), (value) => timesWord(Number(value))),
  ];
}

function pressureLines(changes: Changes): ReviewLine[] {
  const change = changes.take('bp');
  if (!change) return [];
  const [before, after] = [readingsOf(change.before), readingsOf(change.after)];
  return READING_MOMENTS.flatMap((moment) => {
    const [old, next] = [before, after].map((rows) => rows.find((row) => row.moment === moment));
    if (JSON.stringify(old) === JSON.stringify(next)) return [];
    return [{
      what: `Presión, ${READING_LABELS[moment]}`,
      value: next ? readingWords(next) : REMOVED,
      before: old ? readingWords(old) : null,
    }];
  });
}

/** Whole, with its lines: a yes is only worth something to what was read. */
const words = (value: ChangeValue): string => String(value);

/** "Vas a guardar". */
export function reviewLines(view: DayView, draft: HealthDraft): ReviewLine[] {
  const changes = new Changes(draft.changes);
  const after = dayAfter(view, draft);
  return [
    ...pillLines(view, after, changes),
    ...drinkLines(view, after, changes),
    ...urineLines(changes),
    ...pressureLines(changes),
    ...lineOf('Peso', changes.take('weight_g'), (value) => kilos(Number(value))),
    ...(Object.entries(MEAL_LABELS) as [Meal, string][]).flatMap(([meal, label]) => (
      lineOf(`Comida, ${label}`, changes.take(`meals.${meal}`), words)
    )),
    ...lineOf('Síntomas', changes.take('symptoms.flags'), flagWords),
    ...lineOf('Nota de síntomas', changes.take('symptoms.text'), words),
    ...changes.rest.map((change) => ({ what: 'Otro dato', value: isNothing(change.after) ? REMOVED : 'cambia', before: null })),
  ];
}

// --- the day after a yes ---

/** The saved day with the changes of the proposal in it, and the totals and the warnings of the service. */
export function dayAfter(view: DayView, { changes, totals, alerts }: HealthDraft): DayView {
  const changeOf = (field: string) => changes.find((change) => change.field === field);
  const hasChange = (section: string) => changes.some((change) => change.field.startsWith(section));
  const marks = new Map<string, Mark>();
  for (const pill of pillsOf(view)) {
    const [state, time] = [changeOf(`doses.${pill.itemId}.state`), changeOf(`doses.${pill.itemId}.time`)];
    if (!state && !time) continue;
    const row = view.doses.find((dose) => dose.itemId === pill.itemId);
    const next = state ? (state.after ?? 'UNMARKED') as Mark['state'] : row?.state ?? 'UNMARKED';
    marks.set(pill.itemId, { state: next, time: time ? textOr(time.after) : row?.time ?? null });
  }
  const valueOf = <T>(field: string, now: T): T => {
    const change = changeOf(field);
    return change ? change.after as T : now;
  };
  const { water, urine, meals, symptoms } = view;
  const mealTexts = (Object.keys(MEAL_LABELS) as Meal[]).flatMap((meal) => {
    const text = valueOf(`meals.${meal}`, meals?.[meal] ?? null);
    return text === null ? [] : [[meal, text]];
  });
  return {
    ...view,
    alerts,
    doses: [
      ...view.doses.map((dose) => ({ ...dose, ...marks.get(dose.itemId) })),
      ...view.otherPills.flatMap((pill): DoseRow[] => {
        const mark = marks.get(pill.itemId);
        return mark ? [{ ...pill, ...mark, missedInstruction: null, stopped: true, lastTakenOn: null }] : [];
      }),
    ],
    otherPills: view.otherPills.filter((pill) => !marks.has(pill.itemId)),
    bp: changeOf('bp') ? readingsOf(changeOf('bp')!.after) : view.bp,
    weightG: valueOf('weight_g', view.weightG),
    water: water || hasChange('water.') ? {
      openingMl: valueOf('water.opening_ml', water?.openingMl ?? null),
      closingMl: valueOf('water.closing_ml', water?.closingMl ?? null),
      refillsLeftMl: valueOf('water.refills_left_ml', water?.refillsLeftMl ?? []) ?? [],
      otherMl: valueOf('water.other_ml', water?.otherMl ?? null),
      otherText: valueOf('water.other_text', water?.otherText ?? '') ?? '',
      total: totals?.water ?? { ml: null, status: 'NO_DATA' },
    } : null,
    urine: urine || hasChange('urine.') ? {
      voids: changeOf('urine.voids') ? voidsOf(changeOf('urine.voids')!.after) : urine?.voids ?? [],
      elsewhere: valueOf('urine.elsewhere', urine?.elsewhere ?? null),
      total: totals?.urine ?? { ml: null, count: 0, status: 'NO_DATA' },
    } : null,
    meals: mealTexts.length > 0 ? Object.fromEntries(mealTexts) : null,
    symptoms: {
      flags: valueOf('symptoms.flags', symptoms?.flags ?? []) ?? [], text: valueOf('symptoms.text', symptoms?.text ?? '') ?? '',
    },
  };
}

/** `advice` is what to do about a pill of an earlier moment of today; a past day has none. */
export type MissedNote = { names: string; advice: string | null };
export type Review = {
  lines: ReviewLine[];
  day: { title: string; value: string }[];
  missed: MissedNote[];
  alerts: UrgentAlert[];
};

/** Everything the review shows. `facts` has the phones; which day is today comes from the clock of the person. */
export function reviewModel({ state, draft, facts, sections, now }: {
  state: FillState; draft: HealthDraft; facts: AlertFacts; sections: Profile['sections']; now: Date;
}): Review {
  const { view, timezone, momentTimes } = state;
  const after = dayAfter(view, draft);
  const today = localClock(now, timezone).date;
  const daily = after.doses.filter((dose) => !dose.stopped && isDaily(dose.moment));
  const unmarked = daily.filter((dose) => dose.state === 'UNMARKED');
  const missed: MissedNote[] = today === view.date
    ? missedPills(after, momentsOf(after, daily, momentTimes, timeOn(view.date, now, timezone)), momentTimes)
      .map(({ dose, advice }) => ({ names: `${nameAt(nameIn(view, dose), momentIn(after, dose))} sigue sin marcar`, advice }))
    : unmarked.length === 0 ? [] : [{
      names: `${unmarked.map((dose) => nameInRow(nameIn(view, dose), momentIn(after, dose))).join(', ')} ${unmarked.length === 1 ? 'sigue' : 'siguen'} sin marcar`, advice: null,
    }];
  const tiles = [
    // The pills are counted from the marks; everything else is a tile of Hoy.
    ...(daily.length > 0 ? [{ title: 'Pastillas', value: `${daily.filter((dose) => dose.state === 'TAKEN').length} de ${daily.length}`, note: null }] : []),
    ...drinkTilesOf(after, { sections }, waterTile(after, null)).map((tile) => (
      tile.title === 'Agua' && tile.value !== null ? { ...tile, note: null } : tile
    )),
    ...(after.bp?.length ? [pressureTile(after, [after])] : []),
    ...(after.weightG === null ? [] : [{ title: 'Peso', value: kilos(after.weightG), note: null }]),
  ];
  return {
    lines: reviewLines(view, draft),
    day: tiles.map(({ title, value, note }) => ({ title, value: [value, note].filter(Boolean).join(', ') })),
    missed,
    alerts: dayAlerts({ ...facts, today: { date: today } }, after),
  };
}
