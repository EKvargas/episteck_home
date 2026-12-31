/**
 * Numbers and days as the finance page writes them. A day is a `YYYY-MM-DD` text and is never read in a local
 * time zone. The spaces inside an amount are no-break, so it never breaks over two lines.
 */
import { exponent } from './finance-contract.ts';

const NB = '\u00a0';
const MINUS = '\u2212';
const SIGNS: Record<string, string> = { EUR: '€', USD: '$' };

/** `es-ES` leaves four digits ungrouped unless told otherwise. */
function number(value: number, minimumFractionDigits: number, maximumFractionDigits = minimumFractionDigits): string {
  return new Intl.NumberFormat('es-ES', { useGrouping: 'always', minimumFractionDigits, maximumFractionDigits })
    .format(value);
}

/** Minor units without their sign, with the currency; decimals only when they are not zero. */
function magnitude(minor: number, currency: string): string {
  const places = exponent(currency);
  const unit = 10 ** places;
  const value = Math.abs(minor);
  return `${number(value / unit, value % unit === 0 ? 0 : places)}${NB}${SIGNS[currency] ?? currency}`;
}

/** '3.180 $', '12,50 €', '− 90 $'. */
export function amount(minor: number, currency: string): string {
  return `${minor < 0 ? MINUS + NB : ''}${magnitude(minor, currency)}`;
}

/** A change: '+ 300 $', '− 90 $', '0 $'. */
export function signed(minor: number, currency: string): string {
  return `${minor > 0 ? `+${NB}` : ''}${amount(minor, currency)}`;
}

/** A value in euros that depends on a rate, in whole euros: '≈ 15.081 €'. */
export function approx(eurMinor: number): string {
  const unit = 10 ** exponent('EUR');
  const whole = Math.round(Math.abs(eurMinor) / unit) * unit;
  return `≈${NB}${amount(eurMinor < 0 ? -whole : whole, 'EUR')}`;
}

const utc = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10) || 1));
const spanishDate = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('es-ES', { ...options, timeZone: 'UTC' }).format(utc(day)).replace(/\./g, '');

/** '2 dic'. */
export function shortDay(day: string): string {
  return spanishDate(day, { day: 'numeric', month: 'short' });
}

/** 'noviembre', from `YYYY-MM`. */
export function monthName(month: string): string {
  return spanishDate(month, { month: 'long' });
}

const daysSince = (day: string, today: string) => Math.round((utc(today) - utc(day)) / 86_400_000);

/** How long ago `day` was: 'desde hoy', 'desde ayer', 'desde hace 24 días'. */
export function age(day: string, today: string): string {
  const days = daysSince(day, today);
  if (days <= 0) return 'desde hoy';
  return days === 1 ? 'desde ayer' : `desde hace ${days} días`;
}

export function isOld(day: string, today: string): boolean {
  return daysSince(day, today) > 14;
}

/** A percentage given as decimal text: '0,5 %'. */
export function percent(value: string): string {
  const n = Number(value);
  return `${n < 0 ? MINUS + NB : ''}${number(Math.abs(n), 0, 2)}${NB}%`;
}
