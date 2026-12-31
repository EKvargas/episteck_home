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
  open_items: [],
});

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
