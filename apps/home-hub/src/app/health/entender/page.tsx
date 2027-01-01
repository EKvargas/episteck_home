import { StoryKeeper } from '@/components/features/health/StoryKeeper';
import { SaludPage } from '../SaludPage';
import type { SearchParams } from '../SaludPanel';
import { LiveStoryPanel } from './LiveStoryPanel';

export const dynamic = 'force-dynamic';

/** The keeper is around the page, so that what somebody wrote outlives a read that is slow or fails. */
export default function StoryPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  return (
    <StoryKeeper>
      <SaludPage view="explanation" searchParams={searchParams} Panel={LiveStoryPanel} />
    </StoryKeeper>
  );
}
