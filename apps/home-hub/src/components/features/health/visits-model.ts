import type { HealthRecord, HealthSummary } from '../../../integration/health/health-contract.ts';
import type { DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { clock, dayName, shortened } from './health-format.ts';
import { localClock } from './today-model.ts';

// What Citas shows: appointments and the notes of visits, from the records the service keeps. Pure.

export type VisitView = {
  key: string;
  /** 'Mié 20 ene, 9:00'. */
  when: string;
  /** 'Dr X · Consultorio 1', or null when nobody wrote either. */
  where: string | null;
  questions: string | null;
};
export type VisitsPart =
  /**
   * Later ones by date, past ones from the newest; `hidden` is how many past ones are left out. The service says
   * which one is next, and never does without settings: then the later ones are what is ahead.
   */
  | {
    kind: 'READY'; next: VisitView | null; isNoneAhead: boolean; laterTitle: string; later: VisitView[];
    past: VisitView[]; hidden: number;
  }
  /** The next one comes with the summary, so it is known also when the list is not. */
  | { kind: 'UNREADABLE'; next: VisitView | null }
  | { kind: 'EMPTY' };

/** `short` is the start of a long text, or null when `text` shows whole. */
export type NoteView = { key: string; when: string; doctor: string | null; text: string; short: string | null };
export type NotesPart = { kind: 'READY'; notes: NoteView[]; hidden: number } | { kind: 'UNREADABLE' } | { kind: 'EMPTY' };

const PAST_VISITS = 3;
const NOTES = 4;
const NOTE_START = 140;

type Visit = HealthRecord<'APPOINTMENT'>;

const byDate = ({ payload: a }: Visit, { payload: b }: Visit): number => (
  a.on.localeCompare(b.on) || (a.time ?? '').localeCompare(b.time ?? '')
);

export function visitsPart(
  summary: HealthSummary, visits: DataEnvelope<Visit[]>, { now, all }: { now: Date; all: boolean },
): VisitsPart {
  const today = summary.today?.date;
  const view = ({ key, payload: { on, time, doctor, place, questions } }: Visit): VisitView => ({
    key, when: [dayName(on, today), time && clock(time)].filter(Boolean).join(', '),
    where: [doctor, place].filter(Boolean).join(' · ') || null, questions,
  });
  const next = summary.nextAppointment;
  const nextView = next && view(next);
  if (visits.delivery !== 'READY' || !visits.data) return { kind: 'UNREADABLE', next: nextView };

  // Without a time zone the time of day is not known, so an appointment of today is not over.
  const zone = summary.settings?.payload.timezone;
  const { date, time } = zone ? localClock(now, zone) : { date: now.toISOString().slice(0, 10), time: '' };
  const isPast = ({ payload }: Visit) => payload.on < date || (payload.on === date && payload.time !== null && payload.time < time);
  const others = visits.data.filter((one) => !one.payload.withdrawn && one.key !== next?.key).sort(byDate);
  if (!next && others.length === 0) return { kind: 'EMPTY' };
  const past = others.filter(isPast).reverse();
  const later = others.filter((one) => !isPast(one));
  const shown = all ? past : past.slice(0, PAST_VISITS);
  return {
    kind: 'READY', next: nextView, isNoneAhead: !next && later.length === 0,
    laterTitle: next ? 'Después' : 'Próximas citas', later: later.map(view),
    past: shown.map(view), hidden: past.length - shown.length,
  };
}

export function notesPart(
  summary: HealthSummary, notes: DataEnvelope<HealthRecord<'NOTE'>[]>, { all }: { all: boolean },
): NotesPart {
  if (notes.delivery !== 'READY' || !notes.data) return { kind: 'UNREADABLE' };
  const kept = notes.data
    .filter((one) => !one.payload.withdrawn)
    .sort((a, b) => b.payload.on.localeCompare(a.payload.on) || b.savedAt.localeCompare(a.savedAt));
  if (kept.length === 0) return { kind: 'EMPTY' };
  const shown = all ? kept : kept.slice(0, NOTES);
  return {
    kind: 'READY', hidden: kept.length - shown.length,
    notes: shown.map(({ key, payload: { on, doctor, text } }) => (
      { key, when: dayName(on, summary.today?.date), doctor, text, short: shortened(text, NOTE_START) }
    )),
  };
}

/** For the log: which part could not be read, never a value. */
export function visitsOutcome(visits: VisitsPart['kind'], notes: NotesPart['kind']): string {
  if (visits === 'UNREADABLE') return notes === 'UNREADABLE' ? 'UNREADABLE' : 'WITHOUT_APPOINTMENTS';
  if (notes === 'UNREADABLE') return 'WITHOUT_NOTES';
  return visits === 'EMPTY' && notes === 'EMPTY' ? 'EMPTY' : 'VISITS';
}
