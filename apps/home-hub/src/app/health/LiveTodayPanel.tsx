import { setUpHref } from '@/components/features/health/health-format';
import { readRange, savedNote, todayState } from '@/components/features/health/today-model';
import { TodayPanel } from '@/components/features/health/TodayPanel';
import { readHealthDays, readHealthSummary } from '@/integration/health/health.server';
import { SaludPanel, type LivePanelProps } from './SaludPanel';

/** One summary read and one read of the last days, side by side. The profile that comes with them decides the tabs. */
export function LiveTodayPanel({ searchParams }: LivePanelProps) {
  return (
    <SaludPanel
      view="today"
      searchParams={searchParams}
      read={async (context, now) => {
        const [summary, days] = await Promise.all([readHealthSummary(context), readHealthDays(context, readRange(now))]);
        return { summary, days };
      }}
      show={({ summary, days }, { summary: known, now, person, signInHref }) => {
        const state = todayState(summary, days, now);
        const { today, settings } = known;
        const saved = today && settings && savedNote(today, searchParams.guardado, settings.payload.timezone);
        return { outcome: state.kind, panel: <TodayPanel state={state} signInHref={signInHref} person={person} saved={saved} setUp={setUpHref(known, person)} /> };
      }}
    />
  );
}
