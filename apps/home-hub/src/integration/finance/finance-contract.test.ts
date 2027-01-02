import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyDashboard, fullDashboard, savingsPotDashboard, staleDashboard, tripsDashboard } from '../../../test-support/finance-fixtures.mjs';
import { exponent, parseFinanceDashboard } from './finance-contract.ts';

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
  assert.deepEqual(parsed.debts.toFix, [{ exchangeRef: 'C2', counterparty: 'Familiar B' }]);
  assert.equal(parsed.pots[2].balanceMinor, -3000);
  assert.equal(parsed.rates.exchanges[1].market, '52.00');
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
    ['trips', null],
    ['trips', {}],
    ['trips.0', 'Viaje A'],
    ['trips.0.ref', undefined],
    ['trips.0.name', null],
    ['trips.0.total_eur_minor', '17573'],
    ['trips.0.groups', undefined],
    ['trips.0.groups.0.word', 7],
    ['trips.0.groups.0.eur_minor', 1.5],
    ['trips.0.groups.0.count', -1],
    ['trips.0.groups.0.exchange', 'false'],
    ['trips.0.groups.0.day', undefined],
    ['trips.0.groups.0.day', '2026-11-31'],
    ['trips.0.missing', null],
    ['trips.0.missing.0.word', undefined],
    ['trips.0.missing.0.reason', null],
    ['trips.0.missing.0.exchange_ref', undefined],
    ['trips.0.missing.0.currency', 'dollar'],
    ['trips.0.missing.0.amount_minor', '0'],
    ['trips.0.unvalued', ['x']],
    ['open_items', undefined],
    ['open_items.0.kind', undefined],
    ['open_items.0.code', 2],
  ];
  for (const [path, value] of cases) assert.equal(parseFinanceDashboard(withValue(path, value)), null, path);
  for (const body of [null, undefined, 'x', [], {}]) assert.equal(parseFinanceDashboard(body), null);
});

test('a Finance that knows no trips yet has none', () => {
  assert.deepEqual(parseFinanceDashboard(withValue('trips', undefined))?.trips, []);
});

test('the reasons of a cost that is not in its trip', () => {
  const body: any = tripsDashboard();
  const [cost] = body.trips[0].missing;
  body.trips[0].missing = ['unpaid', 'not_own', 'no_rate', 'gone', 'lost_in_space'].map((reason) => ({ ...cost, reason }));
  assert.deepEqual(parseFinanceDashboard(body)?.trips[0].missing.map(({ reason }) => reason),
    ['unpaid', 'not_own', 'no_rate', 'other', 'other']);
  Object.assign(cost, { exchange_ref: null, currency: null, amount_minor: null });
  body.trips[0].missing = [cost];
  assert.deepEqual(parseFinanceDashboard(body)?.trips[0].missing,
    [{ word: 'Bolívares', reason: 'unpaid', exchangeRef: null, currency: null, amountMinor: null }]);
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

/** Cumulative daily totals as runs of `[first day, last day, total]`, read off the JSON. */
const daily = (month: string, runs: [number, number, number][]) => runs.flatMap(([first, last, totalEurMinor]) =>
  Array.from({ length: last - first + 1 }, (_, i) => ({
    day: `${month}-${String(first + i).padStart(2, '0')}`, totalEurMinor,
  })));

test('the whole payload written by Finance becomes exactly this', () => {
  const account = (
    name: string, currency: string, type: string, amountMinor: number, eurMinor: number | null,
    asOf: string, status: string, stale: boolean,
  ) => ({ name, currency, type, amountMinor, eurMinor, asOf, status, stale });
  const held = (
    label: string, kind: string, currency: string, amountMinor: number | null, eurMinor: number | null,
    place: string | null, subtracted: boolean, reason: string | null,
  ) => ({ label, kind, currency, amountMinor, eurMinor, place, subtracted, reason });
  const fresh = '2026-11-20T06:00:00+00:00';
  const byCurrency = (currency: string, ownMinor: number, helpMinor: number, incomeMinor: number) =>
    ({ currency, ownMinor, helpMinor, incomeMinor });

  assert.deepEqual(parseFinanceDashboard(fullDashboard()), {
    asOf: '2026-11-20T10:00:00+00:00',
    today: '2026-11-20',
    lastSyncAt: '2026-11-20T06:20:00+00:00',
    have: {
      totalEurMinor: 714182,
      inAccountsEurMinor: 795545,
      rateDate: '2026-11-16',
      staleRates: false,
      unvalued: ['VES'],
      accounts: [
        account('Banco Uno EUR corriente', 'EUR', 'CURRENT', 431000, 431000, fresh, 'FRESH', false),
        account('Banco Uno EUR ahorro', 'EUR', 'SAVINGS', 150000, 150000, '2026-11-10T06:00:00+00:00', 'STALE', true),
        account('Bank Two', 'USD', 'CURRENT', 236000, 214545, fresh, 'FRESH', false),
        account('Banco Uno', 'VES', 'CURRENT', 900000, null, fresh, 'FRESH', false),
      ],
      held: [
        held('Familiar B', 'PREPAYMENT', 'USD', 5000, 4545, 'Bank Two', true, null),
        held('Fondo F', 'POT', 'USD', 84500, 76818, 'Bank Two', true, null),
        held('Pote P', 'POT', 'EUR', 4000, 4000, null, false, 'unknown_place'),
        held('Pote P', 'POT', 'USD', -3000, -2727, null, false, 'advanced'),
        held('Pote Q', 'POT', 'USD', null, null, null, false, 'unknown_balance'),
      ],
    },
    history: [
      ['2026-11-10', 701794, true], ['2026-11-11', 701794, false], ['2026-11-12', 701794, false],
      ['2026-11-13', 701794, false], ['2026-11-14', 701794, false], ['2026-11-15', 712594, false],
      ['2026-11-16', 704546, false], ['2026-11-17', 706819, false], ['2026-11-18', 706819, false],
      ['2026-11-19', 706819, false], ['2026-11-20', 714182, false],
    ].map(([day, eurMinor, complete]) => ({ day, eurMinor, complete })),
    debts: {
      owedToMe: [
        {
          label: 'Familiar A', currency: 'USD', totalMinor: 71000, eurMinor: 64545,
          exchanges: { amountMinor: 21000, count: 2, oldestOn: '2026-10-08' },
          other: [{
            ref: 'D1', leftMinor: 50000, startedOn: '2026-09-01', monthlyMinor: 5000, endsOn: '2027-07-01',
            note: 'Cuota',
          }],
        },
        {
          label: 'Familiar B', currency: 'EUR', totalMinor: 4600, eurMinor: 4600,
          exchanges: { amountMinor: 4600, count: 1, oldestOn: '2026-10-08' }, other: [],
        },
        {
          label: 'Familiar A', currency: 'EUR', totalMinor: 2500, eurMinor: 2500,
          exchanges: { amountMinor: 2500, count: 0, oldestOn: '2026-11-20' }, other: [],
        },
      ],
      iOwe: [
        {
          label: 'Familiar B', currency: 'EUR', totalMinor: 30000, eurMinor: 30000,
          exchanges: { amountMinor: 0, count: 0, oldestOn: null },
          other: [{
            ref: 'D2', leftMinor: 30000, startedOn: '2026-10-15', monthlyMinor: null, endsOn: null, note: null,
          }],
        },
        {
          label: 'Socio', currency: 'USD', totalMinor: 11000, eurMinor: 10000,
          exchanges: { amountMinor: 11000, count: 1, oldestOn: '2026-11-13' }, other: [],
        },
      ],
      toFix: [{ exchangeRef: 'C2', counterparty: 'Familiar B' }],
    },
    pots: [
      {
        label: 'Fondo F', currency: 'USD', balanceMinor: 84500, place: 'Bank Two', advanced: false,
        moves: [
          { on: '2026-11-20', kind: 'START', amountMinor: 80000, what: null, ref: 'E3' },
          { on: '2026-11-17', kind: 'OUT', amountMinor: 2500, what: 'Gasto F', ref: 'W2' },
          { on: '2026-11-16', kind: 'IN', amountMinor: 7000, what: 'C3', ref: 'W3' },
        ],
      },
      {
        label: 'Pote P', currency: 'EUR', balanceMinor: 4000, place: null, advanced: false,
        moves: [{ on: '2026-11-20', kind: 'START', amountMinor: 4000, what: null, ref: 'E1' }],
      },
      {
        label: 'Pote P', currency: 'USD', balanceMinor: -3000, place: null, advanced: true,
        moves: [{ on: '2026-11-18', kind: 'OUT', amountMinor: 3000, what: 'Gasto P', ref: 'W1' }],
      },
      { label: 'Pote Q', currency: 'USD', balanceMinor: null, place: null, advanced: false, moves: [] },
    ],
    rates: {
      source: 'dolarapi:paralelo',
      month: '2026-11',
      averageDiffPct: '-1.9',
      exchanges: [
        { ref: 'C1', on: '2026-10-08', own: '38.13', market: null },
        { ref: 'C2', on: '2026-11-13', own: '51.00', market: '52.00' },
        { ref: 'C3', on: '2026-11-16', own: '54.29', market: null },
      ],
    },
    spending: [
      {
        month: '2026-11', from: '2026-11-01', to: '2026-11-30', ownEurMinor: 106640, helpEurMinor: 7364,
        totalEurMinor: 114004, incomeEurMinor: 320000, netEurMinor: 205996, unvalued: [],
        byCurrency: [byCurrency('EUR', 102500, 1000, 320000), byCurrency('USD', 4500, 7000, 0)],
        daily: daily('2026-11', [
          [1, 2, 0], [3, 11, 90000], [12, 13, 102500], [14, 15, 106640], [16, 16, 113004], [17, 20, 114004],
        ]),
        incompleteReasons: ['in_progress', 'account_stale', 'exchanges_without_split'],
      },
      {
        month: '2026-10', from: '2026-10-01', to: '2026-10-31', ownEurMinor: 107573, helpEurMinor: 6303,
        totalEurMinor: 113876, incomeEurMinor: 320000, netEurMinor: 206124, unvalued: [],
        byCurrency: [byCurrency('EUR', 103433, 3267, 320000), byCurrency('USD', 4500, 3300, 0)],
        daily: daily('2026-10', [
          [1, 2, 0], [3, 8, 90000], [9, 11, 94200], [12, 13, 106700], [14, 19, 110840], [20, 31, 113876],
        ]),
        incompleteReasons: ['account_stale'],
      },
      {
        month: '2026-09', from: '2026-09-01', to: '2026-09-30', ownEurMinor: 106640, helpEurMinor: 0,
        totalEurMinor: 106640, incomeEurMinor: 320000, netEurMinor: 213360, unvalued: [],
        byCurrency: [byCurrency('EUR', 102500, 0, 320000), byCurrency('USD', 4500, 0, 0)],
        daily: daily('2026-09', [[1, 2, 0], [3, 11, 90000], [12, 13, 102500], [14, 30, 106640]]),
        incompleteReasons: ['history_starts_late', 'account_stale'],
      },
    ],
    helpYear: {
      year: 2026,
      from: '2026-09-01',
      totalEurMinor: 13667,
      people: [
        { label: 'Familiar A', eurMinor: 9400, byCurrency: [{ currency: 'USD', amountMinor: 10300 }] },
        { label: 'Familiar B', eurMinor: 2867, byCurrency: [{ currency: 'EUR', amountMinor: 2867 }] },
        { label: 'Otros', eurMinor: 1400, byCurrency: [{ currency: 'EUR', amountMinor: 1400 }] },
      ],
    },
    trips: [
      {
        ref: 'T2', name: 'Viaje A', totalEurMinor: 17573,
        groups: [
          { word: 'Vuelos', eurMinor: 12500, count: 1, exchange: false, day: '2026-11-12' },
          { word: 'Comida', eurMinor: 4140, count: 1, exchange: false, day: '2026-11-14' },
          { word: 'Bolívares', eurMinor: 933, count: 1, exchange: true, day: null },
        ],
        missing: [{ word: 'Bolívares', reason: 'not_own', exchangeRef: 'C3', currency: 'USD', amountMinor: 0 }],
        unvalued: [],
      },
      {
        ref: 'T1', name: 'Viaje B', totalEurMinor: 12500,
        groups: [{ word: 'Hotel', eurMinor: 12500, count: 1, exchange: false, day: '2026-10-12' }],
        missing: [], unvalued: [],
      },
    ],
    openItems: [
      { kind: 'LINK_FUNDING', code: 'P2', facts: { on: '2026-11-19', amountMinor: 6000 } },
      { kind: 'CONNECTION', code: null, facts: { name: 'Banco Uno', status: 'STALE', lastSuccessOn: '2026-11-10' } },
    ],
  });
});

test('an account without data, a debt without a euro value and signed opening moves parse', () => {
  const body: any = fullDashboard();
  Object.assign(body.have.accounts[0], { amount_minor: null, as_of: null, eur_minor: null, status: 'NO_DATA' });
  body.debts.owed_to_me[0].eur_minor = null;
  body.pots[0].moves[0].amount_minor = -2000;
  body.pots[1].moves[0].amount_minor = 0;
  const parsed = parseFinanceDashboard(body);
  assert.ok(parsed);
  const { amountMinor, asOf, eurMinor, status } = parsed.have.accounts[0];
  assert.deepEqual([amountMinor, asOf, eurMinor, status], [null, null, null, 'NO_DATA']);
  assert.equal(parsed.debts.owedToMe[0].eurMinor, null);
  assert.deepEqual([parsed.pots[0].moves[0].amountMinor, parsed.pots[1].moves[0].amountMinor], [-2000, 0]);
});

test('an account told apart by its type says it in Spanish, and so does the place of what is kept there', () => {
  const parsed = parseFinanceDashboard(savingsPotDashboard())!;
  assert.deepEqual(parsed.have.accounts.map(({ name }) => name),
    ['Banco Uno EUR corriente', 'Banco Uno EUR ahorro', 'Bank Two', 'Banco Uno']);
  assert.deepEqual(parsed.have.held.map(({ place }) => place),
    ['Bank Two', 'Bank Two', 'Banco Uno EUR ahorro', 'Banco Uno EUR ahorro', null]);
  assert.deepEqual(parsed.pots.map(({ place }) => place), ['Bank Two', 'Banco Uno EUR ahorro', 'Banco Uno EUR ahorro', null]);
});

test('only the last word of an account name changes, and only when it is the type of that account', () => {
  const nameOf = (name: string, type: string) =>
    parseFinanceDashboard({ ...emptyDashboard(), have: { ...emptyDashboard().have, accounts: [{ ...emptyDashboard().have.accounts[0], name, type }] } })!
      .have.accounts[0].name;
  for (const [type, word] of [
    ['CURRENT', 'corriente'], ['SAVINGS', 'ahorro'], ['BROKER_CASH', 'efectivo del bróker'], ['SECURITIES', 'inversiones'],
    ['EMPLOYEE_PLAN', 'plan de empleo'], ['CASH', 'efectivo'],
  ]) assert.equal(nameOf(`Banco Uno EUR ${type}`, type), `Banco Uno EUR ${word}`);
  assert.equal(nameOf('Banco Uno EUR PENSION', 'PENSION'), 'Banco Uno EUR PENSION');
  assert.equal(nameOf('Banco Uno EUR constructor', 'constructor'), 'Banco Uno EUR constructor');
  assert.equal(nameOf('Banco Uno EUR SAVINGS', 'CURRENT'), 'Banco Uno EUR SAVINGS');
  assert.equal(nameOf('CASH Uno SAVINGS EUR SAVINGS', 'SAVINGS'), 'CASH Uno SAVINGS EUR ahorro');
  assert.equal(nameOf('Banco MYCASH', 'CASH'), 'Banco MYCASH');
  assert.equal(nameOf('Banco Uno', 'CURRENT'), 'Banco Uno');
});

test('a place that is no account of the list stays as sent', () => {
  const body: any = savingsPotDashboard();
  body.have.held[0].place = 'Banco Tres EUR SAVINGS';
  body.pots[0].place = 'CASH_ABROAD';
  const parsed = parseFinanceDashboard(body)!;
  assert.deepEqual([parsed.have.held[0].place, parsed.pots[0].place], ['Banco Tres EUR SAVINGS', 'CASH_ABROAD']);
});

test('what the page does not use cannot refuse it', () => {
  for (const [path, value] of [
    ['debts.totals', undefined], ['debts.totals.owed_to_me.0.other_minor', '0'], ['debts.totals.i_owe.0.currency', 'x'],
    ['rates.exchanges.1.market_on', 'x'], ['rates.exchanges.1.diff_pct', '1.234'], ['rates.exchanges.1.diff_pct', undefined],
  ] as const) assert.ok(parseFinanceDashboard(withValue(path, value)), path);
});

test('spending is three consecutive months, newest first, starting with the month of today', () => {
  const months = (today: string, names: string[]) => {
    const body: any = emptyDashboard();
    body.today = today;
    body.spending = names.map((month) => ({ ...body.spending[0], month }));
    return parseFinanceDashboard(body);
  };
  assert.ok(months('2027-01-05', ['2027-01', '2026-12', '2026-11']));
  assert.ok(months('2027-02-28', ['2027-02', '2027-01', '2026-12']));
  for (const names of [
    [], ['2026-11', '2026-10'], ['2026-11', '2026-10', '2026-09', '2026-08'], ['2026-09', '2026-10', '2026-11'],
    ['2026-10', '2026-09', '2026-08'], ['2026-11', '2026-09', '2026-08'], ['2026-11', '2026-11', '2026-10'],
  ]) assert.equal(months('2026-11-20', names), null, names.join());
});

test('a timestamp must say its offset', () => {
  for (const at of ['2026-11-20T06:00:00Z', '2026-11-20T06:00:00.123456+01:00', '2026-11-20T06:00-04:30']) {
    assert.ok(parseFinanceDashboard(withValue('as_of', at)), at);
  }
  for (const at of ['2026-11-20T06:00:00', '2026-11-20T06:00', '2026-11-20T06:00:00+0100', '2026-11-20T06:00:00z ']) {
    for (const path of ['as_of', 'last_sync_at', 'have.accounts.0.as_of']) {
      assert.equal(parseFinanceDashboard(withValue(path, at)), null, `${path} ${at}`);
    }
  }
});

test('the exponent of a currency is two unless Finance says otherwise', () => {
  assert.deepEqual(['EUR', 'USD', 'VES', 'GBP', 'JPY', 'KRW', 'BHD', 'KWD'].map(exponent), [2, 2, 2, 2, 0, 0, 3, 3]);
});

test('a refusal names the field of our contract, with list positions as N and no value', () => {
  const refused = (body: unknown) => {
    const fields: string[] = [];
    assert.equal(parseFinanceDashboard(body, (field) => fields.push(field)), null);
    return fields;
  };
  const cases: Array<[string, unknown, string]> = [
    ['ok', false, 'ok'],
    ['as_of', 'Familiar A', 'as_of'],
    ['have.accounts.1.as_of', 'Familiar A', 'have.accounts.N.as_of'],
    ['have.accounts.1', 'Familiar A', 'have.accounts.N'],
    ['have.unvalued', ['Pote P'], 'have.unvalued.N'],
    ['history.3.eur_minor', 1.5, 'history.N.eur_minor'],
    ['debts.owed_to_me.0.other.0.monthly', '50.005', 'debts.owed_to_me.N.other.N.monthly'],
    ['debts.owed_to_me.0.exchanges.count', -1, 'debts.owed_to_me.N.exchanges.count'],
    ['pots.0.moves.0.on', 'x', 'pots.N.moves.N.on'],
    ['rates.exchanges.0.own', 1, 'rates.exchanges.N.own'],
    ['spending.0.by_currency.0.own.amount_minor', 'x', 'spending.N.by_currency.N.own.amount_minor'],
    ['spending.1.month', '2026-08', 'spending.N.month'],
    ['spending', [], 'spending'],
    ['help_year.people.0.by_currency.0.amount_minor', null, 'help_year.people.N.by_currency.N.amount_minor'],
    ['open_items.0.code', 2, 'open_items.N.code'],
  ];
  for (const [path, value, field] of cases) assert.deepEqual(refused(withValue(path, value)), [field], path);
  assert.deepEqual(refused('Familiar A'), ['body']);
  const fields: string[] = [];
  assert.ok(parseFinanceDashboard(fullDashboard(), (field) => fields.push(field)));
  assert.deepEqual(fields, []);
});

test('an empty or blank text fact of an open item is null, and the page stays', () => {
  for (const blank of ['', '  ']) {
    const facts = (kind: string, sent: unknown) => (itemOf(kind, sent) as any).facts;
    assert.equal(facts('EXPLAIN_INCOMING', { sender: blank }).sender, null);
    assert.equal(facts('PREVIOUS_UNPAID', { exchange_ref: blank }).exchangeRef, null);
    assert.equal(facts('REVIEW_OPENING', { counterparty: blank }).counterparty, null);
    assert.equal(facts('CONNECTION', { name: blank }).name, null);
  }
});
