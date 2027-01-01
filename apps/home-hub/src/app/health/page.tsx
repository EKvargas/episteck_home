import { LiveTodayPanel } from './LiveTodayPanel';
import { SaludPage } from './SaludPage';
import type { SearchParams } from './SaludPanel';

export const dynamic = 'force-dynamic';

export default function TodayPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  return <SaludPage view="today" searchParams={searchParams} Panel={LiveTodayPanel} />;
}
