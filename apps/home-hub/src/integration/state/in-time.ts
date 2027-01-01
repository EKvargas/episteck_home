import { EnvelopeFactory, type DataEnvelope } from './DataEnvelope.ts';

/** Over once `ms` have passed and `first` has ended, whichever is later. */
export async function laterOf(ms: number, first: Promise<unknown>): Promise<void> {
  await Promise.all([first, new Promise((resolve) => { setTimeout(resolve, ms); })]);
}

/** One part of a page that must not wait for it: a read that has no answer when `limit` is over counts as failed. */
export function inTime<T>(read: Promise<DataEnvelope<T>>, limit: Promise<unknown>): Promise<DataEnvelope<T>> {
  return Promise.race([read, limit.then(() => EnvelopeFactory.error<T>('SERVICE_UNAVAILABLE', 'LIVE'))]);
}
