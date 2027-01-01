import type { ChangeValue, HealthChange } from '../../../integration/health/health-contract.ts';
import { problemsOf, READING_MOMENTS, toPayload, write, type FillState } from './fill-model.ts';
import { reviewLines, type ReviewLine } from './fill-review.ts';
import { READING_LABELS } from './health-format.ts';

// "Esto habías anotado": what somebody had entered when another one saved the day first. Pure. It is only shown, in the
// words of the review; nobody puts it into the newer day but the person who reads it.

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Field by field through objects, as the service lists the changes of a draft; a list is one field. */
function changesBetween(before: unknown, after: unknown, field = ''): HealthChange[] {
  if (isRecord(before) || isRecord(after)) {
    const [old, next] = [isRecord(before) ? before : {}, isRecord(after) ? after : {}];
    return [...new Set([...Object.keys(old), ...Object.keys(next)])]
      .flatMap((name) => changesBetween(old[name] ?? null, next[name] ?? null, field ? `${field}.${name}` : name));
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  return [{ field, before: before as ChangeValue, after: after as ChangeValue }];
}

/** Takes the numbers that cannot be read out of the form, and says each as it was typed. */
function withoutUnread(state: FillState): { state: FillState; typed: ReviewLine[] } {
  const typed: ReviewLine[] = [];
  const say = (what: string, value: string) => typed.push({ what, value, before: null });
  const fields = problemsOf(state).map((problem) => problem.field.split('.'));
  const has = (section: string, name?: string) => fields.some((field) => field[0] === section && (name === undefined || field[1] === name));
  const { start, now: { water, bp, weight } } = state;
  let rest = state;
  for (const [name, what] of [['opening', 'Agua al empezar'], ['closing', 'Agua en la botella'], ['other', 'Otro líquido']] as const) {
    if (!has('water', name)) continue;
    say(what, water[name]);
    rest = write(rest, 'water', { [name]: start.water[name] });
  }
  if (has('water', 'refills')) {
    say('Agua rellenada, quedaba', water.refills.map((left) => left || 'sin medir').join(', '));
    rest = write(rest, 'water', { refills: start.water.refills });
  }
  for (const moment of READING_MOMENTS) {
    if (!has('bp', moment)) continue;
    const { systolic, diastolic, pulse } = bp[moment];
    say(`Presión, ${READING_LABELS[moment]}`, `${systolic || '—'}/${diastolic || '—'}${pulse && `, pulso ${pulse}`}`);
    rest = write(rest, 'bp', { [moment]: start.bp[moment] });
  }
  if (has('weight')) {
    say('Peso', weight);
    rest = write(rest, 'weight', start.weight);
  }
  return { state: rest, typed };
}

export function enteredLines(state: FillState): ReviewLine[] {
  const { state: rest, typed } = withoutUnread(state);
  const { view } = state;
  const changes = changesBetween(view.payload, toPayload(rest));
  return [...reviewLines(view, { draftId: '', key: view.date, changes, alerts: [], totals: null }), ...typed];
}

/** All of "Esto habías anotado", the oldest list first. A line that is there already is not said again. */
export function listedLines(earlier: FillState[]): ReviewLine[] {
  return earlier.reduce<ReviewLine[]>((listed, state) => [
    ...listed, ...enteredLines(state).filter((line) => !listed.some(({ what, value }) => what === line.what && value === line.value)),
  ], []);
}
