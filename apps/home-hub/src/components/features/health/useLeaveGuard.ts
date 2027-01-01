'use client';

import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { setLeaveGuard } from '@/components/providers/back-guard';
import { followBack, useAddress } from './address';
import type { Risk } from './fill-flow';

/** `isHere`: it is about a Back that stays on this page. */
export type Question = { risk: Risk; leave: () => void; isHere?: boolean };
type Rules = {
  /** What would be lost. `isHere`: by a step that stays on this page. */
  risk: (isHere: boolean) => Risk;
  /** The phone's Back button inside the page. True when the page used it up. */
  goBack: () => boolean;
  /** Forgets what was entered, and ends what the page was doing. True when it kept something that the question was not about. */
  drop: () => boolean | void;
  /** Leaves the page for the one where its day can be seen. */
  showDay: () => void;
  /** Follows a link to the same page, for a page that keeps its address itself. */
  openHere?: (query: URLSearchParams) => void;
};

/** Everything of an address that says which page it is; an open tab inside the page is not part of it. */
const pageOf = (url: string): string => {
  const { pathname, searchParams } = new URL(url);
  return JSON.stringify([pathname, searchParams.getAll('person'), searchParams.getAll('dia')]);
};

/** A link of this app that opens in place of the page. */
function linkOf(event: MouseEvent): HTMLAnchorElement | null {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!(link instanceof HTMLAnchorElement) || link.target === '_blank') return null;
  return link.origin === window.location.origin ? link : null;
}

/**
 * How long after a tap on a call the browser may still say that the page is left. Measured with the clock at both
 * moments: an event has the time of the finger, and a busy phone may come to it much later.
 */
const CALL_MS = 1_000;

/** A link that starts something else, such as a call, and leaves the page where it is. */
function isCall(event: MouseEvent): boolean {
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  return link instanceof HTMLAnchorElement && !/^https?:$/.test(link.protocol);
}

/**
 * Asks inside the page before something entered is lost by a link or by Back. Both are seen here before Next and
 * AppProvider see them: a Back that is not wanted is put back into the history, and nobody else learns of it.
 * Whoever chooses to leave does, with that one answer, and what was entered is gone.
 * Closing the browser or loading again asks in the browser's own words. Nothing asks before a call: the page stays.
 */
export function useLeaveGuard(rules: Rules) {
  const pathname = usePathname();
  const params = useAddress();
  const [question, setQuestion] = useState<Question | null>(null);
  const latest = useRef(rules);
  const here = useRef<{ state: unknown; url: string } | null>(null);
  const isLeaving = useRef(false);
  const calledAt = useRef(-Infinity);

  // What the listeners read is of the screen that is shown, from the moment it is.
  useLayoutEffect(() => {
    latest.current = rules;
    // Whoever went to another day of the same page is still here, with nothing entered yet.
    if (rules.risk(false) === 'NONE') isLeaving.current = false;
  });
  useLayoutEffect(() => {
    here.current = { state: window.history.state, url: window.location.href };
    isLeaving.current = false;
  }, [pathname, params]);

  useEffect(() => {
    const riskNow = (isHere = false): Risk => (isLeaving.current ? 'NONE' : latest.current.risk(isHere));
    const onPopState = (event: PopStateEvent) => {
      const from = here.current;
      if (!from || isLeaving.current) return;
      const stay = () => {
        event.stopImmediatePropagation();
        window.history.pushState(from.state, '', from.url);
      };
      if (latest.current.goBack()) {
        stay();
        return;
      }
      const isSamePage = pageOf(from.url) === pageOf(window.location.href);
      const risk = riskNow(isSamePage);
      if (isSamePage && risk !== 'UNKNOWN') {
        if (followBack()) event.stopImmediatePropagation();
        return;
      }
      if (risk === 'NONE') {
        latest.current.drop();
        return;
      }
      stay();
      // This Back would only close a tab of the page, and who knows how many more of them there are.
      setQuestion({ risk, leave: isSamePage ? () => latest.current.showDay() : () => window.history.back(), isHere: isSamePage });
    };
    const onClick = (event: MouseEvent) => {
      if (isCall(event)) calledAt.current = performance.now();
      const link = linkOf(event);
      if (!link) return;
      const { openHere } = latest.current;
      const isHere = openHere !== undefined && pageOf(link.href) === pageOf(window.location.href);
      const risk = riskNow(isHere);
      if (risk === 'NONE' && !isHere) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (risk !== 'NONE') setQuestion({ risk, leave: () => link.click() });
      else openHere?.(new URL(link.href).searchParams);
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      // Browsers say this for a call too, and their question would stand between a tap and the emergency number.
      if (performance.now() - calledAt.current < CALL_MS) return;
      if (riskNow() !== 'NONE') event.preventDefault();
    };
    setLeaveGuard({ onBack: onPopState, isUnsaved: () => riskNow() !== 'NONE' });
    window.addEventListener('click', onClick, { capture: true });
    window.addEventListener('beforeunload', onUnload);
    return () => {
      setLeaveGuard(null);
      window.removeEventListener('click', onClick, { capture: true });
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  /** Goes, after a question when something would be lost. */
  const ask = useCallback((leave: () => void) => {
    const risk = latest.current.risk(false);
    if (risk !== 'NONE') {
      setQuestion({ risk, leave });
      return;
    }
    latest.current.drop();
    leave();
  }, []);
  const stay = useCallback(() => setQuestion(null), []);
  const go = useCallback(() => {
    if (question === null) return;
    isLeaving.current = true;
    setQuestion(null);
    if (latest.current.drop() !== true) {
      question.leave();
      return;
    }
    // What is left stays on this page, and leaving it is a question of its own.
    isLeaving.current = false;
    latest.current.showDay();
    if (!question.isHere) setQuestion({ ...question, risk: 'ENTRIES' });
  }, [question]);
  return { question, ask, stay, go };
}
