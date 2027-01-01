import assert from 'node:assert/strict';
import test from 'node:test';
import { checkWriteRequest, MAX_BODY_BYTES, methodNotAllowed, readWriteBody, writeAnswer } from './write-guard.ts';

const ORIGIN = 'https://home.example.test';
const GOOD = { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' };
const check = (change: Record<string, string | undefined>) => {
  const headers = Object.entries({ ...GOOD, ...change }).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return checkWriteRequest(new Headers(headers), ORIGIN);
};

test('a request of the app itself passes', () => {
  assert.equal(check({}), 'OK');
  assert.equal(check({ 'Content-Type': 'Application/JSON; charset=utf-8' }), 'OK');
  // Browsers that do not know Sec-Fetch-Site still send Origin with a POST.
  assert.equal(check({ 'Sec-Fetch-Site': undefined }), 'OK');
});

test('an Origin that is missing, null or not exactly the public one is FORBIDDEN_ORIGIN', () => {
  for (const origin of [
    undefined, '', 'null', 'https://other.example.test', 'http://home.example.test', `${ORIGIN}:8443`, `${ORIGIN}/`, `${ORIGIN}.evil.test`,
    'https://sub.home.example.test', `${ORIGIN}, https://other.example.test`, ORIGIN.toUpperCase(),
  ]) {
    assert.equal(check({ Origin: origin }), 'FORBIDDEN_ORIGIN', String(origin));
  }
});

test('Sec-Fetch-Site, when it is sent, must be same-origin', () => {
  for (const site of ['cross-site', 'same-site', 'none', '', 'same-origin, cross-site']) {
    assert.equal(check({ 'Sec-Fetch-Site': site }), 'FORBIDDEN_ORIGIN', site);
  }
});

test('a content type other than application/json is BAD_REQUEST', () => {
  for (const type of [
    undefined, '', 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'text/plain; application/json',
    'application/json-patch+json', 'application/json, text/plain',
  ]) {
    assert.equal(check({ 'Content-Type': type }), 'BAD_REQUEST', String(type));
  }
});

test('where it comes from is said before what it is', () => {
  assert.equal(check({ Origin: 'null', 'Content-Type': 'text/plain' }), 'FORBIDDEN_ORIGIN');
});

const encoder = new TextEncoder();
/** A request whose body arrives in pieces; `cancelled` tells whether somebody stopped reading it. */
function arriving(chunks: Uint8Array[], headers: Record<string, string> = {}, end: 'close' | 'break' = 'close') {
  const state = { cancelled: false, pulled: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[state.pulled];
      state.pulled += 1;
      if (chunk) controller.enqueue(chunk);
      else if (end === 'close') controller.close();
      else controller.error(new Error('connection lost'));
    },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  const request = new Request(`${ORIGIN}/app/api/health/draft`, { method: 'POST', headers, body, duplex: 'half' } as RequestInit);
  return { request, state };
}
/** Valid JSON of exactly `size` bytes. */
const sized = (size: number) => encoder.encode(`"${'x'.repeat(size - 2)}"`);

test('64 KB pass and one byte more is TOO_LARGE, counted on what arrives', async () => {
  assert.equal(MAX_BODY_BYTES, 65_536);
  const whole = await readWriteBody(arriving([sized(MAX_BODY_BYTES)]).request);
  assert.ok('body' in whole && (whole.body as string).length === MAX_BODY_BYTES - 2);
  assert.deepEqual(await readWriteBody(arriving([sized(MAX_BODY_BYTES + 1)]).request), { error: 'TOO_LARGE' });
  // Bytes, not letters: 40,000 letters of two bytes each.
  assert.deepEqual(await readWriteBody(arriving([encoder.encode(`"${'ñ'.repeat(40_000)}"`)]).request), { error: 'TOO_LARGE' });
});

test('a Content-Length that says little does not raise the limit, and one that says much does not lower it', async () => {
  const many = Array.from({ length: 200 }, () => encoder.encode('x'.repeat(1_000)));
  const { request, state } = arriving(many, { 'Content-Length': '12' });
  assert.deepEqual(await readWriteBody(request), { error: 'TOO_LARGE' });
  // It stopped at the limit: the rest was never read.
  assert.equal(state.pulled, 66);
  assert.equal(state.cancelled, true);
  assert.deepEqual(await readWriteBody(arriving([encoder.encode('{}')], { 'Content-Length': '9999999' }).request), { body: {} });
});

test('a letter cut in two between pieces is read whole', async () => {
  const bytes = encoder.encode('{"text":"año"}');
  const cut = bytes.indexOf(0xc3) + 1;
  assert.deepEqual(await readWriteBody(arriving([bytes.slice(0, cut), bytes.slice(cut)]).request), { body: { text: 'año' } });
});

test('a body that is missing, broken, not UTF-8 or not JSON is BAD_REQUEST', async () => {
  const bad = { error: 'BAD_REQUEST' };
  assert.deepEqual(await readWriteBody(new Request(ORIGIN, { method: 'POST' })), bad);
  assert.deepEqual(await readWriteBody(arriving([]).request), bad);
  assert.deepEqual(await readWriteBody(arriving([encoder.encode('{"a":')]).request), bad);
  assert.deepEqual(await readWriteBody(arriving([new Uint8Array([0x22, 0xff, 0x22])]).request), bad);
  assert.deepEqual(await readWriteBody(arriving([new Uint8Array([0x22, 0xc3])]).request), bad);
  assert.deepEqual(await readWriteBody(arriving([encoder.encode('{}')], {}, 'break').request), bad);
});

test('every answer is JSON that nobody keeps, and any method but POST is 405 without CORS', async () => {
  const answer = writeAnswer(409, { error: 'VERSION_CONFLICT' });
  assert.equal(answer.status, 409);
  assert.deepEqual(await answer.json(), { error: 'VERSION_CONFLICT' });
  assert.match(answer.headers.get('content-type') ?? '', /^application\/json/);
  const refused = methodNotAllowed();
  assert.equal(refused.status, 405);
  assert.equal(refused.headers.get('allow'), 'POST');
  assert.equal(await refused.text(), '');
  for (const { headers } of [answer, refused]) {
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.equal(headers.get('referrer-policy'), 'no-referrer');
    assert.deepEqual([...headers.keys()].filter((name) => name.startsWith('access-control-')), []);
  }
});
