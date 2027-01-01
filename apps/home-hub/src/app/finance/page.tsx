import { Suspense } from 'react';
import { FinanceState } from '@/components/features/finance/FinanceStates';
import { parseTab } from '@/components/features/finance/finance-view';
import styles from '@/components/features/finance/finance.module.css';
import { LiveFinancePanel } from './LiveFinancePanel';

export const dynamic = 'force-dynamic';

type SearchParams = Record<string, string | string[] | undefined>;

/** The finances of whoever is signed in. `person` is not read here: it only travels on to the other pages. */
export default async function FinancePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { tab } = await searchParams;
  return (
    <div className={styles.canvas}>
      <Suspense fallback={<FinanceState kind="LOADING" signInHref="" />}>
        <LiveFinancePanel initialTab={parseTab(tab)} />
      </Suspense>
    </div>
  );
}
