import 'server-only';
import { cookies } from 'next/headers';
import { assertIssuedContext, type F3ActiveContext } from '../home/active-context';
import { SERVER_CONFIGURATION } from '../state/Environment.server';
import type { RecordKind } from './health-contract';
import {
  loadHealthDay, loadHealthDays, loadHealthRecords, loadHealthSummary, type HealthSource,
} from './health-loader';

/** Every read below starts here: first the context must be one this server issued, then its session cookie. */
async function sourceFor(context: F3ActiveContext): Promise<HealthSource> {
  assertIssuedContext(context);
  const cookieValue = SERVER_CONFIGURATION.mode === 'LIVE'
    ? (await cookies()).get('episteck_home_session')?.value
    : undefined;
  return {
    mode: SERVER_CONFIGURATION.mode,
    personId: context.personId,
    cookieValue,
    bffBaseUrl: SERVER_CONFIGURATION.bffBaseUrl,
    healthBaseUrl: SERVER_CONFIGURATION.healthBaseUrl,
    fetcher: fetch,
  };
}

/** Server-only: the active Person's profile, today, newest records, limits and settings. */
export async function readHealthSummary(context: F3ActiveContext) {
  return loadHealthSummary(await sourceFor(context));
}

/** Server-only: one day of the active Person, saved or not. */
export async function readHealthDay(context: F3ActiveContext, day: string | 'today') {
  return loadHealthDay(await sourceFor(context), day);
}

/** Server-only: the active Person's saved days in a range of at most 31 days, oldest first. */
export async function readHealthDays(context: F3ActiveContext, range: { start: string; end: string }) {
  return loadHealthDays(await sourceFor(context), range);
}

/** Server-only: every current record of one kind of the active Person. */
export async function readHealthRecords<K extends RecordKind>(context: F3ActiveContext, kind: K) {
  return loadHealthRecords(await sourceFor(context), kind);
}
