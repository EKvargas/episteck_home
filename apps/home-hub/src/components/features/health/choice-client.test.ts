import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmProfile, isFailed, proposeProfile } from './choice-client.ts';

const AFTER = { kind: 'CARE', label: 'x', doctor: null, dueDate: null, sections: ['MEALS'] } as const;
const DRAFT = {
  draftId: 'd', before: null, after: { ...AFTER, sections: [...AFTER.sections] },
  nutrition: { mode: 'GENERAL', dueDate: null, hasGoal: false, hasEarlierWeight: false } as const,
};
type Sent = { url: string; init: RequestInit };

/** One request, what it was, and what came of it. */
async function once<T>(ask: (fetcher: typeof fetch) => Promise<T>, answer: () => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const result = await ask((async (url: string, init: RequestInit) => { sent.push({ url, init }); return answer(); }) as unknown as typeof fetch);
  assert.equal(sent.length, 1);
  return { result, sent: sent[0], body: JSON.parse(String(sent[0].init.body)) };
}
const json = (status: number, body: unknown) => () => Response.json(body, { status });

test('the draft carries the person and the chosen profile, as a plain request of the app', async () => {
  const { result, sent, body } = await once((fetcher) => proposeProfile('PSN-00001', DRAFT.after, fetcher), json(200, DRAFT));
  assert.deepEqual(result, DRAFT);
  assert.equal(sent.url, '/app/api/profile/draft');
  assert.deepEqual(body, { person: 'PSN-00001', ...AFTER });
  // With a mode, Safari says "Origin: null" and the Hub refuses it.
  assert.equal('mode' in sent.init, false);
  assert.ok(sent.init.signal);
});

test('the yes carries the kind and the date that were reviewed, not those of the form', async () => {
  const { result, sent, body } = await once((fetcher) => confirmProfile('PSN-00001', DRAFT, fetcher), json(200, { nutrition: 'SAVED', health: 'SAVED' }));
  assert.deepEqual(result, { nutrition: 'SAVED', health: 'SAVED' });
  assert.equal(sent.url, '/app/api/profile/confirm');
  assert.deepEqual(body, { person: 'PSN-00001', kind: 'CARE', dueDate: null, draftId: 'd' });
});

test('a half-done yes is an answer, a refusal is not', async () => {
  for (const half of [
    { nutrition: 'SAVED', health: 'FAILED', error: 'SERVICE_UNAVAILABLE' }, { nutrition: 'UNKNOWN', health: 'SAVED', error: 'SESSION_INVALID' },
  ]) {
    const answer = (await once((fetcher) => confirmProfile('PSN-00001', DRAFT, fetcher), json(200, half))).result;
    assert.deepEqual(answer, half);
    assert.equal(isFailed(answer), false);
  }
  const refused = (await once((fetcher) => confirmProfile('PSN-00001', DRAFT, fetcher), json(503, { error: 'SERVICE_UNAVAILABLE', unchanged: true }))).result;
  assert.deepEqual(refused, { error: 'SERVICE_UNAVAILABLE', unchanged: true });
  assert.equal(isFailed(refused), true);
});

test('an answer that is none says that nobody knows: never that nothing changed', async () => {
  for (const answer of [
    json(200, {}), json(200, { nutrition: 'SAVED' }), json(200, { nutrition: 'SAVED', health: 'FAILED' }), json(200, { nutrition: 'SAVED', health: 'FAILED', error: 'x' }),
    json(200, { nutrition: 'UNKNOWN', health: 'SAVED' }), json(200, { nutrition: 'UNKNOWN', health: 'FAILED', error: 'ACCESS_DENIED' }),
    json(502, {}), json(400, { error: 'toString' }), () => new Response('<html>'), () => { throw new TypeError('fetch failed'); },
  ]) {
    assert.deepEqual((await once((fetcher) => confirmProfile('PSN-00001', DRAFT, fetcher), answer)).result, { error: 'SERVICE_UNAVAILABLE' });
  }
  for (const draft of [{ ...DRAFT, after: null }, { ...DRAFT, nutrition: undefined }, { ...DRAFT, nutrition: { mode: 'x' } }]) {
    assert.deepEqual((await once((fetcher) => proposeProfile('PSN-00001', DRAFT.after, fetcher), json(200, draft))).result, { error: 'SERVICE_UNAVAILABLE' });
  }
});
