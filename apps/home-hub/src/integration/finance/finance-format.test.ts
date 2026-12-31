import assert from 'node:assert/strict';
import test from 'node:test';
import { age, amount, approx, isOld, percent, shortDay, signed } from './finance-format.ts';

// U+00A0 keeps an amount on one line; U+2212 is the minus sign.
const NB = '\u00a0';
const MINUS = '\u2212';

test('amount groups thousands, also four digits', () => {
  assert.equal(amount(318000, 'USD'), `3.180${NB}$`);
  assert.equal(amount(123456700, 'EUR'), `1.234.567${NB}€`);
});

test('amount shows cents only when they are not zero', () => {
  assert.deepEqual([amount(0, 'EUR'), amount(1250, 'EUR'), amount(5, 'USD')], [`0${NB}€`, `12,50${NB}€`, `0,05${NB}$`]);
  assert.equal(amount(8000, 'GBP'), `80${NB}GBP`);
});

test('amount uses the decimals of the currency', () => {
  assert.equal(amount(5000, 'JPY'), `5.000${NB}JPY`);
  assert.equal(amount(1500, 'KWD'), `1,500${NB}KWD`);
  assert.equal(amount(2000, 'BHD'), `2${NB}BHD`);
});

test('a negative amount has the minus sign, apart from the number', () => {
  assert.equal(amount(-3000, 'USD'), `${MINUS}${NB}30${NB}$`);
  assert.equal(amount(-0, 'EUR'), `0${NB}€`);
});

test('signed puts a sign on everything but zero', () => {
  assert.equal(signed(30000, 'USD'), `+${NB}300${NB}$`);
  assert.equal(signed(-9000, 'USD'), `${MINUS}${NB}90${NB}$`);
  assert.equal(signed(0, 'USD'), `0${NB}$`);
});

test('approx is in whole euros', () => {
  assert.equal(approx(1508149), `≈${NB}15.081${NB}€`);
  assert.equal(approx(1508150), `≈${NB}15.082${NB}€`);
  assert.equal(approx(-2727), `≈${NB}${MINUS}${NB}27${NB}€`);
  assert.equal(approx(-20), `≈${NB}0${NB}€`);
});

test('shortDay is the same day in every time zone', () => {
  const before = process.env.TZ;
  try {
    for (const zone of ['America/Caracas', 'Pacific/Kiritimati', 'Europe/Berlin']) {
      process.env.TZ = zone;
      assert.deepEqual(['2026-12-02', '2026-09-30', '2027-01-01'].map(shortDay), ['2 dic', '30 sept', '1 ene'], zone);
      assert.equal(age('2026-12-31', '2027-01-01'), 'desde ayer', zone);
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test('age counts calendar days', () => {
  assert.equal(age('2026-12-31', '2026-12-31'), 'desde hoy');
  assert.equal(age('2027-01-01', '2026-12-31'), 'desde hoy');
  assert.equal(age('2026-12-31', '2027-01-01'), 'desde ayer');
  assert.equal(age('2026-12-29', '2026-12-31'), 'desde hace 2 días');
  assert.equal(age('2026-12-07', '2026-12-31'), 'desde hace 24 días');
  assert.equal(age('2026-03-28', '2026-03-30'), 'desde hace 2 días');
});

test('old is more than 14 days', () => {
  assert.equal(isOld('2026-12-17', '2026-12-31'), false);
  assert.equal(isOld('2026-12-16', '2026-12-31'), true);
});

test('percent writes the decimal text in Spanish', () => {
  assert.equal(percent('0.5'), `0,5${NB}%`);
  assert.equal(percent('2'), `2${NB}%`);
  assert.equal(percent('0.05'), `0,05${NB}%`);
  assert.equal(percent('-1.9'), `${MINUS}${NB}1,9${NB}%`);
  assert.equal(percent('-0'), `0${NB}%`);
});
