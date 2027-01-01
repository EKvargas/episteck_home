'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAppContext } from '@/components/providers/AppProvider';
import { usePageRead } from '@/components/providers/PageReadProvider';
import { confirmProfile, isFailed, proposeProfile, type ProfileError } from './choice-client';
import { awaits, mayHaveSaved, reduce, START, type ChoiceEvent, type ChoiceFlow } from './choice-flow';
import { confirmRefusal, draftRefusal, nextStep, NOTHING_NEW, refusedField, renewed } from './choice-messages';
import { note, type Note } from './fill-flow';
import {
  isChanged, isNothing, problemOf, profileOf, reviewOf, startChoice, type Choice, type ChoiceFacts, type ChoiceProblem,
} from './profile-choice-model';
import { useZones } from './useZones';

/** What the server gives the screen: whose profile it is, and what is set now. */
export type ChoicePage = {
  personId: string;
  facts: ChoiceFacts;
  /** The `?person=` value that links carry, or null. */
  person: string | null;
  signInHref: string;
};

/** A review that is no longer valid. The service answers the same to every further yes to it. */
const NEEDS_NEW: ProfileError['error'][] = ['VERSION_CONFLICT', 'DRAFT_EXPIRED', 'NOT_FOUND'];

/** The form as it opens on this read, or null before there is one. */
export function useOpened(page: ChoicePage | null): Choice | null {
  const { viewer } = useAppContext();
  const zones = useZones();
  // The zone of this phone is a good guess for whoever holds it, and for nobody else.
  const zone = page?.personId === viewer.id && !page.facts.hasSettings ? zones.own : '';
  return useMemo(() => page && { ...startChoice(page.facts), timezone: zone }, [page, zone]);
}

/**
 * The profile as it is chosen, and its way out: a proposal, the review, a yes for Nutrición and Salud, and what went
 * wrong on the way. An answer of the Hub counts only for the screen that asked: see choice-flow.ts. All of it lives above
 * the read (ChoiceKeeper), so a read that fails or is late takes nothing away.
 */
export function useChoiceFlow() {
  const { read: readAgain } = usePageRead();
  const { viewer, availableContexts } = useAppContext();
  const [flow, showFlow] = useState(START);
  /** The same, for a second tap or an answer that comes before the next render. */
  const latest = useRef(START);
  const requests = useRef(0);
  /** The last read that came through, and whose it was. */
  const [page, setPage] = useState<ChoicePage | null>(null);
  const readFor = useRef<string | null>(null);
  /** What was entered. It stays when a newer read comes; with nothing entered the newer read shows. */
  const [entered, setEntered] = useState<Choice | null>(null);
  /** The choice that the review is about. */
  const reviewed = useRef<Choice | null>(null);
  const [problem, setProblem] = useState<ChoiceProblem | null>(null);
  /** The time zone that went with the last draft: only the first settings of a person have one. */
  const [sentZone, setSentZone] = useState<string | undefined>();
  /** "¿Qué anotamos?", which a tap on the last row of the form opens. */
  const [list, setList] = useState<'NOT_YET' | 'OPEN' | 'CLOSED'>('NOT_YET');
  const focusOn = useRef<string | null>(null);
  const opened = useOpened(page);

  const send = useCallback((event: ChoiceEvent): ChoiceFlow => {
    latest.current = reduce(latest.current, event);
    showFlow(latest.current);
    return latest.current;
  }, []);
  const stop = useCallback(() => void send({ type: 'STOP' }), [send]);
  useLayoutEffect(() => stop, [stop]);

  const drop = useCallback(() => {
    send({ type: 'CLEAR' });
    setEntered(null);
    setProblem(null);
    setList('NOT_YET');
  }, [send]);
  /** A read of the page came through. An address without a person is about whoever is chosen now, who may be another one. */
  const take = useCallback((read: ChoicePage) => {
    if (readFor.current !== null && readFor.current !== read.personId) drop();
    readFor.current = read.personId;
    setPage(read);
  }, [drop]);

  useEffect(() => {
    if (focusOn.current === null) return;
    const field = document.querySelector<HTMLElement>(`[data-field="${focusOn.current}"]`);
    focusOn.current = null;
    field?.focus();
  });

  /** `choice`: all of the form, as it is after this change of `part`. */
  function change(choice: Choice, part: Partial<Choice>) {
    // A proposal that is being prepared is about the choice before this change.
    stop();
    setEntered(choice);
    if (problem && (problem.field in part || 'kind' in part)) setProblem(null);
  }

  function point(found: ChoiceProblem, message: Note) {
    setProblem(found);
    focusOn.current = found.field;
    send({ type: 'SAY', message });
  }

  const nextRequest = () => (requests.current += 1);

  /** Asks what a yes would change. `refused`: why the review before this one is made again. */
  async function propose({ personId, facts }: ChoicePage, choice: Choice, mine: number, refused: ProfileError['error'] | null) {
    if (choice.kind === null) return;
    const profile = profileOf({ ...choice, kind: choice.kind }, facts);
    const answer = await proposeProfile(personId, profile);
    if (!awaits(latest.current, mine)) return;
    const { isUnsure } = latest.current;
    if (isFailed(answer)) {
      const message = draftRefusal(answer, isUnsure);
      send({ type: 'REFUSED', answerTo: mine, message });
      const field = refusedField(answer);
      if (field) point(field, message);
      if (answer.error === 'VERSION_CONFLICT') readAgain();
      return;
    }
    if (!isNothing(reviewOf(answer, profile.timezone))) {
      setSentZone(profile.timezone);
      send({ type: 'DRAFTED', answerTo: mine, draft: answer, message: refused && renewed(refused, isUnsure) });
    } else if (refused || isUnsure || (opened && isChanged(choice, opened))) {
      // A yes saved it after all, or somebody else did since this page was read.
      send({ type: 'FOUND', answerTo: mine, draft: answer });
      setEntered(null);
      if (!refused) readAgain();
    } else {
      send({ type: 'REFUSED', answerTo: mine, message: note(NOTHING_NEW) });
    }
  }

  function review(choice: Choice) {
    if (!page || latest.current.step.at !== 'FORM') return;
    const found = problemOf(choice, page.facts);
    if (found) {
      point(found, note(found.field === 'kind' ? found.text : 'Hay un dato que corregir.'));
      return;
    }
    reviewed.current = choice;
    const mine = nextRequest();
    if (awaits(send({ type: 'PREPARE', request: mine }), mine)) void propose(page, choice, mine, null);
  }

  /** The yes. The same draft is asked again until both areas have it: neither saves it twice. */
  async function confirm() {
    const choice = reviewed.current;
    if (!page || !choice) return;
    const mine = nextRequest();
    const { step } = send({ type: 'YES', request: mine });
    if (step.at !== 'SAVING' || step.request !== mine) return;
    const answer = await confirmProfile(page.personId, step.draft);
    if (!awaits(latest.current, mine)) return;
    if (!isFailed(answer) && answer.nutrition === 'SAVED' && answer.health === 'SAVED') {
      send({ type: 'SAVED', answerTo: mine });
      setEntered(null);
      readAgain();
      return;
    }
    const refusal: ProfileError = isFailed(answer) ? answer : { error: answer.error };
    const isUnsure = latest.current.isUnsure || mayHaveSaved(answer, reviewOf(step.draft, sentZone).nutrition.length > 0);
    if (NEEDS_NEW.includes(refusal.error)) {
      const again = nextRequest();
      if (!awaits(send({ type: 'RENEW', answerTo: mine, request: again, isUnsure }), again)) return;
      readAgain();
      await propose(page, choice, again, refusal.error);
    } else {
      send({ type: 'HELD', answerTo: mine, message: confirmRefusal(refusal, isUnsure), isUnsure, next: nextStep(refusal.error) });
    }
  }

  return {
    ...flow, page, take, entered, problem, sentZone, list, setList,
    name: !page || page.personId === viewer.id ? null : availableContexts.find((one) => one.id === page.personId)?.name ?? 'otra persona',
    isChanged: entered !== null && opened !== null && isChanged(entered, opened),
    change, review, confirm, stop, drop,
  };
}
export type ChoiceFlowState = ReturnType<typeof useChoiceFlow>;
