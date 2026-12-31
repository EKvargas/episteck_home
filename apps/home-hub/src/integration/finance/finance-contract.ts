/**
 * Finance's GET /dashboard, checked and in camelCase. Amounts are integers in the minor units of their
 * currency; rates and percents stay decimal strings. The server's formatted text is not kept.
 *
 * A missing or wrong structural field refuses the whole payload. Extra fields are ignored. A newer Finance
 * may add values to the enums typed here with `'OTHER'` or `'other'`, and new kinds of open item: the page
 * keeps working with the generic one. A fact of an open item that is missing or wrong is `null`.
 */

export type AccountStatus = 'FRESH' | 'STALE' | 'REAUTH_DUE' | 'REAUTH_REQUIRED' | 'NO_DATA' | 'OTHER';
export type HeldReason = 'unknown_balance' | 'unknown_place' | 'cash_abroad' | 'advanced' | 'no_rate' | 'other';
export type ConnectionStatus = 'REAUTH_REQUIRED' | 'FAILING' | 'REAUTH_DUE' | 'STALE' | 'OTHER';
export type IncompleteReason =
  | 'in_progress' | 'history_starts_late' | 'account_stale' | 'hidden_accounts' | 'exchanges_without_split' | 'other';
/** `'OTHER'`: a move whose direction is not known, so it gets no sign. */
export type PotMoveKind = 'IN' | 'OUT' | 'START' | 'OTHER';

export interface Account {
  name: string;
  currency: string;
  type: string;
  amountMinor: number | null;
  eurMinor: number | null;
  asOf: string | null;
  status: AccountStatus;
  stale: boolean;
}

export interface HeldMoney {
  label: string;
  kind: 'POT' | 'PREPAYMENT';
  currency: string;
  /** Negative for an advanced pot. */
  amountMinor: number | null;
  eurMinor: number | null;
  /** An account name, `CASH_ABROAD`, or `null`. */
  place: string | null;
  subtracted: boolean;
  reason: HeldReason | null;
}

export interface DebtRow {
  label: string;
  currency: string;
  totalMinor: number;
  eurMinor: number | null;
  exchanges: { amountMinor: number; count: number; oldestOn: string | null };
  other: {
    ref: string;
    leftMinor: number;
    startedOn: string;
    monthlyMinor: number | null;
    endsOn: string | null;
    note: string | null;
  }[];
}

export interface DebtTotal {
  currency: string;
  totalMinor: number;
  exchangesMinor: number;
  otherMinor: number;
}

export interface Pot {
  label: string;
  currency: string;
  balanceMinor: number | null;
  place: string | null;
  advanced: boolean;
  /** `amountMinor` keeps its sign for `START` and is positive for every other kind. */
  moves: { on: string; kind: PotMoveKind; amountMinor: number; what: string | null; ref: string }[];
}

export interface RatedExchange {
  ref: string;
  on: string;
  own: string;
  market: string | null;
  marketOn: string | null;
  diffPct: string | null;
}

export interface SpendingMonth {
  month: string;
  from: string;
  to: string;
  ownEurMinor: number;
  helpEurMinor: number;
  totalEurMinor: number;
  incomeEurMinor: number;
  netEurMinor: number;
  unvalued: string[];
  byCurrency: { currency: string; ownMinor: number; helpMinor: number; incomeMinor: number }[];
  daily: { day: string; totalEurMinor: number }[];
  incompleteReasons: IncompleteReason[];
}

export interface HelpPerson {
  label: string;
  eurMinor: number;
  byCurrency: { currency: string; amountMinor: number }[];
}

export type OpenItem = { code: string | null } & (
  | { kind: 'EXPLAIN_INCOMING'; facts: { on: string | null; currency: string | null; amountMinor: number | null; sender: string | null } }
  /** `amountMinor` is in EUR. */
  | { kind: 'LINK_FUNDING'; facts: { on: string | null; amountMinor: number | null } }
  | { kind: 'PREVIOUS_UNPAID'; facts: { exchangeRef: string | null; on: string | null; usdMinor: number | null } }
  | { kind: 'REVIEW_OPENING'; facts: { counterparty: string | null; isPot: boolean | null } }
  | { kind: 'CONFIRM'; facts: { command: string | null } }
  | { kind: 'CONNECTION'; facts: { name: string | null; status: ConnectionStatus | null; lastSuccessOn: string | null } }
  | { kind: 'OTHER' }
);

export interface FinanceDashboard {
  asOf: string;
  today: string;
  lastSyncAt: string | null;
  have: {
    totalEurMinor: number | null;
    inAccountsEurMinor: number | null;
    rateDate: string | null;
    staleRates: boolean;
    unvalued: string[];
    accounts: Account[];
    held: HeldMoney[];
  };
  history: { day: string; eurMinor: number; complete: boolean }[];
  debts: {
    owedToMe: DebtRow[];
    iOwe: DebtRow[];
    totals: { owedToMe: DebtTotal[]; iOwe: DebtTotal[] };
    toFix: { exchangeRef: string; counterparty: string }[];
  };
  pots: Pot[];
  rates: { source: string; month: string; averageDiffPct: string | null; exchanges: RatedExchange[] };
  spending: SpendingMonth[];
  helpYear: { year: number; from: string; totalEurMinor: number; people: HelpPerson[] };
  openItems: OpenItem[];
}

type Wire = Record<string, unknown>;
type Read<T> = (value: unknown) => T;

/** Carries no value of the payload: names, notes and amounts must not reach a log. */
function refuse(): never {
  throw new Error('invalid finance payload');
}

const object: Read<Wire> = (v) => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Wire) : refuse());
const list = <T>(v: unknown, item: Read<T>): T[] => (Array.isArray(v) ? v.map(item) : refuse());
const nullable = <T>(v: unknown, read: Read<T>): T | null => (v === null ? null : read(v));
const text: Read<string> = (v) => (typeof v === 'string' ? v : refuse());
const bool: Read<boolean> = (v) => (typeof v === 'boolean' ? v : refuse());
const int: Read<number> = (v) => (Number.isSafeInteger(v) ? (v as number) : refuse());
const count: Read<number> = (v) => (int(v) >= 0 ? (v as number) : refuse());
const matching = (pattern: RegExp): Read<string> => (v) => (typeof v === 'string' && pattern.test(v) ? v : refuse());
const currency = matching(/^[A-Z]{3}$/);
const month = matching(/^\d{4}-(0[1-9]|1[0-2])$/);
const decimal = matching(/^-?\d+(\.\d{1,2})?$/);

const day: Read<string> = (v) => {
  const s = matching(/^\d{4}-\d{2}-\d{2}$/)(v);
  const at = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(s) ? s : refuse();
};
const instant: Read<string> = (v) => {
  const s = matching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/)(v);
  day(s.slice(0, 10));
  return Number.isNaN(Date.parse(s)) ? refuse() : s;
};

/** A value of a list that may grow: a string this Hub does not know becomes `generic`. */
const growing = <T extends string, G extends string>(known: readonly T[], generic: G): Read<T | G> => (v) => {
  const s = text(v);
  return (known as readonly string[]).includes(s) ? (s as T) : generic;
};
const accountStatus = growing(['FRESH', 'STALE', 'REAUTH_DUE', 'REAUTH_REQUIRED', 'NO_DATA'], 'OTHER');
const heldReason = growing(['unknown_balance', 'unknown_place', 'cash_abroad', 'advanced', 'no_rate'], 'other');
const connectionStatus = growing(['REAUTH_REQUIRED', 'FAILING', 'REAUTH_DUE', 'STALE'], 'OTHER');
const incompleteReason = growing(
  ['in_progress', 'history_starts_late', 'account_stale', 'hidden_accounts', 'exchanges_without_split'], 'other');
const potMoveKind = growing(['IN', 'OUT', 'START'], 'OTHER');
const heldKind: Read<'POT' | 'PREPAYMENT'> = (v) => (v === 'POT' || v === 'PREPAYMENT' ? v : refuse());

/** Currencies whose minor unit is not a hundredth, as in Finance's money module. */
const EXPONENTS: Record<string, number> = { JPY: 0, KRW: 0, BHD: 3, KWD: 3 };

/** Decimal text to minor units, digit by digit: no floating-point step. */
const minorOf = (code: string): Read<number> => (v) => {
  const places = EXPONENTS[code] ?? 2;
  const parts = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text(v));
  if (!parts || (parts[3]?.length ?? 0) > places) return refuse();
  const units = int(Number(parts[2] + (parts[3] ?? '').padEnd(places, '0')));
  return parts[1] && units !== 0 ? -units : units;
};

function account(v: unknown): Account {
  const o = object(v);
  return {
    name: text(o.name),
    currency: currency(o.currency),
    type: text(o.type),
    amountMinor: nullable(o.amount_minor, int),
    eurMinor: nullable(o.eur_minor, int),
    asOf: nullable(o.as_of, instant),
    status: accountStatus(o.status),
    stale: bool(o.stale),
  };
}

function held(v: unknown): HeldMoney {
  const o = object(v);
  return {
    label: text(o.label),
    kind: heldKind(o.kind),
    currency: currency(o.currency),
    amountMinor: nullable(o.amount_minor, int),
    eurMinor: nullable(o.eur_minor, int),
    place: nullable(o.place, text),
    subtracted: bool(o.subtracted),
    reason: nullable(o.reason, heldReason),
  };
}

function debtRow(v: unknown): DebtRow {
  const o = object(v);
  const code = currency(o.currency);
  const exchanges = object(o.exchanges);
  return {
    label: text(o.label),
    currency: code,
    totalMinor: int(o.total_minor),
    eurMinor: nullable(o.eur_minor, int),
    exchanges: {
      amountMinor: int(exchanges.amount_minor),
      count: count(exchanges.count),
      oldestOn: nullable(exchanges.oldest_on, day),
    },
    other: list(o.other, (entry) => {
      const d = object(entry);
      return {
        ref: text(d.ref),
        leftMinor: int(d.left_minor),
        startedOn: day(d.started_on),
        monthlyMinor: nullable(d.monthly, minorOf(code)),
        endsOn: nullable(d.ends_on, day),
        note: nullable(d.note, text),
      };
    }),
  };
}

function debtTotal(v: unknown): DebtTotal {
  const o = object(v);
  return {
    currency: currency(o.currency),
    totalMinor: int(o.total_minor),
    exchangesMinor: int(o.exchanges_minor),
    otherMinor: int(o.other_minor),
  };
}

function pot(v: unknown): Pot {
  const o = object(v);
  return {
    label: text(o.label),
    currency: currency(o.currency),
    balanceMinor: nullable(o.balance_minor, int),
    place: nullable(o.place, text),
    advanced: bool(o.advanced),
    moves: list(o.moves, (entry) => {
      const m = object(entry);
      return {
        on: day(m.on),
        kind: potMoveKind(m.kind),
        amountMinor: int(m.amount_minor),
        what: nullable(m.what, text),
        ref: text(m.ref),
      };
    }),
  };
}

function ratedExchange(v: unknown): RatedExchange {
  const o = object(v);
  return {
    ref: text(o.ref),
    on: day(o.on),
    own: decimal(o.own),
    market: nullable(o.market, decimal),
    marketOn: nullable(o.market_on, day),
    diffPct: nullable(o.diff_pct, decimal),
  };
}

function spendingMonth(v: unknown): SpendingMonth {
  const o = object(v);
  return {
    month: month(o.month),
    from: day(o.from),
    to: day(o.to),
    ownEurMinor: int(o.own_eur_minor),
    helpEurMinor: int(o.help_eur_minor),
    totalEurMinor: int(o.total_eur_minor),
    incomeEurMinor: int(o.income_eur_minor),
    netEurMinor: int(o.net_eur_minor),
    unvalued: list(o.unvalued, currency),
    byCurrency: list(o.by_currency, (entry) => {
      const c = object(entry);
      return {
        currency: currency(c.currency),
        ownMinor: int(object(c.own).amount_minor),
        helpMinor: int(object(c.help).amount_minor),
        incomeMinor: int(object(c.income).amount_minor),
      };
    }),
    daily: list(o.daily, (entry) => {
      const d = object(entry);
      return { day: day(d.day), totalEurMinor: int(d.total_eur_minor) };
    }),
    incompleteReasons: list(o.incomplete_reasons, incompleteReason),
  };
}

function helpPerson(v: unknown): HelpPerson {
  const o = object(v);
  return {
    label: text(o.label),
    eurMinor: int(o.eur_minor),
    byCurrency: list(o.by_currency, (entry) => {
      const c = object(entry);
      return { currency: currency(c.currency), amountMinor: int(c.amount_minor) };
    }),
  };
}

/** A fact that is missing or wrong is left out of its sentence; it never refuses the page. */
function fact<T>(value: unknown, read: Read<T>): T | null {
  try {
    return value === null || value === undefined ? null : read(value);
  } catch {
    return null;
  }
}

function openItem(v: unknown): OpenItem {
  const o = object(v);
  const kind = text(o.kind);
  const code = nullable(o.code, text);
  const f: Wire = fact(o.facts, object) ?? {};
  switch (kind) {
    case 'EXPLAIN_INCOMING': {
      const unit = fact(f.currency, currency);
      return {
        kind, code,
        facts: {
          on: fact(f.on, day),
          currency: unit,
          amountMinor: unit === null ? null : fact(f.amount, minorOf(unit)),
          sender: fact(f.sender, text),
        },
      };
    }
    case 'LINK_FUNDING':
      return { kind, code, facts: { on: fact(f.on, day), amountMinor: fact(f.amount, minorOf('EUR')) } };
    case 'PREVIOUS_UNPAID':
      return {
        kind, code,
        facts: { exchangeRef: fact(f.exchange_ref, text), on: fact(f.on, day), usdMinor: fact(f.usd, minorOf('USD')) },
      };
    case 'REVIEW_OPENING':
      return { kind, code, facts: { counterparty: fact(f.counterparty, text), isPot: fact(f.is_pot, bool) } };
    case 'CONFIRM':
      return { kind, code, facts: { command: fact(f.command, text) } };
    case 'CONNECTION':
      return {
        kind, code,
        facts: {
          name: fact(f.name, text),
          status: fact(f.status, connectionStatus),
          lastSuccessOn: fact(f.last_success_on, day),
        },
      };
    default:
      return { kind: 'OTHER', code };
  }
}

function dashboard(body: unknown): FinanceDashboard {
  const o = object(body);
  if (o.ok !== true) return refuse();
  const have = object(o.have);
  const debts = object(o.debts);
  const totals = object(debts.totals);
  const rates = object(o.rates);
  const helpYear = object(o.help_year);
  return {
    asOf: instant(o.as_of),
    today: day(o.today),
    lastSyncAt: nullable(o.last_sync_at, instant),
    have: {
      totalEurMinor: nullable(have.total_eur_minor, int),
      inAccountsEurMinor: nullable(have.in_accounts_eur_minor, int),
      rateDate: nullable(have.rate_date, day),
      staleRates: bool(have.stale_rates),
      unvalued: list(have.unvalued, currency),
      accounts: list(have.accounts, account),
      held: list(have.held, held),
    },
    history: list(o.history, (entry) => {
      const h = object(entry);
      return { day: day(h.day), eurMinor: int(h.eur_minor), complete: bool(h.complete) };
    }),
    debts: {
      owedToMe: list(debts.owed_to_me, debtRow),
      iOwe: list(debts.i_owe, debtRow),
      totals: { owedToMe: list(totals.owed_to_me, debtTotal), iOwe: list(totals.i_owe, debtTotal) },
      toFix: list(debts.to_fix, (entry) => {
        const t = object(entry);
        return { exchangeRef: text(t.exchange_ref), counterparty: text(t.counterparty) };
      }),
    },
    pots: list(o.pots, pot),
    rates: {
      source: text(rates.source),
      month: month(rates.month),
      averageDiffPct: nullable(rates.average_diff_pct, decimal),
      exchanges: list(rates.exchanges, ratedExchange),
    },
    spending: list(o.spending, spendingMonth),
    helpYear: {
      year: int(helpYear.year),
      from: day(helpYear.from),
      totalEurMinor: int(helpYear.total_eur_minor),
      people: list(helpYear.people, helpPerson),
    },
    openItems: list(o.open_items, openItem),
  };
}

export function parseFinanceDashboard(body: unknown): FinanceDashboard | null {
  try {
    return dashboard(body);
  } catch {
    return null;
  }
}
