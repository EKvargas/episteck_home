import { labsState } from '@/components/features/health/labs-model';
import { LabsPanel } from '@/components/features/health/LabsPanel';
import { readRange } from '@/components/features/health/today-model';
import { readHealthDays, readHealthRecords, readHealthSummary } from '@/integration/health/health.server';
import { SaludPanel, type LivePanelProps } from '../SaludPanel';

/** The summary, the last days for the warnings and every laboratory report, side by side. */
export function LiveLabsPanel({ searchParams }: LivePanelProps) {
  return (
    <SaludPanel
      view="labs"
      searchParams={searchParams}
      read={async (context, now) => {
        const [summary, days, labs] = await Promise.all([
          readHealthSummary(context), readHealthDays(context, readRange(now)), readHealthRecords(context, 'LAB'),
        ]);
        return { summary, days, labs };
      }}
      show={({ labs }, { summary, person }) => {
        const state = labsState(summary, labs, searchParams);
        return { outcome: state.kind, panel: <LabsPanel state={state} person={person} today={summary.today?.date} /> };
      }}
    />
  );
}
