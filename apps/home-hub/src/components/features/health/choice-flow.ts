import { isFailed, type ProfileDraft, type ProfileError, type ProfileSaved } from './choice-client.ts';
import type { Note, Risk } from './fill-flow.ts';

/**
 * Where the choice of a profile is, from the form to a saved one. `request` is the question to the Hub that is on its
 * way: its answer counts only while the screen still waits for it.
 */
export type ChoiceStep =
  | { at: 'FORM' }
  | { at: 'PREPARING'; request: number }
  /** `next`: the first yes, the same one again, or nothing but the form, where the last one can never go through. */
  | { at: 'REVIEW'; draft: ProfileDraft; next: 'YES' | 'AGAIN' | 'CORRECT' }
  | { at: 'SAVING'; request: number; draft: ProfileDraft }
  /** The review is not valid any more, and is made again with the old one in sight. */
  | { at: 'RENEWING'; request: number; draft: ProfileDraft }
  /** `isFound`: a new draft found the profile in both. Nobody knows which yes, or whose, saved it. */
  | { at: 'SAVED'; draft: ProfileDraft; isFound: boolean };

/** `isUnsure`: a yes may have saved something, or a part of it, and no save is confirmed since. */
export type ChoiceFlow = { step: ChoiceStep; isUnsure: boolean; message: Note | null };
export const START: ChoiceFlow = { step: { at: 'FORM' }, isUnsure: false, message: null };

export type ChoiceEvent =
  | { type: 'PREPARE'; request: number }
  /** `isUnsure`, here and below: what is known after this answer, of all yeses together. */
  | { type: 'RENEW'; answerTo: number; request: number; isUnsure: boolean }
  | { type: 'YES'; request: number }
  | { type: 'DRAFTED'; answerTo: number; draft: ProfileDraft; message: Note | null }
  /** The new draft has nothing to change: both have the profile. */
  | { type: 'FOUND'; answerTo: number; draft: ProfileDraft }
  /** No draft: back to the form. */
  | { type: 'REFUSED'; answerTo: number; message: Note | null }
  | { type: 'HELD'; answerTo: number; message: Note; isUnsure: boolean; next: 'AGAIN' | 'CORRECT' }
  | { type: 'SAVED'; answerTo: number }
  | { type: 'SAY'; message: Note }
  /** "Corregir", or a change in the form. */
  | { type: 'STOP' }
  /** Leaving, or another person: nothing of this one is known any more. */
  | { type: 'CLEAR' };

/** True while the screen waits for the answer to `request`. */
export const awaits = ({ step }: ChoiceFlow, request: number): boolean => 'request' in step && step.request === request;

/**
 * May this yes have saved something, although nobody confirmed that both have the profile? `isNutritionNew`: it changed
 * the kind or the date, so a yes that only Nutrición has is half done.
 */
export function mayHaveSaved(answer: ProfileSaved | ProfileError, isNutritionNew: boolean): boolean {
  if (answer.error === 'SERVICE_UNAVAILABLE') return !isFailed(answer) || !answer.unchanged;
  return !isFailed(answer) && (answer.nutrition === 'UNKNOWN' || isNutritionNew);
}

/** The way back to the form is there whenever no yes is on its way. */
export const canCorrect = ({ step }: Pick<ChoiceFlow, 'step'>): boolean => step.at === 'REVIEW' || step.at === 'RENEWING';

/** What leaving would lose: nothing, what was entered, or the end of a yes. */
export function riskOf({ step, isUnsure }: ChoiceFlow, isChanged: boolean): Risk {
  if (step.at === 'SAVED') return 'NONE';
  if (step.at === 'SAVING' || isUnsure) return 'UNKNOWN';
  return isChanged ? 'ENTRIES' : 'NONE';
}

export function reduce(flow: ChoiceFlow, event: ChoiceEvent): ChoiceFlow {
  if ('answerTo' in event && !awaits(flow, event.answerTo)) return flow;
  const { step, isUnsure } = flow;
  switch (event.type) {
    case 'PREPARE':
      return step.at === 'FORM' ? { step: { at: 'PREPARING', request: event.request }, isUnsure, message: null } : flow;
    case 'RENEW':
      return step.at === 'SAVING'
        ? { step: { at: 'RENEWING', request: event.request, draft: step.draft }, isUnsure: event.isUnsure, message: null } : flow;
    case 'YES':
      return step.at === 'REVIEW' ? { step: { at: 'SAVING', request: event.request, draft: step.draft }, isUnsure, message: null } : flow;
    case 'DRAFTED':
      return { step: { at: 'REVIEW', draft: event.draft, next: 'YES' }, isUnsure, message: event.message };
    case 'FOUND':
      return { step: { at: 'SAVED', draft: event.draft, isFound: true }, isUnsure: false, message: null };
    case 'REFUSED':
      return { step: { at: 'FORM' }, isUnsure, message: event.message };
    case 'HELD':
      return step.at === 'SAVING'
        ? { step: { at: 'REVIEW', draft: step.draft, next: event.next }, isUnsure: event.isUnsure, message: event.message } : flow;
    case 'SAVED':
      return step.at === 'SAVING' ? { step: { at: 'SAVED', draft: step.draft, isFound: false }, isUnsure: false, message: null } : flow;
    case 'SAY':
      return { ...flow, message: event.message };
    case 'STOP':
      return isUnsure ? { ...START, isUnsure } : START;
    case 'CLEAR':
      return START;
  }
}
