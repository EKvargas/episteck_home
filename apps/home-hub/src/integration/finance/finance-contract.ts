/**
 * Finance's GET /dashboard, checked and in camelCase. Amounts are integers in the minor units of their
 * currency; rates and percents stay decimal strings. The server's formatted text is not kept.
 *
 * A missing or wrong structural field refuses the whole payload. Only `trips` may be missing: a Finance older
 * than this Hub does not send it. Extra fields, and those of Finance that the page does not use (`debts.totals`,
 * `market_on`, `diff_pct`), are ignored. A newer Finance may add values to the enums typed here with `'OTHER'`
 * or `'other'`, and new kinds of open item: the page keeps working with the generic one. A fact of an open item
 * that is missing or wrong is `null`.
 */

export type AccountStatus = 'FRESH' | 'STALE' | 'REAUTH_DUE' | 'REAUTH_REQUIRED' | 'NO_DATA' | 'OTHER';
export type HeldReason = 'unknown_balance' | 'unknown_place' | 'cash_abroad' | 'advanced' | 'no_rate' | 'other';
export type ConnectionStatus = 'REAUTH_REQUIRED' | 'FAILING' | 'REAUTH_DUE' | 'STALE' | 'OTHER';
export type IncompleteReason =
  | 'in_progress' | 'history_starts_late' | 'account_stale' | 'hidden_accounts' | 'exchanges_without_split' | 'other';
/** Why a cost is not in the total of its trip. */
export type TripMissingReason = 'unpaid' | 'not_own' | 'no_rate' | 'other';
/** `'OTHER'`: a move whose direction is not known, so it gets no sign. */
export type PotMoveKind = 'IN' | 'OUT' | 'START' | 'OTHER';

export interface Account {
  /** The bank, or bank, currency and type where the bank has two accounts in one currency. Not unique. */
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

/** The costs of a trip under one word of the owner: payments, or the owner's part of exchanges. */
export interface TripGroup {
  word: string;
  eurMinor: number;
  count: number;
  exchange: boolean;
  /** Only of a single payment. */
  day: string | null;
}

export interface TripMissing {
  word: string;
  reason: TripMissingReason;
  /** `null` for a payment. */
  exchangeRef: string | null;
  currency: string | null;
  amountMinor: number | null;
}

export interface Trip {
  ref: string;
  name: string;
  totalEurMinor: number;
  /** The largest first. */
  groups: TripGroup[];
  missing: TripMissing[];
  /** The currencies without a rate. Read for completeness: the sentences of `missing` already say it. */
  unvalued: string[];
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
    toFix: { exchangeRef: string; counterparty: string }[];
  };
  pots: Pot[];
  rates: { source: string; month: string; averageDiffPct: string | null; exchanges: RatedExchange[] };
  spending: SpendingMonth[];
  helpYear: { year: number; from: string; totalEurMinor: number; people: HelpPerson[] };
  /** The newest first. */
  trips: Trip[];
  openItems: OpenItem[];
}

type Wire = Record<string, unknown>;
type Read<T> = (value: unknown) => T;

/** Carries the field's path in our contract and no value of the payload: names, notes and amounts must not reach a log. */
class Refusal extends Error {
  readonly path: string;

  constructor(path = '') {
    super('invalid finance payload');
    this.path = path;
  }
}

function refuse(): never {
  throw new Refusal();
}

/** Run a read one step deeper. `step` is a key of our contract, or `N` for any list position. */
function at<T>(step: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    throw new Refusal(error.path ? `${step}.${error.path}` : step);
  }
}

const object: Read<Wire> = (v) => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Wire) : refuse());
const record = <T>(read: (o: Wire) => T): Read<T> => (v) => read(object(v));
const field = <T>(o: Wire, key: string, read: Read<T>): T => at(key, () => read(o[key]));
const list = <T>(v: unknown, item: Read<T>): T[] =>
  (Array.isArray(v) ? v.map((entry) => at('N', () => item(entry))) : refuse());
const listOf = <T>(item: Read<T>): Read<T[]> => (v) => list(v, item);
const nullable = <T>(read: Read<T>): Read<T | null> => (v) => (v === null ? null : read(v));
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
  const date = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(s) ? s : refuse();
};
/** A timestamp without an offset would be read in the viewer's own time zone, so it is refused. */
const instant: Read<string> = (v) => {
  const s = matching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/)(v);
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
const tripMissingReason = growing(['unpaid', 'not_own', 'no_rate'], 'other');
const heldKind: Read<'POT' | 'PREPAYMENT'> = (v) => (v === 'POT' || v === 'PREPAYMENT' ? v : refuse());

/** Currencies whose minor unit is not a hundredth, as in Finance's money module. */
const EXPONENTS: Record<string, number> = { JPY: 0, KRW: 0, BHD: 3, KWD: 3 };

/** How many decimals a currency's minor unit has. */
export function exponent(currency: string): number {
  return EXPONENTS[currency] ?? 2;
}

/** Decimal text to minor units, digit by digit: no floating-point step. */
const minorOf = (code: string): Read<number> => (v) => {
  const places = exponent(code);
  const parts = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text(v));
  if (!parts || (parts[3]?.length ?? 0) > places) return refuse();
  const units = int(Number(parts[2] + (parts[3] ?? '').padEnd(places, '0')));
  return parts[1] && units !== 0 ? -units : units;
};

const account = record((o): Account => ({
  name: field(o, 'name', text),
  currency: field(o, 'currency', currency),
  type: field(o, 'type', text),
  amountMinor: field(o, 'amount_minor', nullable(int)),
  eurMinor: field(o, 'eur_minor', nullable(int)),
  asOf: field(o, 'as_of', nullable(instant)),
  status: field(o, 'status', accountStatus),
  stale: field(o, 'stale', bool),
}));

/** How an account of each type is called, in Spanish; a type that is not here keeps its own word. */
const ACCOUNT_TYPES: Record<string, string> = {
  CURRENT: 'corriente', SAVINGS: 'ahorro', BROKER_CASH: 'efectivo del bróker', SECURITIES: 'inversiones',
  EMPLOYEE_PLAN: 'plan de empleo', CASH: 'efectivo',
};

/** Finance ends the name of an account with its type when the bank has another one in that currency. */
function spanishName({ name, type }: Account): string {
  return Object.hasOwn(ACCOUNT_TYPES, type) && name.endsWith(` ${type}`)
    ? name.slice(0, -type.length) + ACCOUNT_TYPES[type]
    : name;
}

/** The account names in Spanish, also where a pot or a held row names one as its place: both stay equal. */
function withSpanishNames(page: FinanceDashboard): FinanceDashboard {
  const { have, pots } = page;
  const names = new Map(have.accounts.map((one) => [one.name, spanishName(one)]));
  const placed = <T extends { place: string | null }>(row: T): T =>
    ({ ...row, place: row.place === null ? null : names.get(row.place) ?? row.place });
  return {
    ...page,
    have: { ...have, accounts: have.accounts.map((one) => ({ ...one, name: spanishName(one) })), held: have.held.map(placed) },
    pots: pots.map(placed),
  };
}

const held = record((o): HeldMoney => ({
  label: field(o, 'label', text),
  kind: field(o, 'kind', heldKind),
  currency: field(o, 'currency', currency),
  amountMinor: field(o, 'amount_minor', nullable(int)),
  eurMinor: field(o, 'eur_minor', nullable(int)),
  place: field(o, 'place', nullable(text)),
  subtracted: field(o, 'subtracted', bool),
  reason: field(o, 'reason', nullable(heldReason)),
}));

const debtRow = record((o): DebtRow => {
  const code = field(o, 'currency', currency);
  return {
    label: field(o, 'label', text),
    currency: code,
    totalMinor: field(o, 'total_minor', int),
    eurMinor: field(o, 'eur_minor', nullable(int)),
    exchanges: field(o, 'exchanges', record((e) => ({
      amountMinor: field(e, 'amount_minor', int),
      count: field(e, 'count', count),
      oldestOn: field(e, 'oldest_on', nullable(day)),
    }))),
    other: field(o, 'other', listOf(record((d) => ({
      ref: field(d, 'ref', text),
      leftMinor: field(d, 'left_minor', int),
      startedOn: field(d, 'started_on', day),
      monthlyMinor: field(d, 'monthly', nullable(minorOf(code))),
      endsOn: field(d, 'ends_on', nullable(day)),
      note: field(d, 'note', nullable(text)),
    })))),
  };
});

const pot = record((o): Pot => ({
  label: field(o, 'label', text),
  currency: field(o, 'currency', currency),
  balanceMinor: field(o, 'balance_minor', nullable(int)),
  place: field(o, 'place', nullable(text)),
  advanced: field(o, 'advanced', bool),
  moves: field(o, 'moves', listOf(record((m) => ({
    on: field(m, 'on', day),
    kind: field(m, 'kind', potMoveKind),
    amountMinor: field(m, 'amount_minor', int),
    what: field(m, 'what', nullable(text)),
    ref: field(m, 'ref', text),
  })))),
}));

const ratedExchange = record((o): RatedExchange => ({
  ref: field(o, 'ref', text),
  on: field(o, 'on', day),
  own: field(o, 'own', decimal),
  market: field(o, 'market', nullable(decimal)),
}));

const ownAmount = record((o) => field(o, 'amount_minor', int));

const spendingMonth = record((o): SpendingMonth => ({
  month: field(o, 'month', month),
  from: field(o, 'from', day),
  to: field(o, 'to', day),
  ownEurMinor: field(o, 'own_eur_minor', int),
  helpEurMinor: field(o, 'help_eur_minor', int),
  totalEurMinor: field(o, 'total_eur_minor', int),
  incomeEurMinor: field(o, 'income_eur_minor', int),
  netEurMinor: field(o, 'net_eur_minor', int),
  unvalued: field(o, 'unvalued', listOf(currency)),
  byCurrency: field(o, 'by_currency', listOf(record((c) => ({
    currency: field(c, 'currency', currency),
    ownMinor: field(c, 'own', ownAmount),
    helpMinor: field(c, 'help', ownAmount),
    incomeMinor: field(c, 'income', ownAmount),
  })))),
  daily: field(o, 'daily', listOf(record((d) => ({
    day: field(d, 'day', day),
    totalEurMinor: field(d, 'total_eur_minor', int),
  })))),
  incompleteReasons: field(o, 'incomplete_reasons', listOf(incompleteReason)),
}));

/** `YYYY-MM` of the month `back` months before the one of `today`. */
function monthBefore(today: string, back: number): string {
  const months = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 - back;
  return `${String(Math.floor(months / 12)).padStart(4, '0')}-${String((months % 12) + 1).padStart(2, '0')}`;
}

/** This month and the two before it, newest first: the page reads them by position. */
const spendingMonths = (today: string): Read<SpendingMonth[]> => (v) => {
  const months = list(v, spendingMonth);
  if (months.length !== 3) return refuse();
  months.forEach((entry, back) => {
    if (entry.month !== monthBefore(today, back)) at('N', () => at('month', refuse));
  });
  return months;
};

const helpPerson = record((o): HelpPerson => ({
  label: field(o, 'label', text),
  eurMinor: field(o, 'eur_minor', int),
  byCurrency: field(o, 'by_currency', listOf(record((c) => ({
    currency: field(c, 'currency', currency),
    amountMinor: field(c, 'amount_minor', int),
  })))),
}));

const trip = record((o): Trip => ({
  ref: field(o, 'ref', text),
  name: field(o, 'name', text),
  totalEurMinor: field(o, 'total_eur_minor', int),
  groups: field(o, 'groups', listOf(record((g) => ({
    word: field(g, 'word', text),
    eurMinor: field(g, 'eur_minor', int),
    count: field(g, 'count', count),
    exchange: field(g, 'exchange', bool),
    day: field(g, 'day', nullable(day)),
  })))),
  missing: field(o, 'missing', listOf(record((m) => ({
    word: field(m, 'word', text),
    reason: field(m, 'reason', tripMissingReason),
    exchangeRef: field(m, 'exchange_ref', nullable(text)),
    currency: field(m, 'currency', nullable(currency)),
    amountMinor: field(m, 'amount_minor', nullable(int)),
  })))),
  unvalued: field(o, 'unvalued', listOf(currency)),
}));

/** A fact that is missing or wrong is left out of its sentence; it never refuses the page. */
function fact<T>(value: unknown, read: Read<T>): T | null {
  try {
    return value === null || value === undefined ? null : read(value);
  } catch {
    return null;
  }
}

/** A text fact that names something: empty or blank text names nothing. */
const filled: Read<string> = (v) => (text(v).trim() ? text(v) : refuse());

const openItem = record((o): OpenItem => {
  const kind = field(o, 'kind', text);
  const code = field(o, 'code', nullable(text));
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
          sender: fact(f.sender, filled),
        },
      };
    }
    case 'LINK_FUNDING':
      return { kind, code, facts: { on: fact(f.on, day), amountMinor: fact(f.amount, minorOf('EUR')) } };
    case 'PREVIOUS_UNPAID':
      return {
        kind, code,
        facts: { exchangeRef: fact(f.exchange_ref, filled), on: fact(f.on, day), usdMinor: fact(f.usd, minorOf('USD')) },
      };
    case 'REVIEW_OPENING':
      return { kind, code, facts: { counterparty: fact(f.counterparty, filled), isPot: fact(f.is_pot, bool) } };
    case 'CONFIRM':
      return { kind, code, facts: { command: fact(f.command, text) } };
    case 'CONNECTION':
      return {
        kind, code,
        facts: {
          name: fact(f.name, filled),
          status: fact(f.status, connectionStatus),
          lastSuccessOn: fact(f.last_success_on, day),
        },
      };
    default:
      return { kind: 'OTHER', code };
  }
});

const dashboard = record((o): FinanceDashboard => {
  field(o, 'ok', (v) => (v === true ? v : refuse()));
  const today = field(o, 'today', day);
  return {
    asOf: field(o, 'as_of', instant),
    today,
    lastSyncAt: field(o, 'last_sync_at', nullable(instant)),
    have: field(o, 'have', record((have) => ({
      totalEurMinor: field(have, 'total_eur_minor', nullable(int)),
      inAccountsEurMinor: field(have, 'in_accounts_eur_minor', nullable(int)),
      rateDate: field(have, 'rate_date', nullable(day)),
      staleRates: field(have, 'stale_rates', bool),
      unvalued: field(have, 'unvalued', listOf(currency)),
      accounts: field(have, 'accounts', listOf(account)),
      held: field(have, 'held', listOf(held)),
    }))),
    history: field(o, 'history', listOf(record((h) => ({
      day: field(h, 'day', day),
      eurMinor: field(h, 'eur_minor', int),
      complete: field(h, 'complete', bool),
    })))),
    debts: field(o, 'debts', record((debts) => ({
      owedToMe: field(debts, 'owed_to_me', listOf(debtRow)),
      iOwe: field(debts, 'i_owe', listOf(debtRow)),
      toFix: field(debts, 'to_fix', listOf(record((t) => ({
        exchangeRef: field(t, 'exchange_ref', text),
        counterparty: field(t, 'counterparty', text),
      })))),
    }))),
    pots: field(o, 'pots', listOf(pot)),
    rates: field(o, 'rates', record((rates) => ({
      source: field(rates, 'source', text),
      month: field(rates, 'month', month),
      averageDiffPct: field(rates, 'average_diff_pct', nullable(decimal)),
      exchanges: field(rates, 'exchanges', listOf(ratedExchange)),
    }))),
    spending: field(o, 'spending', spendingMonths(today)),
    helpYear: field(o, 'help_year', record((helpYear) => ({
      year: field(helpYear, 'year', int),
      from: field(helpYear, 'from', day),
      totalEurMinor: field(helpYear, 'total_eur_minor', int),
      people: field(helpYear, 'people', listOf(helpPerson)),
    }))),
    trips: o.trips === undefined ? [] : field(o, 'trips', listOf(trip)),
    openItems: field(o, 'open_items', listOf(openItem)),
  };
});

/**
 * `null` refuses the whole payload. `onRefused` then gets the path of the field that caused it (`body` for the
 * payload itself): names of our contract and `N` for list positions, never a value or a key of the payload.
 */
export function parseFinanceDashboard(body: unknown, onRefused?: (field: string) => void): FinanceDashboard | null {
  try {
    return withSpanishNames(dashboard(body));
  } catch (error) {
    onRefused?.((error instanceof Refusal && error.path) || 'body');
    return null;
  }
}
