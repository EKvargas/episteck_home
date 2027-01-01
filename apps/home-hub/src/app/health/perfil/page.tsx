import { ChoiceKeeper } from '@/components/features/health/ChoiceKeeper';
import { SaludPage } from '../SaludPage';
import type { SearchParams } from '../SaludPanel';
import { LiveChoicePanel } from './LiveChoicePanel';

export const dynamic = 'force-dynamic';

/**
 * Which profile a person has, for Nutrición and Salud at once. The keeper is around the page, so that what somebody chose
 * outlives a read that is slow or fails. It has the key of the person: nothing chosen for one is ever there for another.
 */
export default async function ProfileChoicePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { person = null } = await searchParams;
  return (
    <ChoiceKeeper key={JSON.stringify(person)}>
      <SaludPage view="today" searchParams={searchParams} hasTabs={false} Panel={LiveChoicePanel} />
    </ChoiceKeeper>
  );
}
