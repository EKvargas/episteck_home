'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAppContext } from '@/components/providers/AppProvider';
import type { WriteError } from '@/integration/health/write-guard';
import { useAddress } from './address';
import { confirmDraft, isRefusal, saveDraft } from './fill-client';
import { awaits, isIdle, note } from './fill-flow';
import { refusalText, refusedField, type RefusedField } from './fill-messages';
import { hasEntries, problemsOf, startFill, toPayload, type FillState } from './fill-model';
import { timeProblems } from './fill-pills';
import { hasUnsaved, useFillKeeper } from './FillKeeper';
import { saludPath } from './health-format';
import { openTab } from './InnerTabs';
import { localClock } from './today-model';
import type { FillDay } from './useFillDay';
import { useFlow } from './useFlow';

export const FILL_PATH = '/health/llenar';

/** The reads that a form already showed. Back to another day of the form brings the copy of the browser, with the marks of before. */
const shownReads = new Set<string>();

/**
 * The day as it is entered, and its way out: a proposal, the review, a yes, and what went wrong on the way.
 * An answer of the service counts only for the screen that asked: see fill-flow.ts.
 */
export function useFillFlow({ page, isOwn: isReadHere, instead, isReading, unread, readAgain }: FillDay, now: Date) {
  const { personId, view, settings, sections, person, readAt } = page;
  const router = useRouter();
  const params = useAddress();
  const { viewer, availableContexts, check, cameBack } = useAppContext();
  const { kept, keep, earlier, setEarlier, doing } = useFillKeeper();
  const { flow, latest, send, stop, begin } = useFlow();
  /** The fields somebody left, or all of them after "Revisar": only those say what is wrong with them. */
  const [checked, setChecked] = useState<string[] | 'ALL'>([]);
  const [copyOf] = useState(() => (cameBack || shownReads.has(readAt) ? readAt : null));
  const focusOn = useRef<string | null>(null);
  /** The day that the form stays on past midnight, when its address names none. */
  const stays = useRef<string | null>(null);

  const fresh = useMemo(() => startFill(view, settings), [view, settings]);
  // What was entered stays on the day it was entered on, also when a newer read has come. Nothing entered: the newer read.
  const live = kept && (kept.readAt === readAt || hasEntries(kept.state)) ? kept : null;
  const fill = live?.state ?? fresh;
  const { date } = fill.view;
  const isNewer = live !== null && view.date === date && view.version !== fill.view.version;
  const outdated = live?.outdated ?? (isNewer ? 'DAY' : null);
  const name = availableContexts.find((one) => one.id === personId)?.name ?? 'otra persona';
  const isOwn = personId === viewer.id;

  /** Reads the day again, and never leaves the day that has entries: past midnight, no address without a date is that day. */
  function reread() {
    seenCheck.current = check;
    if (live && localClock(new Date(), fill.timezone).date !== date) stays.current = date;
    readAgain(live ? date : params.get('dia') ?? stays.current);
  }
  /** Goes to today, where the address says so already. */
  function readToday() {
    stays.current = null;
    readAgain(null);
  }
  /** Where the day can be seen once it is saved. `query`: what that screen has to know about the save. */
  function showDay(query: { guardado?: string } = {}) {
    const isToday = localClock(new Date(), fill.timezone).date === date;
    router.replace(isToday ? saludPath('/health', person, query) : saludPath('/health/dias', person, { dia: date, ...query }));
  }

  useEffect(() => {
    shownReads.add(readAt);
  }, [readAt]);
  const seenCheck = useRef(copyOf === null ? check : null);
  useEffect(() => {
    // Somebody came back to the page, or Back brought an old copy: others may have marked a pill meanwhile. The day
    // does not change under a review or a request, so then this waits for its end.
    if (seenCheck.current !== check && isIdle(flow)) reread();
  });
  // Set before the screen is painted: whoever sees the review can go back from it.
  useImperativeHandle(doing, () => ({
    flow, stop, showDay,
    goBack: () => {
      const isReview = flow.step.at === 'REVIEW' || flow.step.at === 'RENEWING';
      if (isReview) stop();
      return isReview;
    },
  }));
  useLayoutEffect(() => stop, [stop]);
  useEffect(() => {
    if (focusOn.current === null) return;
    const field = document.querySelector<HTMLElement>(`[data-field="${focusOn.current}"]`);
    if (!field) return;
    focusOn.current = null;
    (field.matches('input, textarea') ? field : field.querySelector<HTMLElement>('button, input'))?.focus();
  });

  const symptomsTab = sections.includes('MEALS') ? 'MEALS' : 'SYMPTOMS';
  const timing = timeProblems(fill, now);
  const entered = problemsOf(fill, symptomsTab).filter(({ field }) => checked === 'ALL' || checked.includes(field));
  const problems = [...(flow.refused ? [flow.refused] : []), ...timing, ...entered];

  function change(state: FillState) {
    // A proposal that is being prepared is about the day before this change.
    stop();
    keep({ state, readAt: live?.readAt ?? readAt, outdated: live?.outdated ?? null });
  }

  function goTo({ tab, field }: Pick<RefusedField, 'tab' | 'field'>) {
    if (tab) openTab('tab', tab);
    if (field?.startsWith('time.')) openTab('momento', field.split('.')[1]);
    focusOn.current = field;
  }

  /** What a refusal means for whoever entered the day. `payload` is what was sent. */
  function refuse(answerTo: number, answer: WriteError, payload: object) {
    const isListOld = answer.error === 'INVALID_FIELD' && answer.reason === 'UNKNOWN_ITEM';
    if (answer.error === 'VERSION_CONFLICT' || isListOld) {
      // The day of this form is not the last one any more. What was entered stays until somebody asks for the new one.
      send({ type: 'REFUSED', answerTo, message: null });
      keep({ state: fill, readAt: live?.readAt ?? readAt, outdated: isListOld ? 'LIST' : 'DAY' });
      reread();
    } else if (answer.error === 'INVALID_FIELD') {
      const { tab, field: own, text } = refusedField(answer, payload, symptomsTab);
      // How much was left at the refills is one list there, and one question for each here.
      const field = own === 'water.refills' ? 'water.refills.0' : own;
      send({
        type: 'REFUSED', answerTo, refused: tab && field ? { tab, field, text } : null,
        message: note(field ? 'No se guardó nada. Hay un dato que corregir.' : `No se guardó nada. ${text}`),
      });
      goTo({ tab, field });
    } else {
      const { step } = latest.current;
      const action = answer.error === 'SESSION_INVALID' ? 'SIGN_IN' : answer.error === 'ACCESS_DENIED' ? 'BACK' : null;
      const isUnknown = step.at === 'SAVING' && (step.isAgain || answer.error === 'SERVICE_UNAVAILABLE');
      const message = note(refusalText(step.at === 'SAVING' ? 'confirm' : 'draft', answer.error, { name, isOwn, isUnknown }), action);
      send(step.at === 'SAVING' ? { type: 'HELD', answerTo, message, isUnknown } : { type: 'REFUSED', answerTo, message });
    }
  }

  /** Asks the service what a yes would save. */
  async function propose() {
    const mine = begin('PREPARE');
    if (mine === null) return;
    const payload = toPayload(fill);
    const answer = await saveDraft({ person: personId, kind: 'DAY', key: date, baseVersion: fill.view.version, payload });
    if (!awaits(latest.current, mine)) return;
    if (isRefusal(answer)) refuse(mine, answer, payload);
    else send({ type: 'DRAFTED', answerTo: mine, draft: answer });
  }

  function review() {
    if (!isIdle(latest.current)) return;
    if (!hasEntries(fill)) {
      send({ type: 'SAY', message: note('Todavía no has anotado nada nuevo.') });
      return;
    }
    const found = [...timeProblems(fill, new Date()), ...problemsOf(fill, symptomsTab)];
    if (found.length > 0) {
      setChecked('ALL');
      send({ type: 'SAY', message: note(found.length === 1 ? 'Hay un dato que corregir.' : `Hay ${found.length} datos que corregir.`) });
      goTo(found[0]);
      return;
    }
    void propose();
  }

  /** The yes. Without an answer the same draft is asked again: the service saves it once and says the same version. */
  async function confirm() {
    const mine = begin('YES');
    const { step } = latest.current;
    if (mine === null || step.at !== 'SAVING') return;
    const answer = await confirmDraft({ person: personId, kind: 'DAY', draftId: step.draft.draftId });
    if (!awaits(latest.current, mine)) return;
    if (!isRefusal(answer)) {
      send({ type: 'SAVED', answerTo: mine });
      showDay({ guardado: String(answer.version) });
    } else if (answer.error === 'DRAFT_EXPIRED' || answer.error === 'NOT_FOUND') {
      await propose();
    } else {
      refuse(mine, answer, toPayload(fill));
    }
  }

  /** Shows the newer day. What was entered is only listed: nobody puts it into the day of somebody else unseen. */
  function showNewer() {
    stop();
    setEarlier((before) => [...before, fill]);
    keep(null);
    setChecked([]);
  }

  return {
    fill, date, name: isOwn ? null : name, viewerId: viewer.id, ...flow, problems, outdated,
    /** The day is an old copy; or a newer one is on its way or did not come, and nothing is entered that the form has to stay for. */
    isStale: (copyOf === readAt && !isReadHere) || ((isReading || unread !== null) && !live),
    isReading, unread,
    /** Something is entered or listed here, and not saved. */
    isUnsaved: hasUnsaved(kept, earlier),
    /** Why there is no form. It waits for the end of a review or a request, and of what was entered nobody is sent away to sign in. */
    instead: isIdle(flow) && !(instead === 'SESSION' && live) ? instead : null,
    isSignedOut: instead === 'SESSION',
    reread, readToday, change, review, confirm, correct: stop, showNewer,
    leaveField: (field: string) => setChecked((before) => (before === 'ALL' || before.includes(field) ? before : [...before, field])),
  };
}
export type FillFlow = ReturnType<typeof useFillFlow>;
