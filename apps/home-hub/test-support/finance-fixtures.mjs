// Synthetic wire bodies of Finance's GET /dashboard, shared by the unit tests and the fake Finance server.
// The full one is the payload Finance's own tests write; every builder returns a fresh copy.
import { readFileSync } from 'node:fs';

const FINANCE_PAYLOAD = new URL('../../../services/finance/tests/fixtures/dashboard.json', import.meta.url);

export const fullDashboard = () => JSON.parse(readFileSync(FINANCE_PAYLOAD, 'utf8'));

const account = (over = {}) => ({
  name: 'Banco Uno', currency: 'EUR', type: 'CURRENT', amount_minor: 100000, amount: '1000.00', eur_minor: 100000,
  as_of: '2026-11-20T06:00:00+00:00', status: 'FRESH', stale: false, ...over,
});

const emptyMonth = (month, to) => ({
  month, from: `${month}-01`, to: `${month}-${to}`, own_eur_minor: 0, help_eur_minor: 0, total_eur_minor: 0,
  income_eur_minor: 0, net_eur_minor: 0, unvalued: [], by_currency: [],
  daily: [{ day: `${month}-01`, total_eur_minor: 0 }], incomplete_reasons: [],
});

/** One account and nothing else: no debts, pots, rates or open items, one day of history. */
export const emptyDashboard = () => ({
  ok: true, as_of: '2026-11-20T10:00:00+00:00', today: '2026-11-20', last_sync_at: '2026-11-20T06:20:00+00:00',
  have: {
    total_eur_minor: 100000, in_accounts_eur_minor: 100000, rate_date: null, stale_rates: false, unvalued: [],
    accounts: [account()], held: [],
  },
  history: [{ day: '2026-11-20', eur_minor: 100000, complete: true }],
  debts: { owed_to_me: [], i_owe: [], totals: { owed_to_me: [], i_owe: [] }, to_fix: [] },
  pots: [],
  rates: { source: 'dolarapi:paralelo', month: '2026-11', average_diff_pct: null, exchanges: [] },
  spending: [emptyMonth('2026-11', '30'), emptyMonth('2026-10', '31'), emptyMonth('2026-09', '30')],
  help_year: { year: 2026, from: '2026-01-01', total_eur_minor: 0, people: [] },
  trips: [],
  open_items: [],
});

const tripGroup = (word, eur_minor, over = {}) => ({ word, eur_minor, count: 1, exchange: false, day: '2026-11-10', ...over });
const trip = (number, name, groups, missing = []) => ({
  ref: `T${number}`, name, total_eur_minor: groups.reduce((sum, { eur_minor }) => sum + eur_minor, 0), groups, missing,
  unvalued: [...new Set(missing.filter(({ reason }) => reason === 'no_rate').map(({ currency }) => currency))],
});

/** The full one with two trips. Three costs are not in the newer one, each for its own reason, and one is not in the older one. */
export function tripsDashboard() {
  const body = fullDashboard();
  body.trips = [
    trip(2, 'Viaje A', [tripGroup('Vuelos', 40000), tripGroup('Bolívares', 22000, { count: 3, exchange: true, day: null })],
      [
        { word: 'Bolívares', reason: 'unpaid', exchange_ref: 'C9', currency: 'USD', amount_minor: 15000 },
        { word: 'Comida', reason: 'not_own', exchange_ref: null, currency: 'EUR', amount_minor: 3000 },
        { word: 'Regalos', reason: 'no_rate', exchange_ref: null, currency: 'VES', amount_minor: 500000 },
      ]),
    trip(1, 'Viaje B', [tripGroup('Hotel', 31000)],
      [{ word: 'Taxi', reason: 'not_own', exchange_ref: null, currency: 'EUR', amount_minor: 2000 }]),
  ];
  return body;
}

/**
 * The full one with a trip of seven words. Some are longer than the chat takes (60 characters for a name, 40 for a
 * word) and have no space: the contract has no such limit, so the card has to hold without it.
 */
export function longTripsDashboard() {
  const body = fullDashboard();
  const endless = 'Viajelarguísimo'.repeat(8);
  body.trips = [
    trip(2, `${endless} con toda la familia`, [
      tripGroup(endless, 123456700), tripGroup('Boletos de avión, maletas y asientos de toda la familia', 9876500, { count: 12, day: null }),
      tripGroup('Comida', 50000), tripGroup('Hotel', 40000), tripGroup('Taxi', 30000, { count: 4, day: null }),
      tripGroup('Bolívares', 20000, { count: 2, exchange: true, day: null }), tripGroup('Regalos', 10000),
    ], [{ word: endless, reason: 'gone', exchange_ref: null, currency: null, amount_minor: null }]),
    trip(1, endless, [tripGroup('Hotel', 123456700)]),
  ];
  return body;
}

/** The full one with Pote P kept in the savings account, which Finance names by its type. */
export function savingsPotDashboard() {
  const body = fullDashboard();
  const place = 'Banco Uno EUR SAVINGS';
  const [, , inEuros, advanced] = body.have.held;
  Object.assign(inEuros, { place, subtracted: true, reason: null });
  advanced.place = place;
  for (const pot of body.pots.filter(({ label }) => label === 'Pote P')) pot.place = place;
  body.have.total_eur_minor -= inEuros.eur_minor;
  for (const day of body.history) day.eur_minor -= inEuros.eur_minor;
  return body;
}

/** Two people who paid ahead and no pot, one connection of two banks that fails, an exchange without a parallel rate. */
export function aheadDashboard() {
  const body = emptyDashboard();
  const credit = (label, currency, amount_minor, amount, eur_minor) => ({
    label, kind: 'PREPAYMENT', currency, amount_minor, amount, eur_minor, place: 'Banco Uno', subtracted: true, reason: null,
  });
  body.have.accounts.push(account({
    name: 'Bank Two', currency: 'USD', amount_minor: null, amount: null, eur_minor: null, as_of: null, status: 'NO_DATA',
  }));
  body.have.held = [credit('Familiar A', 'USD', 7000, '70.00', 6364), credit('Familiar B', 'EUR', 5000, '50.00', 5000)];
  body.have.total_eur_minor = 88636;
  body.history[0].eur_minor = 88636;
  body.rates.exchanges = [{ ref: 'C1', on: '2026-11-08', own: '44.00', market: null, market_on: null, diff_pct: null }];
  body.open_items = [{
    code: null, kind: 'CONNECTION', facts: { name: 'Banco Uno, Bank Two', status: 'FAILING', last_success_on: '2026-11-20' },
  }];
  return body;
}

/** The empty one with a bank that stopped answering and a debt that is months old. */
export function staleDashboard() {
  const body = emptyDashboard();
  body.have.accounts = [account({ as_of: '2026-11-02T06:00:00+00:00', status: 'STALE', stale: true })];
  body.debts.owed_to_me = [{
    label: 'Familiar A', currency: 'EUR', total_minor: 5000, total: '50.00', eur_minor: 5000,
    exchanges: { amount_minor: 0, amount: '0.00', count: 0, oldest_on: null },
    other: [{
      ref: 'D1', left_minor: 5000, left: '50.00', started_on: '2026-06-01', monthly: null, ends_on: null, note: null,
    }],
  }];
  body.debts.totals.owed_to_me = [
    { currency: 'EUR', total_minor: 5000, total: '50.00', exchanges_minor: 0, other_minor: 5000 },
  ];
  body.open_items = [{
    code: null, kind: 'CONNECTION', facts: { name: 'Banco Uno', status: 'STALE', last_success_on: '2026-11-02' },
  }];
  return body;
}
