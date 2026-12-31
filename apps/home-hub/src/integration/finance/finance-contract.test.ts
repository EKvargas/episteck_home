import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyDashboard, fullDashboard, staleDashboard } from '../../../test-support/finance-fixtures.mjs';
import { parseFinanceDashboard } from './finance-contract.ts';

/* eslint-disable @typescript-eslint/no-explicit-any -- the wire body is edited freely here */

/** The full payload with the value at `path` replaced; `undefined` deletes the key. */
function withValue(path: string, value: unknown): unknown {
  const body: any = fullDashboard();
  const keys = path.split('.');
  const last = keys.pop()!;
  const holder = keys.reduce((node, key) => node[key], body);
  assert.ok(last in holder, `${path} is in the payload`);
  if (value === undefined) delete holder[last];
  else holder[last] = value;
  return body;
}

test('the synthetic payload written by Finance parses', () => {
  const parsed = parseFinanceDashboard(fullDashboard());
  assert.ok(parsed);
  assert.equal(parsed.have.totalEurMinor, 714182);
  assert.equal(parsed.have.accounts.length, 4);
  assert.equal(parsed.have.held[3].reason, 'advanced');
  assert.equal(parsed.history.length, 11);
  assert.equal(parsed.debts.owedToMe[0].other[0].monthlyMinor, 5000);
  assert.equal(parsed.debts.totals.iOwe[1].exchangesMinor, 11000);
  assert.deepEqual(parsed.debts.toFix, [{ exchangeRef: 'C2', counterparty: 'Familiar B' }]);
  assert.equal(parsed.pots[2].balanceMinor, -3000);
  assert.equal(parsed.rates.exchanges[1].diffPct, '-1.9');
  assert.equal(parsed.spending[0].byCurrency[0].incomeMinor, 320000);
  assert.equal(parsed.helpYear.people[1].byCurrency[0].amountMinor, 2867);
  assert.deepEqual(parsed.openItems, [
    { kind: 'LINK_FUNDING', code: 'P2', facts: { on: '2026-11-19', amountMinor: 6000 } },
    { kind: 'CONNECTION', code: null, facts: { name: 'Banco Uno', status: 'STALE', lastSuccessOn: '2026-11-10' } },
  ]);
});

test('the empty and the stale payloads parse', () => {
  assert.ok(parseFinanceDashboard(emptyDashboard()));
  assert.ok(parseFinanceDashboard(staleDashboard()));
});

test('a total of null, when no account can be valued, parses', () => {
  const body: any = emptyDashboard();
  body.have.total_eur_minor = null;
  body.have.in_accounts_eur_minor = null;
  body.history = [];
  body.last_sync_at = null;
  assert.equal(parseFinanceDashboard(body)?.have.totalEurMinor, null);
});

test("the server's formatted text is not kept", () => {
  assert.doesNotMatch(JSON.stringify(parseFinanceDashboard(fullDashboard())), /"(amount|total|left|balance|monthly|usd)":/);
});

for (const path of ['have.total_eur_minor', 'history.0.eur_minor', 'debts.owed_to_me.0.total_minor', 'spending.0.daily.0.day']) {
  test(`${path} missing or of another type is refused`, () => {
    for (const value of [undefined, 'x', 1.5]) assert.equal(parseFinanceDashboard(withValue(path, value)), null, String(value));
  });
}

test('a missing or wrong field anywhere structural is refused', () => {
  const cases: Array<[string, unknown]> = [
    ['ok', false],
    ['today', '2026-02-30'],
    ['as_of', 'yesterday'],
    ['last_sync_at', undefined],
    ['have.in_accounts_eur_minor', 2 ** 53],
    ['have.stale_rates', 'false'],
    ['have.unvalued', 'VES'],
    ['have.accounts.0.name', 7],
    ['have.accounts.0.currency', 'euro'],
    ['have.accounts.0.status', null],
    ['have.accounts.0.stale', undefined],
    ['have.held.0.kind', 'OTHER_KIND'],
    ['have.held.0.place', undefined],
    ['have.held.0.reason', 3],
    ['history', null],
    ['history.0.complete', 1],
    ['debts.i_owe', undefined],
    ['debts.owed_to_me.0.exchanges.count', -1],
    ['debts.owed_to_me.0.other.0.monthly', '50.005'],
    ['debts.owed_to_me.0.other.0.started_on', null],
    ['debts.totals.owed_to_me.0.other_minor', '0'],
    ['debts.to_fix.0.exchange_ref', null],
    ['pots.0.advanced', undefined],
    ['pots.0.moves.0.amount_minor', null],
    ['rates.month', '2026-13'],
    ['rates.average_diff_pct', 'NaN'],
    ['rates.exchanges.0.own', 38.13],
    ['spending.0.by_currency.0.own.amount_minor', undefined],
    ['spending.0.incomplete_reasons', null],
    ['help_year.year', '2026'],
    ['help_year.people.0.eur_minor', null],
    ['open_items', undefined],
    ['open_items.0.kind', undefined],
    ['open_items.0.code', 2],
  ];
  for (const [path, value] of cases) assert.equal(parseFinanceDashboard(withValue(path, value)), null, path);
  for (const body of [null, undefined, 'x', [], {}]) assert.equal(parseFinanceDashboard(body), null);
});

test('extra fields and an unknown open item survive', () => {
  const body: any = fullDashboard();
  body.newer = { x: 1 };
  body.have.accounts[0].iban_hint = 'x';
  body.open_items.push({ code: 'P9', kind: 'SOMETHING_NEW', facts: { secret: 'x' } });
  const parsed = parseFinanceDashboard(body);
  assert.deepEqual(parsed?.openItems.at(-1), { kind: 'OTHER', code: 'P9' });
});

test('a newer value of a growing enum keeps the page working with a generic one', () => {
  const body: any = fullDashboard();
  body.have.accounts[0].status = 'PAUSED';
  body.have.accounts[0].type = 'PENSION';
  body.have.held[0].reason = 'frozen';
  body.spending[0].incomplete_reasons = ['in_progress', 'bank_on_holiday'];
  body.open_items[1].facts.status = 'PAUSED';
  body.pots[0].moves[0].kind = 'SPLIT';
  const parsed = parseFinanceDashboard(body)!;
  assert.equal(parsed.have.accounts[0].status, 'OTHER');
  assert.equal(parsed.have.accounts[0].type, 'PENSION');
  assert.equal(parsed.have.held[0].reason, 'other');
  assert.deepEqual(parsed.spending[0].incompleteReasons, ['in_progress', 'other']);
  assert.equal(parsed.openItems[1].kind === 'CONNECTION' && parsed.openItems[1].facts.status, 'OTHER');
  assert.equal(parsed.pots[0].moves[0].kind, 'OTHER');
});

const itemOf = (kind: string, facts: unknown) => {
  const body: any = emptyDashboard();
  body.open_items = [{ code: 'P1', kind, facts }];
  const parsed = parseFinanceDashboard(body);
  assert.ok(parsed, kind);
  return parsed.openItems[0];
};

test('each known open-item kind keeps its facts, typed', () => {
  assert.deepEqual(
    itemOf('EXPLAIN_INCOMING', { on: '2026-11-14', currency: 'USD', amount: '310.5', sender: 'Familiar A' }),
    { kind: 'EXPLAIN_INCOMING', code: 'P1', facts: { on: '2026-11-14', currency: 'USD', amountMinor: 31050, sender: 'Familiar A' } });
  assert.deepEqual(itemOf('PREVIOUS_UNPAID', { exchange_ref: 'C8', on: '2026-11-14', usd: '70.00' }),
    { kind: 'PREVIOUS_UNPAID', code: 'P1', facts: { exchangeRef: 'C8', on: '2026-11-14', usdMinor: 7000 } });
  assert.deepEqual(itemOf('REVIEW_OPENING', { counterparty: 'Pote P', is_pot: true }),
    { kind: 'REVIEW_OPENING', code: 'P1', facts: { counterparty: 'Pote P', isPot: true } });
  assert.deepEqual(itemOf('CONFIRM', { command: 'x' }), { kind: 'CONFIRM', code: 'P1', facts: { command: 'x' } });
});

test('a missing or mistyped fact is null and the page stays', () => {
  const nothing = { kind: 'EXPLAIN_INCOMING', code: 'P1', facts: { on: null, currency: null, amountMinor: null, sender: null } };
  assert.deepEqual(itemOf('EXPLAIN_INCOMING', undefined), nothing);
  assert.deepEqual(itemOf('EXPLAIN_INCOMING', { on: '2026-13-01', currency: 5, amount: '1,5', sender: null }), nothing);
  assert.deepEqual(itemOf('LINK_FUNDING', { on: null, amount: 250 }),
    { kind: 'LINK_FUNDING', code: 'P1', facts: { on: null, amountMinor: null } });
});

test('decimal text becomes minor units without floating-point error', () => {
  const minor = (amount: unknown, currency = 'EUR') => {
    const item = itemOf('EXPLAIN_INCOMING', { amount, currency });
    return item.kind === 'EXPLAIN_INCOMING' ? item.facts.amountMinor : undefined;
  };
  assert.deepEqual(['1.13', '0.29', '4.35', '-0.05', '7', '-0'].map((t) => minor(t)), [113, 29, 435, -5, 700, 0]);
  assert.equal(minor('5000', 'JPY'), 5000);
  assert.equal(minor('90071992547409.93'), null);
});
