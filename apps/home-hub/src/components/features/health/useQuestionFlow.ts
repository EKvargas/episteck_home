'use client';

import { useEffect, useLayoutEffect } from 'react';
import { useAppContext } from '@/components/providers/AppProvider';
import { isIdle, note, riskOf } from './fill-flow';
import { changedText, hasEntry, questionPayload, questionProblem, startEntry, type Entry, type QuestionRecord } from './question-model';
import { useStoryKeeper } from './StoryKeeper';
import { localClock, type AlertFacts } from './today-model';
import { CHANGED } from './useQuestionSave';

/** What the server gives the questions: only what they show or send. */
export type QuestionPage = {
  /** Whose questions were read; they are saved for the same person. */
  personId: string;
  mayWrite: boolean;
  facts: AlertFacts;
  timezone: string;
  /** The `?person=` value that links carry, or null. */
  person: string | null;
  signInHref: string;
};

/** One question as it is entered: its fields, what is wrong with them, and its steps to a saved record. `record` is null for a new one. */
export function useQuestionFlow(id: string, record: QuestionRecord | null, page: QuestionPage) {
  const { personId, timezone } = page;
  const { viewer } = useAppContext();
  const { entries, keep, show, isReading, save: { flow, latest, problem, stop, propose, confirm, say, show: showProblem } } = useStoryKeeper();

  const entry = entries[id] ?? startEntry(record, viewer.name);
  const isChanged = record !== null && hasEntry(entry) && entry.version !== record.version;

  useLayoutEffect(() => show(id), [show, id]);
  useEffect(() => {
    if (problem?.field) document.querySelector<HTMLElement>(`[data-field="${problem.field}"]`)?.focus();
  }, [problem]);

  function change(part: Partial<Entry>) {
    // A proposal that is being prepared is about the question before this change.
    stop();
    const next = { ...entry, ...part };
    keep(id, hasEntry(next) ? next : null);
  }

  function review() {
    if (!isIdle(latest.current)) return;
    const found = questionProblem(entry, record === null, localClock(new Date(), timezone).date);
    if (found) showProblem(found);
    else if (!hasEntry(entry)) say('Todavía no has anotado nada nuevo.');
    else void propose({ id, person: personId, key: record?.key ?? null, baseVersion: record?.version ?? 0, payload: questionPayload(entry, record) });
  }

  // While nobody knows whether a yes was saved, a newer question may well be this one.
  const changed = isChanged && riskOf(flow, false) !== 'UNKNOWN' ? note(changedText(record, viewer.id, new Date(), timezone)) : null;
  const message = flow.step.at === 'SAVED' ? note('Leyendo la lista otra vez…') : flow.message;
  return {
    entry, problem, step: flow.step, isReading, change, review, confirm, correct: stop,
    message: message && message !== CHANGED ? message : changed ?? message,
  };
}
export type QuestionFlow = ReturnType<typeof useQuestionFlow>;
