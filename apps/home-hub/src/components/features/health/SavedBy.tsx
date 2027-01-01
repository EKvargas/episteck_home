'use client';

import { useAppContext } from '@/components/providers/AppProvider';
import type { DayView } from '@/integration/health/health-contract';
import { savedLine } from './health-format';

/** "Lo guardó Luz", and "Lo guardaste tú" for the one who is signed in. */
export function SavedBy({ saved }: { saved: Pick<DayView, 'savedBy' | 'savedByName'> }) {
  return <>{savedLine(saved, useAppContext().viewer.id)}</>;
}
