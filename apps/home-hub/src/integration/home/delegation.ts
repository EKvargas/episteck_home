import type { DataEnvelope } from '../state/DataEnvelope.ts';
import type { SafeUIErrorCode } from '../state/SafeUIErrorCode.ts';
import { discardBody, FETCH_TIMEOUT_MS, isAbortError } from '../state/fetch-timeout.ts';

/** The domain services the Hub may call for a signed-in person. */
export type DelegationAudience = 'svc-nutrition' | 'svc-finance' | 'svc-health';

export const DELEGATION_HEADER = 'X-Episteck-Delegation';
export const PERSON_ID = /^[A-Za-z0-9-]{1,64}$/;

export type JsonRead = { ok: true; body: unknown } | { ok: false; timedOut: boolean };

export function readyEnvelope<T>(data: T, environment: 'MOCK' | 'LIVE'): DataEnvelope<T> {
  return { delivery: 'READY', authorization: 'GRANTED', freshness: 'FRESH', environment, data };
}

export function failedEnvelope<T>(errorCode: SafeUIErrorCode): DataEnvelope<T> {
  return {
    delivery: 'ERROR',
    authorization: errorCode === 'ACCESS_DENIED' ? 'DENIED' : 'INDETERMINATE',
    freshness: 'UNKNOWN',
    environment: 'LIVE',
    errorCode,
  };
}

export async function readJson(response: Response): Promise<JsonRead> {
  try {
    return { ok: true, body: await response.json() };
  } catch (error) {
    return { ok: false, timedOut: isAbortError(error) };
  }
}

/** One delegation for one call to one service. Never retried, logged, or returned to the browser. */
export async function mintDelegation(o: {
  audience: DelegationAudience;
  fetcher: typeof fetch;
  bffBaseUrl: string;
  cookieValue: string;
  timeoutMs?: number;
}): Promise<{ token: string } | { error: SafeUIErrorCode }> {
  let response: Response;
  try {
    response = await o.fetcher(
      new URL(`/delegation?audience=${o.audience}`, o.bffBaseUrl).toString(),
      {
        method: 'POST',
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.timeout(o.timeoutMs ?? FETCH_TIMEOUT_MS),
        headers: { Accept: 'application/json', Cookie: `episteck_home_session=${o.cookieValue}` },
      },
    );
  } catch {
    return { error: 'SERVICE_UNAVAILABLE' };
  }
  if (response.status === 401) {
    discardBody(response);
    return { error: 'SESSION_INVALID' };
  }
  if (response.status !== 200) {
    discardBody(response);
    return { error: 'SERVICE_UNAVAILABLE' };
  }
  const parsed = await readJson(response);
  if (!parsed.ok) return { error: parsed.timedOut ? 'SERVICE_UNAVAILABLE' : 'INVALID_RESPONSE' };
  if (typeof parsed.body !== 'object' || parsed.body === null) return { error: 'INVALID_RESPONSE' };
  const { delegation, audience } = parsed.body as Record<string, unknown>;
  if (typeof delegation !== 'string' || delegation.length === 0 || audience !== o.audience) {
    return { error: 'INVALID_RESPONSE' };
  }
  return { token: delegation };
}

/**
 * One call to a service for the signed-in person: one mint, then one request with that delegation, never
 * retried. With `json` it is a POST of that text, or a PUT with `method`, else a GET. The caller reads the answer, whatever its status.
 */
export async function callService(o: {
  audience: DelegationAudience;
  fetcher: typeof fetch;
  bffBaseUrl: string;
  cookieValue: string;
  baseUrl: string;
  /** With the ids in it already encoded. */
  path: string;
  json?: string;
  method?: 'PUT';
  timeoutMs?: number;
}): Promise<{ response: Response } | { error: SafeUIErrorCode }> {
  const minted = await mintDelegation(o);
  if ('error' in minted) return minted;
  const headers = { Accept: 'application/json', [DELEGATION_HEADER]: minted.token };
  try {
    return {
      response: await o.fetcher(new URL(o.path, o.baseUrl).toString(), {
        ...(o.json === undefined
          ? { method: 'GET', headers }
          : { method: o.method ?? 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: o.json }),
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.timeout(o.timeoutMs ?? FETCH_TIMEOUT_MS),
      }),
    };
  } catch {
    return { error: 'SERVICE_UNAVAILABLE' };
  }
}

/** The body of a 200, or what any other status means to a reader. The body of a refusal is discarded unread. */
export async function readAnswer(response: Response): Promise<{ body: unknown } | { error: SafeUIErrorCode }> {
  if (response.status !== 200) {
    discardBody(response);
    if (response.status === 401) return { error: 'SESSION_INVALID' };
    if (response.status === 403) return { error: 'ACCESS_DENIED' };
    return { error: response.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'INVALID_RESPONSE' };
  }
  const read = await readJson(response);
  if (!read.ok) return { error: read.timedOut ? 'SERVICE_UNAVAILABLE' : 'INVALID_RESPONSE' };
  return { body: read.body };
}
