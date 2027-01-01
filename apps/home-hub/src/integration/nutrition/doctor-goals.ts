// What Nutrición says of a person whose doctor sets the goals (mode DOCTOR): Olin has none to show.
import type { PeriodSummary } from './period-contract.ts';

export const DOCTOR_GOALS = 'Las metas las pone el médico.';

/** The same words for every reader: whose record it is decides, not who is looking. */
export function notCalculated(name: string | null): string {
  return `Olin no calcula metas de calorías ni de proteína${name === null ? '' : ` para ${name}`}.`;
}

/** The note of a period: who sets the goals now, and what the days before that are compared with. */
export function doctorNote(summary: PeriodSummary): string | null {
  if (summary.modeNow !== 'DOCTOR') return null;
  const older = summary.days.some((day) => day.mode !== 'DOCTOR');
  return older ? `${DOCTOR_GOALS} Los días anteriores se comparan con los objetivos que tenían entonces.` : DOCTOR_GOALS;
}
