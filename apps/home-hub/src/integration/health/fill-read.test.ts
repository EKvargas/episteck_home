import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { mock } from 'node:test';
import type { BootstrapContext } from '../home/Viewer.ts';
import type { DataEnvelope } from '../state/DataEnvelope.ts';
import { answerFill, type FillSource } from './fill-read.ts';
import { loadHealthDay, loadHealthSummary } from './health-loader.ts';
import { parseFillAnswer } from './health-parsers.ts';

const ORIGIN = 'https://home.example.test';
const VIEWER = 'PSN-00001';
const RELATIVE = 'PSN-00002';
const TODAY = '2027-01-15';

const { care } = JSON.parse(readFileSync(new URL('../../../test-support/health-fixture.json', import.meta.url), 'utf8'));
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

/** One request to the route, with the loaders of the page behind it, and everything it did. `service` answers for svc-health. */
async function ask(o: {
  body?: unknown; headers?: Record<string, string>; service?: (path: string) => Response; mint?: () => Response; source?: Partial<FillSource>;
} = {}) {
  const did: string[] = [];
  const service = o.service ?? ((path) => json(200, path === 'summary' ? care.summary : { ...care.day, date: path.slice('days/'.length) }));
  const fetcher = (async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input));
    if (pathname === '/delegation') return (o.mint ?? (() => json(200, { delegation: 'tok-opaque', audience: 'svc-health', expires_at: 1 })))();
    const [, person, path] = /^\/people\/([^/]+)\/(.+)$/.exec(pathname) ?? [];
    did.push(`${person} ${path}`);
    return service(path);
  }) as typeof fetch;
  const live = (personId: string) => ({
    mode: 'LIVE' as const, personId, cookieValue: 'opaque-session', bffBaseUrl: 'http://127.0.0.1:9933', healthBaseUrl: 'http://127.0.0.1:9938', fetcher,
  });
  const source: FillSource = {
    mode: 'LIVE', publicOrigin: ORIGIN,
    bootstrap: async () => { did.push('session'); return ready; },
    summary: ({ personId }) => loadHealthSummary(live(personId)),
    day: ({ personId }, date) => loadHealthDay(live(personId), date),
    ...o.source,
  };
  const body = typeof o.body === 'string' ? o.body : JSON.stringify(o.body ?? { person: RELATIVE, day: null });
  const request = new Request(`${ORIGIN}/app/api/health/fill`, {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...o.headers }, body,
  });
  const lines: string[] = [];
  const { info } = console;
  console.info = (line: string) => { lines.push(line); };
  try {
    const response = await answerFill(request, source);
    return { status: response.status, headers: response.headers, body: await response.json(), did, lines };
  } finally {
    console.info = info;
  }
}

/** The clock of the Hub stands at 15 January of the fixture. */
mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-15T19:20:00Z') });

test('the day of today comes with one read, in the shape that the phone accepts, and is never stored', async () => {
  const { status, headers, body, did, lines } = await ask();
  assert.equal(status, 200);
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.deepEqual(did, ['session', `${RELATIVE} summary`]);
  assert.deepEqual(parseFillAnswer(body), body);
  assert.deepEqual([body.page.view.date, body.page.readAt], [TODAY, '2027-01-15T19:20:00.000Z']);
  assert.deepEqual(lines, ['health.fill-again outcome=TODAY']);
});

test('a day before today is read by its date', async () => {
  const { body, did, lines } = await ask({ body: { person: RELATIVE, day: '2027-01-14' } });
  assert.deepEqual(did.sort(), [`${RELATIVE} days/2027-01-14`, `${RELATIVE} summary`, 'session']);
  assert.equal(body.page.view.date, '2027-01-14');
  assert.deepEqual(lines, ['health.fill-again outcome=PAST_DAY']);
});

test('a day in the future, and what is no day, is today, as on the page', async () => {
  for (const day of [TODAY, '2027-01-16', '2028-01-01', '2027-02-30', 'ayer', '']) {
    const { status, body } = await ask({ body: { person: RELATIVE, day } });
    assert.deepEqual([status, body.page.view.date], [200, TODAY], day);
  }
});

test('whoever may only look gets the word for it and nothing of the day', async () => {
  const service = () => json(200, { ...care.summary, may_write: false });
  const { status, body, lines } = await ask({ service });
  assert.deepEqual([status, body], [200, { instead: 'VIEW_ONLY' }]);
  assert.deepEqual(parseFillAnswer(body), body);
  assert.deepEqual(lines, ['health.fill-again outcome=VIEW_ONLY']);
});

test('a person who is not in the session is refused before anything is read', async () => {
  const { status, body, did } = await ask({ body: { person: 'PSN-00009', day: null } });
  assert.deepEqual([status, body, did], [403, { error: 'ACCESS_DENIED' }, ['session']]);
});

test('what the service refuses for this person is refused, and nothing else is told', async () => {
  const { status, body, lines } = await ask({ service: () => json(403, { detail: 'ACCESS_DENIED' }) });
  assert.deepEqual([status, body, lines], [403, { error: 'ACCESS_DENIED' }, ['health.fill-again outcome=ACCESS_DENIED']]);
});

test('without a session nothing is read, and one that ended on the way counts the same', async () => {
  for (const code of ['SESSION_INVALID', 'SESSION_REQUIRED'] as const) {
    const { status, body, did } = await ask({ source: { bootstrap: async () => refusedSession(code) } });
    assert.deepEqual([status, body, did], [401, { error: 'SESSION_INVALID' }, []]);
  }
  const ended = await ask({ mint: () => json(401, { detail: 'SESSION_INVALID' }) });
  assert.deepEqual([ended.status, ended.body], [401, { error: 'SESSION_INVALID' }]);
  const away = await ask({ source: { bootstrap: async () => refusedSession('SERVICE_UNAVAILABLE') } });
  assert.deepEqual([away.status, away.body], [503, { error: 'SERVICE_UNAVAILABLE' }]);
});

test('a request from elsewhere, in another form or too long is refused before the session is read', async () => {
  for (const [o, status, error] of [
    [{ headers: { Origin: 'https://other.example.test' } }, 403, 'FORBIDDEN_ORIGIN'],
    [{ headers: { 'Sec-Fetch-Site': 'cross-site' } }, 403, 'FORBIDDEN_ORIGIN'],
    [{ headers: { 'Content-Type': 'text/plain' } }, 400, 'BAD_REQUEST'],
    [{ body: 'x'.repeat(70_000) }, 413, 'TOO_LARGE'],
    [{ body: 'no json' }, 400, 'BAD_REQUEST'],
    [{ body: [] }, 400, 'BAD_REQUEST'],
    [{ body: { person: RELATIVE } }, 400, 'BAD_REQUEST'],
    [{ body: { person: RELATIVE, day: 15 } }, 400, 'BAD_REQUEST'],
    [{ body: { person: 'PSN-00002/days', day: null } }, 400, 'BAD_REQUEST'],
    [{ body: { person: [RELATIVE], day: null } }, 400, 'BAD_REQUEST'],
    [{ body: { person: RELATIVE, day: null, kind: 'DAY' } }, 400, 'BAD_REQUEST'],
  ] as const) {
    const { status: got, body, did } = await ask(o);
    assert.deepEqual([got, body, did], [status, { error }, []], JSON.stringify(o).slice(0, 80));
  }
});

test('why there is no day is the same word for the phone and for the log', async () => {
  const empty = {
    ...care.summary, settings: null, today: null, targets: null, next_appointment: null, latest_labs: [], latest_notes: [],
  };
  const half = { ...care.summary, today: { ...care.summary.today, doses: undefined } };
  for (const [what, service, word] of [
    ['svc-health is down', () => json(503, { detail: 'SERVICE_UNAVAILABLE' }), 'UNAVAILABLE'],
    ['only the day is down', (path: string) => (path === 'summary' ? json(200, care.summary) : json(503, {})), 'UNAVAILABLE'],
    ['a broken contract', () => json(200, {}), 'INVALID'],
    ['half a day', () => json(200, half), 'INVALID'],
    ['only the day is broken', (path: string) => json(200, path === 'summary' ? care.summary : []), 'INVALID'],
    ['no settings any more', () => json(200, { ...care.summary, settings: null, today: null }), 'NOT_SET_UP'],
    ['no record any more', () => json(200, empty), 'EMPTY'],
  ] as const) {
    const { status, body, lines } = await ask({ body: { person: RELATIVE, day: '2027-01-14' }, service });
    assert.deepEqual([status, body, lines], [200, { unread: word }, [`health.fill-again outcome=${word}`]], what);
    assert.deepEqual(parseFillAnswer(body), body, what);
  }
});

test('in MOCK there is no day to read', async () => {
  const { status, body, did, lines } = await ask({ source: { mode: 'MOCK' } });
  assert.deepEqual([status, body, did, lines], [200, { unread: 'NOT_CONFIGURED' }, [], ['health.fill-again outcome=NOT_CONFIGURED']]);
});

test('an error is one fixed word in the log and in the answer, without its text', async () => {
  const failing = new Error(`texto privado ${RELATIVE} tok-opaque opaque-session`);
  for (const source of [
    { bootstrap: async () => { throw failing; } }, { summary: async () => { throw failing; } },
  ] satisfies Partial<FillSource>[]) {
    const { status, body, lines } = await ask({ source });
    assert.deepEqual([status, body, lines], [503, { error: 'SERVICE_UNAVAILABLE' }, ['health.fill-again outcome=THREW']]);
  }
});
