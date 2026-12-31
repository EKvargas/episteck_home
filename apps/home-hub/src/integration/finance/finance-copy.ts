/** The sentences of the finance page. A fact that is `null` leaves its part out of the sentence. */
import { spanishList } from '../nutrition/nutrition-format.ts';
import type { FinanceDashboard, HeldMoney, OpenItem, SpendingMonth } from './finance-contract.ts';
import { amount, monthName, percent, shortDay } from './finance-format.ts';

type Comparison = { lead: string; rest: string };

export const NO_EUR_BALANCES = 'Todavía no hay saldos en euros.';
/** Under the trend chart, where a day's line is lighter. */
export const LIGHTER_TREND = 'Más claro: ese día faltaba el saldo de algún banco.';

type ItemOf<K extends OpenItem['kind']> = Extract<OpenItem, { kind: K }>;

function incomingText({ amountMinor, currency, sender }: ItemOf<'EXPLAIN_INCOMING'>['facts']): string {
  const from = sender === null ? '' : ` de ${sender}`;
  if (amountMinor === null || currency === null) return `Entró un pago${from}. ¿De quién es?`;
  return `Entraron ${amount(amountMinor, currency)}${from}. ¿De quién son?`;
}

function fundingText({ on, amountMinor }: ItemOf<'LINK_FUNDING'>['facts']): string {
  const paid = amountMinor === null ? 'Hiciste un pago' : `Pagaste ${amount(amountMinor, 'EUR')}`;
  return `${paid} a tu socio${on === null ? '' : ` el ${shortDay(on)}`}. ¿De qué cambio?`;
}

function openingText({ counterparty, isPot }: ItemOf<'REVIEW_OPENING'>['facts']): string {
  if (isPot) return `Falta decir cuánto hay en ${counterparty ?? 'un pote'}.`;
  return counterparty === null
    ? 'Falta confirmar un saldo inicial.'
    : `Falta confirmar el saldo inicial de ${counterparty}.`;
}

function connectionText({ name, status, lastSuccessOn }: ItemOf<'CONNECTION'>['facts']): string {
  const bank = name ?? 'un banco';
  const Bank = name ?? 'Un banco';
  const since = lastSuccessOn === null ? null : shortDay(lastSuccessOn);
  switch (status) {
    case 'REAUTH_REQUIRED':
      return `Vuelve a conectar ${bank}. ${since === null ? 'Todavía no ha mandado datos.' : `Sin datos desde el ${since}.`}`;
    case 'FAILING':
    case 'STALE':
      return since === null ? `${Bank} todavía no ha mandado datos.` : `${Bank} no manda datos desde el ${since}.`;
    case 'REAUTH_DUE':
      return `El permiso de ${bank} caduca pronto.`;
    default:
      return `${Bank} necesita atención.`;
  }
}

export function openItemText(item: OpenItem): string {
  switch (item.kind) {
    case 'EXPLAIN_INCOMING':
      return incomingText(item.facts);
    case 'LINK_FUNDING':
      return fundingText(item.facts);
    case 'PREVIOUS_UNPAID':
      return `¿Ya pagaste el cambio ${item.facts.exchangeRef ?? 'anterior'}?`;
    case 'REVIEW_OPENING':
      return openingText(item.facts);
    case 'CONFIRM':
      return 'Tienes una propuesta sin confirmar.';
    case 'CONNECTION':
      return connectionText(item.facts);
    default:
      return 'Olin tiene una pregunta para ti.';
  }
}

/** The small line under an item that can be answered by its code. */
export function openItemCode(item: OpenItem): string | null {
  return item.code ? `Responde a Olin con ${item.code}` : null;
}

/** One sum per currency, the larger in euros first: '1.480 $ y 50 €'. */
function sums(rows: HeldMoney[]): string {
  const byCurrency = new Map<string, { minor: number; eur: number }>();
  for (const row of rows) {
    const sum = byCurrency.get(row.currency) ?? { minor: 0, eur: 0 };
    byCurrency.set(row.currency, { minor: sum.minor + (row.amountMinor ?? 0), eur: sum.eur + (row.eurMinor ?? 0) });
  }
  return spanishList([...byCurrency]
    .filter(([, sum]) => sum.minor !== 0)
    .sort(([, a], [, b]) => b.eur - a.eur)
    .map(([currency, sum]) => amount(sum.minor, currency)));
}

const labels = (rows: HeldMoney[]) => spanishList([...new Set(rows.map((row) => row.label))]);

/** What the total leaves out, or still holds, of other people's money. `null`: nothing to say. */
export function heldNote(have: FinanceDashboard['have']): string | null {
  const rows = have.held.filter((row) => row.amountMinor !== 0);
  const subtracted = rows.filter((row) => row.subtracted);
  const kept = rows.filter((row) => !row.subtracted && row.reason !== 'advanced');
  const because = (reason: HeldMoney['reason']) => kept.filter((row) => row.reason === reason);
  const abroad = because('cash_abroad');
  const unpriced = because('no_rate');
  const noBalance = because('unknown_balance');
  const unplaced = because('unknown_place');
  // With a place, the money sits in an account outside the total: nothing is missing.
  const noPlace = unplaced.filter((row) => row.place === null);
  const rest = kept.filter((row) => ![...abroad, ...unpriced, ...noBalance, ...unplaced].includes(row));

  const sentences: string[] = [];
  const left = sums(subtracted);
  if (left) {
    const whose = subtracted.some((row) => row.kind === 'PREPAYMENT') ? 'para otros' : 'en potes';
    sentences.push(`Sin contar ${left} que guardas ${whose}`);
  }
  const cash = sums(abroad);
  if (cash) sentences.push(`Aparte: ${cash} en efectivo de ${labels(abroad)}`);
  const unvalued = sums(unpriced);
  if (unvalued) sentences.push(`Incluye ${unvalued} de ${labels(unpriced)}: no hay tasa para descontarlos`);
  const others = 'Incluye dinero de otros: ';
  if (noBalance.length) sentences.push(`${others}falta decir cuánto hay en ${labels(noBalance)}`);
  if (noPlace.length) sentences.push(`${others}falta decir dónde está ${labels(noPlace)}`);
  if (rest.length) sentences.push(`${others}${labels(rest)}`);
  return sentences.length ? sentences.join('. ') : null;
}

const OTHER_REASON = 'Faltan datos de este mes.';
const INCOMPLETE: Record<string, string | null> = {
  in_progress: null,
  history_starts_late: 'Faltan datos: una cuenta empieza más tarde.',
  account_stale: 'Faltan movimientos de una cuenta sin conexión.',
  hidden_accounts: 'Hay cuentas que no puedes ver aquí.',
  exchanges_without_split: 'Falta saber de qué cambio es un pago a tu socio.',
};

/** Why a month's figures may be short, each reason once. */
export function incompleteText(reasons: string[]): string | null {
  const sentences = reasons.map((reason) => (Object.hasOwn(INCOMPLETE, reason) ? INCOMPLETE[reason] : OTHER_REASON));
  return [...new Set(sentences.filter((sentence) => sentence !== null))].join(' ') || null;
}

/** Spent from the first of the month to `dayOfMonth`, or to the month's last day if it is shorter. */
function spentBy(month: SpendingMonth, dayOfMonth: number): number | null {
  return month.daily.findLast((entry) => Number(entry.day.slice(8)) <= dayOfMonth)?.totalEurMinor ?? null;
}

/**
 * `current` against the month before it: at today's day while `current` is running, else whole months. `null`
 * when there is nothing sound to compare with.
 */
export function paceText(current: SpendingMonth, previous: SpendingMonth, today: string): Comparison | null {
  if (previous.incompleteReasons.includes('history_starts_late')) return null;
  const running = current.month === today.slice(0, 7);
  const dayOfMonth = Number(today.slice(8, 10));
  const now = running ? spentBy(current, dayOfMonth) : current.totalEurMinor;
  const before = running ? spentBy(previous, dayOfMonth) : previous.totalEurMinor;
  if (now === null || before === null) return null;

  const difference = Math.round(now / 100) - Math.round(before / 100);
  const name = monthName(previous.month);
  const lead = difference === 0
    ? `Igual que en ${name}`
    : `${amount(Math.abs(difference) * 100, 'EUR')} ${difference < 0 ? 'menos' : 'más'} que en ${name}`;
  return { lead, rest: running ? 'al mismo día' : 'en todo el mes' };
}

/** The month's own rates against the parallel market. */
export function rateText(averageDiffPct: string | null): Comparison | null {
  if (averageDiffPct === null) return null;
  const difference = Number(averageDiffPct);
  const size = Math.abs(difference);
  const lead = size < 0.05
    ? 'Igual que el paralelo'
    : `${percent(String(size))} por ${difference < 0 ? 'debajo' : 'encima'} del paralelo`;
  return { lead, rest: 'en promedio este mes' };
}

/** Under the debts owed to the person: a share of an exchange that has no euro value yet. */
export function toFixText({ exchangeRef, counterparty }: FinanceDashboard['debts']['toFix'][number]): string {
  return `Falta fijar en euros la parte de ${counterparty} en el cambio ${exchangeRef}.`;
}

/** What a debt's exchanges are made of; with none left, what remains is the opening balance. */
export function exchangesText(count: number): string {
  if (count === 0) return 'saldo inicial';
  return count === 1 ? '1 cambio' : `${count} cambios`;
}

/** Where a pot's money is. An empty pot needs no place. */
export function placeText(place: string | null, balanceMinor: number | null): string | null {
  if (place === 'CASH_ABROAD') return 'En efectivo';
  if (place !== null) return `En ${place}`;
  return balanceMinor === 0 ? null : 'Falta decir dónde está';
}
