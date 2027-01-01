import { unstable_rethrow } from 'next/navigation';
import type { ReactNode } from 'react';
import { saludTabs, type SaludView } from '@/components/features/health/health-format';
import { PanelMessage, type MessageKind } from '@/components/features/health/PanelMessage';
import { SaludTabs } from '@/components/features/health/SaludTabs';
import { outcomeWord, readLine, summaryFailure, weekKnown } from '@/components/features/health/today-model';
import { UrgentBanner } from '@/components/features/health/UrgentBanner';
import type { DayView, HealthSummary } from '@/integration/health/health-contract';
import type { F3ActiveContext } from '@/integration/home/active-context';
import { resolveLiveSubject } from '@/integration/home/live-subject.server';
import type { DataEnvelope } from '@/integration/state/DataEnvelope';
import { SERVER_CONFIGURATION } from '@/integration/state/Environment.server';

export type SearchParams = Record<string, string | string[] | undefined>;
export type LivePanelProps = { searchParams: SearchParams };

/** What every tab reads: the record, and the last days for the warnings on top. A screen without those warnings leaves them out. */
type Answers = { summary: DataEnvelope<HealthSummary>; days?: DataEnvelope<DayView[]> };
/** What a tab knows once the summary was read. `days` is null when the last days could not be read. */
export type Known = {
  summary: HealthSummary; days: DayView[] | null; now: Date; person: string | null; signInHref: string;
  /** Whose record it is, or null for somebody without a name. */
  name: string | null;
};
/** `outcome` is the word for the log: a fixed one, never a value. `isAlone`: a screen that is not a tab, with a top of its own. */
type Shown = { outcome: string; panel: ReactNode; isAlone?: boolean };
type Resolved = Shown & { known?: Known };

/**
 * The part that all tabs of Salud share: whose record it is, its reads side by side, the tabs, the
 * warnings, what a failed read says, and exactly one log line. A tab gives its reads and what it shows.
 */
export async function SaludPanel<A extends Answers>({ view, log = view, searchParams, read, show }: LivePanelProps & {
  view: SaludView;
  /** The name in the log, where it is not the one of the tab. */
  log?: string;
  read: (context: F3ActiveContext, now: Date) => Promise<A>;
  show: (answers: A, known: Known) => Shown;
}) {
  const signInHref = new URL('/login', SERVER_CONFIGURATION.publicOrigin).toString();
  const message = (kind: MessageKind): Resolved => (
    { outcome: kind, panel: <PanelMessage view={view} kind={kind} signInHref={signInHref} /> }
  );
  async function resolve(): Promise<Resolved> {
    const subject = await resolveLiveSubject(searchParams);
    if (subject.status !== 'OK') return message(subject.status);
    // AppProvider replaces a stale URL with self before it shows children; that render reads.
    if (subject.stale) return message('LOADING');
    const now = new Date();
    const answers = await read(subject.context, now);
    const { summary, days } = answers;
    const failure = summaryFailure(summary);
    if (failure || !summary.data) return message(failure ?? 'UNAVAILABLE');
    // Days that nobody asked for did not fail.
    const isWeekKnown = !days || weekKnown(summary.data, days);
    const known = {
      summary: summary.data, days: isWeekKnown ? days?.data ?? [] : null, now, person: subject.linkPerson, signInHref, name: subject.subjectName,
    };
    const { outcome, ...shown } = show(answers, known);
    return { ...shown, outcome: days ? outcomeWord(outcome, isWeekKnown) : outcome, known };
  }

  let resolved: Resolved;
  try {
    resolved = await resolve();
  } catch (error) {
    unstable_rethrow(error); // let Next's own redirect and dynamic-rendering signals through
    resolved = message('UNAVAILABLE');
  }
  const { outcome, panel, isAlone, known } = resolved;
  // One line per panel render, fixed vocabulary only: never IDs, names, dates, or values.
  console.info(`health.${log} outcome=${outcome}`);
  if (isAlone) return panel;
  return (
    <>
      <SaludTabs
        view={view} tabs={saludTabs(known?.summary.profile ?? { sections: [] })} read={known && readLine(known.summary, known.now)}
      />
      {known && <UrgentBanner summary={known.summary} days={known.days} />}
      {panel}
    </>
  );
}
