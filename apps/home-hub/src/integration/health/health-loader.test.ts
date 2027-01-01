import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import test from 'node:test';
import type { DataEnvelope } from '../state/DataEnvelope.ts';
import {
  loadHealthDay, loadHealthDays, loadHealthRecords, loadHealthSummary, type HealthSource,
} from './health-loader.ts';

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

const { care } = JSON.parse(
  readFileSync(new URL('../../../test-support/health-fixture.json', import.meta.url), 'utf8'),
);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const minted = () => json(200, { delegation: 'tok-opaque', audience: 'svc-health', expires_at: 1 });
const live = {
  mode: 'LIVE' as const,
  personId: 'PSN-00002',
  cookieValue: 'opaque-session',
  bffBaseUrl: 'http://127.0.0.1:9933',
  healthBaseUrl: 'http://127.0.0.1:9938',
};
const PEOPLE = 'http://127.0.0.1:9938/people/PSN-00002';

type Read = { name: string; load: (source: HealthSource) => Promise<DataEnvelope<unknown>>; url: string; body: unknown };
const READS: Read[] = [
  { name: 'summary', load: loadHealthSummary, url: `${PEOPLE}/summary`, body: care.summary },
  { name: 'today', load: (source) => loadHealthDay(source, 'today'), url: `${PEOPLE}/days/today`, body: care.day },
  { name: 'one day', load: (source) => loadHealthDay(source, '2027-01-15'), url: `${PEOPLE}/days/2027-01-15`, body: care.day },
  {
    name: 'days', load: (source) => loadHealthDays(source, { start: '2027-01-09', end: '2027-01-15' }),
    url: `${PEOPLE}/days?start=2027-01-09&end=2027-01-15`, body: care.days,
  },
  { name: 'labs', load: (source) => loadHealthRecords(source, 'LAB'), url: `${PEOPLE}/records/LAB`, body: care.labs },
  { name: 'appointments', load: (source) => loadHealthRecords(source, 'APPOINTMENT'), url: `${PEOPLE}/records/APPOINTMENT`, body: care.appointments },
  { name: 'notes', load: (source) => loadHealthRecords(source, 'NOTE'), url: `${PEOPLE}/records/NOTE`, body: care.notes },
];

for (const { name, load, url, body } of READS) {
  test(`${name}: one mint for svc-health, then one GET with the token only in its header`, async () => {
    const { calls, fetcher } = scripted(minted(), json(200, body));
    const result = await load({ ...live, fetcher });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'http://127.0.0.1:9933/delegation?audience=svc-health');
    assert.equal(calls[0].init?.method, 'POST');
    assert.deepEqual(calls[0].init?.headers, { Accept: 'application/json', Cookie: 'episteck_home_session=opaque-session' });
    assert.equal(calls[1].url, url);
    assert.equal(calls[1].init?.method, 'GET');
    assert.equal(calls[1].init?.body, undefined);
    assert.deepEqual(calls[1].init?.headers, { Accept: 'application/json', 'X-Episteck-Delegation': 'tok-opaque' });
    for (const call of calls) {
      assert.equal(call.init?.cache, 'no-store');
      assert.equal(call.init?.redirect, 'manual');
      assert.ok(call.init?.signal instanceof AbortSignal);
    }
    assert.equal(result.delivery, 'READY');
    assert.equal(result.environment, 'LIVE');
    assert.ok(result.data);
    assert.equal(JSON.stringify(result).includes('tok-opaque'), false);
  });

  test(`${name}: a body of another shape is INVALID_RESPONSE`, async () => {
    const { calls, fetcher } = scripted(minted(), json(200, {}));
    const result = await load({ ...live, fetcher });
    assert.equal(calls.length, 2);
    assert.equal(result.errorCode, 'INVALID_RESPONSE');
    assert.equal(result.data, undefined);
  });

  test(`${name}: MOCK never fetches and says so`, async () => {
    const { calls, fetcher } = scripted();
    const result = await load({ ...live, mode: 'MOCK', fetcher });
    assert.equal(calls.length, 0);
    assert.equal(result.delivery, 'READY');
    assert.equal(result.environment, 'MOCK');
  });
}

test('the data is the parsed answer', async () => {
  const { fetcher } = scripted(minted(), json(200, care.summary));
  const summary = await loadHealthSummary({ ...live, fetcher });
  assert.equal(summary.data?.profile.kind, 'CARE');
  assert.equal(summary.data?.today?.weightG, 70500);
  const second = scripted(minted(), json(200, care.days));
  const days = await loadHealthDays({ ...live, fetcher: second.fetcher }, { start: '2027-01-09', end: '2027-01-15' });
  assert.equal(days.data?.length, 7);
});

const answers: Array<[string, () => Response | Error, string, string]> = [
  ['401', () => json(401, { detail: 'SESSION_INVALID' }), 'SESSION_INVALID', 'INDETERMINATE'],
  ['403', () => json(403, { detail: 'ACCESS_DENIED' }), 'ACCESS_DENIED', 'DENIED'],
  ['422', () => json(422, { detail: 'INVALID_FIELD', field: 'settings.timezone', reason: 'MISSING' }), 'INVALID_RESPONSE', 'INDETERMINATE'],
  ['404', () => json(404, { detail: 'Not Found' }), 'INVALID_RESPONSE', 'INDETERMINATE'],
  ['302', () => new Response(null, { status: 302 }), 'INVALID_RESPONSE', 'INDETERMINATE'],
  ['500', () => json(500, {}), 'SERVICE_UNAVAILABLE', 'INDETERMINATE'],
  ['503', () => json(503, { detail: 'SERVICE_UNAVAILABLE' }), 'SERVICE_UNAVAILABLE', 'INDETERMINATE'],
  ['unreachable', () => new TypeError('fetch failed'), 'SERVICE_UNAVAILABLE', 'INDETERMINATE'],
  ['non-JSON 200', () => new Response('<html>', { status: 200 }), 'INVALID_RESPONSE', 'INDETERMINATE'],
];
for (const [name, answer, code, authorization] of answers) {
  test(`Health ${name} is ${code}, with no data and no retry`, async () => {
    const { calls, fetcher } = scripted(minted(), answer());
    const result = await loadHealthSummary({ ...live, fetcher });
    assert.equal(calls.length, 2);
    assert.equal(result.delivery, 'ERROR');
    assert.equal(result.errorCode, code);
    assert.equal(result.authorization, authorization);
    assert.equal(result.data, undefined);
  });
}

const mintFailures: Array<[string, () => Response | Error, string]> = [
  ['401', () => json(401, { detail: 'no active session' }), 'SESSION_INVALID'],
  ['503', () => json(503, {}), 'SERVICE_UNAVAILABLE'],
  ['unreachable', () => new TypeError('fetch failed'), 'SERVICE_UNAVAILABLE'],
  ['token for another service', () => json(200, { delegation: 'tok', audience: 'svc-nutrition' }), 'INVALID_RESPONSE'],
  ['no token', () => json(200, { audience: 'svc-health' }), 'INVALID_RESPONSE'],
];
for (const [name, answer, code] of mintFailures) {
  test(`mint ${name} is ${code} and Health is never called`, async () => {
    const { calls, fetcher } = scripted(answer());
    const result = await loadHealthSummary({ ...live, fetcher });
    assert.equal(calls.length, 1);
    assert.equal(result.errorCode, code);
    assert.equal(result.data, undefined);
  });
}

const noNetwork: Array<[string, (fetcher: typeof fetch) => Promise<DataEnvelope<unknown>>, string]> = [
  ['no Health origin', (fetcher) => loadHealthSummary({ ...live, healthBaseUrl: undefined, fetcher }), 'NOT_CONFIGURED'],
  ['no BFF origin', (fetcher) => loadHealthSummary({ ...live, bffBaseUrl: undefined, fetcher }), 'NOT_CONFIGURED'],
  ['no cookie', (fetcher) => loadHealthSummary({ ...live, cookieValue: undefined, fetcher }), 'SESSION_REQUIRED'],
  ['a bad person id', (fetcher) => loadHealthSummary({ ...live, personId: 'PSN/../x', fetcher }), 'INVALID_RESPONSE'],
  ['a bad day', (fetcher) => loadHealthDay({ ...live, fetcher }, '../summary'), 'INVALID_RESPONSE'],
  ['a bad range', (fetcher) => loadHealthDays({ ...live, fetcher }, { start: '2027-01-09', end: 'x&start=1' }), 'INVALID_RESPONSE'],
];
for (const [name, load, code] of noNetwork) {
  test(`${name} is ${code} with no request at all`, async () => {
    const { calls, fetcher } = scripted();
    const result = await load(fetcher);
    assert.equal(calls.length, 0);
    assert.equal(result.errorCode, code);
    assert.equal(result.data, undefined);
  });
}

test('a Health that never answers, or stalls inside its body, is SERVICE_UNAVAILABLE (real sockets)', async () => {
  let reads = 0;
  const server = createServer((request, response) => {
    if (request.method === 'POST') {
      response.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ delegation: 'tok-opaque', audience: 'svc-health', expires_at: 1 }));
      return;
    }
    reads += 1;
    if (request.url?.endsWith('/summary')) return;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.write('{"days":');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as { port: number };
    const origin = `http://127.0.0.1:${port}`;
    const source = { ...live, bffBaseUrl: origin, healthBaseUrl: origin, fetcher: fetch, timeoutMs: 150 };
    assert.equal((await loadHealthSummary(source)).errorCode, 'SERVICE_UNAVAILABLE');
    const range = { start: '2027-01-09', end: '2027-01-15' };
    assert.equal((await loadHealthDays(source, range)).errorCode, 'SERVICE_UNAVAILABLE');
    assert.equal(reads, 2);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('an unread refusal body is cancelled', async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('x')); },
    cancel() { cancelled = true; },
  });
  const { fetcher } = scripted(minted(), new Response(body, { status: 403 }));
  await loadHealthSummary({ ...live, fetcher });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, true);
});
