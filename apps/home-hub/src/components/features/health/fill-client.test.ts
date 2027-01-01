import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmDraft, isRefusal, readDay, saveDraft } from './fill-client.ts';

type Call = { url: string; init: RequestInit };
/** Answers every request in the test with `answer`, and records it. */
function network(answer: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer();
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}
const DRAFT = { draftId: 'a'.repeat(32), key: '2027-01-15', changes: [], alerts: [], totals: null };
const DAY = { person: 'PSN-00007', kind: 'DAY' as const, key: '2027-01-15', baseVersion: 1, payload: { weight_g: 70_500 } };

test('a day is proposed with a plain request to the path with the basePath', async () => {
  const { calls, fetcher } = network(() => Response.json(DRAFT));
  assert.deepEqual(await saveDraft(DAY, fetcher), DRAFT);
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url, '/app/api/health/draft');
  assert.equal(init.method, 'POST');
  assert.deepEqual(init.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(init.body as string), { person: 'PSN-00007', kind: 'DAY', key: '2027-01-15', baseVersion: 1, payload: { weight_g: 70_500 } });
});

test('a yes names the draft and nothing that could be saved instead', async () => {
  const { calls, fetcher } = network(() => Response.json({ key: '2027-01-15', version: 2 }));
  assert.deepEqual(await confirmDraft({ person: 'PSN-00007', kind: 'DAY', draftId: DRAFT.draftId }, fetcher), { key: '2027-01-15', version: 2 });
  assert.equal(calls[0].url, '/app/api/health/confirm');
  assert.deepEqual(JSON.parse(calls[0].init.body as string), { person: 'PSN-00007', kind: 'DAY', draftId: DRAFT.draftId });
});

test('a new question is proposed without a key, and its yes names the same kind', async () => {
  const { calls, fetcher } = network(() => Response.json(DRAFT));
  await saveDraft({ person: 'PSN-00007', kind: 'QUESTION', key: null, baseVersion: 0, payload: { text: 'x' } }, fetcher);
  await confirmDraft({ person: 'PSN-00007', kind: 'QUESTION', draftId: DRAFT.draftId }, fetcher);
  assert.deepEqual(calls.map(({ init }) => JSON.parse(init.body as string)), [
    { person: 'PSN-00007', kind: 'QUESTION', key: null, baseVersion: 0, payload: { text: 'x' } },
    { person: 'PSN-00007', kind: 'QUESTION', draftId: DRAFT.draftId },
  ]);
});

test('no write sets a mode: with "same-origin" Safari sends no origin and every save is refused', async () => {
  const { calls, fetcher } = network(() => Response.json(DRAFT));
  await saveDraft(DAY, fetcher);
  await confirmDraft({ person: 'PSN-00007', kind: 'DAY', draftId: DRAFT.draftId }, fetcher);
  for (const { init } of calls) {
    assert.equal('mode' in init, false);
    assert.deepEqual(Object.keys(init).sort(), ['body', 'headers', 'method', 'signal']);
  }
});

test('a refusal comes back with its name and its field', async () => {
  const refused = { error: 'INVALID_FIELD', field: 'water.closing_ml', reason: 'OUT_OF_RANGE' };
  const { fetcher } = network(() => Response.json(refused, { status: 422 }));
  const answer = await saveDraft(DAY, fetcher);
  assert.ok(isRefusal(answer));
  assert.deepEqual(answer, refused);
  assert.equal(isRefusal(DRAFT), false);
});

test('no answer, one that is not ours and one that breaks off are the same: the service was not reached', async () => {
  const answers: (() => Response | Promise<Response>)[] = [
    () => Promise.reject(new TypeError('Failed to fetch')),
    () => new Response('<html>', { status: 502 }),
    () => new Response('<html>', { status: 200 }),
    () => Response.json({ detail: 'x' }, { status: 500 }),
    () => Response.json({ error: 'NEW_CODE' }, { status: 418 }),
    () => Response.json(null, { status: 200 }),
    () => Response.json({ version: 'two' }, { status: 200 }),
    () => new Response(new ReadableStream({ pull: (stream) => stream.error(new TypeError('broken off')) }), { status: 200 }),
  ];
  for (const answer of answers) {
    assert.deepEqual(await saveDraft(DAY, network(answer).fetcher), { error: 'SERVICE_UNAVAILABLE' });
    assert.deepEqual(await confirmDraft({ person: 'PSN-00007', kind: 'DAY', draftId: DRAFT.draftId }, network(answer).fetcher), { error: 'SERVICE_UNAVAILABLE' });
  }
});

test('every request can be given up, so that the waiting ends without an answer', async () => {
  const signals: AbortSignal[] = [];
  const fetcher = (async (_url: string, init: RequestInit) => {
    signals.push(init.signal!);
    return Response.json(DRAFT);
  }) as unknown as typeof fetch;
  await saveDraft(DAY, fetcher);
  assert.equal(signals[0].aborted, false);
});

// --- the read of an open form ---

test('a day is read again with a plain request that names the person and the day in its body only', async () => {
  const { calls, fetcher } = network(() => Response.json({ instead: 'VIEW_ONLY' }));
  assert.deepEqual(await readDay({ person: 'PSN-00007', day: '2027-01-15' }, fetcher), { instead: 'VIEW_ONLY' });
  await readDay({ person: 'PSN-00007', day: null }, fetcher);
  assert.deepEqual(calls.map(({ url, init }) => [url, init.method, JSON.parse(init.body as string)]), [
    ['/app/api/health/fill', 'POST', { person: 'PSN-00007', day: '2027-01-15' }],
    ['/app/api/health/fill', 'POST', { person: 'PSN-00007', day: null }],
  ]);
  for (const { init } of calls) assert.deepEqual(Object.keys(init).sort(), ['body', 'headers', 'method', 'signal']);
});

test('a session that is over and a permission that ended are answers; everything else is a failed read', async () => {
  const asked = { person: 'PSN-00007', day: null };
  const after = (answer: () => Response | Promise<Response>) => readDay(asked, network(answer).fetcher);
  assert.deepEqual(await after(() => Response.json({ error: 'SESSION_INVALID' }, { status: 401 })), { instead: 'SESSION' });
  assert.deepEqual(await after(() => Response.json({ error: 'ACCESS_DENIED' }, { status: 403 })), { instead: 'DENIED' });
  for (const answer of [
    () => Response.json({ error: 'SERVICE_UNAVAILABLE' }, { status: 503 }), () => Response.json({ error: 'FORBIDDEN_ORIGIN' }, { status: 403 }),
    () => new Response('<h1>Bad Gateway</h1>', { status: 502 }), () => new Response('<h1>Entrar</h1>'), () => Response.json({}),
    () => Response.json({ page: { view: {} } }), () => Response.json({ instead: 'SESSION' }), () => Promise.reject(new TypeError('Failed to fetch')),
  ]) {
    assert.deepEqual(await after(answer), { unread: 'UNAVAILABLE' });
  }
});

test('why the Hub has no day comes through, so that nobody is told to try again for ever', async () => {
  const { fetcher } = network(() => Response.json({ unread: 'INVALID' }));
  assert.deepEqual(await readDay({ person: 'PSN-00007', day: null }, fetcher), { unread: 'INVALID' });
});
