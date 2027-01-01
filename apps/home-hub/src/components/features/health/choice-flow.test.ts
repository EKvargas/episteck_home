import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProfileDraft } from './choice-client.ts';
import { awaits, canCorrect, mayHaveSaved, reduce, riskOf, START, type ChoiceEvent, type ChoiceFlow } from './choice-flow.ts';
import { note } from './fill-flow.ts';

const draft = (draftId: string): ProfileDraft => ({
  draftId, before: null, after: { kind: 'STANDARD', label: null, doctor: null, dueDate: null, sections: [] },
  nutrition: { mode: 'DOCTOR', dueDate: null, hasGoal: false, hasEarlierWeight: false },
});
const A = draft('a');
const B = draft('b');
const after = (...events: ChoiceEvent[]): ChoiceFlow => events.reduce(reduce, START);
const REVIEW: ChoiceEvent[] = [{ type: 'PREPARE', request: 1 }, { type: 'DRAFTED', answerTo: 1, draft: A, message: null }];
const YES: ChoiceEvent[] = [...REVIEW, { type: 'YES', request: 2 }];
const held = (isUnsure: boolean, answerTo = 2, next: 'AGAIN' | 'CORRECT' = 'AGAIN'): ChoiceEvent => ({ type: 'HELD', answerTo, message: note('x'), isUnsure, next });
const renew = (isUnsure: boolean): ChoiceEvent => ({ type: 'RENEW', answerTo: 2, request: 3, isUnsure });

test('from the form to a saved profile', () => {
  assert.deepEqual(after(...REVIEW).step, { at: 'REVIEW', draft: A, next: 'YES' });
  assert.deepEqual(after(...YES).step, { at: 'SAVING', request: 2, draft: A });
  assert.deepEqual(after(...YES, { type: 'SAVED', answerTo: 2 }), { step: { at: 'SAVED', draft: A, isFound: false }, isUnsure: false, message: null });
});

test('a second tap asks nothing: the first question is still on its way', () => {
  assert.equal(awaits(after(...REVIEW.slice(0, 1), { type: 'PREPARE', request: 9 }), 9), false);
  assert.equal(awaits(after(...YES, { type: 'YES', request: 9 }), 9), false);
  assert.equal(awaits(after({ type: 'YES', request: 9 }), 9), false);
});

test('an answer that comes late changes nothing', () => {
  for (const late of [
    { type: 'DRAFTED', answerTo: 1, draft: B, message: null }, { type: 'SAVED', answerTo: 1 }, { type: 'FOUND', answerTo: 1, draft: B }, held(true, 1),
    { type: 'REFUSED', answerTo: 1, message: null }, { type: 'RENEW', answerTo: 1, request: 5, isUnsure: true },
  ] as ChoiceEvent[]) {
    for (const now of [after(...YES), after(...YES, { type: 'STOP' }), after(...REVIEW)]) assert.equal(reduce(now, late), now);
  }
});

test('which yes may have saved something: one that got no answer, and one that did only a part', () => {
  const half = (error: 'SERVICE_UNAVAILABLE' | 'ACCESS_DENIED') => ({ nutrition: 'SAVED', health: 'FAILED', error }) as const;
  // No answer of Salud: it may have it, also where Nutrición had nothing to change.
  for (const isNutritionNew of [true, false]) {
    assert.equal(mayHaveSaved({ error: 'SERVICE_UNAVAILABLE' }, isNutritionNew), true);
    assert.equal(mayHaveSaved(half('SERVICE_UNAVAILABLE'), isNutritionNew), true);
    assert.equal(mayHaveSaved({ nutrition: 'UNKNOWN', health: 'SAVED', error: 'SERVICE_UNAVAILABLE' }, isNutritionNew), true);
  }
  // Salud refused for certain: half done is only a yes that changed the kind or the date in Nutrición.
  assert.deepEqual([true, false].map((isNutritionNew) => mayHaveSaved(half('ACCESS_DENIED'), isNutritionNew)), [true, false]);
  for (const error of ['SESSION_INVALID', 'ACCESS_DENIED', 'NOT_FOUND', 'DRAFT_EXPIRED', 'VERSION_CONFLICT'] as const) {
    assert.equal(mayHaveSaved({ error }, true), false, error);
  }
  assert.equal(mayHaveSaved({ error: 'SERVICE_UNAVAILABLE', unchanged: true }, true), false);
});

test('what is not known stays so until a save is confirmed, whatever comes between', () => {
  const unsure = after(...YES, held(true));
  const form = reduce(unsure, { type: 'STOP' });
  assert.deepEqual(form, { ...START, isUnsure: true });
  const preparing = reduce(form, { type: 'PREPARE', request: 5 });
  const ways = [
    form, preparing, reduce(unsure, { type: 'YES', request: 3 }), after(...YES, renew(true)),
    after(...YES, renew(true), { type: 'DRAFTED', answerTo: 3, draft: B, message: null }),
    reduce(preparing, { type: 'REFUSED', answerTo: 5, message: null }), reduce(preparing, { type: 'DRAFTED', answerTo: 5, draft: B, message: null }),
  ];
  for (const flow of ways) assert.deepEqual([flow.isUnsure, riskOf(flow, false)], [true, 'UNKNOWN'], flow.step.at);
  assert.equal(reduce(reduce(unsure, { type: 'YES', request: 3 }), { type: 'SAVED', answerTo: 3 }).isUnsure, false);
  // Another person, or leaving.
  assert.equal(reduce(form, { type: 'CLEAR' }), START);
});

test('a draft that finds the profile in both ends it without a yes: after a yes, and on a page that is old', () => {
  for (const asking of [after(...YES, renew(true)), after({ type: 'PREPARE', request: 3 })]) {
    const found = reduce(asking, { type: 'FOUND', answerTo: 3, draft: B });
    assert.deepEqual(found, { step: { at: 'SAVED', draft: B, isFound: true }, isUnsure: false, message: null });
    assert.deepEqual([riskOf(found, true), canCorrect(found)], ['NONE', false]);
  }
});

test('back to the form: always, and never while a yes is on its way', () => {
  assert.equal(canCorrect(START), false);
  assert.equal(canCorrect(after(...REVIEW)), true);
  assert.equal(canCorrect(after(...YES)), false);
  for (const isUnsure of [true, false]) {
    assert.equal(canCorrect(after(...YES, held(isUnsure))), true);
    assert.equal(canCorrect(after(...YES, renew(isUnsure))), true);
  }
  assert.equal(reduce(after(...YES, held(false)), { type: 'STOP' }), START);
});

test('after a yes that did not go through: the same one again, or only the form where a retry cannot change the refusal', () => {
  for (const isUnsure of [true, false]) {
    for (const next of ['AGAIN', 'CORRECT'] as const) {
      const flow = after(...YES, held(isUnsure, 2, next));
      assert.deepEqual([flow.step, flow.isUnsure], [{ at: 'REVIEW', draft: A, next }, isUnsure]);
    }
  }
});

test('a review that is not valid any more is made again, with the old one in sight', () => {
  const renewing = after(...YES, renew(false));
  assert.deepEqual(renewing.step, { at: 'RENEWING', request: 3, draft: A });
  assert.deepEqual(reduce(renewing, { type: 'DRAFTED', answerTo: 3, draft: B, message: note('y') }).step, { at: 'REVIEW', draft: B, next: 'YES' });
  assert.equal(reduce(renewing, { type: 'REFUSED', answerTo: 3, message: note('z') }).step.at, 'FORM');
});

test('what leaving would lose', () => {
  assert.equal(riskOf(START, false), 'NONE');
  assert.equal(riskOf(START, true), 'ENTRIES');
  assert.equal(riskOf(after(...REVIEW), true), 'ENTRIES');
  assert.equal(riskOf(after(...YES), true), 'UNKNOWN');
  assert.equal(riskOf(after(...YES, held(true)), false), 'UNKNOWN');
  assert.equal(riskOf(after(...YES, held(false)), true), 'ENTRIES');
  assert.equal(riskOf(after(...YES, { type: 'SAVED', answerTo: 2 }), true), 'NONE');
});
