'use client';
import { useEffect, useRef, type ReactElement } from 'react';
import { useAppContext } from '@/components/providers/AppProvider';
import { usePageRead } from '@/components/providers/PageReadProvider';
import { FinanceState } from './FinanceStates';

/** An answer older than this is asked for again when the page comes back. */
const OLD_AFTER_MS = 5 * 60_000;
/**
 * When this browser first showed an answer, or last asked for a newer one. Its clock may be wrong, so it is
 * only ever compared with itself, and a clock that was set back counts as time passed.
 */
const shownSince = new WeakMap<ReactElement, number>();

/**
 * What the server answered, shown only to the viewer it was for. When the app comes back, AppProvider checks
 * who is signed in and mounts the page again, but Next mounts the answer it kept: the server decides nothing.
 * So this asks the server again if somebody else is there now, or if the answer has grown old.
 */
export function FinanceAnswer({ viewerId, children }: {
  /** Whom the server answered. */
  viewerId: string;
  children: ReactElement;
}) {
  const { read } = usePageRead();
  const { viewer } = useAppContext();
  const isTheirs = viewer.id === viewerId;
  const askedFor = useRef<string | null>(null);

  useEffect(() => {
    if (isTheirs) {
      const now = Date.now();
      const since = shownSince.get(children);
      if (since !== undefined && Math.abs(now - since) <= OLD_AFTER_MS) return;
      shownSince.set(children, now);
      if (since === undefined) return;
    } else {
      // Once for each pair: if the server goes on answering for somebody else, this waits and shows nothing.
      const pair = `${viewerId} ${viewer.id}`;
      if (askedFor.current === pair) return;
      askedFor.current = pair;
    }
    read();
  }, [children, isTheirs, read, viewer.id, viewerId]);

  return isTheirs ? children : <FinanceState kind="LOADING" signInHref="" />;
}
