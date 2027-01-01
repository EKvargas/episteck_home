import type { DayView, FillRead, HealthSummary } from '../../../integration/health/health-contract.ts';
import type { DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { panelError, type PanelErrorKind } from '../nutrition/panel-error.ts';
import { askedDays } from './days-model.ts';
import { setUpState, summaryFailure } from './today-model.ts';

// What the day form gets: for the page that opens it, and for an open form that reads its day again. The server only.

/** The record and, for a day before today, that day. */
export type FillReads = { summary: DataEnvelope<HealthSummary>; day: DataEnvelope<DayView> | null; date: string | null };

/** `asked` is the day that somebody wants to fill. Whatever does not name a day before today is today. */
export async function readFill(asked: unknown, now: Date, source: {
  summary: () => Promise<DataEnvelope<HealthSummary>>; day: (date: string) => Promise<DataEnvelope<DayView>>;
}): Promise<FillReads> {
  const days = askedDays({ dia: typeof asked === 'string' ? asked : undefined }, now);
  const date = days.kind === 'DAY' ? days.date : null;
  const [summary, day] = await Promise.all([source.summary(), date === null ? null : source.day(date)]);
  return { summary, day, date };
}

/** The day to fill, or why there is none. `kind` is also the word for the log. */
export type FillShown =
  | { kind: 'TODAY' | 'PAST_DAY'; page: FillRead }
  | { kind: 'VIEW_ONLY' | 'LOADING' | 'EMPTY' | 'NOT_SET_UP' | PanelErrorKind };

/** Only what the form shows or sends goes to the phone: the day, four settings, two phones and the word for the doctor. */
export function fillShown({ summary, day, date }: FillReads, now: Date): FillShown {
  const failure = summaryFailure(summary);
  if (failure || !summary.data) return { kind: failure ?? 'UNAVAILABLE' };
  const { mayWrite, settings, today, targets, profile } = summary.data;
  // This only spares them the work: svc-health refuses their write in any case.
  if (!mayWrite) return { kind: 'VIEW_ONLY' };
  const past = date !== null && today && date < today.date ? day : null;
  if (past && !past.data) return { kind: panelError(past.errorCode) };
  const view = past?.data ?? today;
  // Without settings there is no "today", and the service refuses to save a day.
  if (!settings || !today || !view) return { kind: setUpState(summary.data) };
  const { timezone, momentTimes, waterBottleMl, urineBottleMl } = settings.payload;
  return {
    kind: past ? 'PAST_DAY' : 'TODAY',
    page: {
      view,
      settings: { timezone, momentTimes, waterBottleMl, urineBottleMl },
      sections: profile.sections,
      facts: {
        today: { date: today.date },
        targets: targets && { payload: { doctorPhone: targets.payload.doctorPhone, emergencyPhone: targets.payload.emergencyPhone } },
        profile: { doctor: profile.doctor },
      },
      readAt: now.toISOString(),
    },
  };
}
