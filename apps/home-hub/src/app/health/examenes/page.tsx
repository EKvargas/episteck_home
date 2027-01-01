import { SaludPage } from '../SaludPage';
import type { SearchParams } from '../SaludPanel';
import { LiveLabsPanel } from './LiveLabsPanel';

export const dynamic = 'force-dynamic';

export default function LabsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  return <SaludPage view="labs" searchParams={searchParams} opens={['examen', 'todos']} Panel={LiveLabsPanel} />;
}
