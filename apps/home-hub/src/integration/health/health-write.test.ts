import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import test from 'node:test';
import { assertIssuedContext } from '../home/active-context.ts';
import type { BootstrapContext } from '../home/Viewer.ts';
import type { DataEnvelope } from '../state/DataEnvelope.ts';
import { answerWrite, type WriteSource, type WriteStep } from './health-write.ts';

type Json = Record<string, unknown>;
type Call = { url: string; init: RequestInit | undefined };

const ORIGIN = 'https://home.example.test';
const BFF = 'http://127.0.0.1:9933';
const HEALTH = 'http://127.0.0.1:9938';
const VIEWER = 'PSN-00001';
const RELATIVE = 'PSN-00002';
const DRAFT_ID = '00000000000040008000000000000015';
const STEPS: WriteStep[] = ['draft', 'confirm'];

const { care } = JSON.parse(readFileSync(new URL('../../../test-support/health-fixture.json', import.meta.url), 'utf8'));
const PAYLOAD = care.draft.payload as Json;

const bootstrap: BootstrapContext = {
  viewer: { personId: VIEWER, displayName: 'Viewer' },
  personContexts: [
    { type: 'PERSON', personId: VIEWER, displayName: 'Viewer' }, { type: 'PERSON', personId: RELATIVE, displayName: 'Relative' },
  ],
  careRelationships: [{ subjectPersonId: RELATIVE, relationshipType: 'CAREGIVER' }],
  circleContexts: [],
};
const ready: DataEnvelope<BootstrapContext> = {
  delivery: 'READY', authorization: 'GRANTED', freshness: 'FRESH', environment: 'LIVE', data: bootstrap,
};
const refusedSession = (errorCode: DataEnvelope<unknown>['errorCode']): DataEnvelope<BootstrapContext> => ({
  delivery: 'ERROR', authorization: 'INDETERMINATE', freshness: 'UNKNOWN', environment: 'LIVE', errorCode,
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const minted = () => json(200, { delegation: 'tok-opaque', audience: 'svc-health', expires_at: 1 });

const BODIES: Record<WriteStep, Json> = {
  draft: { person: RELATIVE, kind: 'DAY', key: '2027-01-15', baseVersion: 1, payload: PAYLOAD },
  confirm: { person: RELATIVE, kind: 'DAY', draftId: DRAFT_ID },
};
const SAVED = { key: '2027-01-15', version: 2 };
const answers = (step: WriteStep) => (step === 'draft' ? care.draft : SAVED);

/** One request to a route, and everything it did: network calls, uses of the cookie, log lines. */
async function write(step: WriteStep, o: {
  body?: unknown; headers?: Record<string, string>; responses?: Array<Response | Error>; source?: Partial<WriteSource>;
} = {}) {
  const responses = [...(o.responses ?? [])];
  const calls: Call[] = [];
  const did: string[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    did.push('fetch');
    calls.push({ url: String(input), init });
    const next = responses.shift();
    if (!next) throw new Error('unexpected extra request');
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  const source: WriteSource = {
    mode: 'LIVE', publicOrigin: ORIGIN, bffBaseUrl: BFF, healthBaseUrl: HEALTH, fetcher,
    bootstrap: async () => { did.push('session'); return ready; },
    sessionCookie: async (context) => { did.push('cookie'); assertIssuedContext(context); return 'opaque-session'; },
    ...o.source,
  };
  const body = typeof o.body === 'string' ? o.body : JSON.stringify(o.body ?? BODIES[step]);
  const request = new Request(`${ORIGIN}/app/api/health/${step}`, {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...o.headers }, body,
  });

  const lines: string[] = [];
  const names = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const originals = names.map((name) => console[name]);
  for (const name of names) console[name] = (...values: unknown[]) => { lines.push(values.map(String).join(' ')); };
  let response: Response;
  try {
    response = await answerWrite(step, request, source);
  } finally {
    names.forEach((name, index) => { console[name] = originals[index]; });
  }
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return { status: response.status, body: await response.json() as Json, calls, did, lines };
}

/** Nobody used the cookie: neither the session nor a mint. */
async function refusedUnread(step: WriteStep, o: Parameters<typeof write>[1], status: number, error: string) {
  const result = await write(step, o);
  assert.deepEqual([result.status, result.body], [status, { error }], JSON.stringify(o).slice(0, 200));
  assert.deepEqual(result.did, []);
  assert.deepEqual(result.lines, [`health.write step=${step} outcome=${error}`]);
}

// --- what goes well ---

test('draft: guard, session, person, cookie, one mint, one POST; the answer in the names of the app', async () => {
  const { status, body, calls, did, lines } = await write('draft', { responses: [minted(), json(200, care.draft)] });
  assert.equal(status, 200);
  assert.deepEqual(body, {
    draftId: DRAFT_ID, key: '2027-01-15', changes: [{ field: 'water.closing_ml', before: null, after: 800 }], alerts: [],
    totals: { water: { ml: 1200, status: 'COMPLETE' }, urine: { ml: 750, count: 2, status: 'COMPLETE' } },
  });
  assert.deepEqual(did, ['session', 'cookie', 'fetch', 'fetch']);

  assert.equal(calls[0].url, `${BFF}/delegation?audience=svc-health`);
  assert.deepEqual(calls[0].init?.headers, { Accept: 'application/json', Cookie: 'episteck_home_session=opaque-session' });
  assert.equal(calls[1].url, `${HEALTH}/people/${RELATIVE}/drafts`);
  assert.equal(calls[1].init?.method, 'POST');
  assert.deepEqual(calls[1].init?.headers, {
    Accept: 'application/json', 'Content-Type': 'application/json', 'X-Episteck-Delegation': 'tok-opaque',
  });
  // The payload as it came: this app does not need to know every field of it.
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { kind: 'DAY', key: '2027-01-15', base_version: 1, payload: PAYLOAD });
  assert.equal(calls[1].init?.redirect, 'manual');
  assert.ok(calls[1].init?.signal instanceof AbortSignal);
  assert.deepEqual(lines, ['health.write step=draft outcome=OK']);
});

test('confirm: the draft is in the path and only the kind is sent', async () => {
  const { status, body, calls, did, lines } = await write('confirm', { responses: [minted(), json(200, { ...SAVED, saved_by: VIEWER })] });
  assert.deepEqual([status, body], [200, SAVED]);
  assert.deepEqual(did, ['session', 'cookie', 'fetch', 'fetch']);
  assert.equal(calls[1].url, `${HEALTH}/people/${RELATIVE}/drafts/${DRAFT_ID}/confirm`);
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { kind: 'DAY' });
  assert.deepEqual(lines, ['health.write step=confirm outcome=OK']);
});

test('a question: a new one has no key, and no totals', async () => {
  const { status, body, calls } = await write('draft', {
    body: { ...BODIES.draft, kind: 'QUESTION', key: null, baseVersion: 0, payload: { text: 'Una pregunta de ejemplo' } },
    responses: [minted(), json(200, { ...care.draft, totals: undefined })],
  });
  assert.equal(status, 200);
  assert.equal(body.totals, null);
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), {
    kind: 'QUESTION', key: null, base_version: 0, payload: { text: 'Una pregunta de ejemplo' },
  });
});

// --- what is refused before the cookie is read ---

test('a request from elsewhere, or that is not JSON, is refused before the cookie is read', async () => {
  for (const step of STEPS) {
    for (const origin of ['', 'null', 'https://other.example.test']) {
      await refusedUnread(step, { headers: { Origin: origin } }, 403, 'FORBIDDEN_ORIGIN');
    }
    await refusedUnread(step, { headers: { 'Sec-Fetch-Site': 'cross-site' } }, 403, 'FORBIDDEN_ORIGIN');
    await refusedUnread(step, { headers: { 'Content-Type': 'text/plain' } }, 400, 'BAD_REQUEST');
    await refusedUnread(step, { body: `"${'x'.repeat(65_536)}"` }, 413, 'TOO_LARGE');
    await refusedUnread(step, { body: 'not json' }, 400, 'BAD_REQUEST');
  }
});

test('only DAY and QUESTION pass: every other kind goes through the owner\'s agent', async () => {
  for (const step of STEPS) {
    for (const kind of ['PLAN', 'TARGETS', 'SETTINGS', 'LAB', 'NOTE', 'APPOINTMENT', 'STORY', 'EMERGENCY', 'day', '', null, 7, ['DAY']]) {
      await refusedUnread(step, { body: { ...BODIES[step], kind } }, 400, 'BAD_REQUEST');
    }
  }
});

test('a field too many, one too few or one of another type is BAD_REQUEST', async () => {
  const ids = [undefined, null, '', 7, ['PSN-00002'], 'PSN 00002', 'PSN-00002/..', 'PSN-00002\n', 'x'.repeat(65)];
  const changes: Record<WriteStep, Json[]> = {
    draft: [
      { actor: VIEWER }, { source: 'AGENT_CHAT' }, { draftId: DRAFT_ID },
      ...ids.map((person) => ({ person })),
      ...[undefined, '', 7, {}, '2027-01-15/..', 'a b', 'ñ', 'x'.repeat(65)].map((key) => ({ key })),
      ...[undefined, null, '1', 1.5, -1, 2 ** 53, true].map((baseVersion) => ({ baseVersion })),
      ...[undefined, null, [], 'x', 7].map((payload) => ({ payload })),
    ],
    confirm: [
      { key: '2027-01-15' }, { payload: PAYLOAD }, { baseVersion: 1 },
      ...ids.map((person) => ({ person })),
      ...[
        undefined, null, '', 7, '..', '../../PSN-00001/drafts/x', `${DRAFT_ID}/..`, `${DRAFT_ID}\n`, `${DRAFT_ID}0`, DRAFT_ID.slice(1),
        'Z'.repeat(32), '%2e%2e',
      ].map((draftId) => ({ draftId })),
    ],
  };
  for (const step of STEPS) {
    for (const change of changes[step]) await refusedUnread(step, { body: { ...BODIES[step], ...change } }, 400, 'BAD_REQUEST');
    for (const body of ['null', '[]', '"DAY"', '7', '{}']) await refusedUnread(step, { body }, 400, 'BAD_REQUEST');
    // JSON can carry a field of this name, which is no field of an object written by hand.
    await refusedUnread(step, { body: JSON.stringify(BODIES[step]).replace('{', '{"__proto__":{},') }, 400, 'BAD_REQUEST');
  }
});

test('a payload nested too deep to be written down again is BAD_REQUEST, not an error', async () => {
  const deep = `${'['.repeat(20_000)}${']'.repeat(20_000)}`;
  const body = JSON.stringify({ ...BODIES.draft, payload: {} }).replace('"payload":{}', `"payload":{"bp":${deep}}`);
  await refusedUnread('draft', { body }, 400, 'BAD_REQUEST');
});

test('MOCK never says that something was saved', async () => {
  for (const step of STEPS) {
    const { status, body, did, lines } = await write(step, { source: { mode: 'MOCK' } });
    assert.deepEqual([status, body], [503, { error: 'SERVICE_UNAVAILABLE' }]);
    assert.deepEqual(did, []);
    assert.deepEqual(lines, [`health.write step=${step} outcome=SERVICE_UNAVAILABLE`]);
  }
});

test('without the address of a service nothing is asked', async () => {
  for (const source of [{ bffBaseUrl: undefined }, { healthBaseUrl: undefined }]) {
    const { status, did } = await write('confirm', { source });
    assert.equal(status, 503);
    assert.deepEqual(did, []);
  }
});

// --- who ---

test('without a session it is SESSION_INVALID, and a session nobody could read is SERVICE_UNAVAILABLE; zero mints', async () => {
  for (const [code, status, error] of [
    ['SESSION_INVALID', 401, 'SESSION_INVALID'], ['SESSION_REQUIRED', 401, 'SESSION_INVALID'],
    ['SERVICE_UNAVAILABLE', 503, 'SERVICE_UNAVAILABLE'], ['INVALID_RESPONSE', 503, 'SERVICE_UNAVAILABLE'],
  ] as const) {
    const { status: got, body, calls } = await write('draft', { source: { bootstrap: async () => refusedSession(code) } });
    assert.deepEqual([got, body], [status, { error }], code);
    assert.equal(calls.length, 0);
  }
  // A list that comes with an error is not a session.
  const failed = await write('draft', { source: { bootstrap: async () => ({ ...refusedSession('SESSION_INVALID'), data: bootstrap }) } });
  assert.deepEqual([failed.status, failed.did], [401, []]);
  const { status, body, calls } = await write('draft', { source: { sessionCookie: async () => undefined } });
  assert.deepEqual([status, body, calls.length], [401, { error: 'SESSION_INVALID' }, 0]);
});

test('a person who is not in the list of the session is ACCESS_DENIED with zero mints, never the signed-in person', async () => {
  for (const step of STEPS) {
    for (const person of ['PSN-00003', 'CIR-00001', 'psn-00001', 'PSN-1', 'today']) {
      const { status, body, did, lines } = await write(step, { body: { ...BODIES[step], person } });
      assert.deepEqual([status, body], [403, { error: 'ACCESS_DENIED' }], person);
      assert.deepEqual(did, ['session'], person);
      assert.deepEqual(lines, [`health.write step=${step} outcome=ACCESS_DENIED`]);
    }
    const own = await write(step, { body: { ...BODIES[step], person: VIEWER }, responses: [minted(), json(200, answers(step))] });
    assert.equal(own.status, 200);
    assert.match(own.calls[1].url, new RegExp(`/people/${VIEWER}/`));
  }
});

// --- what the services answer ---

test('a mint that fails is told as no session or no service, and svc-health is never called', async () => {
  for (const [answer, status, error] of [
    [json(401, { detail: 'no active session' }), 401, 'SESSION_INVALID'], [json(403, {}), 503, 'SERVICE_UNAVAILABLE'],
    [json(503, {}), 503, 'SERVICE_UNAVAILABLE'], [new TypeError('fetch failed'), 503, 'SERVICE_UNAVAILABLE'],
    [json(200, { delegation: 'tok', audience: 'svc-nutrition' }), 503, 'SERVICE_UNAVAILABLE'],
  ] as const) {
    const { status: got, body, calls } = await write('confirm', { responses: [answer] });
    assert.deepEqual([got, body, calls.length], [status, { error }, 1]);
  }
});

const FIELD = { field: 'doses.a.time', reason: 'INVALID_TIME' };
test('each refusal of svc-health keeps its own code and status', async () => {
  for (const step of STEPS) {
    for (const [status, detail, more] of [
      [401, 'SESSION_INVALID', {}], [403, 'ACCESS_DENIED', {}], [404, 'NOT_FOUND', {}], [409, 'VERSION_CONFLICT', {}],
      [409, 'DRAFT_EXPIRED', {}], [422, 'INVALID_FIELD', FIELD], [503, 'SERVICE_UNAVAILABLE', {}],
    ] as const) {
      const { status: got, body, calls, lines } = await write(step, { responses: [minted(), json(status, { detail, ...more })] });
      assert.deepEqual([got, body], [status, { error: detail, ...more }]);
      assert.equal(calls.length, 2, 'one mint and one call, never tried again');
      assert.deepEqual(lines, [`health.write step=${step} outcome=${detail}`]);
    }
  }
});

test('any other answer is SERVICE_UNAVAILABLE, on draft and on confirm', async () => {
  const unknown = () => [
    json(404, { detail: 'Not Found' }), json(409, { detail: 'SOMETHING_ELSE' }), json(409, {}), json(409, null), json(400, { detail: 'BAD_REQUEST' }),
    // A code under the status of another one.
    json(403, { detail: 'SESSION_INVALID' }), json(500, { detail: 'VERSION_CONFLICT' }), json(422, { detail: [{ msg: 'x' }] }),
    json(500, {}), new Response('<html>', { status: 502 }), new Response(null, { status: 302, headers: { location: 'http://other.example.test' } }),
    json(201, care.draft), new TypeError('fetch failed'), new Response('<html>', { status: 200 }), json(200, {}), json(200, null), json(200, []),
  ];
  for (const step of STEPS) {
    for (const answer of unknown()) {
      const { status, body, calls } = await write(step, { responses: [minted(), answer] });
      assert.deepEqual([status, body], [503, { error: 'SERVICE_UNAVAILABLE' }]);
      assert.equal(calls.length, 2);
    }
  }
  // An answer that says it was saved, but not as what.
  for (const saved of [{ key: '2027-01-15' }, { ...SAVED, version: 0 }, { ...SAVED, version: '2' }, { ...SAVED, key: '' }]) {
    assert.equal((await write('confirm', { responses: [minted(), json(200, saved)] })).status, 503);
  }
});

test('field and reason pass only in the letters of a field and of a code', async () => {
  const said = async (more: Json) => (await write('draft', { responses: [minted(), json(422, { detail: 'INVALID_FIELD', ...more })] })).body;
  const error = 'INVALID_FIELD';
  assert.deepEqual(await said({ field: 'x'.repeat(120), reason: 'R'.repeat(40) }), { error, field: 'x'.repeat(120), reason: 'R'.repeat(40) });
  for (const field of ['x'.repeat(121), '', 'doses.<b>', 'doses.pastilla á', 'a b', 'a\n', 7, null, ['bp']]) {
    assert.deepEqual(await said({ field, reason: 'REQUIRED' }), { error, reason: 'REQUIRED' }, String(field));
  }
  for (const reason of ['R'.repeat(41), '', 'Required', 'NO 1', 'A\n', 7, null, { a: 1 }]) {
    assert.deepEqual(await said({ field: 'bp.0.pulse', reason }), { error, field: 'bp.0.pulse' }, String(reason));
  }
  // Nothing else of a refusal passes, and the other codes carry no details.
  assert.deepEqual(await said({ ...FIELD, value: 'private' }), { error, ...FIELD });
  const conflict = await write('draft', { responses: [minted(), json(409, { detail: 'VERSION_CONFLICT', ...FIELD })] });
  assert.deepEqual(conflict.body, { error: 'VERSION_CONFLICT' });
});

// --- what nobody may read ---

test('no log line and no answer carries the payload, a person, a cookie, a token or the text of an error', async () => {
  const secret = 'texto privado de ejemplo';
  const body = { ...BODIES.draft, payload: { meals: { LUNCH: secret } } };
  const failing = new Error(`${secret} ${RELATIVE} tok-opaque opaque-session`);
  const attempts: Array<Parameters<typeof write>[1]> = [
    { body, responses: [minted(), json(422, { detail: 'INVALID_FIELD', field: secret, reason: secret })] },
    { body, responses: [minted(), failing] },
    { body, responses: [failing] },
    { body, source: { bootstrap: async () => { throw failing; } } },
    { body, source: { sessionCookie: async () => { throw failing; } } },
    { body, source: { healthBaseUrl: `not a url ${secret}` }, responses: [minted()] },
  ];
  const results: Array<Awaited<ReturnType<typeof write>>> = [];
  for (const attempt of attempts) results.push(await write('draft', attempt));
  for (const { body: answer, lines } of results) {
    for (const text of [JSON.stringify(answer), ...lines]) {
      assert.doesNotMatch(text, /texto privado|PSN-|tok-opaque|opaque-session/);
    }
  }
  assert.deepEqual(results.map(({ status }) => status), [422, 503, 503, 503, 503, 503]);
});

test('an exception is one line without its text, and SERVICE_UNAVAILABLE for the browser', async () => {
  const { status, body, lines } = await write('confirm', { source: { bootstrap: async () => { throw new Error('private'); } } });
  assert.deepEqual([status, body], [503, { error: 'SERVICE_UNAVAILABLE' }]);
  assert.deepEqual(lines, ['health.write step=confirm outcome=THREW']);
});

test('a service that never answers, or stops inside its answer, is SERVICE_UNAVAILABLE and is asked once (real sockets)', async () => {
  let writes = 0;
  const server = createServer((request, response) => {
    request.resume();
    if (request.url?.startsWith('/delegation')) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ delegation: 'tok-opaque', audience: 'svc-health' }));
      return;
    }
    writes += 1;
    if (request.url?.endsWith('/confirm')) return;
    response.writeHead(409, { 'content-type': 'application/json' });
    response.write('{"detail":');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const source = { bffBaseUrl: origin, healthBaseUrl: origin, fetcher: fetch, timeoutMs: 150 };
    for (const step of STEPS) {
      const { status, body } = await write(step, { source });
      assert.deepEqual([status, body], [503, { error: 'SERVICE_UNAVAILABLE' }], step);
    }
    assert.equal(writes, 2);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
