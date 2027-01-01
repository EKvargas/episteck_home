import { resolveExactPerson, type F3ActiveContext } from '../home/active-context.ts';
import { callService, PERSON_ID, readAnswer, readJson } from '../home/delegation.ts';
import type { BootstrapContext } from '../home/Viewer.ts';
import type { DataEnvelope } from '../state/DataEnvelope.ts';
import type { SafeUIErrorCode } from '../state/SafeUIErrorCode.ts';
import { DRAFT_ID, WRITE_KINDS, type HealthDraft, type SavedVersion, type WriteKind } from './health-contract.ts';
import { parseConfirmation, parseDraft } from './health-parsers.ts';
import { checkWriteRequest, readWriteBody, WRITE_ERRORS, writeAnswer, type WriteError, type WriteErrorCode } from './write-guard.ts';

export type WriteStep = 'draft' | 'confirm';

/** Where a write comes from and goes to. Only the last two read the cookie. */
export interface WriteSource {
  mode: 'MOCK' | 'LIVE';
  publicOrigin: string;
  bffBaseUrl: string | undefined;
  healthBaseUrl: string | undefined;
  fetcher: typeof fetch;
  /** Per-fetch timeout in milliseconds. Defaults to FETCH_TIMEOUT_MS. */
  timeoutMs?: number;
  bootstrap: () => Promise<DataEnvelope<BootstrapContext>>;
  sessionCookie: (context: F3ActiveContext) => Promise<string | undefined>;
}

/** A request in order: whose record, and what svc-health gets, below /people/{id}/. */
type Write = { person: string; path: string; json: string; parse: (body: unknown) => HealthDraft | SavedVersion | null };
type Written = { data: HealthDraft | SavedVersion };

/** A day is its date, any other record a uuid. */
const KEY = /^[A-Za-z0-9-]{1,64}$/;
const FIELD = /^[A-Za-z0-9_.-]{1,120}$/;
const REASON = /^[A-Z_]{1,40}$/;

const matches = (pattern: RegExp, value: unknown): value is string => typeof value === 'string' && pattern.test(value);
const isWriteKind = (value: unknown): value is WriteKind => WRITE_KINDS.some((kind) => kind === value);
const isObject = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

/** The body when it is an object with exactly these fields, no more and no less. */
function withFields<K extends string>(body: unknown, names: readonly K[]): Record<K, unknown> | null {
  if (!isObject(body) || Object.keys(body).length !== names.length) return null;
  return names.every((name) => Object.hasOwn(body, name)) ? body as Record<K, unknown> : null;
}

const REQUESTS: Record<WriteStep, (body: unknown) => Write | null> = {
  draft(body) {
    const given = withFields(body, ['person', 'kind', 'key', 'baseVersion', 'payload']);
    if (!given) return null;
    const { person, kind, key, baseVersion, payload } = given;
    if (!matches(PERSON_ID, person) || !isWriteKind(kind) || !isObject(payload)) return null;
    if (key !== null && !matches(KEY, key)) return null;
    if (typeof baseVersion !== 'number' || !Number.isSafeInteger(baseVersion) || baseVersion < 0) return null;
    return {
      person,
      path: 'drafts',
      json: JSON.stringify({ kind, key, base_version: baseVersion, payload }),
      parse: (answer) => parseDraft(kind, answer),
    };
  },
  confirm(body) {
    const given = withFields(body, ['person', 'kind', 'draftId']);
    if (!given) return null;
    const { person, kind, draftId } = given;
    if (!matches(PERSON_ID, person) || !isWriteKind(kind) || !matches(DRAFT_ID, draftId)) return null;
    return {
      person,
      path: `drafts/${encodeURIComponent(draftId)}/confirm`,
      json: JSON.stringify({ kind }),
      parse: parseConfirmation,
    };
  },
};

function readRequest(step: WriteStep, body: unknown): Write | null {
  try {
    return REQUESTS[step](body);
  } catch {
    return null; // a payload nested too deep to be written down again
  }
}

/** Why the session or a mint failed, as a route says it. */
const sessionError = (code: SafeUIErrorCode | undefined): WriteError => ({
  error: code === 'SESSION_INVALID' || code === 'SESSION_REQUIRED' ? 'SESSION_INVALID' : 'SERVICE_UNAVAILABLE',
});

const SERVICE_CODES: readonly WriteErrorCode[] = [
  'SESSION_INVALID', 'ACCESS_DENIED', 'NOT_FOUND', 'VERSION_CONFLICT', 'DRAFT_EXPIRED', 'INVALID_FIELD',
];

/** A refusal of svc-health under its own name. A code that is not known, or not with this status, says nothing. */
async function refusal(response: Response): Promise<WriteError> {
  const read = await readJson(response);
  const said = read.ok && isObject(read.body) ? read.body : {};
  const error = SERVICE_CODES.find((code) => code === said.detail && WRITE_ERRORS[code] === response.status);
  if (error !== 'INVALID_FIELD') return { error: error ?? 'SERVICE_UNAVAILABLE' };
  return {
    error,
    ...(matches(FIELD, said.field) && { field: said.field }),
    ...(matches(REASON, said.reason) && { reason: said.reason }),
  };
}

/** The checks in their order. The first one that fails is the answer, and nothing after it runs. */
async function write(step: WriteStep, request: Request, o: WriteSource): Promise<Written | WriteError> {
  const guard = checkWriteRequest(request.headers, o.publicOrigin);
  if (guard !== 'OK') return { error: guard };
  const read = await readWriteBody(request);
  if ('error' in read) return { error: read.error };
  const asked = readRequest(step, read.body);
  if (!asked) return { error: 'BAD_REQUEST' };
  // MOCK has nowhere to save, and must not look as if it had.
  if (o.mode !== 'LIVE' || !o.bffBaseUrl || !o.healthBaseUrl) return { error: 'SERVICE_UNAVAILABLE' };

  const session = await o.bootstrap();
  if (session.delivery !== 'READY' || !session.data) return sessionError(session.errorCode);
  const context = resolveExactPerson(asked.person, session.data);
  if (!context) return { error: 'ACCESS_DENIED' };
  const cookieValue = await o.sessionCookie(context);
  if (!cookieValue) return { error: 'SESSION_INVALID' };

  const called = await callService({
    audience: 'svc-health',
    fetcher: o.fetcher,
    timeoutMs: o.timeoutMs,
    bffBaseUrl: o.bffBaseUrl,
    cookieValue,
    baseUrl: o.healthBaseUrl,
    path: `/people/${encodeURIComponent(context.personId)}/${asked.path}`,
    json: asked.json,
  });
  if ('error' in called) return sessionError(called.error);
  if (called.response.status !== 200) return refusal(called.response);
  const answer = await readAnswer(called.response);
  const data = 'error' in answer ? null : asked.parse(answer.body);
  // On confirm this does not say that nothing was saved: the caller sends the same confirm again (ADR-0018).
  return data ? { data } : { error: 'SERVICE_UNAVAILABLE' };
}

/** One request to a write route, its answer and its one log line. */
export async function answerWrite(step: WriteStep, request: Request, source: WriteSource): Promise<Response> {
  let outcome: string;
  let response: Response;
  try {
    const result = await write(step, request, source);
    if ('data' in result) {
      outcome = 'OK';
      response = writeAnswer(200, result.data);
    } else {
      outcome = result.error;
      response = writeAnswer(WRITE_ERRORS[result.error], result);
    }
  } catch {
    // The exception stays here: its text may hold what was being saved.
    outcome = 'THREW';
    response = writeAnswer(WRITE_ERRORS.SERVICE_UNAVAILABLE, { error: 'SERVICE_UNAVAILABLE' });
  }
  // Fixed words only: never a person, a kind, a field or a value.
  console.info(`health.write step=${step} outcome=${outcome}`);
  return response;
}
