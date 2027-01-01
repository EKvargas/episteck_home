import assert from 'node:assert/strict';
import test from 'node:test';
import { EnvelopeFactory, type DataEnvelope } from './DataEnvelope.ts';
import { inTime, laterOf } from './in-time.ts';

const never = new Promise<never>(() => {});
const answer = EnvelopeFactory.ready('there', 'LIVE');

test('an answer that is there before the limit is the answer, whatever it says', async () => {
  assert.equal(await inTime(Promise.resolve(answer), never), answer);
  const refused: DataEnvelope<string> = EnvelopeFactory.error('ACCESS_DENIED', 'LIVE');
  assert.equal(await inTime(Promise.resolve(refused), never), refused);
});

test('one that is late counts as a service that does not answer', async () => {
  const late = await inTime<string>(never, Promise.resolve());
  assert.deepEqual([late.delivery, late.errorCode, late.data], ['ERROR', 'SERVICE_UNAVAILABLE', undefined]);
});

test('the limit is over when the time has passed and the first answer is there, not before', async () => {
  let answerFirst = () => {};
  const first = new Promise<void>((resolve) => { answerFirst = resolve; });
  let isOver = false;
  const limit = laterOf(5, first).then(() => { isOver = true; });
  await new Promise((resolve) => { setTimeout(resolve, 30); });
  assert.equal(isOver, false, 'the first answer is still missing');
  answerFirst();
  await limit;

  const started = performance.now();
  await laterOf(30, Promise.resolve());
  assert.ok(performance.now() - started >= 25);
});
