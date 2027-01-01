import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { DayView, HealthSummary } from '../../../integration/health/health-contract.ts';
import { parseDay, parseSummary } from '../../../integration/health/health-parsers.ts';
import type { DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { fillShown, readFill, type FillReads } from './fill-page.ts';

const { care, standard } = JSON.parse(readFileSync(new URL('../../../../test-support/health-fixture.json', import.meta.url), 'utf8'));
const NOW = new Date('2027-01-15T19:20:00Z');
const YESTERDAY = '2027-01-14';
const ready = <T>(data: T | null): DataEnvelope<T> => {
  assert.ok(data);
  return { delivery: 'READY', authorization: 'GRANTED', freshness: 'FRESH', environment: 'LIVE', data };
};
const failed = <T>(errorCode: DataEnvelope<T>['errorCode']): DataEnvelope<T> => (
  { delivery: 'ERROR', authorization: 'INDETERMINATE', freshness: 'UNKNOWN', environment: 'LIVE', errorCode }
);
const summaryWith = (more: object = {}) => ready<HealthSummary>(parseSummary({ ...care.summary, ...more }));
const dayOf = (date: string) => ready<DayView>(parseDay({ ...care.day, date }));
const shown = (reads: Partial<FillReads>) => fillShown({ summary: summaryWith(), day: null, date: null, ...reads }, NOW);

test('today needs one read, a day before today one more', async () => {
  const asked: string[] = [];
  const source = {
    summary: async () => { asked.push('summary'); return summaryWith(); },
    day: async (date: string) => { asked.push(date); return dayOf(date); },
  };
  for (const day of [undefined, null, '', '2027-02-30', ['2027-01-14'], 7]) {
    assert.deepEqual([(await readFill(day, NOW, source)).date, asked.splice(0)], [null, ['summary']], String(day));
  }
  assert.equal((await readFill(YESTERDAY, NOW, source)).date, YESTERDAY);
  assert.deepEqual(asked, ['summary', YESTERDAY]);
});

test('the form gets the day, and of the record only what it shows or sends', () => {
  const one = shown({});
  assert.ok('page' in one);
  assert.equal(one.kind, 'TODAY');
  assert.deepEqual(Object.keys(one.page).sort(), ['facts', 'readAt', 'sections', 'settings', 'view']);
  assert.deepEqual(one.page.view, summaryWith().data?.today);
  assert.deepEqual(Object.keys(one.page.settings).sort(), ['momentTimes', 'timezone', 'urineBottleMl', 'waterBottleMl']);
  assert.deepEqual(Object.keys(one.page.facts.targets?.payload ?? {}).sort(), ['doctorPhone', 'emergencyPhone']);
  assert.deepEqual([one.page.facts.today, one.page.facts.profile], [{ date: '2027-01-15' }, { doctor: 'el médico de cabecera' }]);
  assert.equal(one.page.readAt, NOW.toISOString());
});

test('a day before today is shown as that day; one that is no longer before today is today', () => {
  const past = shown({ date: YESTERDAY, day: dayOf(YESTERDAY) });
  assert.ok('page' in past);
  assert.deepEqual([past.kind, past.page.view.date], ['PAST_DAY', YESTERDAY]);
  const same = shown({ date: '2027-01-15', day: dayOf('2027-01-15') });
  assert.ok('page' in same);
  assert.deepEqual([same.kind, same.page.view.date], ['TODAY', '2027-01-15']);
});

test('without a day to fill it says why, and never gives half of one', () => {
  for (const [reads, kind] of [
    [{ summary: summaryWith({ may_write: false }) }, 'VIEW_ONLY'],
    // Whoever may only look is told so, also when the day could not be read.
    [{ summary: summaryWith({ may_write: false }), date: YESTERDAY, day: failed<DayView>('SERVICE_UNAVAILABLE') }, 'VIEW_ONLY'],
    [{ summary: failed<HealthSummary>('ACCESS_DENIED') }, 'DENIED'],
    [{ summary: failed<HealthSummary>('SESSION_INVALID') }, 'SESSION'],
    [{ summary: failed<HealthSummary>('INVALID_RESPONSE') }, 'INVALID'],
    [{ summary: failed<HealthSummary>('SERVICE_UNAVAILABLE') }, 'UNAVAILABLE'],
    [{ date: YESTERDAY, day: failed<DayView>('SERVICE_UNAVAILABLE') }, 'UNAVAILABLE'],
    [{ date: YESTERDAY, day: failed<DayView>('ACCESS_DENIED') }, 'DENIED'],
    [{ summary: summaryWith({ settings: null, today: null }) }, 'NOT_SET_UP'],
  ] as [Partial<FillReads>, string][]) {
    assert.deepEqual(shown(reads), { kind }, kind);
  }
});

test('a person without a doctor and without limits has a form too', () => {
  const one = fillShown({ summary: ready<HealthSummary>(parseSummary(standard.summary)), day: null, date: null }, NOW);
  assert.ok('page' in one);
  assert.deepEqual(one.page.sections, []);
});
