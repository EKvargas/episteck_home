import type {
  DailyMoment, DayView, DoseRow, HealthSummary, Moment, OtherPill, PressureReading, Profile, Targets,
} from '../../../integration/health/health-contract.ts';
import { longDate, shortDate } from '../../../integration/nutrition/nutrition-format.ts';
import type { DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { panelError, type PanelErrorKind } from '../nutrition/panel-error.ts';
import {
  atClock, capitalized, clock, dated, kilos, labLabel, litres,
  millilitres, missingLimits, MOMENT_LABELS, READING_LABELS, sentence, SYMPTOM_LABELS,
} from './health-format.ts';

// What Hoy shows, from what the service answered. Pure. It never fills a gap: a pill nobody marked is
// "sin marcar", a value nobody noted is said in words, and nothing here says that something is fine.

export type MomentState = 'DONE' | 'UNMARKED' | 'NOW' | 'LATER';
/** A status is always a word; the tone adds a mark and a color. */
export type StatusWord = { tone: 'taken' | 'missing' | 'now' | 'plain' | 'urgent'; text: string };
/**
 * `word` is null while there is nothing to say yet about a pill of now or later. `note` says that the
 * same medicine was already taken today under a row that left the list.
 */
export type PillLine = { itemId: string; name: string; dose: string; word: StatusWord | null; note: string | null };
export type MomentView = {
  moment: DailyMoment;
  label: string;
  state: MomentState;
  /** On the tile of the moment. */
  word: StatusWord;
  /** Over its open pills; null when they do not all have the same one. */
  panelWord: StatusWord | null;
  pills: PillLine[];
};
/** Something about the pills that needs a look. `name` is what it is about. */
export type PlanNote = { name: string; text: string | null };
/** `slot` 0 is six days ago and 6 is today; a day without a reading has no bar. */
export type PressureBar = { slot: number; on: string; systolic: number; diastolic: number };
/** `value` is null when there is none, and then `note` says why. */
export type Tile = { title: string; value: string | null; note: string | null; bars?: PressureBar[] };

export type TodayModel = {
  pregnancy: { weeks: string | null; dueDate: string } | null;
  verdict: string;
  moments: MomentView[];
  /** The open moment that is now, or null. */
  now: DailyMoment | null;
  /** What changed in the list today. It is read before the moments: it may be about a pill of now. */
  changes: PlanNote[];
  /** Pills of an earlier moment that nobody marked. */
  notes: PlanNote[];
  /** The weight and the symptoms of today where they have no tile, or null when nobody noted any. */
  alsoToday: string | null;
  /** Water or urine are followed, so the few tiles there are share one row. */
  compact: boolean;
  tiles: Tile[];
  missingLimits: string | null;
  /** Pills that are not daily; on a past day also the ones that nobody marked. */
  footnotes: string[];
  /** Whoever is looking may save this day. False leaves the way to the form out, with nothing in its place. */
  canFill: boolean;
};

const DAY_MS = 86_400_000;
export const daysBefore = (iso: string, days: number): string => (
  new Date(Date.parse(iso) - days * DAY_MS).toISOString().slice(0, 10)
);
export const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / DAY_MS;

/**
 * The days to ask for, before the time zone of the person is known: "today" is at most one day away
 * from the UTC date, so this always holds their last seven days.
 */
export function readRange(now: Date): { start: string; end: string } {
  const today = now.toISOString().slice(0, 10);
  return { start: daysBefore(today, 7), end: daysBefore(today, -1) };
}

// --- pills ---

/** The date and the time on the person's clock. */
export function localClock(now: Date, timeZone: string): { date: string; time: string } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** The time of a day that is over. */
export const OVER = '24:00';

/** The time on the person's clock, or OVER. */
export function timeOn(day: string, now: Date, timeZone: string): string {
  const { date, time } = localClock(now, timeZone);
  return date > day ? OVER : time;
}

/** The state of an open moment. A moment without a time of its own can only be "sin marcar". */
function openState(begins: string | undefined, latestBegun: string | undefined, time: string): MomentState {
  if (begins === undefined || time === OVER) return 'UNMARKED';
  if (begins > time) return 'LATER';
  return begins === latestBegun ? 'NOW' : 'UNMARKED';
}

export function doseWord(dose: DoseRow): StatusWord {
  switch (dose.state) {
    case 'TAKEN': return { tone: 'taken', text: dose.time ? clock(dose.time) : 'tomada' };
    case 'SKIPPED': return { tone: 'plain', text: 'no la tomó' };
    case 'UNMARKED': return { tone: 'missing', text: 'sin marcar' };
  }
}

function momentWord(state: MomentState, doses: DoseRow[]): StatusWord {
  if (state === 'NOW') return { tone: 'now', text: 'ahora' };
  if (state === 'LATER') return { tone: 'plain', text: 'más tarde' };
  if (state === 'UNMARKED') return { tone: 'missing', text: 'sin marcar' };
  const skipped = doses.filter((dose) => dose.state === 'SKIPPED').length;
  if (skipped > 0) return { tone: 'plain', text: doses.length === 1 ? 'no la tomó' : `no tomó ${skipped} de ${doses.length}` };
  const time = doses.map((dose) => dose.time ?? '').sort().at(-1);
  return { tone: 'taken', text: time ? clock(time) : doses.length === 1 ? 'tomada' : 'tomadas' };
}

export const isDaily = (moment: Moment): moment is DailyMoment => moment !== 'NOT_DAILY';

/** As the service compares them: case and spacing do not make another medicine. */
const comparable = (text: string): string => text.trim().split(/\s+/).join(' ').toLowerCase();
const sameText = (a: string, b: string): boolean => comparable(a) === comparable(b);

/** A new dose is a new row, so the row that was marked today may be one that left the list. */
export function takenBefore(dose: DoseRow, day: DayView): string | null {
  const taken = day.doses
    .filter((old) => old.stopped && old.state === 'TAKEN' && sameText(old.name, dose.name))
    .sort((a, b) => (a.time ?? '').localeCompare(b.time ?? '')).at(-1);
  if (!taken) return null;
  const at = taken.time ? ` ${atClock(taken.time)}` : '';
  const other = sameText(taken.dose, dose.dose) ? '' : ' con otra dosis';
  return `${sentence(`Hoy ya tomada${at}${other}`)} Pregunta antes de darla.`;
}
const alreadyTaken = (dose: DoseRow, day: DayView): string | null => (dose.state === 'UNMARKED' ? takenBefore(dose, day) : null);

const DUE: StatusWord = { tone: 'now', text: 'toca' };

export function momentsOf(day: DayView, doses: DoseRow[], times: Partial<Record<DailyMoment, string>>, time: string): MomentView[] {
  const latestBegun = Object.values(times).filter((begins) => begins <= time).sort().at(-1);
  return (Object.keys(MOMENT_LABELS) as DailyMoment[]).flatMap((moment) => {
    const own = doses.filter((dose) => dose.moment === moment);
    if (own.length === 0) return [];
    const state = own.every((dose) => dose.state !== 'UNMARKED') ? 'DONE' : openState(times[moment], latestBegun, time);
    const waiting = state === 'NOW' || state === 'LATER';
    const word = momentWord(state, own);
    const notes = own.map((dose) => alreadyTaken(dose, day));
    // "toca" over the card would be about every pill in it.
    const mixed = state === 'NOW' && notes.some((note) => note !== null);
    return [{
      moment,
      label: MOMENT_LABELS[moment],
      state,
      word,
      panelWord: mixed ? null : state === 'NOW' ? DUE : word,
      pills: own.map((dose, index) => ({
        itemId: dose.itemId, name: dose.name, dose: dose.dose,
        word: !waiting || dose.state !== 'UNMARKED' ? doseWord(dose) : mixed && !notes[index] ? DUE : null,
        note: notes[index],
      })),
    }];
  });
}

function verdictOf(daily: DoseRow[], hasPlan: boolean): string {
  const total = daily.length;
  if (total === 0) return hasPlan ? 'La lista no tiene pastillas de todos los días.' : 'Todavía no hay lista de pastillas.';
  const pills = `${total} ${total === 1 ? 'pastilla' : 'pastillas'}`;
  if (daily.every((dose) => dose.state === 'UNMARKED')) return `Hay ${pills} sin marcar.`;
  const taken = daily.filter((dose) => dose.state === 'TAKEN').length;
  return `${taken === 1 ? 'Va' : 'Van'} ${taken} de ${pills}.`;
}

/** Every pill that can be marked: the list of that day, and what is outside it. */
export const pillsOf = (view: DayView): OtherPill[] => [...view.doses, ...view.otherPills];
/** The name, with the dose when another row of that day has the same name. */
export function nameIn(view: DayView, pill: OtherPill): string {
  const hasTwin = pillsOf(view).some((other) => other.itemId !== pill.itemId && other.name === pill.name);
  return hasTwin ? `${pill.name} ${pill.dose}` : pill.name;
}

/**
 * The moment of a pill in words when that day has the same medicine at another one too, and null when it stands once. What
 * is said about one of them, as that it left the list, would be said about the medicine without it. A pill that left the
 * list counts when somebody marked it: without a mark that day shows nothing of it.
 */
export function momentIn(view: DayView, pill: OtherPill): string | null {
  const shown = [...view.doses, ...view.otherPills.filter((other) => other.inCurrentPlan)];
  if (!shown.some((other) => other.moment !== pill.moment && sameText(other.name, pill.name))) return null;
  return isDaily(pill.moment) ? MOMENT_LABELS[pill.moment].toLowerCase() : 'no diaria';
}
/** A name that begins a sentence, with its moment where momentIn gives one. */
export const nameAt = (name: string, moment: string | null): string => (moment === null ? name : `${name}, ${moment}:`);
/** The same in a row of names. */
export const nameInRow = (name: string, moment: string | null): string => (moment === null ? name : `${name} (${moment})`);

/**
 * The pills marked that day that its list does not have. A day keeps the list it was last saved with, so a pill can
 * also have come later: only the list of now says that one is gone. `when` is how the text calls that day.
 */
export function changesOf(day: DayView, when: 'hoy' | 'ese día'): PlanNote[] {
  const stopped = day.doses.filter((dose) => dose.stopped).map((dose) => {
    const time = dose.state === 'TAKEN' && dose.time ? 'tomada ' : '';
    const fact = dose.inCurrentPlan ? 'entró en la lista después' : 'ya no está en la lista';
    return { name: nameAt(nameIn(day, dose), momentIn(day, dose)), text: `${fact}. ${sentence(`${capitalized(when)}: ${time}${doseWord(dose).text}`)}` };
  });
  return [...stopped, ...(day.planChanged ? [{ name: `La lista de pastillas cambió ${when}`, text: null }] : [])];
}

/** The pills of an earlier moment that nobody marked, and what to do about each. */
export function missedPills(
  day: DayView, moments: MomentView[], times: Partial<Record<DailyMoment, string>>,
): { dose: DoseRow; advice: string }[] {
  const late = new Set(moments.filter((one) => one.state === 'UNMARKED' && times[one.moment]).map((one) => one.moment as Moment));
  return day.doses
    .filter((dose) => !dose.stopped && dose.state === 'UNMARKED' && late.has(dose.moment))
    // What to do about a missed pill is not for one that was taken with another dose.
    .map((dose) => ({ dose, advice: alreadyTaken(dose, day) ?? dose.missedInstruction ?? 'Pregunta antes de darla.' }));
}

/** When a pill that is not daily was last taken, as far as somebody wrote it down. */
export function lastTaken(dose: DoseRow, today: string): string {
  if (dose.state === 'TAKEN' || dose.lastTakenOn === today) return 'última vez hoy';
  return dose.lastTakenOn ? `última vez ${dated(dose.lastTakenOn, today)}` : 'sin fecha anotada';
}

// --- tiles ---

export const NO_DATA = 'sin datos';

/**
 * `doctorMl` is the amount that the doctor said. The record does not tell whether it is the most or the least to drink,
 * so it never says: a wrong guess could make somebody drink too much or too little.
 */
export function waterTile(day: DayView, doctorMl: number | null): Tile {
  const title = 'Agua';
  if (!day.water || day.water.total.status === 'NO_DATA') return { title, value: null, note: NO_DATA };
  const { total, closingMl } = day.water;
  if (total.status === 'INCOMPLETE' || total.ml === null) return { title, value: null, note: 'falta una medida' };
  const left = closingMl === null ? null : `en la botella: ${litres(closingMl)}`;
  return { title, value: litres(total.ml), note: doctorMl === null ? left : `según el médico: ${litres(doctorMl)}` };
}

function urineTile(day: DayView): Tile {
  const title = 'Orina';
  if (!day.urine || day.urine.total.status === 'NO_DATA') return { title, value: null, note: NO_DATA };
  const { count, ml, status } = day.urine.total;
  const value = count === 1 ? '1 vez' : `${count} veces`;
  if (status === 'UNMEASURED' || ml === null) return { title, value, note: 'sin medir' };
  return { title, value, note: status === 'PARTIAL' ? `${millilitres(ml)} medidos` : `unos ${millilitres(ml)}` };
}

type Complete = PressureReading & { systolic: number; diastolic: number };
const isComplete = (one: PressureReading): one is Complete => one.systolic !== null && one.diastolic !== null;

/** The last reading of the day with both numbers: the one of the night, else the one of the morning. */
function lastComplete(day: DayView): Complete | undefined {
  const complete = day.bp?.filter(isComplete) ?? [];
  return complete.find((one) => one.moment === 'NIGHT') ?? complete[0];
}


export function pressureTile(today: DayView, week: DayView[]): Tile {
  const bars = week.flatMap((day) => {
    const reading = lastComplete(day);
    return reading
      ? [{ slot: 6 - daysBetween(day.date, today.date), on: day.date, systolic: reading.systolic, diastolic: reading.diastolic }]
      : [];
  });
  const reading = lastComplete(today);
  const partial = today.bp?.find((one) => !isComplete(one));
  const missing = partial && 'falta un número';
  return {
    title: 'Presión',
    value: reading ? `${reading.systolic}/${reading.diastolic}` : null,
    note: reading ? (partial ? `${READING_LABELS[partial.moment]}: ${missing}` : null) : missing ?? NO_DATA,
    bars,
  };
}

/** Today's weight beside the oldest of these days; without one today, the newest there is. */
function weightTile(today: DayView, week: DayView[]): Tile {
  const weighed = week.filter((day) => day.date < today.date && day.weightG !== null);
  const earlier = weighed.at(today.weightG === null ? -1 : 0);
  const days = earlier ? daysBetween(earlier.date, today.date) : 0;
  const before = earlier ? `${days === 1 ? 'ayer' : `hace ${days} días`}: ${kilos(earlier.weightG!)}` : null;
  return today.weightG === null
    ? { title: 'Peso', value: null, note: before ?? NO_DATA }
    : { title: 'Peso', value: kilos(today.weightG), note: before };
}

export function symptomsTile({ symptoms }: DayView): Tile {
  const flags = capitalized((symptoms?.flags ?? []).map((flag) => SYMPTOM_LABELS[flag]).join(', '));
  const value = [flags, symptoms?.text].filter(Boolean).join('. ');
  return value ? { title: 'Síntomas', value, note: null } : { title: 'Síntomas', value: null, note: 'nada anotado' };
}

/** One line where the screen has no tile for them. Breathlessness is a warning, on top of every tab. */
export function alsoToday({ weightG, symptoms }: DayView): string | null {
  const flags = (symptoms?.flags ?? []).filter((flag) => flag !== 'BREATHLESSNESS').map((flag) => SYMPTOM_LABELS[flag]);
  const line = [weightG === null ? '' : `Peso ${kilos(weightG)}`, flags.join(', '), symptoms?.text].filter(Boolean).join(' · ');
  return line ? capitalized(line) : null;
}

function appointmentTile({ nextAppointment, today }: HealthSummary): Tile {
  if (!nextAppointment) return { title: 'Próxima cita', value: null, note: 'sin cita anotada' };
  const { on, time, doctor } = nextAppointment.payload;
  return { title: 'Próxima cita', value: dated(on, today?.date), note: [time && clock(time), doctor].filter(Boolean).join(', ') || null };
}

function labTile({ latestLabs: [newest], today }: HealthSummary): Tile {
  if (!newest) return { title: 'Último examen', value: null, note: 'sin exámenes' };
  const count = newest.payload.results.length;
  return { title: 'Último examen', value: dated(newest.payload.takenOn, today?.date), note: count === 1 ? '1 resultado' : `${count} resultados` };
}

/** Water or urine are followed for this person. */
export const isCompact = ({ sections }: Pick<Profile, 'sections'>): boolean => (
  sections.includes('WATER') || sections.includes('URINE')
);

/** Water and urine. A section that is off still shows what somebody saved that day. */
export function drinkTilesOf(day: DayView, { sections }: Pick<Profile, 'sections'>, water: Tile): Tile[] {
  const saved = (part: { total: { status: string } } | null) => part !== null && part.total.status !== 'NO_DATA';
  return [
    ...(sections.includes('WATER') || saved(day.water) ? [water] : []),
    ...(sections.includes('URINE') || saved(day.urine) ? [urineTile(day)] : []),
  ];
}

/** `today` as the summary has it, and the days before it that were saved, seven days in all. */
export function weekOf(today: DayView, days: DayView[]): DayView[] {
  const first = daysBefore(today.date, 6);
  return [...days.filter((day) => day.date >= first && day.date < today.date), today];
}

/** Needs a person with settings: without them there is no day (see `todayState`). */
export function todayModel({ summary, days, now }: { summary: HealthSummary; days: DayView[]; now: Date }): TodayModel {
  const { today, settings, profile } = summary;
  if (!today || !settings) throw new TypeError('todayModel: no settings, so no day');
  const times = settings.payload.momentTimes ?? {};
  const inPlan = today.doses.filter((dose) => !dose.stopped);
  const daily = inPlan.filter((dose) => isDaily(dose.moment));
  const moments = momentsOf(today, daily, times, timeOn(today.date, now, settings.payload.timezone));

  const week = weekOf(today, days);
  const pressure = pressureTile(today, week);
  const compact = isCompact(profile);
  const drinkTiles = drinkTilesOf(today, profile, waterTile(today, summary.targets?.payload.waterMl ?? null));

  return {
    pregnancy: profile.dueDate === null ? null : {
      weeks: profile.weeks === null ? null : profile.weeks === 1 ? '1 semana' : `${profile.weeks} semanas`,
      dueDate: longDate(profile.dueDate),
    },
    // The version of the plan comes with the saved day; before that, its rows say that there is one.
    verdict: verdictOf(daily, today.planVersion !== null || inPlan.length > 0),
    moments,
    now: moments.find((one) => one.state === 'NOW')?.moment ?? null,
    changes: changesOf(today, 'hoy'),
    notes: missedPills(today, moments, times).map(({ dose, advice }) => (
      { name: nameAt(dose.name, momentIn(today, dose)), text: `sin marcar. ${advice}` }
    )),
    alsoToday: compact ? alsoToday(today) : null,
    compact,
    tiles: compact
      ? [...drinkTiles, pressure]
      : [
        pressure, weightTile(today, week), symptomsTile(today), appointmentTile(summary), labTile(summary),
        ...drinkTiles,
      ],
    missingLimits: missingLimits(summary.missingLimits),
    footnotes: inPlan.filter((dose) => !isDaily(dose.moment)).map((dose) => `${dose.name}: ${lastTaken(dose, today.date)}`),
    canFill: summary.mayWrite,
  };
}

// --- warnings: on every tab of Salud, whatever the profile shows ---

export type UrgentAlert = {
  code: 'CALL_NOW' | 'CALL_DOCTOR';
  /** One sentence. */
  text: string;
  when: 'today' | 'yesterday' | (string & {});
};

export const WHAT_TO_DO = {
  CALL_NOW: 'llama al médico o a emergencias ahora',
  CALL_DOCTOR: 'llama al médico',
} as const;

/** The most serious first. */
export const bySeverity = (a: { code: string }, b: { code: string }): number => Number(b.code === 'CALL_NOW') - Number(a.code === 'CALL_NOW');

/**
 * What each alert of the service is about, the most serious first. "Now" and emergencies are for today and
 * yesterday: on an older day somebody could take them for something that is happening, so it asks for the doctor.
 */
export function dayWarnings(day: DayView, today: string | undefined): { code: UrgentAlert['code']; what: string }[] {
  const isOld = today !== undefined && day.date < daysBefore(today, 1);
  return day.alerts.toSorted(bySeverity).flatMap(({ code, field }) => {
    if (code === 'ASK_SPECIALIST') return [];
    if (field === 'symptoms') return [{ code: isOld ? 'CALL_DOCTOR' : code, what: 'Falta de aire' }];
    const reading = day.bp?.find((one) => field === `bp.${one.moment}`);
    return [{ code, what: reading ? `Presión ${reading.systolic ?? '—'}/${reading.diastolic ?? '—'}` : 'Un valor anotado' }];
  });
}

const labWarnings = ({ openLabCalls }: HealthSummary): { on: string; what: string }[] => (
  openLabCalls.map((call) => ({ on: call.takenOn, what: `${labLabel(call)} ${call.valueText}` }))
);

/** What a warning needs of a summary, so that a page can keep only that. */
export type AlertFacts = {
  today: Pick<DayView, 'date'> | null;
  targets: { payload: Pick<Targets, 'doctorPhone' | 'emergencyPhone'> } | null;
  profile: Pick<Profile, 'doctor'>;
};

/** One sentence each, the most serious first. The same sentence twice says nothing new. */
function alertsOf(summary: AlertFacts, found: { code: UrgentAlert['code']; what: string; on: string }[]): UrgentAlert[] {
  const today = summary.today?.date;
  const whenOf = (on: string) => (on === today ? 'today' : today && on === daysBefore(today, 1) ? 'yesterday' : on);
  const inWords = (when: string) => (when === 'today' ? '' : when === 'yesterday' ? ' ayer' : ` del ${dated(when, today)}`);
  const alerts = found
    .sort(bySeverity)
    .map(({ code, what, on }) => (
      { code, text: `${what}${inWords(whenOf(on))}: ${WHAT_TO_DO[code]}`, when: whenOf(on) }
    ));
  return alerts.filter((alert, index) => alerts.findIndex((one) => one.text === alert.text) === index);
}

/** What one day asks for, on that day's own page. */
export const dayAlerts = (summary: AlertFacts, day: DayView): UrgentAlert[] => (
  alertsOf(summary, dayWarnings(day, summary.today?.date).map((one) => ({ ...one, on: day.date })))
);

/** Everything that asks for a call: today, yesterday and the open calls about a test, the most serious first. */
export function urgentAlerts(summary: HealthSummary, days: DayView[]): UrgentAlert[] {
  const { today } = summary;
  const yesterday = today && days.find((day) => day.date === daysBefore(today.date, 1));
  return alertsOf(summary, [
    ...[today, yesterday].flatMap((day) => (day ? dayWarnings(day, today?.date).map((one) => ({ ...one, on: day.date })) : [])),
    ...labWarnings(summary).map((one) => ({ ...one, code: 'CALL_DOCTOR' as const })),
  ]);
}

// --- what the page shows ---

export type TodayState =
  | { kind: 'TODAY'; model: TodayModel }
  | { kind: 'EMPTY' }
  | { kind: 'NOT_SET_UP' }
  | { kind: 'LOADING' }
  | { kind: PanelErrorKind };

/** Of a person without settings: is there anything else? */
export const setUpState = ({ latestLabs, latestNotes, targets, nextAppointment }: HealthSummary): 'NOT_SET_UP' | 'EMPTY' => (
  latestLabs.length + latestNotes.length > 0 || targets || nextAppointment ? 'NOT_SET_UP' : 'EMPTY'
);

/** What a tab says when the record itself could not be read, or null. */
export function summaryFailure(summary: DataEnvelope<HealthSummary>): 'LOADING' | PanelErrorKind | null {
  if (summary.delivery === 'LOADING') return 'LOADING';
  return summary.delivery === 'ERROR' || !summary.data ? panelError(summary.errorCode) : null;
}

/** The day shows as soon as the summary reads, also without the week (see `weekKnown`). */
export function todayState(summary: DataEnvelope<HealthSummary>, days: DataEnvelope<DayView[]>, now: Date): TodayState {
  const failure = summaryFailure(summary);
  if (failure || !summary.data) return { kind: failure ?? 'UNAVAILABLE' };
  // Without settings there is no time zone and no "today", and the service refuses to read days.
  if (!summary.data.settings || !summary.data.today) return { kind: setUpState(summary.data) };
  return { kind: 'TODAY', model: todayModel({ summary: summary.data, days: days.data ?? [], now }) };
}

/** False when the last days could not be read, so that a warning of yesterday may be missing. */
export const weekKnown = (summary: HealthSummary, days: DataEnvelope<DayView[]> | undefined): boolean => (
  days?.delivery === 'READY' || summary.settings === null
);

/** The day the screen is about and when it was read, on the person's clock: "15 ene, leído 2:20 p. m.". */
export function readLine({ today, settings }: HealthSummary, now: Date): string | null {
  if (!today || !settings) return null;
  return `${shortDate(today.date)}, leído ${clock(localClock(now, settings.payload.timezone).time)}`;
}

/** "Guardado a las 8:40", for the one who just saved the version that the address names. */
export function savedNote({ version, savedAt }: Pick<DayView, 'version' | 'savedAt'>, asked: unknown, timeZone: string): string | null {
  if (savedAt === null || version === 0 || asked !== String(version)) return null;
  return `Guardado ${atClock(localClock(new Date(savedAt), timeZone).time)}`;
}

/** For the log: a fixed vocabulary, never a value or a name. */
export const outcomeWord = (outcome: string, isWeekKnown: boolean): string => (isWeekKnown ? outcome : `${outcome}_WITHOUT_WEEK`);
