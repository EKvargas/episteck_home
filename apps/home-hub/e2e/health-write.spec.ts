import { readFileSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { fixtureDay, newRun, observed, signIn } from './health-support';
import { BFF, HUB } from './nutrition-support';

type Json = Record<string, unknown>;
type Step = 'draft' | 'confirm';

const SELF = 'PSN-00001';
const STEPS: Step[] = ['draft', 'confirm'];
const DRAFT_ID = '0'.repeat(32);
/** Written by svc-health's own tests: the saved day of the care person, and its answer when water is added to it. */
const { day: SAVED, draft: PROPOSED } = JSON.parse(
  readFileSync(join(__dirname, '../test-support/health-fixture.json'), 'utf8'),
).care as { day: { payload: Json }; draft: { payload: Json; changes: Json[]; totals: Json } };

const proposal = (change: Json = {}): Json => ({
  person: SELF, kind: 'DAY', key: fixtureDay(), baseVersion: 1, payload: PROPOSED.payload, ...change,
});
const confirmation = (draftId: unknown = DRAFT_ID, change: Json = {}): Json => ({ person: SELF, kind: 'DAY', draftId, ...change });
const bodyFor = (step: Step) => (step === 'draft' ? proposal() : confirmation());

/** A request with the session of `page` and the headers a browser puts on a fetch of the app. */
const send = (page: Page, step: Step, data: Json, headers: Record<string, string> = {}) => (
  page.request.post(`/app/api/health/${step}`, { data, headers: { Origin: HUB, ...headers } })
);

/** The same request without a Content-Length: the server only knows its size by reading it. */
function sendChunked(step: Step, cookie: string, chunks: string[]) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const request = httpRequest(`${HUB}/app/api/health/${step}`, {
      method: 'POST',
      headers: { Origin: HUB, 'Content-Type': 'application/json', Cookie: cookie, 'Transfer-Encoding': 'chunked' },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8').on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    request.on('error', reject);
    for (const chunk of chunks) request.write(chunk);
    request.end();
  });
}

/** What the session service and svc-health saw of one run. No bootstrap means that nobody used the cookie. */
async function seen(request: APIRequestContext, run: string) {
  const { count } = await (await request.get(`${BFF}/__test/bootstraps/${run}`)).json() as { count: number };
  return { bootstraps: count, ...await observed(request, run) };
}
const NOTHING = { bootstraps: 0, mints: 0, calls: [] };

const waterTile = (page: Page) => page.getByTestId('salud-today').locator('li').filter({ hasText: /^Agua/ });

test('the app itself proposes a day and saves it: nothing changes before the yes, and the next read shows it', async ({ page, request }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  await page.goto('/app/health');
  await expect(waterTile(page)).toContainText('falta una medida');
  const before = await seen(request, run);

  // From inside the page, so the browser itself writes Origin and Sec-Fetch-Site.
  const post = (step: Step, body: Json) => page.evaluate(async ([path, text]) => {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text });
    return { status: response.status, cache: response.headers.get('cache-control'), body: await response.json() };
  }, [`/app/api/health/${step}`, JSON.stringify(body)]);

  const draft = await post('draft', proposal());
  expect(draft).toEqual({
    status: 200,
    cache: 'no-store',
    body: {
      draftId: expect.stringMatching(/^[0-9a-f]{32}$/), key: fixtureDay(), changes: PROPOSED.changes, alerts: [], totals: PROPOSED.totals,
    },
  });
  await page.reload();
  await expect(waterTile(page)).toContainText('falta una medida');

  const { draftId } = draft.body;
  const saved = { status: 200, cache: 'no-store', body: { key: fixtureDay(), version: 2 } };
  expect(await post('confirm', confirmation(draftId))).toEqual(saved);
  await page.reload();
  await expect(waterTile(page)).toContainText('1,2 L');
  // The same yes again is the same version, never a second one.
  expect(await post('confirm', confirmation(draftId))).toEqual(saved);

  const after = await seen(request, run);
  const writes = after.calls.filter((call) => call.method === 'POST');
  expect(writes.map((call) => call.path)).toEqual([
    `/people/${SELF}/drafts`, `/people/${SELF}/drafts/${draftId}/confirm`, `/people/${SELF}/drafts/${draftId}/confirm`,
  ]);
  expect(after.calls.every((call) => !call.hasCookie)).toBe(true);
  // One delegation for each call, reads and writes.
  expect(after.mints - before.mints).toBe(after.calls.length - before.calls.length);
});

test('a page of another origin with the cookie of the person cannot write', async ({ page, request }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  // Another port of the same host: the browser sends the cookie along. Its own network event is the
  // proof, because Playwright loses the headers of a request whose JSON answer the browser blocks.
  await page.goto(`${BFF}/health`);
  const cookies: Array<string | undefined> = [];
  const network = await page.context().newCDPSession(page);
  network.on('Network.requestWillBeSentExtraInfo', ({ headers }) => { cookies.push(headers.Cookie); });
  await network.send('Network.enable');
  for (const step of STEPS) {
    const answered = page.waitForResponse((response) => response.url().endsWith(`/api/health/${step}`));
    await page.evaluate(([url, body]) => fetch(url, { method: 'POST', mode: 'no-cors', credentials: 'include', body }), [
      `${HUB}/app/api/health/${step}`, JSON.stringify(bodyFor(step)),
    ]);
    expect((await answered).status()).toBe(403);
  }
  expect(cookies).toEqual(STEPS.map(() => expect.stringContaining(run)));
  expect(await seen(request, run)).toEqual(NOTHING);
});

const REFUSED: Array<[string, Record<string, string>, number, string]> = [
  ['no Origin', { Origin: '' }, 403, 'FORBIDDEN_ORIGIN'],
  ['Origin null', { Origin: 'null' }, 403, 'FORBIDDEN_ORIGIN'],
  ['another Origin', { Origin: 'https://other.example.test' }, 403, 'FORBIDDEN_ORIGIN'],
  ['the same host on another port', { Origin: BFF }, 403, 'FORBIDDEN_ORIGIN'],
  ['a fetch from another site', { 'Sec-Fetch-Site': 'cross-site' }, 403, 'FORBIDDEN_ORIGIN'],
  ['a fetch from the same site', { 'Sec-Fetch-Site': 'same-site' }, 403, 'FORBIDDEN_ORIGIN'],
  ['a form as plain text', { 'Content-Type': 'text/plain' }, 400, 'BAD_REQUEST'],
];
for (const [name, headers, status, error] of REFUSED) {
  test(`${name} is ${error} before anybody uses the cookie`, async ({ page, request }) => {
    const run = newRun();
    await signIn(page, 'care', run);
    for (const step of STEPS) {
      const response = await send(page, step, bodyFor(step), headers);
      expect(response.status()).toBe(status);
      expect(await response.json()).toEqual({ error });
      expect(response.headers()['cache-control']).toBe('no-store');
    }
    expect(await seen(request, run)).toEqual(NOTHING);
  });
}

test('a body over 64 KB is TOO_LARGE, with its size in the headers or without', async ({ page, request }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  const large = proposal({ payload: { meals: { LUNCH: 'x'.repeat(70_000) } } });
  const response = await send(page, 'draft', large);
  expect(response.status()).toBe(413);
  expect(await response.json()).toEqual({ error: 'TOO_LARGE' });

  const chunked = await sendChunked('draft', `episteck_home_session=authenticated-health-care-run${run}`, [
    '{"person":"PSN-00001","payload":"', ...Array.from({ length: 70 }, () => 'x'.repeat(1_000)), '"}',
  ]);
  expect(chunked.status).toBe(413);
  expect(JSON.parse(chunked.body)).toEqual({ error: 'TOO_LARGE' });
  expect(chunked.headers['cache-control']).toBe('no-store');
  expect(await seen(request, run)).toEqual(NOTHING);
});

test('the kinds that go through the agent, and a body with anything more, are BAD_REQUEST before anybody uses the cookie', async ({ page, request }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  const bad: Array<[Step, Json]> = [
    ...['PLAN', 'TARGETS', 'SETTINGS', 'LAB', 'NOTE', 'APPOINTMENT', 'STORY', 'EMERGENCY'].flatMap((kind): Array<[Step, Json]> => [
      ['draft', proposal({ kind })], ['confirm', confirmation(DRAFT_ID, { kind })],
    ]),
    ['draft', proposal({ actor: SELF })],
    ['confirm', confirmation(DRAFT_ID, { payload: {} })],
    ['confirm', confirmation('../../PSN-00007/drafts')],
  ];
  for (const [step, body] of bad) {
    const response = await send(page, step, body);
    expect(response.status(), `${step} ${body.kind}`).toBe(400);
    expect(await response.json()).toEqual({ error: 'BAD_REQUEST' });
  }
  expect(await seen(request, run)).toEqual(NOTHING);
});

test('a person who is not in the list of the session is ACCESS_DENIED, never the signed-in person', async ({ page, request }) => {
  const run = newRun();
  await signIn(page, 'care', run, '-self-only');
  for (const person of ['PSN-00007', 'PSN-00999']) {
    for (const [step, body] of [['draft', proposal({ person })], ['confirm', confirmation(DRAFT_ID, { person })]] as Array<[Step, Json]>) {
      const response = await send(page, step, body);
      expect(response.status()).toBe(403);
      expect(await response.json()).toEqual({ error: 'ACCESS_DENIED' });
    }
  }
  expect(await seen(request, run)).toEqual({ bootstraps: 4, mints: 0, calls: [] });
});

test('a day of somebody in the list is saved for that person and nobody else', async ({ page }) => {
  await signIn(page, 'family', newRun());
  const draft = await (await send(page, 'draft', proposal({ person: 'PSN-00007' }))).json() as { draftId: string };
  // The draft belongs to that person: under another name there is no such draft.
  const other = await send(page, 'confirm', confirmation(draft.draftId));
  expect(other.status()).toBe(404);
  expect(await other.json()).toEqual({ error: 'NOT_FOUND' });
  expect((await send(page, 'confirm', confirmation(draft.draftId, { person: 'PSN-00007' }))).status()).toBe(200);

  await page.goto('/app/health?person=PSN-00007');
  await expect(waterTile(page)).toContainText('1,2 L');
  await page.goto('/app/health?person=PSN-00001');
  await expect(page.getByTestId('verdict')).toHaveText('Va 1 de 2 pastillas.');
});

test('without a session both routes are SESSION_INVALID and nothing is minted', async ({ page, request }) => {
  const run = newRun();
  await page.context().addCookies([{ name: 'episteck_home_session', value: `ended-health-care-run${run}`, url: HUB }]);
  for (const step of STEPS) {
    const response = await send(page, step, bodyFor(step));
    expect(response.status()).toBe(401);
    expect(await response.json()).toEqual({ error: 'SESSION_INVALID' });
    expect(response.headers()['cache-control']).toBe('no-store');
  }
  expect(await seen(request, run)).toEqual({ bootstraps: 2, mints: 0, calls: [] });
});

const SAID: Array<[string, number, Json]> = [
  ['401', 401, { error: 'SESSION_INVALID' }],
  ['403', 403, { error: 'ACCESS_DENIED' }],
  ['404', 404, { error: 'NOT_FOUND' }],
  ['409', 409, { error: 'VERSION_CONFLICT' }],
  ['expired', 409, { error: 'DRAFT_EXPIRED' }],
  ['422', 422, { error: 'INVALID_FIELD', field: 'water.closing_ml', reason: 'OUT_OF_RANGE' }],
  ['503', 503, { error: 'SERVICE_UNAVAILABLE' }],
  ['badbody', 503, { error: 'SERVICE_UNAVAILABLE' }],
];
test('what the service refuses reaches the browser with its own code and status', async ({ page, request }) => {
  for (const [what, status, body] of SAID) {
    for (const step of STEPS) {
      const run = newRun();
      await signIn(page, `${step}-${what}`, run);
      const response = await send(page, step, bodyFor(step));
      expect(response.status(), `${step} ${what}`).toBe(status);
      expect(await response.json()).toEqual(body);
      expect(response.headers()['cache-control']).toBe('no-store');
      // One delegation and one call: nothing is tried again.
      const { mints, calls } = await seen(request, run);
      expect([mints, calls.length], `${step} ${what}`).toEqual([1, 1]);
    }
  }
});

test('a wrong base version is a conflict and saves nothing', async ({ page }) => {
  await signIn(page, 'care', newRun());
  const response = await send(page, 'draft', proposal({ baseVersion: 7 }));
  expect(response.status()).toBe(409);
  expect(await response.json()).toEqual({ error: 'VERSION_CONFLICT' });

  // Two people propose on the same version: the first yes wins.
  const [first, second] = [
    await (await send(page, 'draft', proposal())).json(), await (await send(page, 'draft', proposal({ payload: SAVED.payload }))).json(),
  ] as { draftId: string }[];
  expect((await send(page, 'confirm', confirmation(second.draftId))).status()).toBe(200);
  const late = await send(page, 'confirm', confirmation(first.draftId));
  expect(late.status()).toBe(409);
  await page.goto('/app/health');
  await expect(waterTile(page)).toContainText('falta una medida');
});

test('a confirm whose answer never came is 503, and the same confirm again says which version it became', async ({ page }) => {
  await signIn(page, 'confirm-lost', newRun());
  const { draftId } = await (await send(page, 'draft', proposal())).json() as { draftId: string };
  const lost = await send(page, 'confirm', confirmation(draftId));
  expect(lost.status()).toBe(503);
  expect(await lost.json()).toEqual({ error: 'SERVICE_UNAVAILABLE' });
  const again = await send(page, 'confirm', confirmation(draftId));
  expect(again.status()).toBe(200);
  expect(await again.json()).toEqual({ key: fixtureDay(), version: 2 });
});

test('every other method is 405, without a CORS header and without a cache', async ({ page, request }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  // "fill" saves nothing, and is a POST all the same: see its route.
  for (const step of [...STEPS, 'fill']) {
    for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const response = await page.request.fetch(`/app/api/health/${step}`, {
        method, headers: { Origin: 'https://other.example.test', 'Access-Control-Request-Method': 'POST' },
      });
      expect(response.status(), `${method} ${step}`).toBe(405);
      const headers = response.headers();
      expect(headers['cache-control']).toBe('no-store');
      expect(headers.allow).toBe('POST');
      expect(Object.keys(headers).filter((name) => name.startsWith('access-control-'))).toEqual([]);
    }
  }
  expect(await seen(request, run)).toEqual(NOTHING);
});
