import { SaludPage } from '../SaludPage';
import type { SearchParams } from '../SaludPanel';
import { LiveVisitsPanel } from './LiveVisitsPanel';

export const dynamic = 'force-dynamic';

export default function VisitsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  return <SaludPage view="visits" searchParams={searchParams} opens={['todos']} Panel={LiveVisitsPanel} />;
}
