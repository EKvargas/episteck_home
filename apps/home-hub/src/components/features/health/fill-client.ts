import type { FillAnswer, HealthDraft, SavedVersion, WriteKind } from '../../../integration/health/health-contract.ts';
import { parseFillAnswer } from '../../../integration/health/health-parsers.ts';
import { WRITE_ERRORS, type WriteError } from '../../../integration/health/write-guard.ts';
import type { DayAnswer } from './fill-day.ts';

/**
 * The one way a form writes, the profile (choice-client.ts) included, and how an open day form reads its day again. The
 * routes are the ones of the Hub; the session is in the cookie, so nothing here knows it.
 */

/**
 * The Hub answers for a day within 12 seconds, and seldom takes longer for both areas. A connection that broke off
 * without saying so is given up after this.
 */
const GIVE_UP_MS = 25_000;
const NOT_REACHED: WriteError = { error: 'SERVICE_UNAVAILABLE' };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isRefusalBody = (body: unknown): body is WriteError => (
  isObject(body) && typeof body.error === 'string' && Object.hasOwn(WRITE_ERRORS, body.error)
);
const isDraft = (body: unknown): body is HealthDraft => (
  isObject(body) && typeof body.draftId === 'string' && Array.isArray(body.changes) && Array.isArray(body.alerts)
);
const isSaved = (body: unknown): body is SavedVersion => isObject(body) && typeof body.version === 'number';
/** Checked to the last field: of a pill that could not be read the form would know nothing. */
const isFillAnswer = (body: unknown): body is FillAnswer => parseFillAnswer(body) !== null;

export const isRefusal = (answer: object): answer is WriteError => 'error' in answer;

/**
 * No `mode`: with "same-origin" Safari sends "Origin: null", and the Hub refuses every write that does not say it
 * comes from the app itself. Without an answer it cannot be known here whether the service did what it was asked.
 */
export async function post<T>(path: string, body: object, isAnswer: (body: unknown) => body is T, fetcher: typeof fetch): Promise<T | WriteError> {
  try {
    const response = await fetcher(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(GIVE_UP_MS),
    });
    const answer: unknown = await response.json();
    if (response.ok) return isAnswer(answer) ? answer : NOT_REACHED;
    return isRefusalBody(answer) ? answer : NOT_REACHED;
  } catch {
    return NOT_REACHED;
  }
}

/** Proposes a day or a question; a new question has no key yet. Nothing is saved by it. */
export function saveDraft(
  record: { person: string; kind: WriteKind; key: string | null; baseVersion: number; payload: object }, fetcher: typeof fetch = fetch,
): Promise<HealthDraft | WriteError> {
  const { person, kind, key, baseVersion, payload } = record;
  return post('/app/api/health/draft', { person, kind, key, baseVersion, payload }, isDraft, fetcher);
}

/** The yes. After SERVICE_UNAVAILABLE the record may be saved or not: the same draft again answers which version it is. */
export function confirmDraft(
  draft: { person: string; kind: WriteKind; draftId: string }, fetcher: typeof fetch = fetch,
): Promise<SavedVersion | WriteError> {
  const { person, kind, draftId } = draft;
  return post('/app/api/health/confirm', { person, kind, draftId }, isSaved, fetcher);
}

/** Reads the day of an open form again. `day` is its date, or null for today. Whatever fails on the way is no answer of Salud. */
export async function readDay(asked: { person: string; day: string | null }, fetcher: typeof fetch = fetch): Promise<DayAnswer> {
  const { person, day } = asked;
  const answer = await post('/app/api/health/fill', { person, day }, isFillAnswer, fetcher);
  if (!isRefusal(answer)) return answer;
  if (answer.error === 'SESSION_INVALID') return { instead: 'SESSION' };
  return answer.error === 'ACCESS_DENIED' ? { instead: 'DENIED' } : { unread: 'UNAVAILABLE' };
}
