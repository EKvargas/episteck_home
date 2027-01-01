import { Check, Diamond, Triangle } from '@phosphor-icons/react/ssr';
import type { FoodKind } from './doctor-day-model';

const MARKS = { AVOID: Triangle, LIMITED: Diamond, ALLOWED: Check } as const;

/** What the doctor says of a food, as a shape: the same one in Nutrición and in Salud. The word stands beside it. */
export function FoodMark({ kind, className }: { kind: FoodKind; className?: string }) {
  const Mark = MARKS[kind];
  return <Mark aria-hidden="true" weight={kind === 'ALLOWED' ? 'bold' : 'fill'} className={className} />;
}
