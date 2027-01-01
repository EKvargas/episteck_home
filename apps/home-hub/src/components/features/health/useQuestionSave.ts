'use client';

import { useCallback, useState } from 'react';
import { useAppContext } from '@/components/providers/AppProvider';
import type { WriteError } from '@/integration/health/write-guard';
import { confirmDraft, isRefusal, saveDraft } from './fill-client';
import { awaits, note, riskOf } from './fill-flow';
import { refusalText } from './fill-messages';
import { refusedQuestion, type EntryProblem } from './question-model';
import { useFlow } from './useFlow';

/** What the service is asked to save for one question. `id` is the place of the question in the app. */
export type Proposal = {
  id: string;
  /** Whose question it is. */
  person: string;
  key: string | null; baseVersion: number; payload: object;
};

export const CHANGED = note('Esta pregunta cambió en otro sitio. No se guardó nada de esta pantalla todavía.');

/**
 * The way of one question from a proposal to a saved record: see fill-flow.ts. It belongs to the keeper of the page,
 * above every read: a yes that nobody answered yet is still the same yes when its form is there again.
 */
export function useQuestionSave({ isShown, readAgain, onSaved }: {
  /** Whether somebody looks at the form of this question now. */
  isShown: (id: string) => boolean;
  readAgain: () => void;
  onSaved: (id: string) => void;
}) {
  const { viewer, availableContexts } = useAppContext();
  const { flow, latest, send, stop: end, begin } = useFlow();
  const [proposal, setProposal] = useState<Proposal | null>(null);
  /** What is to be corrected before the next review. */
  const [problem, setProblem] = useState<EntryProblem | null>(null);

  const stop = useCallback(() => {
    end();
    setProblem(null);
  }, [end]);
  const isUnknown = useCallback(() => riskOf(latest.current, false) === 'UNKNOWN', [latest]);

  function refuse(answerTo: number, answer: WriteError, { person }: Proposal) {
    if (answer.error === 'VERSION_CONFLICT') {
      // What was entered stays, and the next proposal is made for the question as it is then.
      send({ type: 'REFUSED', answerTo, message: CHANGED });
      readAgain();
    } else if (answer.error === 'INVALID_FIELD') {
      const found = refusedQuestion(answer);
      send({ type: 'REFUSED', answerTo, message: note(`No se guardó nada. ${found.field ? 'Hay un dato que corregir.' : found.text}`) });
      setProblem(found);
    } else {
      const { step } = latest.current;
      const isYes = step.at === 'SAVING';
      const action = answer.error === 'SESSION_INVALID' ? 'SIGN_IN' : answer.error === 'ACCESS_DENIED' ? 'BACK' : null;
      const isNowUnknown = isYes && (step.isAgain || answer.error === 'SERVICE_UNAVAILABLE');
      const message = note(refusalText(isYes ? 'confirm' : 'draft', answer.error, {
        name: availableContexts.find((one) => one.id === person)?.name ?? 'otra persona',
        isOwn: person === viewer.id, isUnknown: isNowUnknown, what: 'la pregunta',
      }), action);
      send(isYes ? { type: 'HELD', answerTo, message, isUnknown: isNowUnknown } : { type: 'REFUSED', answerTo, message });
    }
  }

  /** Asks the service what a yes would save. */
  async function propose(next: Proposal) {
    const mine = begin('PREPARE');
    if (mine === null) return;
    setProposal(next);
    setProblem(null);
    const { person, key, baseVersion, payload } = next;
    const answer = await saveDraft({ person, kind: 'QUESTION', key, baseVersion, payload });
    if (!awaits(latest.current, mine)) return;
    if (isRefusal(answer)) refuse(mine, answer, next);
    else send({ type: 'DRAFTED', answerTo: mine, draft: answer });
  }

  /** The yes. Without an answer the same draft is asked again: the service saves it once and says the same version. */
  async function confirm() {
    const mine = begin('YES');
    const { step } = latest.current;
    if (mine === null || step.at !== 'SAVING' || proposal === null) return;
    const answer = await confirmDraft({ person: proposal.person, kind: 'QUESTION', draftId: step.draft.draftId });
    if (!awaits(latest.current, mine)) return;
    if (!isRefusal(answer)) {
      send({ type: 'SAVED', answerTo: mine });
      onSaved(proposal.id);
    } else if (answer.error === 'DRAFT_EXPIRED' || answer.error === 'NOT_FOUND') {
      // Such a draft was never saved. A new review is for whoever looks at it; otherwise the entries wait.
      if (isShown(proposal.id)) await propose(proposal);
      else send({ type: 'REFUSED', answerTo: mine, message: null });
    } else {
      refuse(mine, answer, proposal);
    }
  }

  return {
    flow, problem, latest, stop, isUnknown, propose, confirm,
    /** The question whose yes has no answer yet, or null. */
    unknownId: riskOf(flow, false) === 'UNKNOWN' ? proposal?.id ?? null : null,
    /** Something to see to before a proposal: a field, or only words. */
    show: (found: EntryProblem) => setProblem(found),
    say: (text: string) => void send({ type: 'SAY', message: note(text) }),
  };
}
