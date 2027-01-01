import { SaludPage } from '../SaludPage';
import type { SearchParams } from '../SaludPanel';
import { LiveDaysPanel } from './LiveDaysPanel';

export const dynamic = 'force-dynamic';

export default function DaysPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  return <SaludPage view="days" searchParams={searchParams} opens={['dia', 'semana', 'parte']} Panel={LiveDaysPanel} />;
}
