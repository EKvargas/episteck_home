import assert from 'node:assert/strict';
import test from 'node:test';
import { giveUpDocument, isRouterWaiting, openInNewDocument, watchRouter } from './router-requests.ts';

const HERE = 'https://hub.example/app/health/llenar?dia=2027-01-15';
/** A browser whose requests end when the test says so: first with the head of an answer, then with its body. */
function browser() {
  const ends: { answer: () => void; begin: () => void; end: () => void; breakOff: () => void; fail: () => void }[] = [];
  const scope = {
    fetch: ((): Promise<Response> => new Promise((resolve, reject) => {
      let body!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({ start: (one) => { body = one; } });
      const begin = () => resolve(new Response(stream));
      const end = () => {
        body.enqueue(new TextEncoder().encode('ok'));
        body.close();
      };
      ends.push({
        begin, end, answer: () => { begin(); end(); },
        breakOff: () => body.error(new TypeError('network error')), fail: () => reject(new TypeError('Failed to fetch')),
      });
    })) as typeof fetch,
  };
  watchRouter(scope);
  return { scope, ends };
}
const READ = { headers: { rsc: '1', 'next-router-state-tree': 'x' } };
/** Everything that is already on its way has come. */
const settled = () => new Promise((resolve) => { setImmediate(resolve); });
/** A page that only counts how often it was loaded again, how often that was stopped, and how often it heard that it is still there. */
function page(reload = () => {}) {
  const heard = { loads: 0, stops: 0, stays: 0 };
  const hub: NonNullable<Parameters<typeof openInNewDocument>[1]> = {
    onpageshow: null, stop: () => { heard.stops += 1; },
    location: { reload: () => { heard.loads += 1; reload(); } },
  };
  return {
    heard, leave: () => openInNewDocument(() => { heard.stays += 1; }, hub),
    show: (persisted: boolean) => hub.onpageshow?.({ persisted } as PageTransitionEvent),
  };
}
const LIMIT = 25_000;

test('a request of the router waits until its answer is whole or it fails, and both reach the router', async () => {
  const { scope, ends } = browser();
  assert.equal(isRouterWaiting(HERE), false);
  const [first, second] = [scope.fetch('/app/health', READ), scope.fetch('/app/health/dias', READ)];
  assert.equal(isRouterWaiting(HERE), true);
  ends[1].answer();
  assert.equal(await (await second).text(), 'ok');
  assert.equal(isRouterWaiting(HERE), true);
  ends[0].fail();
  await assert.rejects(first, /Failed to fetch/);
  await settled();
  assert.equal(isRouterWaiting(HERE), false);
});

test('the head of an answer is not its end: it can still break off', async () => {
  const { scope, ends } = browser();
  const asked = scope.fetch('/app/health', READ);
  ends[0].begin();
  const answer = await asked;
  await settled();
  assert.equal(isRouterWaiting(HERE), true);
  ends[0].breakOff();
  await assert.rejects(answer.text(), /network error/);
  await settled();
  assert.equal(isRouterWaiting(HERE), false);
});

test('the request that brought the page on the screen does not count once it is answered, and an older one for the same page does', async () => {
  const { scope, ends } = browser();
  const asked = [scope.fetch(new URL('/app/health/llenar?dia=2027-01-15&_rsc=abc', HERE), READ)];
  assert.equal(isRouterWaiting(HERE), true);
  ends[0].begin();
  await settled();
  assert.equal(isRouterWaiting(HERE), false);
  // Of another day it is another page.
  assert.equal(isRouterWaiting('https://hub.example/app/health/llenar'), true);
  asked.push(scope.fetch(new URL('/app/health/llenar?dia=2027-01-15&_rsc=abc', HERE), READ));
  ends[1].begin();
  await settled();
  assert.equal(isRouterWaiting(HERE), true);
  ends[0].end();
  await settled();
  assert.equal(isRouterWaiting(HERE), false);
  ends[1].end();
  await Promise.all(asked);
});

test('what the router fetches ahead and what the app asks for itself do not count', async () => {
  const { scope, ends } = browser();
  const others = [
    scope.fetch('/app/health', { headers: { rsc: '1', 'next-router-prefetch': '1' } }),
    scope.fetch('/app/health', { headers: { rsc: '1', 'next-router-segment-prefetch': '/_tree' } }),
    scope.fetch('/app/api/health/fill', { method: 'POST', headers: { 'Content-Type': 'application/json' } }),
    scope.fetch('/app/api/context'),
  ];
  assert.equal(isRouterWaiting(HERE), false);
  ends.forEach(({ answer }) => answer());
  await Promise.all(others);
});

test('the router gets the same answer as without this', async () => {
  const scope = { fetch: (async () => Response.json({ a: 1 }, { status: 203, headers: { vary: 'rsc' } })) as typeof fetch };
  watchRouter(scope);
  const answer = await scope.fetch('/app/health', READ);
  assert.deepEqual([answer.status, answer.ok, answer.redirected, answer.url, answer.headers.get('vary')], [203, true, false, '', 'rsc']);
  assert.match(answer.headers.get('content-type') ?? '', /json/);
  assert.deepEqual(await answer.json(), { a: 1 });
  const empty = { fetch: (async () => new Response(null, { status: 204 })) as typeof fetch };
  watchRouter(empty);
  assert.equal((await empty.fetch('/app/health', READ)).status, 204);
  assert.equal(isRouterWaiting(HERE), false);
});

test('once the Hub itself leaves for a document, a request that breaks off says nothing to the router', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { scope, ends } = browser();
  const said: string[] = [];
  const hear = (name: string, asked: Promise<unknown>) => asked.then(() => said.push(name), () => said.push(name));
  hear('one without an answer', scope.fetch('/app/health', READ));
  const begun = scope.fetch('/app/health/dias', READ);
  ends[1].begin();
  hear('one in the middle of its answer', (await begun).text());
  // Safari breaks off everything that is on its way at this moment.
  page(() => {
    ends[0].fail();
    ends[1].breakOff();
  }).leave();
  await settled();
  assert.deepEqual(said, []);
  // One of the app itself does hear of it.
  const own = scope.fetch('/app/api/context');
  ends[2].fail();
  await assert.rejects(own, /Failed to fetch/);
  t.mock.timers.tick(LIMIT);
});

test('a page that is still there after the limit is told so, and has the same limit when it is loaded again', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { heard, leave } = page();
  for (const times of [1, 2]) {
    leave();
    t.mock.timers.tick(LIMIT - 1);
    assert.deepEqual(heard, { loads: times, stops: 0, stays: times - 1 });
    t.mock.timers.tick(1);
    assert.deepEqual(heard, { loads: times, stops: 0, stays: times });
  }
});

test('the router asks for another page: the load is stopped just before that, and only once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const order: string[] = [];
  const scope = { fetch: (async (input) => { order.push(String(input)); return new Response('ok'); }) as typeof fetch };
  watchRouter(scope);
  openInNewDocument(() => {}, { onpageshow: null, stop: () => { order.push('stop'); }, location: { reload: () => { order.push('load'); } } });
  // What the router fetches ahead and what the app asks for itself belong to the page that is there.
  await scope.fetch('/ahead', { headers: { rsc: '1', 'next-router-prefetch': '1' } });
  await scope.fetch('/own');
  await scope.fetch('/app/health', READ);
  await scope.fetch('/app/health/entender', READ);
  giveUpDocument();
  assert.deepEqual(order, ['load', '/ahead', '/own', 'stop', '/app/health', '/app/health/entender']);
});

test('whoever goes away gives the document up, also after the limit, and nothing is stopped without a load', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { heard, leave } = page();
  giveUpDocument();
  assert.equal(heard.stops, 0);
  leave();
  giveUpDocument();
  giveUpDocument();
  assert.equal(heard.stops, 1);
  // In development React takes each effect back once and runs it again: the load that is still wanted is asked for again.
  leave();
  assert.deepEqual([heard.loads, heard.stops], [2, 1]);
  // The message stands by then, and the document can still come.
  t.mock.timers.tick(LIMIT);
  giveUpDocument();
  assert.equal(heard.stops, 2);
});

test('the router hears nothing more of a request that was given up with the document, and all of a newer one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { scope, ends } = browser();
  const said: string[] = [];
  const ask = (name: string) => scope.fetch('/app/health', READ).then((answer) => answer.text())
    .then((text) => said.push(`${name} ${text}`), () => said.push(`${name} failed`));
  for (const name of ['without an answer', 'breaks off', 'ends well', 'goes on']) void ask(name);
  ends[1].begin();
  ends[3].begin();
  await settled();
  page().leave();
  // It is not waited for any more either: the form can open where it is.
  assert.equal(isRouterWaiting(HERE), false);
  void ask('newer');
  assert.equal(isRouterWaiting(HERE), true);
  ends[0].fail();
  ends[1].breakOff();
  ends[2].answer();
  ends[3].end();
  await settled();
  // Nor of one that ends well: the router could ask for its page again, and that would stop the load.
  assert.deepEqual(said, []);
  ends[4].fail();
  await settled();
  assert.deepEqual(said, ['newer failed']);
  assert.equal(isRouterWaiting(HERE), false);
});

test('a page that the browser brings back as it was is told so at once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { heard, leave, show } = page();
  leave();
  // It was not whole yet when somebody went on.
  show(false);
  assert.equal(heard.stays, 0);
  show(true);
  assert.equal(heard.stays, 1);
  t.mock.timers.tick(LIMIT);
  assert.equal(heard.stays, 1);
});
