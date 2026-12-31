import assert from 'node:assert/strict';
import test from 'node:test';
import { fullDashboard } from '../../../../test-support/finance-fixtures.mjs';
import { approx } from '../../../integration/finance/finance-format.ts';
import { parseFinanceDashboard, type Account, type DebtRow, type FinanceDashboard, type HeldMoney, type SpendingMonth } from '../../../integration/finance/finance-contract.ts';
import {
  accountState, barShares, debtLine, firstLabelAt, hasModifier, helpAmounts, helpShares, inAccountsText, largestFirst, moveLine,
  noneOwed, ownAndMarket, paceLines, parseTab, peopleText, periodView, potsNote, staleRateText, trendRange, unvaluedText, updatedText,
  wholeEuros,
} from './finance-view.ts';

const NB = '\u00a0';
const TODAY = '2026-11-20';

const full = (): FinanceDashboard => {
  const parsed = parseFinanceDashboard(fullDashboard());
  assert.ok(parsed);
  return parsed;
};

const month = (name: string, over: Partial<SpendingMonth> = {}): SpendingMonth => ({
  month: name, from: `${name}-01`, to: `${name}-30`, ownEurMinor: 0, helpEurMinor: 0, totalEurMinor: 0, incomeEurMinor: 0,
  netEurMinor: 0, unvalued: [], byCurrency: [], daily: [], incompleteReasons: [], ...over,
});

test('parseTab knows the five tabs; anything else opens the summary', () => {
  assert.deepEqual(['resumen', 'deudas', 'potes', 'gastos', 'cuentas'].map(parseTab),
    ['resumen', 'deudas', 'potes', 'gastos', 'cuentas']);
  for (const value of [undefined, null, '', 'Deudas', 'toString', 3, ['deudas'], ['deudas', 'gastos'], {}]) {
    assert.equal(parseTab(value), 'resumen');
  }
});

test('three months: every figure is the sum of the three, and there is nothing to compare with', () => {
  const { spending } = full();
  const view = periodView(spending, 'three');
  assert.deepEqual(view.months, spending);
  assert.equal(view.ownEurMinor, 106640 + 107573 + 106640);
  assert.equal(view.helpEurMinor, 7364 + 6303);
  assert.equal(view.totalEurMinor, 114004 + 113876 + 106640);
  assert.equal(view.incomeEurMinor, 960000);
  assert.equal(view.netEurMinor, 205996 + 206124 + 213360);
  assert.equal(view.previous, null);
});

test('three months: a reason or a currency is named once', () => {
  const view = periodView([
    month('2026-11', { incompleteReasons: ['in_progress', 'account_stale'], unvalued: ['VES'] }),
    month('2026-10', { incompleteReasons: ['account_stale'], unvalued: ['VES', 'GBP'] }),
    month('2026-09'),
  ], 'three');
  assert.deepEqual(view.incompleteReasons, ['in_progress', 'account_stale']);
  assert.deepEqual(view.unvalued, ['VES', 'GBP']);
});

test('this month and the previous one are compared with the month before each', () => {
  const months = [month('2026-11', { totalEurMinor: 3 }), month('2026-10', { totalEurMinor: 2 }), month('2026-09')];
  const now = periodView(months, 'this');
  assert.deepEqual([now.months[0].month, now.previous?.month, now.totalEurMinor], ['2026-11', '2026-10', 3]);
  const before = periodView(months, 'previous');
  assert.deepEqual([before.months[0].month, before.previous?.month, before.totalEurMinor], ['2026-10', '2026-09', 2]);
});

test('a month whose data starts late is not compared with', () => {
  assert.equal(periodView(full().spending, 'previous').previous, null);
});

test('trendRange: the last 31 days, or fewer', () => {
  const days = Array.from({ length: 40 }, (_, i) => ({ day: `d${i}`, eurMinor: i, complete: true }));
  const last = trendRange(days, 'month');
  assert.deepEqual([last.length, last[0].day, last[30].day], [31, 'd9', 'd39']);
  assert.deepEqual(trendRange(days, 'all'), days);
  assert.deepEqual(trendRange(days.slice(0, 5), 'month'), days.slice(0, 5));
  assert.deepEqual(trendRange([], 'month'), []);
});

test('the pace lines have one place per day of the longer month', () => {
  const current = month('2026-11', { daily: [{ day: '2026-11-01', totalEurMinor: 5 }, { day: '2026-11-02', totalEurMinor: 9 }] });
  const previous = month('2026-10', { to: '2026-10-31', daily: [{ day: '2026-10-31', totalEurMinor: 7 }] });
  const lines = paceLines(current, previous);
  assert.equal(lines.days.length, 31);
  assert.deepEqual([lines.days[0], lines.days[30]], ['Día 1', 'Día 31']);
  assert.deepEqual(lines.current.slice(0, 3), [5, 9, null]);
  assert.deepEqual([lines.previous?.length, lines.previous?.[0], lines.previous?.[30]], [31, null, 7]);
  const alone = paceLines(current, null);
  assert.deepEqual([alone.days.length, alone.previous], [30, null]);
});

test('own rates and the market, with a gap where there is no quote', () => {
  const lines = ownAndMarket(full().rates.exchanges);
  assert.deepEqual(lines, { days: ['8 oct', '13 nov', '16 nov'], own: [38.13, 51, 54.29], market: [null, 52, null] });
});

test('updatedText: the day against the payload, the time in the zone of the reader', () => {
  const at = '2026-11-20T18:23:00+00:00';
  assert.equal(updatedText(at, TODAY, 'Europe/Berlin'), 'Actualizado hoy, 19:23');
  assert.equal(updatedText(at, TODAY, 'America/Caracas'), 'Actualizado hoy, 14:23');
  assert.equal(updatedText(at, TODAY, 'Pacific/Kiritimati'), 'Actualizado hoy, 08:23');
  assert.equal(updatedText(at, '2026-11-21', 'Europe/Berlin'), 'Actualizado ayer, 19:23');
  assert.equal(updatedText(at, '2026-12-05', 'Europe/Berlin'), 'Actualizado el 20 nov');
  assert.equal(updatedText(null, TODAY, 'Europe/Berlin'), null);
});

test('largestFirst: one sum per currency, by value in euros', () => {
  assert.deepEqual(largestFirst([
    { currency: 'EUR', amountMinor: 4600, eurMinor: 4600 }, { currency: 'USD', amountMinor: 71000, eurMinor: 64545 },
    { currency: 'EUR', amountMinor: 2500, eurMinor: 2500 }, { currency: 'VES', amountMinor: 900, eurMinor: null },
    { currency: 'GBP', amountMinor: null, eurMinor: null },
  ]), [`710${NB}$`, `71${NB}€`, `9${NB}VES`]);
  assert.deepEqual(largestFirst([]), []);
});

test('peopleText counts a person with two currencies once', () => {
  assert.equal(peopleText(full().debts.owedToMe), '2 personas');
  assert.equal(peopleText(full().debts.iOwe.slice(0, 1)), '1 persona');
});

test('barShares: against the largest value in euros; without one there is no bar', () => {
  assert.deepEqual(barShares([80, 20, null, 0]), [100, 25, null, 0]);
  assert.deepEqual(barShares([0, null]), [0, null]);
  assert.deepEqual(barShares([]), []);
});

const debt = (over: Partial<DebtRow> = {}): DebtRow => ({
  label: 'Familiar A', currency: 'USD', totalMinor: 0, eurMinor: null,
  exchanges: { amountMinor: 0, count: 0, oldestOn: null }, other: [], ...over,
});
const other = (over: Partial<DebtRow['other'][number]> = {}) => ({
  ref: 'D1', leftMinor: 15000, startedOn: '2026-11-18', monthlyMinor: null, endsOn: null, note: null, ...over,
});

test('debtLine: exchanges only', () => {
  const line = (count: number, oldestOn: string | null) =>
    debtLine(debt({ totalMinor: 100, exchanges: { amountMinor: 100, count, oldestOn } }), TODAY);
  assert.deepEqual(line(1, '2026-10-30'), { text: '1 cambio, desde hace 21 días', caution: true });
  assert.deepEqual(line(2, '2026-11-06'), { text: '2 cambios, desde hace 14 días', caution: false });
  assert.deepEqual(line(0, '2026-11-20'), { text: 'Saldo inicial, desde hoy', caution: false });
  assert.deepEqual(line(1, null), { text: '1 cambio', caution: false });
});

test('debtLine: other debts only, from the oldest', () => {
  assert.deepEqual(debtLine(debt({ totalMinor: 30000, other: [other(), other({ startedOn: '2026-10-15' })] }), TODAY),
    { text: 'Aparte, desde hace 36 días', caution: true });
  assert.deepEqual(debtLine(debt({ totalMinor: 15000, other: [other()] }), TODAY),
    { text: 'Aparte, desde hace 2 días', caution: false });
});

test('debtLine: both kinds, and the age as soon as it is old', () => {
  const both = (oldestOn: string) => debtLine(debt({
    totalMinor: 42000, exchanges: { amountMinor: 27000, count: 2, oldestOn }, other: [other()],
  }), TODAY);
  assert.deepEqual(both('2026-11-15'), { text: `270${NB}$ de cambios, 150${NB}$ aparte`, caution: false });
  assert.deepEqual(both('2026-10-08'), { text: `270${NB}$ de cambios, 150${NB}$ aparte, desde hace 43 días`, caution: true });
});

test('debtLine: a debt paid by the month shows its plan, not its age, until the plan is over', () => {
  const plan = other({ startedOn: '2025-01-01', monthlyMinor: 9000, endsOn: '2029-03-01' });
  const line = (debts: DebtRow['other']) => debtLine(debt({ currency: 'EUR', totalMinor: 99000, other: debts }), TODAY);
  assert.deepEqual(line([plan]), { text: `90${NB}€ al mes, hasta mar 2029`, caution: false });
  assert.deepEqual(line([{ ...plan, endsOn: null }]), { text: `90${NB}€ al mes`, caution: false });
  assert.deepEqual(line([plan, { ...plan, monthlyMinor: 5000, endsOn: '2029-06-30' }]),
    { text: `140${NB}€ al mes, hasta jun 2029`, caution: false });
  assert.deepEqual(line([{ ...plan, startedOn: '2026-10-01', endsOn: '2026-11-01' }]),
    { text: 'Aparte, desde hace 50 días', caution: true });
});

const held = (over: Partial<HeldMoney> = {}): HeldMoney => ({
  label: 'Pote P', kind: 'POT', currency: 'USD', amountMinor: 1000, eurMinor: 900, place: 'Banco Uno', subtracted: true,
  reason: null, ...over,
});

test('potsNote says whether the pots are taken off the total', () => {
  const kept = held({ label: 'Pote Q', subtracted: false, reason: 'unknown_balance', amountMinor: null, place: null });
  assert.equal(potsNote([held()]), 'Ya está restado de «Lo que tienes».');
  assert.equal(potsNote([kept]), 'Todavía no está restado de «Lo que tienes».');
  assert.equal(potsNote([held(), kept, { ...kept, label: 'Pote R' }]), 'Ya está restado de «Lo que tienes», salvo Pote Q y Pote R.');
  // Money in cash, or in an account the total leaves out, was never in the total.
  const outside = [
    held({ place: 'CASH_ABROAD', subtracted: false, reason: 'cash_abroad' }), held({ subtracted: false, reason: 'unknown_place' }),
  ];
  assert.equal(potsNote(outside), 'No está en «Lo que tienes».');
  assert.equal(potsNote([held(), ...outside]), 'Ya está restado de «Lo que tienes».');
  // Nothing of anyone else's: an empty pot, an advanced one, a personal credit.
  assert.equal(potsNote([
    held({ amountMinor: 0 }), held({ amountMinor: -3000, subtracted: false, reason: 'advanced' }), held({ kind: 'PREPAYMENT' }),
  ]), null);
});

test('inAccountsText: what the accounts hold and how much of it is not yours', () => {
  const have = full().have;
  assert.equal(inAccountsText(have), `En tus cuentas hay ≈${NB}7.955${NB}€. De eso, 895${NB}$ son de otros.`);
  const pots = { ...have, held: have.held.filter((row) => row.kind === 'POT') };
  assert.equal(inAccountsText(pots), `En tus cuentas hay ≈${NB}7.955${NB}€. De eso, 845${NB}$ son de los potes.`);
  assert.equal(inAccountsText({ ...have, held: [] }), null);
  assert.equal(inAccountsText({ ...have, inAccountsEurMinor: null }), null);
});

const account = (over: Partial<Account> = {}): Account => ({
  name: 'Banco Uno', currency: 'EUR', type: 'CURRENT', amountMinor: 100, eurMinor: 100, asOf: '2026-11-20T06:00:00+00:00',
  status: 'FRESH', stale: false, ...over,
});

test('accountState: when the balance was read, in caution when the bank stopped answering', () => {
  assert.deepEqual(accountState(account(), TODAY), { text: 'Hoy', caution: false });
  assert.deepEqual(accountState(account({ asOf: '2026-11-19T23:59:00+00:00' }), TODAY), { text: 'Ayer', caution: false });
  assert.deepEqual(accountState(account({ asOf: '2026-11-17T06:00:00+00:00' }), TODAY), { text: 'El 17 nov', caution: false });
  assert.deepEqual(accountState(account({ asOf: '2026-11-02T06:00:00+00:00', status: 'STALE', stale: true }), TODAY),
    { text: 'Sin conexión desde el 2 nov', caution: true });
  assert.deepEqual(accountState(account({ asOf: null, amountMinor: null, status: 'NO_DATA' }), TODAY),
    { text: 'Todavía no ha mandado datos', caution: true });
});

test('moveLine: what, day and sign of a move in a pot', () => {
  const move = { on: '2026-11-18', kind: 'OUT' as const, amountMinor: 3000, what: 'Gasto P', ref: 'W1' };
  assert.deepEqual(moveLine(move, 'USD'), { what: 'Gasto P', when: '18 nov', amount: `−${NB}30${NB}$` });
  assert.deepEqual(moveLine({ ...move, ref: 'C99' }, 'USD').when, '18 nov, cambio C99');
  assert.deepEqual(moveLine({ ...move, what: null }, 'USD').what, 'Salida');
  assert.deepEqual(moveLine({ ...move, what: null, kind: 'IN' }, 'USD'), { what: 'Depósito', when: '18 nov', amount: `+${NB}30${NB}$` });
  assert.deepEqual(moveLine({ ...move, what: null, kind: 'START', amountMinor: -500 }, 'USD'),
    { what: 'Saldo inicial', when: '18 nov', amount: `−${NB}5${NB}$` });
  assert.deepEqual(moveLine({ ...move, what: null, kind: 'OTHER' }, 'USD'), { what: 'Movimiento', when: '18 nov', amount: `30${NB}$` });
});

test('unvaluedText names the currencies without a rate', () => {
  assert.equal(unvaluedText(['VES', 'GBP']), 'Sin contar lo que está en VES y GBP: no hay tasa para pasarlo a euros.');
  assert.equal(unvaluedText([]), null);
});

test('firstLabelAt: the first value is written where it cannot be taken for another point', () => {
  const at = (...ys: (number | null)[]) => firstLabelAt(ys.map((y, i) => ({ x: 8 + i * 10, y })), 60, 160);
  // A quiet line: over it, or under it when it rises.
  assert.deepEqual(at(100, 100, 100, 100, 100, 100, 100, 100), { x: 8, y: 92 });
  assert.deepEqual(at(100, 99, 96, 92, 88, 84, 80, 76), { x: 8, y: 118 });
  // Close to the axis there is no room under it.
  assert.deepEqual(at(150, 149, 147, 145, 143, 141, 139, 137), { x: 8, y: 131 });
  // The line leaves at once: beside the first point, not on the peak it jumps to.
  assert.deepEqual(at(150, 30, 32, 34, 36, 38, 40, 42), { x: 20, y: 155 });
  // It leaves and comes back: nowhere is clear, so the value is only in the value box.
  assert.equal(at(150, 30, 150, 30, 150, 30, 150, 30), null);
  // A long stretch counts where it passes, not only at its ends.
  assert.deepEqual(firstLabelAt([{ x: 8, y: 100 }, { x: 288, y: 20 }], 60, 160), { x: 8, y: 118 });
  assert.deepEqual(firstLabelAt([{ x: 8, y: 100 }], 60, 160), { x: 8, y: 92 });
  assert.equal(at(null, 100), null);
});

test('wholeEuros rounds as approx does, so a figure reads the same on every tab', () => {
  assert.equal(wholeEuros(-12350), `−${NB}124${NB}€`);
  for (const minor of [-12351, -12350, -12349, -150, -50, -49, 0, 49, 50, 150, 12349, 12350, 123456789]) {
    assert.equal(`≈${NB}${wholeEuros(minor)}`, approx(minor), String(minor));
  }
});

test('helpAmounts: help without a value in euros says its own amounts, never zero euros', () => {
  const help = (eurMinor: number, ...byCurrency: [string, number][]) =>
    helpAmounts({ label: 'Familiar A', eurMinor, byCurrency: byCurrency.map(([currency, amountMinor]) => ({ currency, amountMinor })) });
  assert.deepEqual(help(7364, ['EUR', 4000], ['USD', 3900]), [`≈${NB}74${NB}€`]);
  assert.deepEqual(help(0, ['VES', 61000]), [`610${NB}VES`]);
  // By the amount and not by its minor units: a yen has none.
  assert.deepEqual(help(0, ['JPY', 700], ['VES', 61000], ['GBP', 80000]), [`800${NB}GBP`, `700${NB}JPY`, `610${NB}VES`]);
  assert.deepEqual(help(0, ['EUR', 0], ['VES', 61000]), [`610${NB}VES`]);
  assert.deepEqual(help(0, ['EUR', 0]), [`≈${NB}0${NB}€`]);
  assert.deepEqual(help(0), [`≈${NB}0${NB}€`]);
});

test('helpShares: help without a value in euros has no bar', () => {
  const people = [
    { label: 'Familiar A', eurMinor: 8000, byCurrency: [] },
    { label: 'Familiar B', eurMinor: 0, byCurrency: [{ currency: 'VES', amountMinor: 61000 }] },
  ];
  assert.deepEqual(helpShares(people), [100, null]);
  assert.deepEqual(helpShares([people[1]]), [null]);
});

test('noneOwed: a share still to fix is owed too', () => {
  assert.deepEqual(noneOwed([]), { summary: 'Nadie te debe nada', debts: 'Nadie te debe nada' });
  assert.deepEqual(noneOwed([{ exchangeRef: 'C99', counterparty: 'Familiar A' }]), { summary: 'Falta fijar lo que te deben', debts: null });
});

test('staleRateText: the day of an old rate, and nothing about a current one', () => {
  const { have } = full();
  assert.equal(staleRateText({ ...have, staleRates: true, rateDate: '2026-11-12' }), 'Pasado a euros con la tasa del 12 nov.');
  assert.equal(staleRateText({ ...have, staleRates: false, rateDate: '2026-11-12' }), null);
  assert.equal(staleRateText({ ...have, staleRates: true, rateDate: null }), null);
});

test('hasModifier: a key with Alt, Ctrl, Meta or Shift belongs to the browser', () => {
  const plain = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
  assert.equal(hasModifier(plain), false);
  for (const key of Object.keys(plain)) assert.equal(hasModifier({ ...plain, [key]: true }), true, key);
});
