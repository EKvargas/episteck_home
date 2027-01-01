import type { SavedProfile } from '../../../integration/health/health-contract.ts';
import { WRITE_ERRORS, type WriteError, type WriteErrorCode } from '../../../integration/health/write-guard.ts';
import { post } from './fill-client.ts';
import type { NutritionState } from '../../../integration/person/profile-kinds.ts';
import { MODES } from '../../../integration/nutrition/profile-contract.ts';
import type { ChosenProfile } from './profile-choice-model.ts';

/** What the two profile routes of the Hub answer. The types of the server stay behind its adapter; these are the same. */
export type ProfileDraft = { draftId: string; before: SavedProfile | null; after: SavedProfile; nutrition: NutritionState };
/**
 * `error` says why Salud is missing; with SERVICE_UNAVAILABLE nobody knows whether it is. Beside UNKNOWN it says why
 * nobody knows what Nutrición has by now, after a yes that Salud has.
 */
export type ProfileSaved =
  | { nutrition: 'SAVED'; health: 'SAVED'; error?: undefined }
  | { nutrition: 'SAVED'; health: 'FAILED'; error: WriteErrorCode }
  | { nutrition: 'UNKNOWN'; health: 'SAVED'; error: WriteErrorCode };
/** `unchanged`: certainly nothing changed. Without it, SERVICE_UNAVAILABLE on a yes means that nobody knows. */
export type ProfileError = WriteError & { unchanged?: true };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isProfile = (value: unknown): value is SavedProfile => isObject(value) && typeof value.kind === 'string' && Array.isArray(value.sections);
const isNutrition = (value: unknown): value is NutritionState => isObject(value) && MODES.some((mode) => mode === value.mode);
const isDraft = (body: unknown): body is ProfileDraft => (
  isObject(body) && typeof body.draftId === 'string' && isProfile(body.after) && (body.before === null || isProfile(body.before))
  && isNutrition(body.nutrition)
);
const isSaved = (body: unknown): body is ProfileSaved => {
  if (!isObject(body)) return false;
  const { nutrition, health, error } = body;
  if (nutrition === 'SAVED' && health === 'SAVED') return true;
  const isPart = (nutrition === 'SAVED' && health === 'FAILED') || (nutrition === 'UNKNOWN' && health === 'SAVED');
  return isPart && typeof error === 'string' && Object.hasOwn(WRITE_ERRORS, error);
};

/** Asks what a yes would change. Nothing is saved by it. */
export function proposeProfile(person: string, profile: ChosenProfile, fetcher: typeof fetch = fetch): Promise<ProfileDraft | ProfileError> {
  return post('/app/api/profile/draft', { person, ...profile }, isDraft, fetcher);
}

/** The yes, for Nutrición and Salud. The same one again finishes what is missing and saves nothing twice. */
export function confirmProfile(person: string, { draftId, after }: ProfileDraft, fetcher: typeof fetch = fetch): Promise<ProfileSaved | ProfileError> {
  return post('/app/api/profile/confirm', { person, kind: after.kind, dueDate: after.dueDate, draftId }, isSaved, fetcher);
}

/** Refused, or not answered. A half-done yes says why too, but it is an answer. */
export const isFailed = (answer: ProfileDraft | ProfileSaved | ProfileError): answer is ProfileError => 'error' in answer && !('health' in answer);
