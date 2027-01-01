import type { DayView, DoseRow, Moment, OtherPill } from '../../../integration/health/health-contract.ts';
import { clock, MOMENT_LABELS } from './health-format.ts';
import type { DoseMark, FieldProblem, FillState } from './fill-model.ts';
import {
  doseWord, isDaily, lastTaken, localClock, momentIn, momentsOf, nameIn, pillsOf, takenBefore, timeOn, type MomentView, type StatusWord,
} from './today-model.ts';

export { nameIn, pillsOf };

// Pastillas of the day form. Pure. A pill that somebody already saved changes only after "Cambiar", an hour is never
// guessed, and a medicine that was already taken today says so before it is marked again.

// --- the marks ---

const isLocked = ({ start, opened }: FillState, itemId: string): boolean => itemId in start.marks && !opened.includes(itemId);
const wasTaken = ({ start }: FillState, itemId: string): boolean => start.marks[itemId]?.state === 'TAKEN';

/** The pills whose hour is asked next: this one joins the ones marked before it, unless they have their hour already. */
function withTiming(state: FillState, itemId: string): FillState['timing'] {
  const moment = pillsOf(state.view).find((pill) => pill.itemId === itemId)?.moment;
  if (!moment) return state.timing;
  const { marks } = state.now;
  const together = (state.timing[moment] ?? []).filter((id) => id !== itemId && marks[id]?.state === 'TAKEN');
  return { ...state.timing, [moment]: together.some((id) => marks[id].time !== null) ? [itemId] : [...together, itemId] };
}

/** Null takes the mark back. A mark like the saved one is the saved one, with its hour. */
export function markDose(state: FillState, itemId: string, mark: DoseMark['state'] | null): FillState {
  if (isLocked(state, itemId)) return state;
  const others = Object.fromEntries(Object.entries(state.now.marks).filter(([id]) => id !== itemId));
  if (mark === null) return { ...state, now: { ...state.now, marks: others } };
  const saved = state.start.marks[itemId];
  const next = saved?.state === mark ? saved : { state: mark, time: null };
  return {
    ...state,
    now: { ...state.now, marks: { ...others, [itemId]: next } },
    timing: mark === 'TAKEN' && !wasTaken(state, itemId) ? withTiming(state, itemId) : state.timing,
  };
}

/** "Cambiar" on a pill that was already saved. */
export function openDose(state: FillState, itemId: string): FillState {
  return isLocked(state, itemId) ? { ...state, opened: [...state.opened, itemId] } : state;
}

// --- the clock where the person lives ---

/** `now` is null once the day of the form is over there: then only a chosen hour is offered. */
export function timesFor({ view, timezone }: FillState, now: Date): { now: string | null; isToday: boolean } {
  const { date, time } = localClock(now, timezone);
  return date === view.date ? { now: time, isToday: true } : { now: null, isToday: false };
}

// --- the hours ---

/** One question "¿A qué hora?": the pills that get the same answer, and their names. `field` is where its problem shows. */
export type HourGroup = { field: string; pills: OtherPill[]; names: string; time: string | null };

/** An hour that somebody entered and that has not come yet. A day that is over has none. */
function isLate(state: FillState, itemId: string, now: Date): boolean {
  const { now: time } = timesFor(state, now);
  const mark = state.now.marks[itemId];
  return time !== null && (mark?.time ?? '') > time && mark !== state.start.marks[itemId];
}

/**
 * The hours of a moment that can be changed: one for the pills that were marked together, and one for each pill that
 * was saved as taken, so that only its own buttons change what was saved. A late hour has one until it is corrected.
 */
export function hourGroups(state: FillState, moment: Moment, now: Date): HourGroup[] {
  const { timing, now: { marks } } = state;
  const isJoined = ({ itemId }: OtherPill) => timing[moment]?.includes(itemId) ?? false;
  const taken = pillsOf(state.view).filter(({ itemId, moment: own }) => (
    own === moment && marks[itemId]?.state === 'TAKEN' && !isLocked(state, itemId)
  ));
  const together = taken.filter(isJoined);
  const alone = taken.filter((pill) => !isJoined(pill) && (wasTaken(state, pill.itemId) || isLate(state, pill.itemId, now)));
  return [
    ...(together.length > 0 ? [{ field: `time.${moment}`, pills: together }] : []),
    ...alone.map((pill) => ({ field: `time.${moment}.${pill.itemId}`, pills: [pill] })),
  ].map((group) => ({
    ...group, names: group.pills.map((pill) => nameIn(state.view, pill)).join(', '), time: marks[group.pills[0].itemId].time,
  }));
}

/** Null takes the hour back. */
export function setHour(state: FillState, { pills }: Pick<HourGroup, 'pills'>, time: string | null): FillState {
  const timed = Object.fromEntries(pills.map(({ itemId }) => [itemId, { ...state.now.marks[itemId], time }]));
  return { ...state, now: { ...state.now, marks: { ...state.now.marks, ...timed } } };
}

export function timeProblems(state: FillState, now: Date): FieldProblem[] {
  return [...new Set(pillsOf(state.view).map((pill) => pill.moment))]
    .flatMap((moment) => hourGroups(state, moment, now))
    .filter(({ pills }) => pills.some(({ itemId }) => isLate(state, itemId, now)))
    .map(({ field }) => ({ tab: 'PILLS', field, text: 'Esa hora todavía no ha llegado.' }));
}

// --- what the tab shows ---

export type FormPill = {
  itemId: string;
  name: string;
  dose: string;
  /** For a pill under one of the two titles about the list, where the day has the medicine at another moment too. */
  moment: string | null;
  mark: DoseMark['state'] | null;
  time: string | null;
  /** "ya tomada 8:40", or null when it can be marked. Who gave it is not known, only who saved the day last. */
  saved: string | null;
  /** The same medicine was already taken today under another row. */
  note: string | null;
  /** For a pill that is not daily. */
  last: string | null;
};
/** `later` are the pills under "Entró en la lista después", and `gone` the ones under "Ya no está en la lista". */
export type MomentCard = {
  moment: Moment; label: string; isNow: boolean; word: StatusWord; pills: FormPill[]; later: FormPill[]; gone: FormPill[];
};

/** The day with the marks of the form in place of the saved ones. */
function markedDay({ view, now: { marks } }: FillState): DayView {
  const doses = view.doses.map((dose): DoseRow => ({ ...dose, ...(marks[dose.itemId] ?? { state: 'UNMARKED', time: null }) }));
  const others = view.otherPills.flatMap((pill): DoseRow[] => (
    marks[pill.itemId] ? [{ ...pill, ...marks[pill.itemId], missedInstruction: null, stopped: true, lastTakenOn: null }] : []
  ));
  return { ...view, doses: [...doses, ...others], otherPills: view.otherPills.filter((pill) => !marks[pill.itemId]) };
}

function countWord(doses: DoseRow[], state: MomentView['state']): StatusWord {
  const count = (mark: DoseRow['state']) => doses.filter((dose) => dose.state === mark).length;
  const [taken, skipped, unmarked] = [count('TAKEN'), count('SKIPPED'), count('UNMARKED')];
  // Whoever reads the tile has to see that somebody marked a pill that was not taken. Once the time of the moment is
  // over, a pill without a mark goes before it: that is what somebody still has to do.
  const total = skipped === 0 ? `${taken} de ${doses.length}` : doses.length === 1 ? 'no la tomó' : `no tomó ${skipped} de ${doses.length}`;
  switch (state) {
    case 'NOW': return { tone: 'now', text: unmarked === doses.length ? 'ahora' : `ahora, ${total}` };
    case 'LATER': return { tone: 'plain', text: total };
    case 'UNMARKED': return { tone: 'missing', text: unmarked === doses.length ? 'sin marcar' : `${unmarked} sin marcar` };
    case 'DONE': return { tone: skipped === 0 ? 'taken' : 'plain', text: total };
  }
}

/**
 * When a pill that is not daily was last taken, or null where that would not be true: the service counts the mark that
 * was saved today, also while the form takes it back, and says nothing about the days after a past one.
 */
function lastWords({ view, now: { marks } }: FillState, dose: DoseRow, isToday: boolean): string | null {
  if (!isToday || (dose.lastTakenOn === view.date && marks[dose.itemId]?.state !== 'TAKEN')) return null;
  return lastTaken({ ...dose, state: 'UNMARKED' }, view.date);
}

function notDailyWord(state: FillState, doses: DoseRow[], isToday: boolean): StatusWord {
  const marked = doses.filter((dose) => dose.state !== 'UNMARKED');
  if (doses.length > 1) return { tone: 'plain', text: marked.length === 0 ? `${doses.length} pastillas` : `${marked.length} de ${doses.length} con marca` };
  return marked.length === 1 ? doseWord(doses[0]) : { tone: 'plain', text: lastWords(state, doses[0], isToday) ?? 'sin marcar' };
}

const planned = (day: DayView): DoseRow[] => day.doses.filter((dose) => !dose.stopped);
/** The moments of the list with the marks of the form, by the rules of Hoy. */
function momentsNow(state: FillState, now: Date): MomentView[] {
  const day = markedDay(state);
  return momentsOf(day, planned(day).filter((dose) => isDaily(dose.moment)), state.momentTimes, timeOn(day.date, now, state.timezone));
}

function savedWords({ state, time }: DoseMark): string {
  return state === 'TAKEN' ? `ya tomada${time ? ` ${clock(time)}` : ''}` : 'no la tomó';
}

/** One card for every moment that has a pill, in the order of the day, and last the pills that are not daily. */
export function momentCards(state: FillState, now: Date): MomentCard[] {
  const day = markedDay(state);
  const moments = momentsNow(state, now);
  const { isToday } = timesFor(state, now);
  const inList = new Set(planned(state.view).map((dose) => dose.itemId));
  const pillOf = (pill: OtherPill & Partial<DoseRow>): FormPill => {
    const mark = state.now.marks[pill.itemId];
    const row = day.doses.find((dose) => dose.itemId === pill.itemId);
    return {
      itemId: pill.itemId, name: pill.name, dose: pill.dose,
      moment: inList.has(pill.itemId) ? null : momentIn(state.view, pill),
      mark: mark?.state ?? null, time: mark?.time ?? null,
      saved: isLocked(state, pill.itemId) ? savedWords(state.start.marks[pill.itemId]) : null,
      // "Hoy ya tomada" is about a pill that could still be given.
      note: isToday && row && inList.has(pill.itemId) && !isLocked(state, pill.itemId) ? takenBefore(row, day) : null,
      last: row && inList.has(pill.itemId) && !isDaily(pill.moment) ? lastWords(state, row, isToday) : null,
    };
  };
  const cardOf = (moment: Moment, label: string): MomentCard[] => {
    const all = pillsOf(state.view).filter((pill) => pill.moment === moment);
    if (all.length === 0) return [];
    const own = planned(day).filter((dose) => dose.moment === moment);
    const view = moments.find((one) => one.moment === moment);
    const outside = all.filter((pill) => !inList.has(pill.itemId));
    const later = outside.filter((pill) => pill.inCurrentPlan);
    const word: StatusWord = own.length === 0 ? { tone: 'plain', text: later.length > 0 ? 'entró después' : 'fuera de la lista' }
      : view ? countWord(own, view.state) : notDailyWord(state, own, isToday);
    return [{
      moment, label, isNow: view?.state === 'NOW', word,
      pills: all.filter((pill) => inList.has(pill.itemId)).map(pillOf),
      later: later.map(pillOf),
      gone: outside.filter((pill) => !pill.inCurrentPlan).map(pillOf),
    }];
  };
  return [
    ...(Object.entries(MOMENT_LABELS) as [Moment, string][]).flatMap(([moment, label]) => cardOf(moment, label)),
    ...cardOf('NOT_DAILY', 'No diarias'),
  ];
}

/** The moment that is due now, as on Hoy; else the first one with a pill that nobody marked; else the first. */
export function firstMoment(state: FillState, now: Date): Moment | null {
  const moments = momentsNow(state, now);
  const open = moments.find((one) => one.state === 'NOW') ?? moments.find((one) => one.state === 'UNMARKED');
  return open?.moment ?? moments[0]?.moment ?? pillsOf(state.view)[0]?.moment ?? null;
}
