import assert from 'node:assert/strict';
import test from 'node:test';
import { aheadDashboard, fullDashboard, savingsPotDashboard } from '../../../test-support/finance-fixtures.mjs';
import { parseFinanceDashboard, type Account, type FinanceDashboard, type HeldMoney, type OpenItem, type SpendingMonth } from './finance-contract.ts';
import {
  exchangesText, heldNote, incompleteText, LIGHTER_TREND, NO_EUR_BALANCES, openItemCode, openItemText, paceText,
  placeText, rateText, referenceText, toFixText,
} from './finance-copy.ts';

const NB = '\u00a0';

type Facts<K extends OpenItem['kind']> = Extract<OpenItem, { kind: K }> extends { facts: infer F } ? F : never;
const say = <K extends Exclude<OpenItem['kind'], 'OTHER'>>(kind: K, facts: Facts<K>) =>
  openItemText({ kind, code: 'P1', facts } as OpenItem);

const held = (over: Partial<HeldMoney> = {}): HeldMoney => ({
  label: 'Pote P', kind: 'POT', currency: 'USD', amountMinor: 20000, eurMinor: 18000, place: 'Banco Uno',
  subtracted: false, reason: null, ...over,
});
const subtracted = (over: Partial<HeldMoney> = {}) => held({ subtracted: true, ...over });
const account = (name: string, currency: string, eurMinor: number | null) => ({ name, currency, eurMinor }) as Account;
/** Banco Uno counts in the total; Banco Tres is an account without a value in euros. */
const accounts = [account('Banco Uno', 'EUR', 100000), account('Banco Tres', 'VES', null)];
const have = (held: HeldMoney[], over: Partial<FinanceDashboard['have']> = {}) =>
  ({ totalEurMinor: 100000, accounts, held, ...over }) as FinanceDashboard['have'];
const note = (...rows: HeldMoney[]) => heldNote(have(rows));

test('money that was subtracted: in pots, or for others when a person has credit', () => {
  assert.equal(note(subtracted({ amountMinor: 148000 })), `Sin contar 1.480${NB}$ que guardas en potes`);
  assert.equal(
    note(subtracted({ amountMinor: 100000 }), subtracted({ amountMinor: 48000, kind: 'PREPAYMENT', label: 'Familiar A' })),
    `Sin contar 1.480${NB}$ que guardas para otros`);
});

test('two currencies are joined, the larger in euros first', () => {
  assert.equal(
    note(subtracted({ currency: 'EUR', amountMinor: 5000, eurMinor: 5000 }), subtracted({ amountMinor: 148000, eurMinor: 133000 })),
    `Sin contar 1.480${NB}$ y 50${NB}€ que guardas en potes`);
});

test('zero rows are ignored, and with nothing else held there is no note', () => {
  assert.equal(note(), null);
  assert.equal(note(subtracted({ amountMinor: 0 })), null);
  assert.equal(note(held({ reason: 'unknown_place', amountMinor: 0 })), null);
  assert.equal(note(subtracted({ kind: 'PREPAYMENT', amountMinor: 0 }), subtracted({ amountMinor: 100 })),
    `Sin contar 1${NB}$ que guardas en potes`);
});

test('cash abroad and money without a rate are named', () => {
  assert.equal(note(held({ reason: 'cash_abroad', place: 'CASH_ABROAD' })), `Aparte: 200${NB}$ en efectivo de Pote P`);
  assert.equal(note(held({ reason: 'no_rate', currency: 'GBP', amountMinor: 8000, eurMinor: null })),
    `Incluye 80${NB}GBP de Pote P: no hay tasa para descontarlos`);
});

test('an advanced pot says nothing here', () => {
  assert.equal(note(held({ reason: 'advanced', amountMinor: -3000 })), null);
});

test('money that could not be subtracted says what is missing', () => {
  assert.equal(note(held({ reason: 'unknown_balance', amountMinor: null })),
    'Incluye dinero de otros: falta decir cuánto hay en Pote P');
  assert.equal(note(held({ reason: 'unknown_place', place: null })), 'Incluye dinero de otros: falta decir dónde está Pote P');
  assert.equal(note(held({ reason: 'other' })), 'Incluye dinero de otros: Pote P');
});

test('one sentence per case, in order, without a final period', () => {
  assert.equal(
    note(
      held({ label: 'Pote R', reason: 'unknown_place', place: null }),
      held({ label: 'Pote Q', reason: 'unknown_balance', amountMinor: null }),
      held({ reason: 'no_rate', currency: 'GBP', amountMinor: 8000, eurMinor: null }),
      held({ reason: 'cash_abroad', place: 'CASH_ABROAD' }),
      subtracted(),
    ),
    `Sin contar 200${NB}$ que guardas en potes. Aparte: 200${NB}$ en efectivo de Pote P. ` +
    `Incluye 80${NB}GBP de Pote P: no hay tasa para descontarlos. ` +
    'Incluye dinero de otros: falta decir cuánto hay en Pote Q y dónde está Pote R');
});

test('several pots share a sentence, each named once', () => {
  const unknown = (label: string, currency = 'USD') =>
    held({ label, currency, reason: 'unknown_balance', amountMinor: null });
  assert.equal(note(unknown('Pote P'), unknown('Pote P', 'EUR'), unknown('Pote Q'), unknown('Pote R')),
    'Incluye dinero de otros: falta decir cuánto hay en Pote P, Pote Q y Pote R');
  const abroad = { reason: 'cash_abroad', place: 'CASH_ABROAD' } as const;
  assert.equal(note(held(abroad), held({ ...abroad, label: 'Pote Q', amountMinor: 1000 })),
    `Aparte: 210${NB}$ en efectivo de Pote P y Pote Q`);
});

test('the held note of the payload written by Finance', () => {
  assert.equal(heldNote(parseFinanceDashboard(fullDashboard())!.have),
    `Sin contar 895${NB}$ que guardas para otros. ` +
    'Incluye dinero de otros: falta decir cuánto hay en Pote Q y dónde está Pote P');
  assert.equal(heldNote(parseFinanceDashboard(savingsPotDashboard())!.have),
    `Sin contar 895${NB}$ y 40${NB}€ que guardas para otros. Incluye dinero de otros: falta decir cuánto hay en Pote Q`);
});

test('incoming money', () => {
  const facts = { on: '2026-11-14', currency: 'USD', amountMinor: 31000, sender: 'Familiar A' };
  assert.equal(say('EXPLAIN_INCOMING', facts), `Entraron 310${NB}$ de Familiar A. ¿De quién son?`);
  assert.equal(say('EXPLAIN_INCOMING', { ...facts, sender: null }), `Entraron 310${NB}$. ¿De quién son?`);
  const unpriced = 'Entró un pago de Familiar A. ¿De quién es?';
  assert.equal(say('EXPLAIN_INCOMING', { ...facts, amountMinor: null }), unpriced);
  assert.equal(say('EXPLAIN_INCOMING', { ...facts, currency: null }), unpriced);
  assert.equal(say('EXPLAIN_INCOMING', { ...facts, amountMinor: null, sender: null }), 'Entró un pago. ¿De quién es?');
});

test('a payment to the partner without its exchange', () => {
  const facts = { on: '2026-11-14', amountMinor: 25000 };
  assert.equal(say('LINK_FUNDING', facts), `Pagaste 250${NB}€ a tu socio el 14 nov. ¿De qué cambio?`);
  assert.equal(say('LINK_FUNDING', { ...facts, on: null }), `Pagaste 250${NB}€ a tu socio. ¿De qué cambio?`);
  assert.equal(say('LINK_FUNDING', { ...facts, amountMinor: null }),
    'Hiciste un pago a tu socio el 14 nov. ¿De qué cambio?');
  assert.equal(say('LINK_FUNDING', { on: null, amountMinor: null }), 'Hiciste un pago a tu socio. ¿De qué cambio?');
});

test('the previous exchange is unpaid', () => {
  assert.equal(say('PREVIOUS_UNPAID', { exchangeRef: 'C8', on: null, usdMinor: null }), '¿Ya pagaste el cambio C8?');
  assert.equal(say('PREVIOUS_UNPAID', { exchangeRef: null, on: null, usdMinor: null }),
    '¿Ya pagaste el cambio anterior?');
});

test('an opening balance to review', () => {
  assert.equal(say('REVIEW_OPENING', { counterparty: 'Pote P', isPot: true }), 'Falta decir cuánto hay en Pote P.');
  assert.equal(say('REVIEW_OPENING', { counterparty: 'Familiar A', isPot: false }),
    'Falta confirmar el saldo inicial de Familiar A.');
  assert.equal(say('REVIEW_OPENING', { counterparty: 'Familiar A', isPot: null }),
    'Falta confirmar el saldo inicial de Familiar A.');
  assert.equal(say('REVIEW_OPENING', { counterparty: null, isPot: true }), 'Falta decir cuánto hay en un pote.');
  assert.equal(say('REVIEW_OPENING', { counterparty: null, isPot: false }), 'Falta confirmar un saldo inicial.');
  assert.equal(say('REVIEW_OPENING', { counterparty: null, isPot: null }), 'Falta confirmar un saldo inicial.');
});

test('a proposal and an unknown kind', () => {
  assert.equal(say('CONFIRM', { command: null }), 'Tienes una propuesta sin confirmar.');
  assert.equal(openItemText({ kind: 'OTHER', code: null }), 'Olin tiene una pregunta para ti.');
});

test('a bank connection', () => {
  const facts = { name: 'Banco Uno', lastSuccessOn: '2026-12-02' };
  const of = (status: Facts<'CONNECTION'>['status'], over: Partial<Facts<'CONNECTION'>> = {}) =>
    say('CONNECTION', { ...facts, status, ...over });
  assert.equal(of('REAUTH_REQUIRED'), 'Vuelve a conectar Banco Uno. Sin datos desde el 2 dic.');
  assert.equal(of('FAILING'), 'Banco Uno no manda datos desde el 2 dic.');
  assert.equal(of('STALE'), 'Banco Uno no manda datos desde el 2 dic.');
  assert.equal(of('REAUTH_DUE'), 'El permiso de Banco Uno caduca pronto.');
  assert.equal(of('OTHER'), 'Banco Uno necesita atención.');
  assert.equal(of(null), 'Banco Uno necesita atención.');

  assert.equal(of('REAUTH_REQUIRED', { lastSuccessOn: null }), 'Vuelve a conectar Banco Uno. Todavía no ha mandado datos.');
  assert.equal(of('FAILING', { lastSuccessOn: null }), 'Banco Uno todavía no ha mandado datos.');
  assert.equal(of('STALE', { lastSuccessOn: null }), 'Banco Uno todavía no ha mandado datos.');
  assert.equal(of('REAUTH_DUE', { lastSuccessOn: null }), 'El permiso de Banco Uno caduca pronto.');

  assert.equal(of('REAUTH_REQUIRED', { name: null }), 'Vuelve a conectar un banco. Sin datos desde el 2 dic.');
  assert.equal(of('STALE', { name: null }), 'Un banco no manda datos desde el 2 dic.');
  assert.equal(of('REAUTH_DUE', { name: null }), 'El permiso de un banco caduca pronto.');
  assert.equal(of(null, { name: null }), 'Un banco necesita atención.');
});

test('a connection of several banks: Finance joins their names with a comma', () => {
  const [item] = parseFinanceDashboard(aheadDashboard())!.openItems;
  assert.equal(openItemText(item), 'Banco Uno y Bank Two no mandan datos desde el 20 nov.');
  const of = (status: Facts<'CONNECTION'>['status'], lastSuccessOn: string | null = '2026-12-02', name = 'Banco Uno, Bank Two') =>
    say('CONNECTION', { name, status, lastSuccessOn });
  assert.equal(of('STALE'), 'Banco Uno y Bank Two no mandan datos desde el 2 dic.');
  assert.equal(of('STALE', null), 'Banco Uno y Bank Two todavía no han mandado datos.');
  assert.equal(of('REAUTH_REQUIRED'), 'Vuelve a conectar Banco Uno y Bank Two. Sin datos desde el 2 dic.');
  assert.equal(of('REAUTH_REQUIRED', null), 'Vuelve a conectar Banco Uno y Bank Two. Todavía no han mandado datos.');
  assert.equal(of('REAUTH_DUE'), 'El permiso de Banco Uno y Bank Two caduca pronto.');
  assert.equal(of('OTHER'), 'Banco Uno y Bank Two necesitan atención.');
  assert.equal(of('FAILING', null, 'Banco Uno, Bank Two, Banco Tres'), 'Banco Uno, Bank Two y Banco Tres todavía no han mandado datos.');
});

test('the code line', () => {
  assert.equal(openItemCode({ kind: 'OTHER', code: 'P7' }), 'Responde a Olin con P7');
  assert.equal(openItemCode({ kind: 'OTHER', code: null }), null);
});

test('why a month is incomplete', () => {
  assert.equal(incompleteText(['history_starts_late']), 'Faltan datos: una cuenta empieza más tarde.');
  assert.equal(incompleteText(['account_stale']), 'Faltan movimientos de una cuenta sin conexión.');
  assert.equal(incompleteText(['hidden_accounts']), 'Hay cuentas que no puedes ver aquí.');
  assert.equal(incompleteText(['exchanges_without_split']), 'Falta saber de qué cambio es un pago a tu socio.');
  assert.equal(incompleteText(['other']), 'Faltan datos de este mes.');
  assert.equal(incompleteText(['constructor']), 'Faltan datos de este mes.');
  assert.equal(incompleteText(['in_progress']), null);
  assert.equal(incompleteText([]), null);
  assert.equal(incompleteText(['in_progress', 'account_stale', 'other', 'account_stale', 'other']),
    'Faltan movimientos de una cuenta sin conexión. Faltan datos de este mes.');
});

/** A month whose cumulative spending on day `d` is `perDay * d`, up to `days`. */
function spent(month: string, days: number, perDay: number, reasons: SpendingMonth['incompleteReasons'] = []) {
  const daily = Array.from({ length: days }, (_, i) => ({
    day: `${month}-${String(i + 1).padStart(2, '0')}`, totalEurMinor: perDay * (i + 1),
  }));
  return { month, daily, totalEurMinor: perDay * days, incompleteReasons: reasons } as SpendingMonth;
}

test('pace compares the same day, and a shorter previous month uses its last day', () => {
  // Day 10: 10 x 75 against 10 x 100.
  assert.deepEqual(paceText(spent('2026-12', 10, 7500), spent('2026-11', 30, 10000), '2026-12-10'),
    { lead: `250${NB}€ menos que en noviembre`, rest: 'al mismo día' });
  // Day 31 against the 30th of November.
  assert.deepEqual(paceText(spent('2026-12', 31, 1000), spent('2026-11', 30, 200), '2026-12-31'),
    { lead: `250${NB}€ más que en noviembre`, rest: 'al mismo día' });
});

test('pace of a finished month compares whole months', () => {
  assert.deepEqual(paceText(spent('2026-11', 30, 1000), spent('2026-10', 31, 1000), '2026-12-10'),
    { lead: `10${NB}€ menos que en octubre`, rest: 'en todo el mes' });
});

test('pace calls months equal when both round to the same euro', () => {
  assert.deepEqual(paceText(spent('2027-01', 1, 10049), spent('2026-12', 31, 9950), '2027-01-01'),
    { lead: 'Igual que en diciembre', rest: 'al mismo día' });
  assert.deepEqual(paceText(spent('2027-01', 1, 10050), spent('2026-12', 31, 10049), '2027-01-01'),
    { lead: `1${NB}€ más que en diciembre`, rest: 'al mismo día' });
});

test('pace has no comparison when the previous month has no complete data', () => {
  const late = spent('2026-11', 30, 1000, ['history_starts_late']);
  assert.equal(paceText(spent('2026-12', 10, 1000), late, '2026-12-10'), null);
  assert.equal(paceText(spent('2026-12', 10, 1000), spent('2026-11', 0, 0), '2026-12-10'), null);
});

test('the rate against the parallel market', () => {
  const rest = 'en promedio este mes';
  assert.deepEqual(rateText('-0.5'), { lead: `0,5${NB}% por debajo del paralelo`, rest });
  assert.deepEqual(rateText('1.25'), { lead: `1,25${NB}% por encima del paralelo`, rest });
  assert.deepEqual(rateText('0.05'), { lead: `0,05${NB}% por encima del paralelo`, rest });
  for (const value of ['0', '0.04', '-0.04', '-0.00']) {
    assert.deepEqual(rateText(value), { lead: 'Igual que el paralelo', rest }, value);
  }
  assert.equal(rateText(null), null);
});

test('the other lines of the page', () => {
  assert.equal(NO_EUR_BALANCES, 'Todavía no hay saldos en euros.');
  assert.equal(LIGHTER_TREND, 'Más claro: ese día faltaba el saldo de algún banco.');
  assert.equal(toFixText({ exchangeRef: 'C9', counterparty: 'Familiar A' }),
    'Falta fijar en euros la parte de Familiar A en el cambio C9.');
  assert.deepEqual([0, 1, 2].map(exchangesText), ['saldo inicial', '1 cambio', '2 cambios']);
});

test('where the money of a pot is', () => {
  assert.equal(placeText('Banco Uno', 100), 'En Banco Uno');
  assert.equal(placeText('CASH_ABROAD', 100), 'En efectivo');
  assert.equal(placeText(null, 100), 'Falta decir dónde está');
  assert.equal(placeText(null, -100), 'Falta decir dónde está');
  assert.equal(placeText(null, null), 'Falta decir dónde está');
  assert.equal(placeText(null, 0), null);
});

test('an empty sender from Finance leaves no gap', () => {
  const sentence = (facts: object) => {
    const body = { ...fullDashboard(), open_items: [{ code: 'P1', kind: 'EXPLAIN_INCOMING', facts }] };
    return openItemText(parseFinanceDashboard(body)!.openItems[0]);
  };
  for (const sender of ['', '  ']) {
    assert.equal(sentence({ amount: '310.00', currency: 'USD', sender }), `Entraron 310${NB}$. ¿De quién son?`);
    assert.equal(sentence({ sender }), 'Entró un pago. ¿De quién es?');
  }
});

test('cash abroad without an amount has no sentence', () => {
  assert.equal(note(held({ reason: 'cash_abroad', place: 'CASH_ABROAD', amountMinor: null })), null);
});

test('money without a rate and without an amount has no sentence', () => {
  assert.equal(note(held({ reason: 'no_rate', amountMinor: null })), null);
});

test('money outside the total is never said to be in it: the place decides before the reason', () => {
  for (const reason of ['unknown_balance', 'unknown_place', 'cash_abroad', 'no_rate', 'other'] as const) {
    const unknown = { reason, amountMinor: null, eurMinor: null };
    assert.equal(note(held({ ...unknown, place: 'CASH_ABROAD' })), null, reason);
    assert.equal(note(held({ ...unknown, place: 'Banco Tres' })), null, reason);
  }
  // What is known to be in cash is still said, beside what is missing.
  assert.equal(note(
    held({ reason: 'cash_abroad', place: 'CASH_ABROAD' }),
    held({ label: 'Pote Q', reason: 'unknown_balance', amountMinor: null, place: 'CASH_ABROAD' }),
    held({ label: 'Pote R', reason: 'unknown_balance', amountMinor: null, place: null }),
  ), `Aparte: 200${NB}$ en efectivo de Pote P. Incluye dinero de otros: falta decir cuánto hay en Pote R`);
});

test('two accounts of one bank share their name: when only one counts, the note does not say where the money is', () => {
  const twins = [account('Banco Uno', 'EUR', 100000), account('Banco Uno', 'VES', null)];
  const unknown = held({ label: 'Pote Q', reason: 'unknown_balance', amountMinor: null });
  assert.equal(heldNote(have([unknown], { accounts: twins })), 'Falta decir cuánto hay en Pote Q');
  // Finance looks for a rate only after it has found the account in the total.
  assert.equal(heldNote(have([held({ reason: 'no_rate', currency: 'GBP', amountMinor: 8000, eurMinor: null })], { accounts: twins })),
    `Incluye 80${NB}GBP de Pote P: no hay tasa para descontarlos`);
});

test('a reason this page does not know comes first in the same sentence', () => {
  assert.equal(note(
    held({ label: 'Pote Q', reason: 'unknown_balance', amountMinor: null }), held({ label: 'Pote S', reason: 'other' }),
    held({ label: 'Pote R', reason: 'unknown_place', place: null }),
  ), 'Incluye dinero de otros: Pote S; falta decir cuánto hay en Pote Q y dónde está Pote R');
});

test('without a total in euros there is nothing the note could be about', () => {
  const rows = [held({ reason: 'unknown_balance', amountMinor: null, place: null }), held({ reason: 'cash_abroad', place: 'CASH_ABROAD' })];
  assert.notEqual(heldNote(have(rows)), null);
  assert.equal(heldNote(have(rows, { totalEurMinor: null })), null);
});

test('the reference is named only beside a market rate', () => {
  const { rates } = parseFinanceDashboard(fullDashboard())!;
  assert.equal(rates.source, 'dolarapi:paralelo');
  assert.equal(referenceText(rates), 'Referencia: DolarApi. No es una oferta.');
  assert.equal(referenceText({ ...rates, source: 'otra:fuente' }), 'Referencia: otra:fuente. No es una oferta.');
  assert.equal(referenceText({ ...rates, exchanges: [] }), null);
  assert.equal(referenceText(parseFinanceDashboard(aheadDashboard())!.rates), null);
});

test('a known place outside the total is not asked for', () => {
  const elsewhere = held({ label: 'Pote Q', reason: 'unknown_place', place: 'Banco Uno' });
  const nowhere = held({ reason: 'unknown_place', place: null });
  assert.equal(note(elsewhere), null);
  assert.equal(note(nowhere), 'Incluye dinero de otros: falta decir dónde está Pote P');
  assert.equal(note(elsewhere, nowhere), 'Incluye dinero de otros: falta decir dónde está Pote P');
});
