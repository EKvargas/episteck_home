'use client';

import { useEffect, useRef, useState } from 'react';

/** "Sí, guardar" is where "Revisar" was: the second tap of a double one must not save something that nobody looked at. */
const LOOK_MS = 500;

/** A review begins at its top, with the focus. `isSeen` turns true once somebody had the time to look at this draft. */
export function useReviewLook(draftId: string) {
  const [seenDraft, setSeenDraft] = useState<string | null>(null);
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
    top.current?.focus({ preventScroll: true });
    const timer = setTimeout(() => setSeenDraft(draftId), LOOK_MS);
    return () => clearTimeout(timer);
  }, [draftId]);
  return { top, isSeen: seenDraft === draftId };
}
