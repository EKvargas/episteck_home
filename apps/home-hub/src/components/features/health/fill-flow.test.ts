import assert from 'node:assert/strict';
import test from 'node:test';
import type { HealthDraft } from '../../../integration/health/health-contract.ts';
import { awaits, isIdle, note, reduce, riskOf, START, type Flow, type FlowEvent } from './fill-flow.ts';

const draftOf = (draftId: string, changes = 1) => (
  { draftId, key: '2027-01-15', changes: Array.from({ length: changes }, () => ({})), alerts: [], totals: {} } as unknown as HealthDraft
);
const FIRST = draftOf('first');
const SECOND = draftOf('second');
const LOST = note('No se sabe.');
/** Every state on the way, in order. */
const walk = (...events: FlowEvent[]): Flow[] => events.reduce<Flow[]>((all, event) => [...all, reduce(all.at(-1)!, event)], [START]);
const after = (...events: FlowEvent[]): Flow => walk(...events).at(-1)!;
const PREPARE: FlowEvent = { type: 'PREPARE', request: 1 };
const DRAFTED: FlowEvent = { type: 'DRAFTED', answerTo: 1, draft: FIRST };
const YES: FlowEvent = { type: 'YES', request: 2 };
const STOP: FlowEvent = { type: 'STOP' };

test('from the entries to a saved day', () => {
  const steps = walk(PREPARE, DRAFTED, YES, { type: 'SAVED', answerTo: 2 }).map(({ step }) => step.at);
  assert.deepEqual(steps, ['ENTRY', 'PREPARING', 'REVIEW', 'SAVING', 'SAVED']);
});

test('a second tap sends nothing: only the first request is waited for', () => {
  const prepared = after(PREPARE, { type: 'PREPARE', request: 2 });
  assert.deepEqual([awaits(prepared, 1), awaits(prepared, 2)], [true, false]);
  const saving = after(PREPARE, DRAFTED, YES, { type: 'YES', request: 3 });
  assert.deepEqual([awaits(saving, 2), awaits(saving, 3)], [true, false]);
  assert.equal(after({ type: 'YES', request: 1 }).step.at, 'ENTRY', 'there is no yes without a review');
  assert.equal(after(PREPARE, DRAFTED, YES, { type: 'SAVED', answerTo: 2 }, { type: 'YES', request: 4 }).step.at, 'SAVED');
});

test('whatever ends the attempt, its answer changes nothing: a review, a refusal, a yes, a yes without an answer', () => {
  const late: [FlowEvent[], FlowEvent][] = [
    [[PREPARE], DRAFTED],
    [[PREPARE], { type: 'REFUSED', answerTo: 1, message: LOST }],
    [[PREPARE, DRAFTED, YES], { type: 'SAVED', answerTo: 2 }],
    [[PREPARE, DRAFTED, YES], { type: 'REFUSED', answerTo: 2, message: null }],
    [[PREPARE, DRAFTED, YES], { type: 'HELD', answerTo: 2, message: LOST, isUnknown: true }],
  ];
  for (const [before, answer] of late) {
    assert.deepEqual(after(...before, STOP, answer), START, answer.type);
    // The form that is there now has asked something itself.
    const newer = after(...before, STOP, { type: 'PREPARE', request: 9 });
    assert.equal(reduce(newer, answer), newer, `${answer.type}, with a newer question`);
  }
});

test('an expired review is made again with the old one in sight, and has to be looked at again', () => {
  const renewing = after(PREPARE, DRAFTED, YES, { type: 'PREPARE', request: 3 });
  assert.deepEqual(renewing.step, { at: 'RENEWING', request: 3, draft: FIRST });
  const again = reduce(renewing, { type: 'DRAFTED', answerTo: 3, draft: SECOND });
  assert.deepEqual(again.step, { at: 'REVIEW', draft: SECOND });
  assert.match(again.message!.text, /^La revisión caducó/);
  assert.equal(after(PREPARE, DRAFTED).message, null, 'the first one says nothing');
});

test('"Corregir" while an expired review is made again is the last word', () => {
  assert.deepEqual(after(PREPARE, DRAFTED, YES, { type: 'PREPARE', request: 3 }, STOP, { type: 'DRAFTED', answerTo: 3, draft: SECOND }), START);
});

test('a proposal without a change is no review', () => {
  const flow = after(PREPARE, { type: 'DRAFTED', answerTo: 1, draft: draftOf('same', 0) });
  assert.equal(flow.step.at, 'ENTRY');
  assert.equal(flow.message!.text, 'No hay nada nuevo que guardar.');
});

test('a yes without an answer stays unknown until an answer settles it', () => {
  const unknown = after(PREPARE, DRAFTED, YES, { type: 'HELD', answerTo: 2, message: LOST, isUnknown: true });
  assert.deepEqual(unknown.step, { at: 'UNKNOWN', draft: FIRST });
  assert.equal(unknown.message, LOST);
  const again = reduce(unknown, { type: 'YES', request: 3 });
  assert.deepEqual([again.step, again.message], [{ at: 'SAVING', request: 3, draft: FIRST, isAgain: true }, null]);
  // An ended session says nothing about the first yes.
  assert.equal(reduce(again, { type: 'HELD', answerTo: 3, message: LOST, isUnknown: false }).step.at, 'UNKNOWN');
  assert.equal(after(PREPARE, DRAFTED, YES, { type: 'HELD', answerTo: 2, message: LOST, isUnknown: false }).step.at, 'REVIEW');
  assert.equal(reduce(again, { type: 'REFUSED', answerTo: 3, message: null }).step.at, 'ENTRY');
});

test('what is refused is named until something is changed or asked again', () => {
  const refused = { tab: 'WATER', field: 'water.closing_ml', text: 'No se aceptó.' } as const;
  const flow = after(PREPARE, { type: 'REFUSED', answerTo: 1, message: LOST, refused });
  assert.deepEqual([flow.message, flow.refused], [LOST, refused]);
  assert.deepEqual(reduce(flow, STOP), START);
  assert.equal(reduce(flow, { type: 'PREPARE', request: 2 }).refused, null);
  assert.deepEqual(after({ type: 'SAY', message: LOST }).message, LOST);
});

test('the day is read again only while nobody looks at a review and no answer is awaited', () => {
  const idle = walk(PREPARE, DRAFTED, YES, { type: 'HELD', answerTo: 2, message: LOST, isUnknown: true }, STOP).map(isIdle);
  assert.deepEqual(idle, [true, false, false, false, false, true]);
  assert.equal(isIdle(after(PREPARE, { type: 'REFUSED', answerTo: 1, message: LOST })), true);
});

test('leaving loses the entries, or the answer to a yes, or nothing', () => {
  const flows = walk(PREPARE, DRAFTED, YES, { type: 'SAVED', answerTo: 2 });
  assert.deepEqual(flows.map((flow) => riskOf(flow, true)), ['ENTRIES', 'ENTRIES', 'ENTRIES', 'UNKNOWN', 'NONE']);
  assert.equal(riskOf(after(PREPARE, DRAFTED, YES, { type: 'HELD', answerTo: 2, message: LOST, isUnknown: true }), true), 'UNKNOWN');
  assert.equal(riskOf(START, false), 'NONE');
});
