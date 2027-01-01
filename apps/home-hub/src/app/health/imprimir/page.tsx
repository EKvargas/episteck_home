import { SaludPage } from '../SaludPage';
import type { SearchParams } from '../SaludPanel';
import { LivePrintPanel } from './LivePrintPanel';

export const dynamic = 'force-dynamic';

export default function PrintPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  return <SaludPage view="today" searchParams={searchParams} opens={['hoja']} hasTabs={false} Panel={LivePrintPanel} />;
}
