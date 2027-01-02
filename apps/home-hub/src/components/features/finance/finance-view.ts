/** What the finance tabs show, worked out from the payload. No React here, so all of it is tested without a browser. */
import { exchangesText, incompleteText, inTotal } from '../../../integration/finance/finance-copy.ts';
import {
  exponent, type Account, type DebtRow, type FinanceDashboard, type HeldMoney, type HelpPerson, type IncompleteReason,
  type OpenItem, type Pot, type RatedExchange, type SpendingMonth, type TripGroup, type TripMissing,
} from '../../../integration/finance/finance-contract.ts';
import { age, amount, approx, isOld, shortDay, signed } from '../../../integration/finance/finance-format.ts';
import { spanishList } from '../../../integration/nutrition/nutrition-format.ts';
import type { Point } from './chart-geometry.ts';

export type FinanceTab = 'resumen' | 'deudas' | 'potes' | 'gastos' | 'cuentas';
export type Period = 'this' | 'previous' | 'three';
export type Range = 'month' | 'all';
export type SpendingCard = 'months' | 'trips' | 'family';
/** A small line; `caution` gives it the caution colour. The words say the same without it. */
export interface Line { text: string; caution: boolean }

export const FINANCE_TABS: { id: FinanceTab; label: string }[] = [
  { id: 'resumen', label: 'Resumen' },
  { id: 'deudas', label: 'Deudas' },
  { id: 'potes', label: 'Potes' },
  { id: 'gastos', label: 'Gastos' },
  { id: 'cuentas', label: 'Cuentas' },
];

/** The tab named by `?tab=`; anything else, a repeated parameter included, is the summary. */
export function parseTab(value: unknown): FinanceTab {
  return FINANCE_TABS.find((tab) => tab.id === value)?.id ?? 'resumen';
}

export const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Whole euros without the `≈`, for figures beside one that has it. Rounded by `approx`, so both read the same. */
export const wholeEuros = (minor: number) => approx(minor).replace(/^≈\s/, '');

/** With one of these a key is a shortcut of the browser: Alt and an arrow is Back. */
export const hasModifier = ({ altKey, ctrlKey, metaKey, shiftKey }: Record<'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey', boolean>) =>
  altKey || ctrlKey || metaKey || shiftKey;

// ---- days

const dayWord = (day: string, today: string) => {
  const since = age(day, today);
  if (since === 'desde hoy') return 'hoy';
  return since === 'desde ayer' ? 'ayer' : `el ${shortDay(day)}`;
};

/** When the banks were last read, on the clock of the reader. */
export function updatedText(at: string | null, today: string, timeZone: string): string | null {
  if (at === null) return null;
  const read = new Date(at);
  // en-CA writes YYYY-MM-DD.
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(read);
  const word = dayWord(day, today);
  if (word !== 'hoy' && word !== 'ayer') return `Actualizado ${word}`;
  const time = new Intl.DateTimeFormat('es-ES', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(read);
  return `Actualizado ${word}, ${time}`;
}

/** The age of an account's balance, or that its bank stopped answering. */
export function accountState({ asOf, stale }: Account, today: string): Line {
  if (asOf === null) return { text: 'Todavía no ha mandado datos', caution: true };
  // `today` is a UTC day, so the balance's day is one too.
  const day = new Date(asOf).toISOString().slice(0, 10);
  if (stale) return { text: `Sin conexión desde el ${shortDay(day)}`, caution: true };
  return { text: capitalized(dayWord(day, today)), caution: false };
}

// ---- sums, people and bars

interface Money { currency: string; amountMinor: number | null; eurMinor: number | null }

/** One amount per currency, the largest in euros first; a currency without a rate goes last. */
export function largestFirst(rows: Money[]): string[] {
  const sums = new Map<string, { minor: number; eur: number }>();
  for (const { currency, amountMinor, eurMinor } of rows) {
    if (amountMinor === null) continue;
    const sum = sums.get(currency) ?? { minor: 0, eur: 0 };
    sums.set(currency, { minor: sum.minor + amountMinor, eur: sum.eur + (eurMinor ?? 0) });
  }
  return [...sums].sort(([, a], [, b]) => b.eur - a.eur).map(([currency, sum]) => amount(sum.minor, currency));
}

export const debtSums = (rows: DebtRow[]) => largestFirst(rows.map((row) => ({ ...row, amountMinor: row.totalMinor })));

/** People, not rows: somebody can owe in two currencies. */
export function peopleText(rows: DebtRow[]): string {
  const people = new Set(rows.map((row) => row.label)).size;
  return people === 1 ? '1 persona' : `${people} personas`;
}

/** Bar lengths in percent of the largest value; `null` where there is no value to draw. */
export function barShares(eurMinors: (number | null)[]): (number | null)[] {
  const largest = eurMinors.reduce<number>((max, value) => Math.max(max, value ?? 0), 0);
  return eurMinors.map((value) => (value === null ? null : largest > 0 ? (Math.max(value, 0) / largest) * 100 : 0));
}

export function unvaluedText(currencies: string[]): string | null {
  return currencies.length
    ? `Sin contar lo que está en ${spanishList(currencies)}: no hay tasa para pasarlo a euros.`
    : null;
}

// ---- debts

/** What the summary and the debts say when no debt to you has an amount. A share still to fix is owed too. */
export function noneOwed(toFix: FinanceDashboard['debts']['toFix']): { summary: string; debts: string | null } {
  if (toFix.length > 0) return { summary: 'Falta fijar lo que te deben', debts: null };
  return { summary: 'Nadie te debe nada', debts: 'Nadie te debe nada' };
}

const monthAndYear = (day: string) =>
  new Intl.DateTimeFormat('es-ES', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

/**
 * What a debt is made of and since when. A debt paid by the month is not late, so until its plan ends it has
 * no age; any other debt older than 14 days always says it.
 */
export function debtLine({ currency, totalMinor, exchanges, other }: DebtRow, today: string): Line {
  const planned = other.filter((debt) => debt.monthlyMinor !== null && (debt.endsOn === null || debt.endsOn >= today));
  const unplanned = other.filter((debt) => !planned.includes(debt));
  const fromExchanges = exchanges.amountMinor !== 0;

  if (!fromExchanges && planned.length > 0 && unplanned.length === 0) {
    const monthly = amount(planned.reduce((sum, debt) => sum + (debt.monthlyMinor ?? 0), 0), currency);
    const ends = planned.flatMap((debt) => debt.endsOn ?? []).sort();
    const until = ends.length === planned.length ? `, hasta ${monthAndYear(ends[ends.length - 1])}` : '';
    return { text: `${monthly} al mes${until}`, caution: false };
  }

  const days = unplanned.map((debt) => debt.startedOn);
  if (fromExchanges && exchanges.oldestOn !== null) days.push(exchanges.oldestOn);
  const oldest = days.sort()[0];
  const caution = oldest !== undefined && isOld(oldest, today);
  const since = oldest === undefined ? '' : `, ${age(oldest, today)}`;

  if (fromExchanges && other.length > 0) {
    const kind = exchanges.count === 0 ? exchangesText(0) : 'cambios';
    const parts = `${amount(exchanges.amountMinor, currency)} de ${kind}, ${amount(totalMinor - exchanges.amountMinor, currency)} aparte`;
    return { text: caution ? parts + since : parts, caution };
  }
  return { text: (fromExchanges ? capitalized(exchangesText(exchanges.count)) : 'Aparte') + since, caution };
}

// ---- pots

const potRows = (held: HeldMoney[]) => held.filter((row) => row.kind === 'POT');

/** What the pots hold, per currency. A pot below zero holds nothing. */
export const potSums = (held: HeldMoney[]) => largestFirst(potRows(held).filter((row) => (row.amountMinor ?? 0) > 0));

/** Whether the pots are taken off the total. `null`: they hold nothing, there is no total, or nobody can tell. */
export function potsNote({ totalEurMinor, accounts, held }: FinanceDashboard['have']): string | null {
  const full = potRows(held).filter((row) => row.amountMinor === null || row.amountMinor > 0);
  if (totalEurMinor === null || full.length === 0) return null;
  // Not taken off, and not known to be outside the total.
  const left = full.filter((row) => !row.subtracted && inTotal(row, accounts) !== false);
  const salvo = (rows: HeldMoney[]) => (rows.length ? `, salvo ${spanishList([...new Set(rows.map((row) => row.label))])}` : '');
  if (full.some((row) => row.subtracted)) {
    return `Ya está restado de «Lo que tienes»${salvo(left)}.`;
  }
  const inside = left.filter((row) => inTotal(row, accounts));
  // Some are outside: the sentence covers every pot, so it needs to know where each of the others is.
  if (left.length < full.length) return inside.length === left.length ? `No está en «Lo que tienes»${salvo(inside)}.` : null;
  return inside.length ? 'Todavía no está restado de «Lo que tienes».' : null;
}

/** What people paid ahead: money of others in the accounts, and no pot. */
const creditRows = (held: HeldMoney[]) => held.filter((row) => row.kind === 'PREPAYMENT' && (row.amountMinor ?? 0) > 0);

/** What Potes says without any pot. Only a credit that was taken off is named in Cuentas. */
export function noPotsText(held: HeldMoney[]): string {
  const credits = creditRows(held);
  if (credits.length === 0) return 'No guardas dinero de nadie';
  return credits.some((row) => row.subtracted) ? 'No hay potes. Lo que otros te adelantaron está en Cuentas.' : 'No hay potes.';
}

/** What the accounts hold against the total, and whose the rest is. `null`: the same as the total, or no value in euros. */
export function inAccountsText({ totalEurMinor, inAccountsEurMinor, held }: FinanceDashboard['have']): string | null {
  const subtracted = held.filter((row) => row.subtracted);
  const pots = largestFirst(potRows(subtracted).filter((row) => row.amountMinor !== 0));
  // One row per person and currency.
  const credits = creditRows(subtracted).sort((a, b) => (b.eurMinor ?? 0) - (a.eurMinor ?? 0))
    .map((row) => ({ sum: amount(row.amountMinor ?? 0, row.currency), of: `de ${row.label}` }));
  if (inAccountsEurMinor === null || pots.length + credits.length === 0) return null;

  const inAccounts = `En tus cuentas hay ${approx(inAccountsEurMinor)}`;
  const parts = [...credits, ...pots.map((sum) => ({ sum, of: 'de los potes' }))];
  // More than the accounts hold cannot be a part of what they hold.
  if (totalEurMinor !== null && totalEurMinor < 0) {
    const kept = credits.length ? spanishList(parts.map(({ sum, of }) => `${sum} ${of}`)) : `${spanishList(pots)} para otros`;
    return `${inAccounts} y guardas ${kept}.`;
  }
  const whose = credits.length
    ? spanishList(parts.map(({ sum, of }, i) => `${sum} ${i === 0 ? 'son ' : ''}${of}`))
    : `${spanishList(pots)} son de los potes`;
  return `${inAccounts}. De eso, ${whose}.`;
}

/** The day of the rate behind the euros, when it is an old one. */
export function staleRateText({ staleRates, rateDate }: FinanceDashboard['have']): string | null {
  return staleRates && rateDate !== null ? `Pasado a euros con la tasa del ${shortDay(rateDate)}.` : null;
}

const MOVES = { IN: 'Depósito', OUT: 'Salida', START: 'Saldo inicial', OTHER: 'Movimiento' };

export function moveLine({ on, kind, amountMinor, what, ref }: Pot['moves'][number], currency: string) {
  const change = kind === 'OUT' ? -amountMinor : amountMinor;
  return {
    what: what ?? MOVES[kind],
    when: /^C\d+$/.test(ref) ? `${shortDay(on)}, cambio ${ref}` : shortDay(on),
    // Without a known direction there is no sign to give.
    amount: kind === 'OTHER' ? amount(change, currency) : signed(change, currency),
  };
}

/**
 * The cards of Potes. Finance sends a pot once per currency: one that is empty and never moved is not shown beside
 * another of the same pot, and a pot of unknown balance is one card with the moves of all its currencies.
 */
export function potCards(pots: Pot[]) {
  return [...new Set(pots.map((pot) => pot.label))].flatMap((label) => {
    const rows = pots.filter((pot) => pot.label === label);
    const used = rows.filter((pot) => pot.balanceMinor !== 0 || pot.moves.length > 0);
    const shown = used.length > 0 ? used : rows.slice(0, 1);
    const unknown = shown.filter((pot) => pot.balanceMinor === null);
    return shown.filter((pot) => pot.balanceMinor !== null || pot === unknown[0]).map((pot) => ({
      ...pot,
      moves: (pot === unknown[0] ? unknown : [pot])
        .flatMap(({ moves, currency }) => moves.map((move) => ({ on: move.on, ...moveLine(move, currency) })))
        .sort((a, b) => b.on.localeCompare(a.on)),
    }));
  });
}

// ---- open items

/** A bank that stopped makes every figure doubtful, so it goes before the questions; the rest keeps its order. */
export const connectionsFirst = (items: OpenItem[]): OpenItem[] =>
  items.toSorted((a, b) => Number(b.kind === 'CONNECTION') - Number(a.kind === 'CONNECTION'));

// ---- spending

export interface PeriodView {
  /** The months added up, newest first. */
  months: SpendingMonth[];
  /** The month before, when there is one sound enough to compare with. */
  previous: SpendingMonth | null;
  ownEurMinor: number;
  helpEurMinor: number;
  /** Own spending and family help, as in `daily`. */
  totalEurMinor: number;
  incomeEurMinor: number;
  netEurMinor: number;
  incompleteReasons: IncompleteReason[];
  unvalued: string[];
}

/** `spending` holds three months, newest first. */
export function periodView(spending: SpendingMonth[], period: Period): PeriodView {
  const at = period === 'previous' ? 1 : 0;
  const months = period === 'three' ? spending : spending.slice(at, at + 1);
  const before = period === 'three' ? undefined : spending[at + 1];
  const sum = (read: (month: SpendingMonth) => number) => months.reduce((total, month) => total + read(month), 0);
  return {
    months,
    previous: before && !before.incompleteReasons.includes('history_starts_late') ? before : null,
    ownEurMinor: sum((month) => month.ownEurMinor),
    helpEurMinor: sum((month) => month.helpEurMinor),
    totalEurMinor: sum((month) => month.totalEurMinor),
    incomeEurMinor: sum((month) => month.incomeEurMinor),
    netEurMinor: sum((month) => month.netEurMinor),
    incompleteReasons: [...new Set(months.flatMap((month) => month.incompleteReasons))],
    unvalued: [...new Set(months.flatMap((month) => month.unvalued))],
  };
}

/** The amounts of help that Finance cannot value: it sends zero euros and what was given. Largest first. */
function unvaluedHelp({ eurMinor, byCurrency }: HelpPerson): string[] {
  if (eurMinor !== 0) return [];
  const units = ({ currency, amountMinor }: HelpPerson['byCurrency'][number]) => amountMinor / 10 ** exponent(currency);
  return byCurrency.filter(({ amountMinor }) => amountMinor !== 0)
    .sort((a, b) => units(b) - units(a))
    .map(({ currency, amountMinor }) => amount(amountMinor, currency));
}

/** What somebody was helped with: its value in euros or, without one, its own amounts. */
export function helpAmounts(person: HelpPerson): string[] {
  const unvalued = unvaluedHelp(person);
  return unvalued.length > 0 ? unvalued : [approx(person.eurMinor)];
}

/** The bars of the help; none for what has no value in euros. */
export const helpShares = (people: HelpPerson[]) =>
  barShares(people.map((person) => (unvaluedHelp(person).length > 0 ? null : person.eurMinor)));

/** Why the figures of a period may be short. */
export function shortText({ incompleteReasons, unvalued }: PeriodView): string | null {
  return [incompleteText(incompleteReasons), unvaluedText(unvalued)].filter(Boolean).join(' ') || null;
}

const dayOfMonth = (day: string) => Number(day.slice(8, 10));

/** What was spent up to each day, one place per day of the longer month; `null` where a day has no figure. */
export function paceLines(current: SpendingMonth, previous: SpendingMonth | null) {
  const length = Math.max(dayOfMonth(current.to), previous ? dayOfMonth(previous.to) : 0);
  const places = Array.from({ length }, (_, i) => i + 1);
  const line = ({ daily }: SpendingMonth) => {
    const byDay = new Map(daily.map((entry) => [dayOfMonth(entry.day), entry.totalEurMinor]));
    return places.map((day) => byDay.get(day) ?? null);
  };
  return { days: places.map((day) => `Día ${day}`), current: line(current), previous: previous && line(previous) };
}

const SPENDING_CARDS: { id: SpendingCard; label: string }[] = [
  { id: 'months', label: 'Meses' },
  { id: 'trips', label: 'Viajes' },
  { id: 'family', label: 'Familia' },
];

/** The cards of Gastos that have something to show. The tab shows one at a time. */
export function spendingCards({ trips, helpYear }: Pick<FinanceDashboard, 'trips' | 'helpYear'>) {
  const filled: Record<SpendingCard, boolean> = { months: true, trips: trips.length > 0, family: helpYear.people.length > 0 };
  return SPENDING_CARDS.filter(({ id }) => filled[id]);
}

// ---- trips

/** With more words the smallest ones share the last row: the card stays short. */
const TRIP_ROWS = 5;

export interface TripRow { word: string; eurMinor: number; line: string }

const paymentsText = (count: number) => (count === 1 ? '1 pago' : `${count} pagos`);

function tripRow({ word, eurMinor, count, exchange, day }: TripGroup): TripRow {
  if (exchange) return { word, eurMinor, line: `Tu parte de ${exchangesText(count)}` };
  return { word, eurMinor, line: day === null ? paymentsText(count) : shortDay(day) };
}

/** What a trip cost by word, the largest first as Finance sends it. */
export function tripRows(groups: TripGroup[]): TripRow[] {
  if (groups.length <= TRIP_ROWS) return groups.map(tripRow);
  const rest = groups.slice(TRIP_ROWS - 1);
  const costs = (exchange: boolean) => rest.reduce((sum, group) => sum + (group.exchange === exchange ? group.count : 0), 0);
  const [payments, exchanges] = [costs(false), costs(true)];
  return [...groups.slice(0, TRIP_ROWS - 1).map(tripRow), {
    word: 'Lo demás',
    eurMinor: rest.reduce((sum, group) => sum + group.eurMinor, 0),
    line: spanishList([...(payments ? [paymentsText(payments)] : []), ...(exchanges ? [exchangesText(exchanges)] : [])]),
  }];
}

/**
 * Why a cost is not in the total. Never with «falta», which reads as money that is owed, nor as a payment to
 * make: `unpaid` is also an exchange whose payment the bank has not posted yet.
 */
export function tripMissingText({ word, reason, exchangeRef, currency, amountMinor }: TripMissing): string {
  if (exchangeRef === null) {
    switch (reason) {
      case 'not_own': return `«${word}» ya no cuenta: ahora es otra cosa.`;
      case 'no_rate': return `«${word}» no se puede pasar a euros.`;
      default: return `«${word}» no está sumado.`;
    }
  }
  const exchange = `El cambio ${exchangeRef}`;
  switch (reason) {
    case 'unpaid': {
      const part = currency === null || amountMinor === null ? '' : ` (${amount(amountMinor, currency)})`;
      return `${exchange}${part} se suma cuando el pago salga de tu cuenta.`;
    }
    case 'not_own': return `${exchange} ya no tiene una parte tuya.`;
    case 'no_rate': return `${exchange} no se puede pasar a euros.`;
    default: return `${exchange} no está sumado.`;
  }
}

// ---- rates and trend

/** Bolívares per dollar in each exchange, oldest first as Finance sends them. */
export function ownAndMarket(exchanges: RatedExchange[]) {
  return {
    days: exchanges.map((exchange) => shortDay(exchange.on)),
    own: exchanges.map((exchange) => Number(exchange.own)),
    market: exchanges.map((exchange) => (exchange.market === null ? null : Number(exchange.market))),
  };
}

const MONTH_DAYS = 31;

/** `history` has one entry per day, oldest first. */
export function trendRange(history: FinanceDashboard['history'], range: Range): FinanceDashboard['history'] {
  return range === 'month' ? history.slice(-MONTH_DAYS) : history;
}

/** Further than this from its point, a label reads as the value of another one. */
const NEAR = 40;

/**
 * Where the first value of a line is written, `width` wide and never under `floor`: over or under the stretch
 * it covers, whichever is nearer, or beside the point when the line leaves it at once. `null` when none is clear.
 */
export function firstLabelAt(points: Point[], width: number, floor: number): { x: number; y: number } | null {
  const [start] = points;
  if (start.y === null) return null;
  /** The heights of the line between two places. */
  const heights = (from: number, to: number) => points.flatMap(({ x, y }, i) => {
    if (y === null) return [];
    const inside = x >= from && x <= to ? [y] : [];
    const next = points[i + 1];
    if (!next || next.y === null) return inside;
    const across = [from, to].filter((edge) => edge > x && edge < next.x);
    return [...inside, ...across.map((edge) => y + ((next.y! - y) * (edge - x)) / (next.x - x))];
  });

  const covered = heights(start.x, start.x + width);
  const [over, under] = [Math.min(...covered) - 8, Math.max(...covered) + 18];
  const [up, down] = [start.y - over, under <= floor ? under - start.y : Infinity];
  if (Math.min(up, down) <= NEAR) return { x: start.x, y: up <= down ? over : under };

  const beside = { x: start.x + 12, y: start.y + 5 };
  const right = heights(beside.x, beside.x + width);
  return right.every((y) => y < beside.y - 14) || right.every((y) => y > beside.y + 6) ? beside : null;
}
