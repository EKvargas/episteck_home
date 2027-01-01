import { readRange } from '@/components/features/health/today-model';
import { notesPart, visitsOutcome, visitsPart } from '@/components/features/health/visits-model';
import { VisitsPanel } from '@/components/features/health/VisitsPanel';
import { readHealthDays, readHealthRecords, readHealthSummary } from '@/integration/health/health.server';
import { SaludPanel, type LivePanelProps } from '../SaludPanel';

/** The summary, the last days for the warnings, the appointments and the notes, side by side. */
export function LiveVisitsPanel({ searchParams }: LivePanelProps) {
  return (
    <SaludPanel
      view="visits"
      searchParams={searchParams}
      read={async (context, now) => {
        const [summary, days, appointments, records] = await Promise.all([
          readHealthSummary(context), readHealthDays(context, readRange(now)),
          readHealthRecords(context, 'APPOINTMENT'), readHealthRecords(context, 'NOTE'),
        ]);
        return { summary, days, appointments, records };
      }}
      show={({ appointments, records }, { summary, now, person }) => {
        const all = searchParams.todos === '1';
        const visits = visitsPart(summary, appointments, { now, all });
        const notes = notesPart(summary, records, { all });
        return {
          outcome: visitsOutcome(visits.kind, notes.kind),
          panel: <VisitsPanel visits={visits} notes={notes} all={all} person={person} />,
        };
      }}
    />
  );
}
