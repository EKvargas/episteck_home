import type { HealthDraft } from '../../../integration/health/health-contract.ts';
import type { FieldProblem } from './fill-model.ts';

export type Note = { text: string; action: 'SIGN_IN' | 'BACK' | null };
export const note = (text: string, action: Note['action'] = null): Note => ({ text, action });

/**
 * Where the day form is, from the entries to a saved day. `request` is the question to the service that is on its
 * way: its answer counts only while the form still waits for it.
 */
export type Step =
  | { at: 'ENTRY' }
  | { at: 'PREPARING'; request: number }
  | { at: 'REVIEW'; draft: HealthDraft }
  /** `isAgain`: an earlier yes to the same draft had no answer. */
  | { at: 'SAVING'; request: number; draft: HealthDraft; isAgain: boolean }
  /** The review expired before its yes, and is made again with the old one in sight. */
  | { at: 'RENEWING'; request: number; draft: HealthDraft }
  /** A yes had no answer, so the day may be saved. */
  | { at: 'UNKNOWN'; draft: HealthDraft }
  /** The next page is on its way. */
  | { at: 'SAVED'; draft: HealthDraft };

/** `refused`: the field that the service did not take. */
export type Flow = { step: Step; message: Note | null; refused: FieldProblem | null };
export const START: Flow = { step: { at: 'ENTRY' }, message: null, refused: null };

export type FlowEvent =
  | { type: 'PREPARE' | 'YES'; request: number }
  | { type: 'DRAFTED'; answerTo: number; draft: HealthDraft }
  | { type: 'SAVED'; answerTo: number }
  /** Nothing was saved, and the entries are to be seen to. */
  | { type: 'REFUSED'; answerTo: number; message: Note | null; refused?: FieldProblem | null }
  /** The yes did not go through, and the same one can be said again. `isUnknown`: or it did, and nobody heard of it. */
  | { type: 'HELD'; answerTo: number; message: Note; isUnknown: boolean }
  | { type: 'SAY'; message: Note }
  /** The end of any attempt: "Corregir", a change, another day, leaving, entries that were thrown away. */
  | { type: 'STOP' };

/** True while the form waits for the answer to `request`. */
export const awaits = ({ step }: Flow, request: number): boolean => 'request' in step && step.request === request;
/** True while nobody looks at a review and no answer is awaited, so that the day may change under the entries. */
export const isIdle = ({ step }: Flow): boolean => step.at === 'ENTRY';

const YES_LABELS: Partial<Record<Step['at'], string>> = {
  SAVING: 'Guardando…', RENEWING: 'Preparando…', UNKNOWN: 'Reintentar', SAVED: 'Guardado',
};
/** What the button of the yes says, and whether the yes can be said now. */
export const yesLabel = ({ at }: Step): string => YES_LABELS[at] ?? 'Sí, guardar';
export const canSayYes = ({ at }: Step): boolean => at === 'REVIEW' || at === 'UNKNOWN';

/** What leaving would lose: nothing, what was entered, or the answer to a yes that is still on its way. */
export type Risk = 'NONE' | 'ENTRIES' | 'UNKNOWN';
export function riskOf({ step }: Flow, hasEntries: boolean): Risk {
  if (step.at === 'SAVED') return 'NONE';
  if (step.at === 'SAVING' || step.at === 'UNKNOWN') return 'UNKNOWN';
  return hasEntries ? 'ENTRIES' : 'NONE';
}

const at = (step: Step, message: Note | null = null): Flow => ({ step, message, refused: null });

export function reduce(flow: Flow, event: FlowEvent): Flow {
  if ('answerTo' in event && !awaits(flow, event.answerTo)) return flow;
  const { step } = flow;
  switch (event.type) {
    case 'PREPARE':
      if (step.at === 'ENTRY') return at({ at: 'PREPARING', request: event.request });
      return step.at === 'SAVING' ? at({ at: 'RENEWING', request: event.request, draft: step.draft }) : flow;
    case 'DRAFTED':
      if (event.draft.changes.length === 0) return at({ at: 'ENTRY' }, note('No hay nada nuevo que guardar.'));
      return at({ at: 'REVIEW', draft: event.draft }, step.at === 'RENEWING' ? note('La revisión caducó. Mírala otra vez.') : null);
    case 'YES':
      return step.at === 'REVIEW' || step.at === 'UNKNOWN'
        ? at({ at: 'SAVING', request: event.request, draft: step.draft, isAgain: step.at === 'UNKNOWN' }) : flow;
    case 'SAVED':
      return step.at === 'SAVING' ? at({ at: 'SAVED', draft: step.draft }) : flow;
    case 'HELD':
      return step.at === 'SAVING' ? at({ at: event.isUnknown || step.isAgain ? 'UNKNOWN' : 'REVIEW', draft: step.draft }, event.message) : flow;
    case 'REFUSED':
      return { ...at({ at: 'ENTRY' }, event.message), refused: event.refused ?? null };
    case 'SAY':
      return { ...flow, message: event.message };
    case 'STOP':
      return START;
  }
}
