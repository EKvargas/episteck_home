import assert from 'node:assert/strict';
import test from 'node:test';
import { aheadDashboard, fullDashboard, savingsPotDashboard } from '../../../../test-support/finance-fixtures.mjs';
import { approx } from '../../../integration/finance/finance-format.ts';
import {
  parseFinanceDashboard, type Account, type DebtRow, type FinanceDashboard, type HeldMoney, type OpenItem, type Pot, type SpendingMonth,
  type TripGroup, type TripMissing,
} from '../../../integration/finance/finance-contract.ts';
import {
  accountState, barShares, connectionsFirst, debtLine, debtSums, firstLabelAt, hasModifier, helpAmounts, helpShares, inAccountsText,
  largestFirst, moveLine, noneOwed, noPotsText, ownAndMarket, paceLines, parseTab, peopleText, periodView, potCards, potsNote, potSums,
  shortText, spendingCards, staleRateText, trendRange, tripMissingText, tripRows, unvaluedText, updatedText, wholeEuros,
} from './finance-view.ts';

const NB = '\u00a0';
const TODAY = '2026-11-20';

const parse = (body: unknown): FinanceDashboard => {
  const parsed = parseFinanceDashboard(body);
  assert.ok(parsed);
  return parsed;
};
const full = () => parse(fullDashboard());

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

test('debtSums: one sum per currency over everybody, the largest in euros first', () => {
  const { debts } = full();
  assert.deepEqual(debtSums(debts.owedToMe), [`710${NB}$`, `71${NB}€`]);
  assert.deepEqual(debtSums(debts.iOwe), [`300${NB}€`, `110${NB}$`]);
  assert.deepEqual(debtSums([debt({ totalMinor: 90000 }), debt({ currency: 'EUR', totalMinor: 100, eurMinor: 100 })]), [`1${NB}€`, `900${NB}$`]);
  assert.deepEqual(debtSums([]), []);
});

test('potSums: what the pots hold; no person, no empty or advanced pot and no unknown balance', () => {
  // Fondo F 845 $, Pote P 40 € and 30 $ advanced, Pote Q unknown, and 50 $ that Familiar B paid ahead.
  assert.deepEqual(potSums(full().have.held), [`845${NB}$`, `40${NB}€`]);
  assert.deepEqual(potSums(parse(aheadDashboard()).have.held), []);
  assert.deepEqual(potSums([held({ amountMinor: 0 }), held({ amountMinor: -3000 }), held({ amountMinor: null })]), []);
  assert.deepEqual(potSums([held(), held({ label: 'Pote Q', amountMinor: 2000, subtracted: false, reason: 'cash_abroad' })]), [`30${NB}$`]);
});

const valued = (name: string, eurMinor: number | null) => ({ name, eurMinor }) as Account;
/** Banco Uno counts in the total; Banco Tres is an account without a value in euros. */
const haveOf = (rows: HeldMoney[], over: Partial<FinanceDashboard['have']> = {}) =>
  ({ totalEurMinor: 100000, accounts: [valued('Banco Uno', 100000), valued('Banco Tres', null)], held: rows, ...over }) as FinanceDashboard['have'];

test('potsNote says whether the pots are taken off the total', () => {
  const potsNoteOf = (rows: HeldMoney[], over: Partial<FinanceDashboard['have']> = {}) => potsNote(haveOf(rows, over));
  const kept = held({ label: 'Pote Q', subtracted: false, reason: 'unknown_balance', amountMinor: null, place: null });
  assert.equal(potsNoteOf([held()]), 'Ya está restado de «Lo que tienes».');
  assert.equal(potsNoteOf([kept]), 'Todavía no está restado de «Lo que tienes».');
  assert.equal(potsNoteOf([held(), kept, { ...kept, label: 'Pote R' }]), 'Ya está restado de «Lo que tienes», salvo Pote Q y Pote R.');
  // Money in cash, or in an account the total leaves out, was never in the total.
  const outside = [
    held({ place: 'CASH_ABROAD', subtracted: false, reason: 'cash_abroad' }), held({ subtracted: false, reason: 'unknown_place' }),
  ];
  assert.equal(potsNoteOf(outside), 'No está en «Lo que tienes».');
  assert.equal(potsNoteOf([held(), ...outside]), 'Ya está restado de «Lo que tienes».');
  // Nothing of anyone else's: an empty pot, an advanced one, a personal credit.
  assert.equal(potsNoteOf([
    held({ amountMinor: 0 }), held({ amountMinor: -3000, subtracted: false, reason: 'advanced' }), held({ kind: 'PREPAYMENT' }),
  ]), null);
  // Also when nobody has said how much is there: the place is enough.
  for (const place of ['CASH_ABROAD', 'Banco Tres']) {
    assert.equal(potsNoteOf([{ ...kept, place }]), 'No está en «Lo que tienes».', place);
    assert.equal(potsNoteOf([held(), { ...kept, place }]), 'Ya está restado de «Lo que tienes».', place);
  }
  // Two accounts called Banco Uno and only one of them in the total: nothing to say that could be false.
  const twins = { accounts: [valued('Banco Uno', 100000), valued('Banco Uno', null)] };
  const either = { ...kept, place: 'Banco Uno' };
  assert.equal(potsNoteOf([either], twins), null);
  assert.equal(potsNoteOf([held(), either], twins), 'Ya está restado de «Lo que tienes», salvo Pote Q.');
  // There is no total to be in.
  assert.equal(potsNoteOf([kept], { totalEurMinor: null }), null);
});

test('potsNote with nothing taken off names the pot that is still in the total', () => {
  // Banco Uno holds 1.000 € and counts in the total; nothing here was taken off it.
  const abroad = held({ amountMinor: 20000, eurMinor: 18000, place: 'CASH_ABROAD', subtracted: false, reason: 'cash_abroad' });
  const unknown = held({ label: 'Pote Q', amountMinor: null, eurMinor: null, place: null, subtracted: false, reason: 'unknown_balance' });
  const salvo = 'No está en «Lo que tienes», salvo Pote Q.';

  assert.equal(potsNote(haveOf([abroad, unknown])), salvo);
  // In an account that the total leaves out.
  assert.equal(potsNote(haveOf([{ ...abroad, place: 'Banco Tres', reason: 'unknown_balance' }, unknown])), salvo);
  // One pot in two currencies is named once.
  const unpriced = { ...unknown, amountMinor: 5000, place: 'Banco Uno', reason: 'no_rate' as const };
  assert.equal(potsNote(haveOf([abroad, unpriced, { ...unpriced, currency: 'VES' }])), salvo);
  // Beside a pot nobody can tell, nothing can be said about all of them.
  const twins = { accounts: [valued('Banco Uno', 100000), valued('Banco Uno', null)] };
  const either = { ...unknown, label: 'Pote R', place: 'Banco Uno' };
  assert.equal(potsNote(haveOf([abroad, either], twins)), null);
  assert.equal(potsNote(haveOf([abroad, unknown, either], twins)), null);
});

test('potsNote of the payloads written by Finance', () => {
  assert.equal(potsNote(full().have), 'Ya está restado de «Lo que tienes», salvo Pote P y Pote Q.');
  assert.equal(potsNote(parse(savingsPotDashboard()).have), 'Ya está restado de «Lo que tienes», salvo Pote Q.');
});

test('noPotsText: what somebody paid ahead is money of others too', () => {
  const ahead = parse(aheadDashboard());
  assert.deepEqual(ahead.pots, []);
  assert.equal(noPotsText(ahead.have.held), 'No hay potes. Lo que otros te adelantaron está en Cuentas.');
  assert.equal(noPotsText([]), 'No guardas dinero de nadie');
  const credit = held({ kind: 'PREPAYMENT', label: 'Familiar A' });
  assert.equal(noPotsText([{ ...credit, amountMinor: 0 }]), 'No guardas dinero de nadie');
  // Not taken off, so Cuentas does not name it.
  assert.equal(noPotsText([{ ...credit, place: null, subtracted: false, reason: 'unknown_place' }]), 'No hay potes.');
});

const pot = (over: Partial<Pot> = {}): Pot => ({
  label: 'Pote P', currency: 'USD', balanceMinor: 1000, place: 'Banco Uno', advanced: false, moves: [], ...over,
});
const moveOf = (on: string, ref: string) => ({ on, kind: 'OUT' as const, amountMinor: 1000, what: `Gasto ${ref}`, ref });

test('potCards: an empty currency without moves is not a card, unless the pot has nothing else', () => {
  const [usd, empty] = [pot(), pot({ currency: 'EUR', balanceMinor: 0 })];
  const shown = (...pots: Pot[]) => potCards(pots).map(({ label, currency }) => `${label} ${currency}`);
  assert.deepEqual(shown(empty, usd), ['Pote P USD']);
  assert.deepEqual(shown(usd, { ...empty, moves: [moveOf('2026-11-18', 'W1')] }), ['Pote P USD', 'Pote P EUR']);
  assert.deepEqual(shown(empty, { ...empty, currency: 'USD' }), ['Pote P EUR']);
  assert.deepEqual(shown(empty, { ...usd, label: 'Pote Q' }), ['Pote P EUR', 'Pote Q USD']);
  assert.deepEqual(shown(...full().pots), ['Fondo F USD', 'Pote P EUR', 'Pote P USD', 'Pote Q USD']);
  assert.deepEqual(potCards([]), []);
});

test('potCards: a pot of unknown balance is one card with the moves of all its currencies, newest first', () => {
  const [inEuros, inDollars, other] = [
    pot({ currency: 'EUR', balanceMinor: null, moves: [moveOf('2026-11-18', 'W2'), moveOf('2026-11-02', 'W1')] }),
    pot({ balanceMinor: null, moves: [moveOf('2026-11-13', 'W3')] }), pot({ label: 'Pote Q', balanceMinor: null }),
  ];
  const [card, second, ...none] = potCards([inEuros, inDollars, other]);
  assert.deepEqual([card.label, card.balanceMinor, card.place, second.label, none.length], ['Pote P', null, 'Banco Uno', 'Pote Q', 0]);
  assert.deepEqual(card.moves.map(({ when, amount: change }) => [when, change]),
    [['18 nov', `−${NB}10${NB}€`], ['13 nov', `−${NB}10${NB}$`], ['2 nov', `−${NB}10${NB}€`]]);
});

test('connectionsFirst: a bank that stopped goes before every question, the rest keeps its order', () => {
  const body = fullDashboard();
  const [question, connection] = body.open_items;
  body.open_items = [question, { ...question, code: 'P3' }, { ...question, code: 'P4' }, connection, { ...connection, facts: { ...connection.facts, name: 'Bank Two' } }];
  const { openItems } = parse(body);
  assert.deepEqual(connectionsFirst(openItems).map((item: OpenItem) => item.code ?? (item.kind === 'CONNECTION' && item.facts.name)),
    ['Banco Uno', 'Bank Two', 'P2', 'P3', 'P4']);
  assert.equal(openItems[0].code, 'P2');
  assert.deepEqual(connectionsFirst([]), []);
});

test('shortText: a month that is only in progress is not short of data', () => {
  const { spending } = full();
  const text = (over: Partial<SpendingMonth>) => shortText(periodView([{ ...spending[0], ...over }, spending[1], spending[2]], 'this'));
  assert.equal(text({}), 'Faltan movimientos de una cuenta sin conexión. Falta saber de qué cambio es un pago a tu socio.');
  assert.equal(text({ incompleteReasons: ['in_progress'] }), null);
  assert.equal(text({ incompleteReasons: ['in_progress'], unvalued: ['VES'] }), 'Sin contar lo que está en VES: no hay tasa para pasarlo a euros.');
});

test('inAccountsText: what the accounts hold and how much of it is not yours', () => {
  const have = full().have;
  assert.equal(inAccountsText(have), `En tus cuentas hay ≈${NB}7.955${NB}€. De eso, 50${NB}$ son de Familiar B y 845${NB}$ de los potes.`);
  const pots = { ...have, held: have.held.filter((row) => row.kind === 'POT') };
  assert.equal(inAccountsText(pots), `En tus cuentas hay ≈${NB}7.955${NB}€. De eso, 845${NB}$ son de los potes.`);
  assert.equal(inAccountsText(parse(savingsPotDashboard()).have),
    `En tus cuentas hay ≈${NB}7.955${NB}€. De eso, 50${NB}$ son de Familiar B, 845${NB}$ de los potes y 40${NB}€ de los potes.`);
  const ahead = parse(aheadDashboard()).have;
  assert.equal(inAccountsText(ahead), `En tus cuentas hay ≈${NB}1.000${NB}€. De eso, 70${NB}$ son de Familiar A y 50${NB}€ de Familiar B.`);
  // Credits first, the largest in euros first, one entry per person and currency.
  assert.equal(inAccountsText({ ...ahead, held: [
    held({ amountMinor: 80000, eurMinor: 72727 }), ...ahead.held.toReversed(), held({ kind: 'PREPAYMENT', label: 'Familiar B', amountMinor: 1000, eurMinor: 909 }),
  ] }), `En tus cuentas hay ≈${NB}1.000${NB}€. De eso, 70${NB}$ son de Familiar A, 50${NB}€ de Familiar B, 10${NB}$ de Familiar B y 800${NB}$ de los potes.`);
  assert.equal(inAccountsText({ ...have, held: [] }), null);
  assert.equal(inAccountsText({ ...have, inAccountsEurMinor: null }), null);
});

test('inAccountsText: more kept for others than the accounts hold is not a part of them', () => {
  const have = { ...parse(aheadDashboard()).have, inAccountsEurMinor: 20000, totalEurMinor: -52727 };
  const pots = [held({ amountMinor: 80000, eurMinor: 72727 })];
  assert.equal(inAccountsText({ ...have, held: pots }), `En tus cuentas hay ≈${NB}200${NB}€ y guardas 800${NB}$ para otros.`);
  assert.equal(inAccountsText({ ...have, held: [...pots, held({ currency: 'EUR', amountMinor: 5000, eurMinor: 5000 })] }),
    `En tus cuentas hay ≈${NB}200${NB}€ y guardas 800${NB}$ y 50${NB}€ para otros.`);
  // Whose it is, here too.
  assert.equal(inAccountsText({ ...have, held: [...have.held, ...pots] }),
    `En tus cuentas hay ≈${NB}200${NB}€ y guardas 70${NB}$ de Familiar A, 50${NB}€ de Familiar B y 800${NB}$ de los potes.`);
  assert.equal(inAccountsText({ ...have, held: pots, totalEurMinor: 0 }),
    `En tus cuentas hay ≈${NB}200${NB}€. De eso, 800${NB}$ son de los potes.`);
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

test('spendingCards: the months always, trips and family only with something to show', () => {
  const { trips, helpYear } = full();
  const nobody = { ...helpYear, people: [] };
  const names = (data: Parameters<typeof spendingCards>[0]) => spendingCards(data).map(({ label }) => label);
  assert.deepEqual(names({ trips, helpYear }), ['Meses', 'Viajes', 'Familia']);
  assert.deepEqual(names({ trips: [], helpYear }), ['Meses', 'Familia']);
  assert.deepEqual(names({ trips, helpYear: nobody }), ['Meses', 'Viajes']);
  assert.deepEqual(names({ trips: [], helpYear: nobody }), ['Meses']);
});

const tripGroup = (word: string, eurMinor: number, over: Partial<TripGroup> = {}): TripGroup =>
  ({ word, eurMinor, count: 1, exchange: false, day: null, ...over });

test('tripRows: each word with its value, the day of one payment or how many there are', () => {
  const line = (over: Partial<TripGroup>) => tripRows([tripGroup('Vuelos', 40000, over)]);
  assert.deepEqual(line({ day: '2026-11-10' }), [{ word: 'Vuelos', eurMinor: 40000, line: '10 nov' }]);
  const lines = ([[3, false], [1, false], [3, true], [1, true]] as const).map(([count, exchange]) => line({ count, exchange })[0].line);
  assert.deepEqual(lines, ['3 pagos', '1 pago', 'Tu parte de 3 cambios', 'Tu parte de 1 cambio']);
  assert.deepEqual(tripRows([]), []);
});

test('tripRows: from six words on, the four largest and the rest in one row', () => {
  const five = ['Vuelos', 'Hotel', 'Comida', 'Taxi', 'Regalos'].map((word, i) => tripGroup(word, 900 - i * 100, { count: 2 }));
  assert.deepEqual(tripRows(five).map(({ word }) => word), ['Vuelos', 'Hotel', 'Comida', 'Taxi', 'Regalos']);

  const rest = (...groups: TripGroup[]) => tripRows([...five, ...groups]).slice(3);
  assert.deepEqual(rest(tripGroup('Museo', 400, { count: 4 })), [
    { word: 'Taxi', eurMinor: 600, line: '2 pagos' }, { word: 'Lo demás', eurMinor: 900, line: '6 pagos' },
  ]);
  assert.deepEqual(rest(tripGroup('Bolívares', 300, { count: 2, exchange: true }), tripGroup('Museo', 100, { count: 2 }))[1],
    { word: 'Lo demás', eurMinor: 900, line: '4 pagos y 2 cambios' });
  const ones = [tripGroup('Museo', 10, { day: '2026-11-10' }), tripGroup('Bolívares', 5, { exchange: true })];
  assert.deepEqual(tripRows([...five.slice(0, 4), ...ones])[4], { word: 'Lo demás', eurMinor: 15, line: '1 pago y 1 cambio' });
});

test('the bars of a trip: against the largest row shown, which can be the rest', () => {
  const shares = (eurMinors: number[]) => barShares(tripRows(eurMinors.map((eur, i) => tripGroup(`Gasto ${i}`, eur))).map((row) => row.eurMinor));
  assert.deepEqual(shares([40000, 10000]), [100, 25]);
  assert.deepEqual(shares([200, 200, 100, 100, 100, 100, 100, 100]), [50, 50, 25, 25, 100]);
});

test('tripMissingText: why a cost is not in its trip, never as money that is owed', () => {
  const text = (over: Partial<TripMissing>) =>
    tripMissingText({ word: 'Hotel', reason: 'other', exchangeRef: null, currency: 'EUR', amountMinor: 8000, ...over });
  const exchange = { word: 'Bolívares', exchangeRef: 'C9', currency: 'USD', amountMinor: 15000 };
  const sentences = [
    [text({ reason: 'not_own' }), '«Hotel» ya no cuenta: ahora es otra cosa.'],
    [text({ reason: 'no_rate' }), '«Hotel» no se puede pasar a euros.'],
    [text({ reason: 'other', currency: null, amountMinor: null }), '«Hotel» no está sumado.'],
    [text({ ...exchange, reason: 'unpaid' }), `El cambio C9 (150${NB}$) se suma cuando el pago salga de tu cuenta.`],
    [text({ ...exchange, reason: 'unpaid', amountMinor: 15050 }), `El cambio C9 (150,50${NB}$) se suma cuando el pago salga de tu cuenta.`],
    [text({ ...exchange, reason: 'unpaid', currency: null, amountMinor: null }), 'El cambio C9 se suma cuando el pago salga de tu cuenta.'],
    [text({ ...exchange, reason: 'not_own' }), 'El cambio C9 ya no tiene una parte tuya.'],
    [text({ ...exchange, reason: 'no_rate' }), 'El cambio C9 no se puede pasar a euros.'],
    [text({ ...exchange, reason: 'other' }), 'El cambio C9 no está sumado.'],
  ];
  for (const [got, wanted] of sentences) {
    assert.equal(got, wanted);
    assert.doesNotMatch(got, /falta/i);
  }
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
