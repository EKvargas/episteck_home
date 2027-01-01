import type { DataEnvelope } from '../state/DataEnvelope.ts';
import type { SafeUIErrorCode } from '../state/SafeUIErrorCode.ts';
import { callService, failedEnvelope, PERSON_ID, readAnswer, readyEnvelope } from '../home/delegation.ts';
import { ISO_DATE, type DayView, type HealthRecord, type HealthSummary, type RecordKind } from './health-contract.ts';
import { parseDay, parseDays, parseRecords, parseSummary } from './health-parsers.ts';

/** Whose record, for which session, and where to ask. */
export interface HealthSource {
  mode: 'MOCK' | 'LIVE';
  personId: string;
  cookieValue: string | undefined;
  bffBaseUrl: string | undefined;
  healthBaseUrl: string | undefined;
  fetcher: typeof fetch;
  /** Per-fetch timeout in milliseconds. Defaults to FETCH_TIMEOUT_MS. */
  timeoutMs?: number;
}

interface HealthRead<T> {
  /** Below /people/{id}/, or null when what was asked for cannot go in a URL. */
  path: string | null;
  parse: (body: unknown) => T | null;
  /** What MOCK answers: a person with nothing saved. */
  nothing: T;
}

/**
 * One read of one Person's health record. Same trust model as the Nutrition reads: Home mints
 * one delegation, Health fixes the domain and action, and the subject is the validated active
 * context. One mint, one GET, never retried.
 */
async function load<T>(o: HealthSource, { path, parse, nothing }: HealthRead<T>): Promise<DataEnvelope<T>> {
  const failed = (code: SafeUIErrorCode) => failedEnvelope<T>(code);
  if (o.mode === 'MOCK') return readyEnvelope(nothing, 'MOCK');
  if (!o.bffBaseUrl || !o.healthBaseUrl) return failed('NOT_CONFIGURED');
  if (!o.cookieValue) return failed('SESSION_REQUIRED');
  if (!PERSON_ID.test(o.personId) || path === null) return failed('INVALID_RESPONSE');

  const called = await callService({
    audience: 'svc-health',
    fetcher: o.fetcher,
    timeoutMs: o.timeoutMs,
    bffBaseUrl: o.bffBaseUrl,
    cookieValue: o.cookieValue,
    baseUrl: o.healthBaseUrl,
    path: `/people/${encodeURIComponent(o.personId)}/${path}`,
  });
  const answer = 'error' in called ? called : await readAnswer(called.response);
  if ('error' in answer) return failed(answer.error);
  const data = parse(answer.body);
  return data === null ? failed('INVALID_RESPONSE') : readyEnvelope(data, 'LIVE');
}

export function loadHealthSummary(o: HealthSource): Promise<DataEnvelope<HealthSummary>> {
  return load(o, {
    path: 'summary',
    parse: parseSummary,
    nothing: {
      // MOCK has nowhere to save.
      mayWrite: false, mayManage: false,
      profile: { kind: 'STANDARD', label: null, doctor: null, dueDate: null, sections: [], weeks: null },
      today: null, latestLabs: [], openLabCalls: [], nextAppointment: null, latestNotes: [], targets: null, settings: null,
      missingLimits: [],
    },
  });
}

/** `day` is YYYY-MM-DD, or 'today' for today where the person lives. */
export function loadHealthDay(o: HealthSource, day: string): Promise<DataEnvelope<DayView>> {
  return load(o, {
    path: day === 'today' || ISO_DATE.test(day) ? `days/${day}` : null,
    parse: parseDay,
    nothing: {
      date: day === 'today' ? '' : day, version: 0, savedBy: null, savedByName: null, savedAt: null, payload: {},
      doses: [], otherPills: [], bp: null, weightG: null, water: null, urine: null, meals: null, symptoms: null,
      alerts: [], planVersion: null, planChanged: false,
    },
  });
}

/** The saved days from `start` to `end`, both included. The service refuses more than 31 days. */
export function loadHealthDays(
  o: HealthSource,
  { start, end }: { start: string; end: string },
): Promise<DataEnvelope<DayView[]>> {
  return load(o, {
    path: ISO_DATE.test(start) && ISO_DATE.test(end) ? `days?start=${start}&end=${end}` : null,
    parse: parseDays,
    nothing: [],
  });
}

export function loadHealthRecords<K extends RecordKind>(
  o: HealthSource,
  kind: K,
): Promise<DataEnvelope<HealthRecord<K>[]>> {
  return load(o, { path: `records/${kind}`, parse: (body) => parseRecords(kind, body), nothing: [] });
}
