import type { DataEnvelope } from '../state/DataEnvelope.ts';
import type { EnvironmentMode } from '../state/Environment.ts';
import type { SafeUIErrorCode } from '../state/SafeUIErrorCode.ts';
import { discardBody, FETCH_TIMEOUT_MS } from '../state/fetch-timeout.ts';
import { DELEGATION_HEADER, failedEnvelope, mintDelegation, readJson, readyEnvelope } from '../home/delegation.ts';
import { parseFinanceDashboard, type FinanceDashboard } from './finance-contract.ts';

type Envelope = DataEnvelope<FinanceDashboard>;

const failed = (code: SafeUIErrorCode): Envelope => failedEnvelope<FinanceDashboard>(code);

/**
 * Read the signed-in person's own finances: one delegation, one GET, never retried. No person is sent;
 * Finance takes the subject from the delegation.
 */
export async function loadFinanceDashboard(o: {
  mode: EnvironmentMode;
  cookieValue?: string;
  bffBaseUrl?: string;
  financeBaseUrl?: string;
  fetcher: typeof fetch;
  /** Per-fetch timeout in milliseconds. Defaults to FETCH_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Told which field of the contract refused the payload; never a value. */
  onRefused?: (field: string) => void;
}): Promise<Envelope> {
  // There is no mock data for Finance: without a real service there is nothing to show.
  if (o.mode === 'MOCK' || !o.bffBaseUrl || !o.financeBaseUrl) return failed('NOT_CONFIGURED');
  if (!o.cookieValue) return failed('SESSION_REQUIRED');

  const minted = await mintDelegation({
    audience: 'svc-finance',
    fetcher: o.fetcher,
    timeoutMs: o.timeoutMs,
    bffBaseUrl: o.bffBaseUrl,
    cookieValue: o.cookieValue,
  });
  if ('error' in minted) return failed(minted.error);

  let response: Response;
  try {
    response = await o.fetcher(new URL('/dashboard', o.financeBaseUrl).toString(), {
      method: 'GET',
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(o.timeoutMs ?? FETCH_TIMEOUT_MS),
      headers: { Accept: 'application/json', [DELEGATION_HEADER]: minted.token },
    });
  } catch {
    return failed('SERVICE_UNAVAILABLE');
  }

  if (response.status !== 200) {
    discardBody(response);
    if (response.status === 401) return failed('SESSION_INVALID');
    return failed(response.status === 403 ? 'ACCESS_DENIED' : 'SERVICE_UNAVAILABLE');
  }

  const read = await readJson(response);
  if (!read.ok) return failed(read.timedOut ? 'SERVICE_UNAVAILABLE' : 'INVALID_RESPONSE');
  const data = parseFinanceDashboard(read.body, o.onRefused);
  return data ? readyEnvelope(data, 'LIVE') : failed('INVALID_RESPONSE');
}
