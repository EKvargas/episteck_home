import { ISO_DATE, MEALS, type DayView, type DoseRow, type HealthSummary } from '../../../integration/health/health-contract.ts';
import { shortDate } from '../../../integration/nutrition/nutrition-format.ts';
import type { DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { capitalized, clock, dated, dayName, kilos, MEAL_LABELS, missingLimits } from './health-format.ts';
import {
  alsoToday, changesOf, dayAlerts, daysBefore, daysBetween, dayWarnings, doseWord, drinkTilesOf, isCompact, isDaily,
  momentIn, momentsOf, nameInRow, NO_DATA, OVER, pressureTile, setUpState, symptomsTile, waterTile, weekOf, WHAT_TO_DO,
  type Tile, type TodayModel, type UrgentAlert,
} from './today-model.ts';

// What Días shows, from what the service answered. Pure. A day that nobody saved is "sin datos", never a
// day without pills taken, and nothing here is about now: that is what Hoy is for.

// --- the week ---

/** `name` is 'Mié 13 ene'. */
type Day = { date: string; name: string; isToday: boolean };
export type DayTile = Day & (
  | { state: 'NO_DATA' }
  /** The two words of the pills, and what the day asks for, the most serious first. */
  | { state: 'SAVED'; pills: string | null; unmarked: string | null; warning: string | null }
);

const WEEK = 7;
const pillsText = (count: number): string => `${count} ${count === 1 ? 'pastilla' : 'pastillas'}`;
const dailyOf = (day: DayView): DoseRow[] => day.doses.filter((dose) => !dose.stopped && isDaily(dose.moment));

function pillWords(day: DayView, isToday: boolean): { pills: string | null; unmarked: string | null } {
  const daily = dailyOf(day);
  if (daily.length === 0) return { pills: 'sin pastillas en la lista', unmarked: null };
  const count = (state: DoseRow['state']) => daily.filter((dose) => dose.state === state).length;
  const [taken, skipped, unmarked] = [count('TAKEN'), count('SKIPPED'), count('UNMARKED')];
  if (unmarked === daily.length) return { pills: null, unmarked: `${pillsText(unmarked)} sin marcar` };
  return {
    // In the words of the sheet for the doctor, which fit on one line too.
    pills: taken === 0 ? `no tomó ${skipped} de ${pillsText(daily.length)}`
      : skipped > 0 ? `${taken} de ${daily.length}, ${skipped} no ${skipped === 1 ? 'tomada' : 'tomadas'}`
        : `${taken} de ${pillsText(daily.length)}`,
    // Today is not over: what nobody marked yet may still come.
    unmarked: unmarked === 0 || isToday ? null : `${unmarked} sin marcar`,
  };
}

function warningOf(day: DayView, today: string): string | null {
  const worst = dayWarnings(day, today).at(0);
  return worst ? `${worst.what}: ${WHAT_TO_DO[worst.code]}` : null;
}

/** Seven days, oldest first. The week with today ends today; `weeksBack` 1 ends seven days before, and so on. */
export function daysModel(days: DayView[], today: string, weeksBack = 0): DayTile[] {
  const last = daysBefore(today, weeksBack * WEEK);
  return Array.from({ length: WEEK }, (_, index) => {
    const date = daysBefore(last, WEEK - 1 - index);
    const saved = days.find((day) => day.date === date);
    const day: Day = { date, name: dayName(date, today), isToday: date === today };
    return saved
      ? { ...day, state: 'SAVED', ...pillWords(saved, day.isToday), warning: warningOf(saved, today) }
      : { ...day, state: 'NO_DATA' };
  });
}

/** '9 a 15 ene', '30 ene a 5 feb', '26 dic 2026 a 1 ene'. */
export function weekLabel(first: string, last: string, today: string): string {
  const from = first.slice(0, 7) === last.slice(0, 7) ? shortDate(first).split(' ')[0] : dated(first, today);
  return `${from} a ${dated(last, today)}`;
}

// --- one day, in the layout of Hoy ---

/** `text` is null when nobody noted that one. */
export type MealRow = { name: string; text: string | null };

/** The four meals by name, or none when nobody noted one that day. What somebody noted is there whatever the profile has. */
function mealsOf({ meals }: DayView): MealRow[] {
  const rows = MEALS.map((meal): MealRow => ({ name: capitalized(MEAL_LABELS[meal]), text: meals?.[meal]?.trim() || null }));
  return rows.some(({ text }) => text !== null) ? rows : [];
}

function verdictOf(daily: DoseRow[]): string {
  if (daily.length === 0) return 'Ese día no había pastillas de todos los días en la lista.';
  if (daily.every((dose) => dose.state === 'UNMARKED')) return `${pillsText(daily.length)} sin marcar.`;
  const taken = daily.filter((dose) => dose.state === 'TAKEN').length;
  // "0 de 9" would also be about the ones that nobody marked.
  if (taken === 0) return `No tomó ${daily.filter((dose) => dose.state === 'SKIPPED').length} de ${pillsText(daily.length)}.`;
  return `${taken} de ${pillsText(daily.length)} ${taken === 1 && daily.length === 1 ? 'tomada' : 'tomadas'}.`;
}

/** Which ones, where some are marked. When none is, the first line says it. There is nothing left to do about them. */
function unmarkedLine(day: DayView, daily: DoseRow[]): string[] {
  const names = daily.filter((dose) => dose.state === 'UNMARKED').map((dose) => nameInRow(dose.name, momentIn(day, dose)));
  return names.length === 0 || names.length === daily.length ? [] : [`Sin marcar: ${names.join(', ')}`];
}

/** What was left in the bottle is about a day that goes on. */
function pastWater(day: DayView): Tile {
  const water = waterTile(day, null);
  return water.value === null ? water : { ...water, note: null };
}

const pastWeight = ({ weightG }: DayView): Tile => (
  weightG === null ? { title: 'Peso', value: null, note: NO_DATA } : { title: 'Peso', value: kilos(weightG), note: null }
);

const markedLine = (dose: DoseRow): string => (
  `${dose.name}: ${dose.state === 'TAKEN' && dose.time ? `tomada ${clock(dose.time)}` : doseWord(dose).text}`
);

/** `days` are the ones before it, for the bars. The plan and the pills are the ones the service sent with that day. */
export function pastDayModel({ summary, day, days }: { summary: HealthSummary; day: DayView; days: DayView[] }): TodayModel {
  const { profile } = summary;
  const daily = dailyOf(day);
  const compact = isCompact(profile);
  const pressure = pressureTile(day, weekOf(day, days));
  const drinks = drinkTilesOf(day, profile, pastWater(day));
  return {
    // The weeks of a pregnancy are the ones of today.
    pregnancy: null,
    verdict: verdictOf(daily),
    // What to do about a pill is about a pill of now.
    moments: momentsOf(day, daily, {}, OVER).map((moment) => (
      { ...moment, pills: moment.pills.map((pill) => ({ ...pill, note: null })) }
    )),
    now: null,
    changes: changesOf(day, 'ese día'),
    notes: [],
    alsoToday: compact ? alsoToday(day) : null,
    compact,
    tiles: compact ? [...drinks, pressure] : [pressure, pastWeight(day), symptomsTile(day), ...drinks],
    missingLimits: missingLimits(summary.missingLimits),
    footnotes: [
      ...unmarkedLine(day, daily),
      ...day.doses.filter((dose) => !dose.stopped && !isDaily(dose.moment) && dose.state !== 'UNMARKED').map(markedLine),
    ],
    canFill: summary.mayWrite,
  };
}

// --- what the address asks for ---

type Range = { start: string; end: string };
/** `range` is what to read, or null when the days that are read for the warnings already hold it. */
export type AskedDays =
  | { kind: 'WEEK'; back: number; range: Range | null }
  | { kind: 'DAY'; date: string; part: 'DAY' | 'MEALS'; range: Range };

/** Ten years: older than any record, and near enough for every date to be one. */
const MOST_WEEKS = 520;
const WEEK_NUMBER = /^[1-9]\d{0,2}$/;

const isDate = (value: string): boolean => (
  ISO_DATE.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
);

/** Strict: whatever is not a week or a day until today shows this week. */
export function askedDays(params: Record<string, string | string[] | undefined>, now: Date): AskedDays {
  // "Today" of the person is at most one day away from this one; `daysState` knows which day it is.
  const today = now.toISOString().slice(0, 10);
  const { dia, semana, parte } = params;
  if (typeof dia === 'string' && isDate(dia) && dia <= daysBefore(today, -1) && dia >= daysBefore(today, MOST_WEEKS * WEEK)) {
    // Its bars need six days before it. Two more, because where the person lives today may still be two days before it,
    // and then this week shows.
    return { kind: 'DAY', date: dia, part: parte === 'comidas' ? 'MEALS' : 'DAY', range: { start: daysBefore(dia, WEEK + 1), end: dia } };
  }
  const back = typeof semana === 'string' && WEEK_NUMBER.test(semana) ? Number(semana) : 0;
  if (back === 0 || back > MOST_WEEKS) return { kind: 'WEEK', back: 0, range: null };
  const last = daysBefore(today, back * WEEK);
  return { kind: 'WEEK', back, range: { start: daysBefore(last, WEEK), end: daysBefore(last, -1) } };
}

// --- what the page shows ---

/**
 * `back` is the week that holds the day. `warnings` are the ones that are not on top already, and
 * `isCallOnTop` says that the call for them is: twice the same button would say nothing new.
 */
type OpenDay = {
  date: string; name: string; back: number;
  saved: Pick<DayView, 'savedBy' | 'savedByName'>; warnings: UrgentAlert[]; isCallOnTop: boolean;
};
export type DaysState =
  | { kind: 'WEEK'; back: number; label: string; tiles: DayTile[] }
  | ({ kind: 'DAY'; model: TodayModel; hasMeals: boolean } & OpenDay)
  /** What was eaten that day, whole. The rest of today is Hoy. `canFill` as in the model of a day. */
  | ({ kind: 'MEALS'; meals: MealRow[]; isToday: boolean; canFill: boolean } & OpenDay)
  | { kind: 'DAY_NO_DATA'; date: string; name: string; back: number; canFill: boolean }
  | { kind: 'UNREADABLE'; back: number }
  | { kind: 'EMPTY' | 'NOT_SET_UP' };

/** `onTop` are the warnings that the banner over every tab shows. */
export function daysState(
  summary: HealthSummary, days: DataEnvelope<DayView[]>, asked: AskedDays, onTop: UrgentAlert[],
): DaysState {
  const today = summary.today?.date;
  // Without settings there is no "today", and the service refuses to read days.
  if (!today || !summary.settings) return { kind: setUpState(summary) };
  if (asked.kind === 'DAY' && asked.date === today) {
    const meals = mealsOf(summary.today!);
    const open = openDay(summary, summary.today!, `${dayName(today, today)}, hoy`, 0, onTop);
    if (meals.length > 0) return { kind: 'MEALS', ...open, meals, isToday: true, canFill: summary.mayWrite };
  }
  const past = asked.kind === 'DAY' && asked.date < today ? asked : null;
  const back = past ? Math.floor(daysBetween(past.date, today) / WEEK) : asked.kind === 'WEEK' ? asked.back : 0;
  if (days.delivery !== 'READY' || !days.data) return { kind: 'UNREADABLE', back };
  if (!past) {
    const tiles = daysModel(days.data, today, back);
    return { kind: 'WEEK', back, label: weekLabel(tiles[0].date, tiles[WEEK - 1].date, today), tiles };
  }
  const name = dayName(past.date, today);
  const day = days.data.find((one) => one.date === past.date);
  if (!day) return { kind: 'DAY_NO_DATA', date: past.date, name, back, canFill: summary.mayWrite };
  const open = openDay(summary, day, name, back, onTop);
  const meals = mealsOf(day);
  return past.part === 'MEALS' && meals.length > 0
    ? { kind: 'MEALS', ...open, meals, isToday: false, canFill: summary.mayWrite }
    : { kind: 'DAY', ...open, model: pastDayModel({ summary, day, days: days.data }), hasMeals: meals.length > 0 };
}

function openDay(summary: HealthSummary, day: DayView, name: string, back: number, onTop: UrgentAlert[]): OpenDay {
  const warnings = dayAlerts(summary, day).filter((alert) => !onTop.some((one) => one.text === alert.text));
  const asks = (alerts: UrgentAlert[], code: UrgentAlert['code']) => alerts.some((alert) => alert.code === code);
  return {
    date: day.date, name, back,
    saved: { savedBy: day.savedBy, savedByName: day.savedByName },
    warnings,
    // The banner always has the call to the doctor, and the one to emergencies only for CALL_NOW.
    isCallOnTop: onTop.length > 0 && (asks(onTop, 'CALL_NOW') || !asks(warnings, 'CALL_NOW')),
  };
}
