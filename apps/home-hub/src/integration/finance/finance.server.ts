import 'server-only';
import { cookies } from 'next/headers';
import type { DataEnvelope } from '../state/DataEnvelope';
import { SERVER_CONFIGURATION } from '../state/Environment.server';
import type { FinanceDashboard } from './finance-contract';
import { loadFinanceDashboard } from './finance-loader';

/**
 * Server-only: read the signed-in person's own finances for this request. It takes no person: the page
 * never shows the finances of the one selected in the switcher.
 */
export async function readFinanceDashboard(): Promise<DataEnvelope<FinanceDashboard>> {
  const cookieValue = SERVER_CONFIGURATION.mode === 'LIVE'
    ? (await cookies()).get('episteck_home_session')?.value
    : undefined;
  return loadFinanceDashboard({
    mode: SERVER_CONFIGURATION.mode,
    cookieValue,
    bffBaseUrl: SERVER_CONFIGURATION.bffBaseUrl,
    financeBaseUrl: SERVER_CONFIGURATION.financeBaseUrl,
    fetcher: fetch,
    onRefused: (field) => console.warn(`finance.dashboard refused field=${field}`),
  });
}
