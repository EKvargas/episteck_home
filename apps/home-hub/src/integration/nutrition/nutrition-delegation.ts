import { mintDelegation } from '../home/delegation.ts';
import type { SafeUIErrorCode } from '../state/SafeUIErrorCode.ts';

export { DELEGATION_HEADER, failedEnvelope, PERSON_ID, readJson, readyEnvelope } from '../home/delegation.ts';
export type { JsonRead } from '../home/delegation.ts';

export const NUTRITION_AUDIENCE = 'svc-nutrition';

/** One delegation for one Nutrition call. Never retried, logged, or returned. */
export function mintNutritionDelegation(o: {
  fetcher: typeof fetch;
  bffBaseUrl: string;
  cookieValue: string;
  timeoutMs?: number;
}): Promise<{ token: string } | { error: SafeUIErrorCode }> {
  return mintDelegation({ ...o, audience: NUTRITION_AUDIENCE });
}
