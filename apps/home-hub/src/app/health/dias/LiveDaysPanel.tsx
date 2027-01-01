import { askedDays, daysState } from '@/components/features/health/days-model';
import { DaysPanel } from '@/components/features/health/DaysPanel';
import { readRange, savedNote, urgentAlerts } from '@/components/features/health/today-model';
import { readHealthDays, readHealthSummary } from '@/integration/health/health.server';
import { SaludPanel, type LivePanelProps } from '../SaludPanel';

/** The summary and the last days, and side by side with them the days of an earlier week or day that was chosen. */
export function LiveDaysPanel({ searchParams }: LivePanelProps) {
  return (
    <SaludPanel
      view="days"
      searchParams={searchParams}
      read={async (context, now) => {
        const asked = askedDays(searchParams, now);
        const [summary, days, chosen] = await Promise.all([
          readHealthSummary(context),
          readHealthDays(context, readRange(now)),
          asked.range ? readHealthDays(context, asked.range) : null,
        ]);
        return { summary, days, asked, chosen: chosen ?? days };
      }}
      show={({ asked, chosen }, { summary, days, person, signInHref }) => {
        const state = daysState(summary, chosen, asked, urgentAlerts(summary, days ?? []));
        const open = state.kind === 'DAY' && chosen.data?.find((day) => day.date === state.date);
        const saved = open && summary.settings ? savedNote(open, searchParams.guardado, summary.settings.payload.timezone) : null;
        return {
          outcome: state.kind,
          panel: <DaysPanel state={state} summary={summary} signInHref={signInHref} person={person} saved={saved} />,
        };
      }}
    />
  );
}
