import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fullDashboard } from '../../../test-support/finance-fixtures.mjs';
import { loadFinanceDashboard } from './finance-loader.ts';

type Call = { url: string; init: RequestInit | undefined };

function scripted(...responses: Array<Response | Error>) {
  const calls: Call[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const next = responses.shift();
    if (!next) throw new Error('unexpected extra request');
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { calls, fetcher };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const minted = () => json(200, { delegation: 'tok-opaque', audience: 'svc-finance', expires_at: 1 });
const live = {
  mode: 'LIVE' as const,
  cookieValue: 'opaque-session',
  bffBaseUrl: 'http://127.0.0.1:9933',
  financeBaseUrl: 'http://127.0.0.1:9941',
};

test('one mint and one GET, no cookie and no person in the finance call', async () => {
  const { calls, fetcher } = scripted(minted(), json(200, fullDashboard()));
  const r = await loadFinanceDashboard({ ...live, fetcher });
  assert.deepEqual(calls.map((c) => c.url), [
    'http://127.0.0.1:9933/delegation?audience=svc-finance', 'http://127.0.0.1:9941/dashboard']);
  const headers = new Headers(calls[1].init?.headers);
  assert.equal(headers.get('cookie'), null);
  assert.equal(headers.get('x-episteck-delegation'), 'tok-opaque');
  assert.equal(calls[1].init?.method, 'GET');
  assert.equal(calls[1].init?.cache, 'no-store');
  assert.equal(calls[1].init?.redirect, 'manual');
  assert.ok(calls[1].init?.signal);
  assert.equal(r.delivery, 'READY');
  assert.equal(r.environment, 'LIVE');
  assert.equal(r.data?.today, '2026-11-20');
  assert.equal(JSON.stringify(r).includes('tok-opaque'), false);
});

const noNetwork: Array<[string, Partial<Parameters<typeof loadFinanceDashboard>[0]>, string]> = [
  ['MOCK', { mode: 'MOCK' }, 'NOT_CONFIGURED'],
  ['missing Finance URL', { financeBaseUrl: undefined }, 'NOT_CONFIGURED'],
  ['missing BFF URL', { bffBaseUrl: undefined }, 'NOT_CONFIGURED'],
  ['missing Finance URL and cookie', { financeBaseUrl: undefined, cookieValue: undefined }, 'NOT_CONFIGURED'],
  ['missing cookie', { cookieValue: undefined }, 'SESSION_REQUIRED'],
];
test('nothing is requested, the mint included, without configuration or a session', async () => {
  for (const [name, override, code] of noNetwork) {
    const { calls, fetcher } = scripted();
    const r = await loadFinanceDashboard({ ...live, ...override, fetcher });
    assert.equal(calls.length, 0, name);
    assert.equal(r.errorCode, code, name);
    assert.equal(r.data, undefined, name);
  }
});

test('a refused mint never reaches Finance', async () => {
  const { calls, fetcher } = scripted(json(401, {}));
  assert.equal((await loadFinanceDashboard({ ...live, fetcher })).errorCode, 'SESSION_INVALID');
  assert.equal(calls.length, 1);
});

test('each status maps to its state', async () => {
  const cases: Array<[Response | Error, string]> = [
    [json(401, {}), 'SESSION_INVALID'],
    [json(403, {}), 'ACCESS_DENIED'],
    [json(302, {}), 'SERVICE_UNAVAILABLE'],
    [json(404, {}), 'SERVICE_UNAVAILABLE'],
    [json(500, {}), 'SERVICE_UNAVAILABLE'],
    [new Error('down'), 'SERVICE_UNAVAILABLE'],
    [json(200, { ...fullDashboard(), ok: false }), 'INVALID_RESPONSE'],
    [new Response('<html>', { status: 200 }), 'INVALID_RESPONSE'],
    [json(200, {}), 'INVALID_RESPONSE'],
  ];
  for (const [response, code] of cases) {
    const { calls, fetcher } = scripted(minted(), response);
    const r = await loadFinanceDashboard({ ...live, fetcher });
    assert.equal(calls.length, 2, code);
    assert.equal(r.delivery, 'ERROR', code);
    assert.equal(r.errorCode, code);
    assert.equal(r.authorization, code === 'ACCESS_DENIED' ? 'DENIED' : 'INDETERMINATE');
    assert.equal(r.data, undefined, code);
  }
});

test('the body of a refusal is discarded unread', async () => {
  let cancelled = false;
  const refusal = new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 403 });
  const { fetcher } = scripted(minted(), refusal);
  await loadFinanceDashboard({ ...live, fetcher });
  assert.equal(cancelled, true);
  assert.equal(refusal.bodyUsed, true);
});

test('a JSON read that times out is SERVICE_UNAVAILABLE', async () => {
  const slow = new Response('{}', { status: 200 });
  slow.json = () => Promise.reject(new DOMException('timed out', 'TimeoutError'));
  const { fetcher } = scripted(minted(), slow);
  assert.equal((await loadFinanceDashboard({ ...live, fetcher })).errorCode, 'SERVICE_UNAVAILABLE');
});

test('a refused payload is reported by the name of its field only', async () => {
  const fields: string[] = [];
  const body = { ...fullDashboard(), today: 'Familiar A' };
  const { fetcher } = scripted(minted(), json(200, body));
  const r = await loadFinanceDashboard({ ...live, fetcher, onRefused: (field) => fields.push(field) });
  assert.equal(r.errorCode, 'INVALID_RESPONSE');
  assert.deepEqual(fields, ['today']);
});
