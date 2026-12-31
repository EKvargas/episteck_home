import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mintDelegation } from './delegation.ts';

type Call = { url: string; init: RequestInit | undefined };

function scripted(next: Response | Error) {
  const calls: Call[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { calls, fetcher };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const mint = (fetcher: typeof fetch) => mintDelegation({
  audience: 'svc-finance', fetcher, bffBaseUrl: 'http://127.0.0.1:9933', cookieValue: 'opaque-session',
});

test('one POST for the asked audience, with the session cookie', async () => {
  const { calls, fetcher } = scripted(json(200, { delegation: 'tok-opaque', audience: 'svc-finance' }));
  assert.deepEqual(await mint(fetcher), { token: 'tok-opaque' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:9933/delegation?audience=svc-finance');
  assert.equal(calls[0].init?.method, 'POST');
  assert.equal(calls[0].init?.cache, 'no-store');
  assert.equal(calls[0].init?.redirect, 'manual');
  assert.ok(calls[0].init?.signal);
  assert.equal(new Headers(calls[0].init?.headers).get('cookie'), 'episteck_home_session=opaque-session');
});

test('an audience that is not svc-finance is refused', async () => {
  const { fetcher } = scripted(json(200, { delegation: 'tok-opaque', audience: 'svc-nutrition' }));
  assert.deepEqual(await mint(fetcher), { error: 'INVALID_RESPONSE' });
});

test('mint failures map to their state', async () => {
  const cases: Array<[Response | Error, string]> = [
    [json(401, {}), 'SESSION_INVALID'],
    [json(403, {}), 'SERVICE_UNAVAILABLE'],
    [json(500, {}), 'SERVICE_UNAVAILABLE'],
    [new Error('down'), 'SERVICE_UNAVAILABLE'],
    [new Response('<html>', { status: 200 }), 'INVALID_RESPONSE'],
    [json(200, null), 'INVALID_RESPONSE'],
    [json(200, { delegation: '', audience: 'svc-finance' }), 'INVALID_RESPONSE'],
  ];
  for (const [response, error] of cases) {
    assert.deepEqual(await mint(scripted(response).fetcher), { error });
  }
});
