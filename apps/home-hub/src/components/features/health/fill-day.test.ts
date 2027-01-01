import assert from 'node:assert/strict';
import test from 'node:test';
import type { FillRead } from '../../../integration/health/health-contract.ts';
import { dayShown, NOT_READ, whyUnread, withAnswer } from './fill-day.ts';

const read = (readAt: string) => ({ page: { readAt } as FillRead });
const [BEFORE, NOON, LATER] = ['2027-01-15T11:00:00.000Z', '2027-01-15T12:00:00.000Z', '2027-01-15T12:00:30.000Z'];
/** One read after the other, each over the page that was read at noon. */
const after = (...answers: [number, Parameters<typeof withAnswer>[2]][]) => (
  answers.reduce((shown, [number, answer]) => withAnswer(shown, number, answer, NOON), NOT_READ)
);

test('the day of the last read is on the screen, also when the answers come in another order', () => {
  for (const shown of [after([1, read(NOON)], [2, read(LATER)]), after([2, read(LATER)], [1, read(NOON)])]) {
    assert.equal(shown.page?.readAt, LATER);
  }
});

test('which read is the last one is its number and never the clock of the Hub, which may be set back', () => {
  assert.equal(after([1, read(LATER)], [2, read(BEFORE)]).page?.readAt, BEFORE);
  assert.equal(after([2, read(BEFORE)], [1, read(LATER)]).page?.readAt, BEFORE);
});

test('a read of the form itself is newer than the page it was opened with, whatever the clock says', () => {
  const given = { readAt: NOON } as FillRead;
  assert.equal(dayShown(given, NOT_READ), given);
  for (const at of [BEFORE, NOON, LATER]) {
    const { page } = read(at);
    assert.equal(dayShown(given, after([1, { page }])), page, at);
  }
});

test('between its own read and a page that came after it, the clock says which one is newer', () => {
  const own = after([1, read(LATER)]);
  const [older, newer] = [{ readAt: '2027-01-15T12:00:10.000Z' } as FillRead, { readAt: '2027-01-15T12:01:00.000Z' } as FillRead];
  assert.equal(dayShown(older, own), own.page);
  assert.equal(dayShown(newer, own), newer);
});

test('why there is no form counts until a later read brings a day, and the day before stays known', () => {
  const closed = after([1, read(NOON)], [2, { instead: 'DENIED' }]);
  assert.deepEqual([closed.instead, closed.page?.readAt], ['DENIED', NOON]);
  assert.equal(withAnswer(closed, 3, read(LATER), NOON).instead, null);
});

test('an older answer neither takes the form away nor brings it back', () => {
  assert.equal(after([2, read(LATER)], [1, { instead: 'SESSION' }]).instead, null);
  assert.equal(after([2, { instead: 'VIEW_ONLY' }], [1, read(NOON)]).instead, 'VIEW_ONLY');
});

test('a read without a day changes neither the day nor whether there is a form, and its reason is kept', () => {
  const shown = after([1, read(NOON)], [2, { unread: 'INVALID' }]);
  assert.deepEqual([shown.page?.readAt, shown.instead, whyUnread(shown, 2)], [NOON, null, 'INVALID']);
  assert.equal(after([1, { instead: 'DENIED' }], [2, { unread: 'UNAVAILABLE' }]).instead, 'DENIED');
});

test('the reason is the one of the last read that failed; one that never came is a service that does not answer', () => {
  assert.equal(whyUnread(NOT_READ, 1), 'UNAVAILABLE');
  assert.equal(whyUnread(after([1, { unread: 'INVALID' }]), 2), 'UNAVAILABLE');
  assert.equal(whyUnread(after([2, { unread: 'NOT_SET_UP' }], [1, { unread: 'INVALID' }]), 2), 'NOT_SET_UP');
});
