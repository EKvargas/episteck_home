import { FillKeeper } from '@/components/features/health/FillKeeper';
import { SaludPage } from '../SaludPage';
import type { SearchParams } from '../SaludPanel';
import { LiveFillPanel } from './LiveFillPanel';

export const dynamic = 'force-dynamic';

/** The keeper is around the page, so that what somebody entered outlives a read of the day that is slow or fails. */
export default function FillPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  return (
    <FillKeeper>
      <SaludPage view="today" searchParams={searchParams} opens={['dia']} hasTabs={false} Panel={LiveFillPanel} />
    </FillKeeper>
  );
}
