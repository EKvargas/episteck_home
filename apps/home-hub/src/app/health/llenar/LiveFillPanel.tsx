import { fillShown, readFill } from '@/components/features/health/fill-page';
import { FillClosed } from '@/components/features/health/FillClosed';
import { FillForm } from '@/components/features/health/FillForm';
import { setUpHref } from '@/components/features/health/health-format';
import { PanelMessage } from '@/components/features/health/PanelMessage';
import { readHealthDay, readHealthSummary } from '@/integration/health/health.server';
import { SaludPanel, type LivePanelProps } from '../SaludPanel';

/**
 * The form for today, or for the day before today that the address names; whatever else it says is today. An open
 * form reads its day again by itself (POST /api/health/fill), with the same answers.
 */
export function LiveFillPanel({ searchParams }: LivePanelProps) {
  return (
    <SaludPanel
      view="today"
      log="fill"
      searchParams={searchParams}
      read={async (context, now) => ({
        ...await readFill(searchParams.dia, now, {
          summary: () => readHealthSummary(context), day: (date) => readHealthDay(context, date),
        }),
        personId: context.personId,
      })}
      show={({ personId, ...reads }, { summary, now, person, signInHref }) => {
        const shown = fillShown(reads, now);
        if ('page' in shown) {
          return { outcome: shown.kind, isAlone: true, panel: <FillForm {...shown.page} personId={personId} person={person} signInHref={signInHref} /> };
        }
        const { kind } = shown;
        if (kind === 'VIEW_ONLY') return { outcome: kind, isAlone: true, panel: <FillClosed person={person} /> };
        return { outcome: kind, panel: <PanelMessage view="today" kind={kind} signInHref={signInHref} setUp={setUpHref(summary, person)} /> };
      }}
    />
  );
}
