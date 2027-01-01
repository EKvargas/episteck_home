import { mintDelegation } from '../home/delegation.ts';

export {
  DELEGATION_HEADER, failedEnvelope, PERSON_ID, readJson, readyEnvelope, type JsonRead,
} from '../home/delegation.ts';

export const NUTRITION_AUDIENCE = 'svc-nutrition';

/** One delegation for one Nutrition call. Never retried, logged, or returned. */
export function mintNutritionDelegation(o: Omit<Parameters<typeof mintDelegation>[0], 'audience'>) {
  return mintDelegation({ ...o, audience: NUTRITION_AUDIENCE });
}
