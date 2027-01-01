import { createHmac, timingSafeEqual } from 'node:crypto';
import { CARE_SECTIONS, ISO_DATE, type CareSection, type SavedProfile, type SavedVersion } from '../health/health-contract.ts';
import { parseConfirmation, parseSavedSettings, parseSettingsDraft, type SavedSettings } from '../health/health-parsers.ts';
import {
  checkWriteRequest, readWriteBody, WRITE_ERRORS, writeAnswer, type WriteError, type WriteErrorCode,
} from '../health/write-guard.ts';
import { resolveExactPerson, type F3ActiveContext } from '../home/active-context.ts';
import { callService, PERSON_ID, readJson, type DelegationAudience } from '../home/delegation.ts';
import type { BootstrapContext } from '../home/Viewer.ts';
import { MODES } from '../nutrition/profile-contract.ts';
import type { DataEnvelope } from '../state/DataEnvelope.ts';
import type { SafeUIErrorCode } from '../state/SafeUIErrorCode.ts';
import { nutritionMode, PROFILE_KINDS, type NutritionState, type ProfileKind } from './profile-kinds.ts';

/**
 * One profile for Nutrición and Salud, saved in both services (ADR-0018). `draft` asks svc-health what a yes would
 * change, so somebody who may not is refused before anything changes. `confirm` is the yes: Nutrition first, then
 * that draft. Two services cannot save as one, so a half-done yes is said, and the same yes finishes it.
 */
export type ProfileStep = 'draft' | 'confirm';

/** `nutrition` is what Nutrición had when this draft was made: the yes is for a change of that, and of nothing newer. */
export type ProfileDraft = { draftId: string; before: SavedProfile | null; after: SavedProfile; nutrition: NutritionState };
/**
 * `error` says why Salud is missing. After SERVICE_UNAVAILABLE nobody knows whether it is, and only then can the same
 * yes end well. UNKNOWN: Salud has saved this yes, and `error` says why nobody knows what Nutrición has by now.
 */
export type ProfileSaved =
  | { nutrition: 'SAVED'; health: 'SAVED' }
  | { nutrition: 'SAVED'; health: 'FAILED'; error: WriteErrorCode }
  | { nutrition: 'UNKNOWN'; health: 'SAVED'; error: WriteErrorCode };
/** `unchanged`: this confirm certainly changed nothing. Without it, SERVICE_UNAVAILABLE means that nobody knows. */
export type ProfileError = WriteError & { unchanged?: true };

/** Where a write comes from and goes to. Only the last two read the cookie. */
export interface ProfileSource {
  mode: 'MOCK' | 'LIVE';
  publicOrigin: string;
  bffBaseUrl: string | undefined;
  healthBaseUrl: string | undefined;
  nutritionBaseUrl: string | undefined;
  fetcher: typeof fetch;
  /** Per-fetch timeout in milliseconds. Defaults to FETCH_TIMEOUT_MS. */
  timeoutMs?: number;
  now?: () => number;
  bootstrap: () => Promise<DataEnvelope<BootstrapContext>>;
  sessionCookie: (context: F3ActiveContext) => Promise<string | undefined>;
}

type Fields = Record<string, unknown>;
type Chosen = { person: string; kind: ProfileKind; dueDate: string | null };
type Proposal = Chosen & { label: string | null; doctor: string | null; sections: CareSection[]; timezone: string | null };
type Yes = Chosen & { seal: Seal };
/**
 * What `draftId` holds in the browser: the draft of svc-health, the versions of the settings and of the Nutrition
 * profile that it was built on (0 for none), when, and the proof of all of it.
 */
type Seal = { healthDraft: string; base: number; nutrition: number; at: number; proof: string };

const TIME_ZONE = /^[A-Za-z0-9_+\-/]{1,64}$/;
const SEALED = /^([0-9a-f]{32})\.(\d{1,9})\.(\d{1,9})\.(\d{13})\.([0-9a-f]{64})$/;
/** svc-health keeps a draft for 30 minutes. One that is about to end could end between the two services. */
const DRAFT_MS = 29 * 60_000;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const matches = (pattern: RegExp, value: unknown): value is string => typeof value === 'string' && pattern.test(value);
const isTextOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string';
const isDateOrNull = (value: unknown): value is string | null => value === null || matches(ISO_DATE, value);
const isKind = (value: unknown): value is ProfileKind => PROFILE_KINDS.some((kind) => kind === value);
const isSections = (value: unknown): value is CareSection[] => (
  Array.isArray(value) && value.length <= CARE_SECTIONS.length && value.every((one) => CARE_SECTIONS.some((section) => section === one))
);

/** The body when it is an object with all of `names` and nothing beside them but `maybe`. */
function withFields<K extends string>(body: unknown, names: readonly K[], maybe: readonly string[] = []): Record<K, unknown> & Fields | null {
  if (!isObject(body) || !names.every((name) => Object.hasOwn(body, name))) return null;
  const known: readonly string[] = [...names, ...maybe];
  return Object.keys(body).every((name) => known.includes(name)) ? body as Record<K, unknown> & Fields : null;
}

function readProposal(body: unknown): Proposal | null {
  const given = withFields(body, ['person', 'kind', 'label', 'doctor', 'dueDate', 'sections'], ['timezone']);
  if (!given) return null;
  const { person, kind, label, doctor, dueDate, sections, timezone = null } = given;
  if (!matches(PERSON_ID, person) || !isKind(kind) || !isTextOrNull(label) || !isTextOrNull(doctor)) return null;
  if (!isDateOrNull(dueDate) || !isSections(sections) || (timezone !== null && !matches(TIME_ZONE, timezone))) return null;
  return { person, kind, label, doctor, dueDate, sections, timezone };
}

function readYes(body: unknown): Yes | null {
  const given = withFields(body, ['person', 'kind', 'dueDate', 'draftId']);
  if (!given) return null;
  const { person, kind, dueDate, draftId } = given;
  if (!matches(PERSON_ID, person) || !isKind(kind) || !isDateOrNull(dueDate) || !matches(SEALED, draftId)) return null;
  const [healthDraft, base, nutrition, at, proof] = draftId.split('.');
  return { person, kind, dueDate, seal: { healthDraft, base: Number(base), nutrition: Number(nutrition), at: Number(at), proof } };
}

// --- the seal: Nutrition gets the kind and the date of the draft, and of no other ---

/**
 * No route of svc-health reads a draft, so the Hub signs what each one was made for. The key is the session cookie,
 * which no script and no other session has: a yes to something else, for somebody else or without a draft is no yes.
 */
function proofOf({ person, kind, dueDate }: Chosen, { healthDraft, base, nutrition, at }: Omit<Seal, 'proof'>, cookieValue: string): string {
  return createHmac('sha256', cookieValue)
    .update(JSON.stringify(['home-hub profile draft v2', person, kind, dueDate, healthDraft, base, nutrition, at])).digest('hex');
}

const isSealed = (yes: Yes, cookieValue: string): boolean => (
  timingSafeEqual(Buffer.from(proofOf(yes, yes.seal, cookieValue), 'hex'), Buffer.from(yes.seal.proof, 'hex'))
);

// --- the two services ---

const UNAVAILABLE: WriteError = { error: 'SERVICE_UNAVAILABLE' };
/** Why the session or a mint failed, as a route says it. */
const sessionError = (code: SafeUIErrorCode | undefined): WriteError => (
  code === 'SESSION_INVALID' || code === 'SESSION_REQUIRED' ? { error: 'SESSION_INVALID' } : UNAVAILABLE
);

type Answer = { status: number; body: unknown } | WriteError;
/** The services that keep a profile. No other one is called from here. */
type ProfileService = Extract<DelegationAudience, 'svc-health' | 'svc-nutrition'>;
type Ask = (audience: ProfileService, path: string, send?: { json: string; method?: 'PUT' }) => Promise<Answer>;

/** One question to a service, about one person, with its own delegation. Without an answer it is SERVICE_UNAVAILABLE. */
function asker(o: ProfileSource, bases: Record<ProfileService, string> & { bff: string }, cookieValue: string): Ask {
  return async (audience, path, send) => {
    const called = await callService({
      audience, fetcher: o.fetcher, timeoutMs: o.timeoutMs, bffBaseUrl: bases.bff, cookieValue, baseUrl: bases[audience], path, ...send,
    });
    if ('error' in called) return sessionError(called.error);
    const read = await readJson(called.response);
    return { status: called.response.status, body: read.ok ? read.body : null };
  };
}

const HEALTH_CODES: readonly WriteErrorCode[] = [
  'SESSION_INVALID', 'ACCESS_DENIED', 'NOT_FOUND', 'VERSION_CONFLICT', 'DRAFT_EXPIRED', 'INVALID_FIELD',
];
/** The fields a browser may send. A refusal about anything else is about the saved record, and is not repeated. */
const HEALTH_FIELDS = ['profile.kind', 'profile.label', 'profile.doctor', 'profile.due_date', 'profile.sections', 'timezone'];
const REASON = /^[A-Z_]{1,40}$/;

/** A refusal of svc-health under its own name. A code that is not known, or not with this status, says nothing. */
function healthRefusal({ status, body }: { status: number; body: unknown }): WriteError {
  const said = isObject(body) ? body : {};
  const error = HEALTH_CODES.find((code) => code === said.detail && WRITE_ERRORS[code] === status);
  if (error !== 'INVALID_FIELD') return error ? { error } : UNAVAILABLE;
  const field = HEALTH_FIELDS.find((name) => name === said.field);
  return { error, ...(field && { field, ...(matches(REASON, said.reason) && { reason: said.reason }) }) };
}

/** The saved settings of a person whom this session may manage, as they are now. */
async function savedSettings(ask: Ask, personPath: string): Promise<SavedSettings | WriteError> {
  const answer = await ask('svc-health', `${personPath}/summary`);
  if ('error' in answer) return answer;
  if (answer.status !== 200) return healthRefusal(answer);
  const saved = parseSavedSettings(answer.body);
  if (!saved) return UNAVAILABLE;
  return saved.mayManage ? saved : { error: 'ACCESS_DENIED' };
}

const NO_ACCESS: Record<number, WriteError | undefined> = { 401: { error: 'SESSION_INVALID' }, 403: { error: 'ACCESS_DENIED' } };

/** Why Nutrition certainly did not change the mode, or null when nobody knows what it did. */
function modeRefusal({ status, body }: { status: number; body: unknown }): WriteError | null {
  if (NO_ACCESS[status]) return NO_ACCESS[status];
  // For example a pregnancy for somebody whose profile says otherwise. Which fact it was stays in Nutrition.
  if (status === 400 || status === 422) return { error: 'INVALID_FIELD', field: 'nutrition' };
  // Said before it writes anything, when it cannot ask Home.
  return status === 503 && isObject(body) && body.detail === 'SERVICE_UNAVAILABLE' ? UNAVAILABLE : null;
}

/** What Nutrition has of a person now, and in which version. Somebody without a profile there is counted as GENERAL. */
async function savedMode(ask: Ask, person: string): Promise<{ version: number; now: NutritionState } | WriteError> {
  const read = await ask('svc-nutrition', `/profile/${person}`);
  if ('error' in read) return read;
  const said = isObject(read.body) ? read.body : {};
  if (read.status === 404 && said.detail === 'no profile') {
    return { version: 0, now: { mode: 'GENERAL', dueDate: null, hasGoal: false, hasEarlierWeight: false } };
  }
  if (read.status !== 200) return NO_ACCESS[read.status] ?? UNAVAILABLE;
  const { version, due_date: dueDate, inputs } = said;
  const mode = MODES.find((one) => one === said.mode);
  if (!mode || !isDateOrNull(dueDate) || !Number.isInteger(version) || Number(version) < 1) return UNAVAILABLE;
  if (!isObject(inputs) || inputs.goal === undefined || inputs.pre_pregnancy_weight_kg === undefined) return UNAVAILABLE;
  return { version: Number(version), now: { mode, dueDate, hasGoal: inputs.goal !== null, hasEarlierWeight: inputs.pre_pregnancy_weight_kg !== null } };
}

const isDoneIn = ({ mode, dueDate }: NutritionState, yes: Yes): boolean => mode === nutritionMode(yes.kind) && dueDate === yes.dueDate;

/** Changes the mode of Nutrition, unless it is the right one already: every change there is a new version. */
async function saveNutrition(ask: Ask, yes: Yes, person: string): Promise<'SAVED' | ProfileError> {
  const { kind, dueDate, seal } = yes;
  const saved = await savedMode(ask, person);
  if ('error' in saved) return { ...saved, unchanged: true };
  if (isDoneIn(saved.now, yes)) return 'SAVED';
  // Somebody changed that profile since the review, which did not say what this yes would replace.
  if (saved.version !== seal.nutrition) return { error: 'VERSION_CONFLICT', unchanged: true };

  const mode = nutritionMode(kind);
  const put = await ask('svc-nutrition', `/profile/${person}/mode`, { method: 'PUT', json: JSON.stringify({ mode, due_date: dueDate }) });
  if ('error' in put) return put.error === 'SESSION_INVALID' ? { ...put, unchanged: true } : put;
  if (put.status === 200) {
    const isDone = isObject(put.body) && put.body.mode === mode && (put.body.due_date ?? null) === dueDate;
    return isDone ? 'SAVED' : UNAVAILABLE;
  }
  const refused = modeRefusal(put);
  return refused ? { ...refused, unchanged: true } : UNAVAILABLE;
}

// --- the two steps ---

type Service = { ask: Ask; person: string; cookieValue: string; now: number };

async function draft(asked: Proposal, { ask, person, cookieValue, now }: Service): Promise<ProfileDraft | ProfileError> {
  const people = `/people/${person}`;
  const saved = await savedSettings(ask, people);
  if ('error' in saved) return saved;
  // Somebody saved the first settings since this page was read.
  if (saved.payload && asked.timezone !== null) return { error: 'VERSION_CONFLICT' };
  if (!saved.payload && asked.timezone === null) return { error: 'INVALID_FIELD', field: 'timezone', reason: 'REQUIRED' };
  const nutrition = await savedMode(ask, person);
  if ('error' in nutrition) return nutrition;
  const { kind, label, doctor, dueDate, sections } = asked;
  // Saving replaces the whole record: everything else goes back as it was read, also what this app does not know.
  const record = saved.payload ?? { timezone: asked.timezone };
  const known = isObject(record.profile) ? record.profile : {};
  const payload = { ...record, profile: { ...known, kind, label, doctor, due_date: dueDate, sections } };
  const answer = await ask('svc-health', `${people}/drafts`, {
    json: JSON.stringify({ kind: 'SETTINGS', key: null, base_version: saved.version, payload }),
  });
  if ('error' in answer) return answer;
  if (answer.status !== 200) return healthRefusal(answer);
  const proposed = parseSettingsDraft(answer.body);
  // Nothing but the profile may change, and it is the one that was asked for.
  const isOurs = proposed?.after.kind === kind && proposed.after.dueDate === dueDate
    && proposed.fields.every((field) => field.startsWith('profile.') || (field === 'timezone' && !saved.payload));
  if (!proposed || !isOurs) return UNAVAILABLE;
  const seal = { healthDraft: proposed.draftId, base: saved.version, nutrition: nutrition.version, at: now };
  return {
    draftId: [seal.healthDraft, seal.base, seal.nutrition, seal.at, proofOf(asked, seal, cookieValue)].join('.'),
    before: saved.profile,
    after: proposed.after,
    nutrition: nutrition.now,
  };
}

async function confirm(yes: Yes, { ask, person, cookieValue, now }: Service): Promise<ProfileSaved | ProfileError> {
  if (!isSealed(yes, cookieValue)) return { error: 'NOT_FOUND', unchanged: true };
  const people = `/people/${person}`;
  const saved = await savedSettings(ask, people);
  if ('error' in saved) return { ...saved, unchanged: true };
  const saveHealth = async (): Promise<SavedVersion | WriteError> => {
    const answer = await ask('svc-health', `${people}/drafts/${yes.seal.healthDraft}/confirm`, { json: JSON.stringify({ kind: 'SETTINGS' }) });
    if ('error' in answer) return answer;
    if (answer.status !== 200) return healthRefusal(answer);
    return parseConfirmation(answer.body) ?? UNAVAILABLE;
  };

  if (saved.version !== yes.seal.base) {
    // Either this yes was saved before and nobody heard the answer, or somebody else changed the settings since the
    // draft. svc-health tells them apart, and saves nothing in both cases. Salud is saved last, so then all of it was.
    const health = await saveHealth();
    if ('error' in health) return { ...health, unchanged: true };
    // This yes was saved, and then somebody saved something else over it.
    if (health.version < saved.version) return { error: 'VERSION_CONFLICT', unchanged: true };
    // The same for Nutrition, where the chat can change the mode. This only looks: the newer one stays.
    const nutrition = await savedMode(ask, person);
    if ('error' in nutrition) return { nutrition: 'UNKNOWN', health: 'SAVED', error: nutrition.error };
    return isDoneIn(nutrition.now, yes) ? { nutrition: 'SAVED', health: 'SAVED' } : { error: 'VERSION_CONFLICT', unchanged: true };
  }
  if (now - yes.seal.at >= DRAFT_MS) return { error: 'DRAFT_EXPIRED', unchanged: true };

  const nutrition = await saveNutrition(ask, yes, person);
  if (nutrition !== 'SAVED') return nutrition;
  const health = await saveHealth();
  return 'error' in health ? { nutrition, health: 'FAILED', error: health.error } : { nutrition, health: 'SAVED' };
}

/** The checks in their order. The first one that fails is the answer, and nothing after it runs. */
async function write(step: ProfileStep, request: Request, o: ProfileSource): Promise<ProfileDraft | ProfileSaved | ProfileError> {
  const guard = checkWriteRequest(request.headers, o.publicOrigin);
  if (guard !== 'OK') return { error: guard };
  const read = await readWriteBody(request);
  if ('error' in read) return { error: read.error };
  const asked = step === 'draft' ? readProposal(read.body) : readYes(read.body);
  if (!asked) return { error: 'BAD_REQUEST' };
  // MOCK has nowhere to save, and must not look as if it had. Without one of the services there is no whole profile.
  if (o.mode !== 'LIVE' || !o.bffBaseUrl || !o.healthBaseUrl || !o.nutritionBaseUrl) return { ...UNAVAILABLE, unchanged: true };

  const session = await o.bootstrap();
  if (session.delivery !== 'READY' || !session.data) return { ...sessionError(session.errorCode), unchanged: true };
  const context = resolveExactPerson(asked.person, session.data);
  if (!context) return { error: 'ACCESS_DENIED' };
  const cookieValue = await o.sessionCookie(context);
  if (!cookieValue) return { error: 'SESSION_INVALID' };

  const bases = { bff: o.bffBaseUrl, 'svc-health': o.healthBaseUrl, 'svc-nutrition': o.nutritionBaseUrl };
  const service = {
    ask: asker(o, bases, cookieValue), person: encodeURIComponent(context.personId), cookieValue, now: (o.now ?? Date.now)(),
  };
  return 'seal' in asked ? confirm(asked, service) : draft(asked, service);
}

/** What the log says: a fixed word, never a person, a kind, a field or a value. */
function outcomeOf(result: ProfileDraft | ProfileSaved | ProfileError): string {
  if ('health' in result) return 'error' in result ? `HALF_${result.error}` : 'OK';
  return 'error' in result ? result.error : 'OK';
}

/** One request to a profile route, its answer and its one log line. */
export async function answerProfile(step: ProfileStep, request: Request, source: ProfileSource): Promise<Response> {
  let outcome: string;
  let response: Response;
  try {
    const result = await write(step, request, source);
    outcome = outcomeOf(result);
    response = 'error' in result && !('health' in result)
      ? writeAnswer(WRITE_ERRORS[result.error], result)
      : writeAnswer(200, result);
  } catch {
    // The exception stays here: its text may hold what was being saved.
    outcome = 'THREW';
    response = writeAnswer(WRITE_ERRORS.SERVICE_UNAVAILABLE, UNAVAILABLE);
  }
  console.info(`profile.write step=${step} outcome=${outcome}`);
  return response;
}
