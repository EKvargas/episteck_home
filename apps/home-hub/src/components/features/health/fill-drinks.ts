import type { UrineDay, WaterDay } from '../../../integration/health/health-contract.ts';
import { write, type FillState } from './fill-model.ts';
import { readMl } from './fill-numbers.ts';
import { litres } from './health-format.ts';

// Agua and Orina of the day form. Pure.

const HALF_LITRE = 500;
/** What the service takes in one day (services/health/app/domain/day.py). */
const MOST_REFILLS = 10;
const MOST_VOIDS = 30;

// --- water ---

/** A full bottle, then every half litre under it, down to empty. Without a bottle size the ml are typed. */
export function levelOptions(bottleMl: number | null): number[] {
  if (bottleMl === null) return [];
  const steps = Math.ceil(bottleMl / HALF_LITRE);
  return [bottleMl, ...Array.from({ length: steps }, (_, index) => (steps - 1 - index) * HALF_LITRE)];
}

/** The same with the levels that were saved or are chosen: one in ml has to be seen, and found again after a wrong tap. */
export function levelsFor(bottleMl: number | null, ...others: string[]): number[] {
  const options = levelOptions(bottleMl);
  if (options.length === 0) return options;
  const read = others.map(readMl).flatMap((one) => (one && 'value' in one ? [one.value] : []));
  return [...new Set([...options, ...read])].sort((a, b) => b - a);
}

export const levelWord = (ml: number): string => (ml === 0 ? 'vacía' : ml === HALF_LITRE ? 'medio L' : litres(ml));

/** Which level: at the start of the day, now, or what was left at one refill. */
export type Level = 'opening' | 'closing' | number;

export const levelText = (state: FillState, which: Level): string => (
  typeof which === 'number' ? state.now.water.refills[which] ?? '' : state.now.water[which]
);

/** The level that was there when the form opened. */
export const savedLevel = ({ start: { water } }: FillState, which: Level): string => (
  typeof which === 'number' ? water.refills[which] ?? '' : water[which]
);

export function writeLevel(state: FillState, which: Level, text: string): FillState {
  if (typeof which !== 'number') return write(state, 'water', { [which]: text });
  return write(state, 'water', { refills: state.now.water.refills.map((left, index) => (index === which ? text : left)) });
}

/** A tap on the chosen level takes it back. */
export function chooseLevel(state: FillState, which: Level, ml: number): FillState {
  return writeLevel(state, which, levelText(state, which) === String(ml) ? '' : String(ml));
}

export const canRefill = (state: FillState): boolean => state.now.water.refills.length < MOST_REFILLS;

/** The bottle was filled again. How much was left in it is not known until somebody says it. */
export function refill(state: FillState): FillState {
  return canRefill(state) ? write(state, 'water', { refills: [...state.now.water.refills, ''] }) : state;
}

export const removeRefill = (state: FillState, index: number): FillState => (
  write(state, 'water', { refills: state.now.water.refills.filter((_, at) => at !== index) })
);

/** Undefined is a number that cannot be read; null is one nobody wrote. */
function numbersOf({ now: { water } }: FillState) {
  const ml = (text: string): number | null | undefined => {
    const read = readMl(text);
    return read === null ? null : 'value' in read ? read.value : undefined;
  };
  return {
    opening: ml(water.opening), closing: ml(water.closing), other: ml(water.other), refills: water.refills.map(ml),
    hasText: water.otherText.trim() !== '',
  };
}

/**
 * What was drunk with what is entered now, by the rule of `water_total` in day.py, whose answers the test holds
 * it to. It is a help while filling; the review shows what the service says.
 */
export function drunk(state: FillState): WaterDay['total'] {
  const { opening, closing, other, refills, hasText } = numbersOf(state);
  const { bottleMl } = state;
  if (opening === null && closing === null && other === null && refills.length === 0 && !hasText) return { ml: null, status: 'NO_DATA' };
  const incomplete = { ml: null, status: 'INCOMPLETE' } as const;
  const isUnknown = (ml: number | null | undefined): ml is null | undefined => ml === null || ml === undefined;
  if (isUnknown(opening) || isUnknown(closing) || other === undefined || (hasText && other === null)) return incomplete;
  let ml = opening - closing + (other ?? 0);
  for (const left of refills) {
    if (bottleMl === null || isUnknown(left)) return incomplete;
    ml += bottleMl - left;
  }
  if (bottleMl !== null && [opening, closing, ...refills].some((level) => level! > bottleMl)) return incomplete;
  return ml < 0 ? incomplete : { ml, status: 'COMPLETE' };
}

/** More water than at the start, and nothing that explains it. The service refuses such a day. */
export function hasUnexplainedWater(state: FillState): boolean {
  const { opening, closing, other, refills, hasText } = numbersOf(state);
  if (refills.length > 0 || (hasText && other === null)) return false;
  return typeof opening === 'number' && typeof closing === 'number' && opening + (other ?? 0) < closing;
}

export const UNEXPLAINED_WATER = 'Queda más agua de la que había al empezar. ¿La rellenaste?';

// --- urine ---

export type Fill = UrineDay['voids'][number]['fill'];
export const FILL_WORDS: Record<Fill, string> = { QUARTER: 'un cuarto', HALF: 'media', THREE_QUARTERS: 'tres cuartos', FULL: 'llena' };

export const canAddVoid = ({ now: { urine } }: FillState): boolean => urine.voids.length < MOST_VOIDS;

/** One more time. Its hour is not known. */
export function addVoid(state: FillState, fill: Fill): FillState {
  return canAddVoid(state) ? write(state, 'urine', { voids: [...state.now.urine.voids, { fill, time: null }] }) : state;
}

export const removeLastVoid = (state: FillState): FillState => write(state, 'urine', { voids: state.now.urine.voids.slice(0, -1) });

/** Times it was not in the bottle: only a number, without ml. None at all is a blank, unless 0 was saved. */
export function countElsewhere(state: FillState, step: 1 | -1): FillState {
  const count = (state.now.urine.elsewhere ?? 0) + step;
  if (count < 0 || count > MOST_VOIDS) return state;
  return write(state, 'urine', { elsewhere: count === 0 && state.start.urine.elsewhere !== 0 ? null : count });
}
