'use client';

import { useCallback, useRef, useState } from 'react';
import { useReader, useReadQueue, type ReadEnd } from '@/components/providers/useReadQueue';
import type { FillRead } from '@/integration/health/health-contract';
import { readDay } from './fill-client';
import { dayShown, NOT_READ, whyUnread, withAnswer } from './fill-day';

/** What the page gives the form: one read of a day, and what stays the same while the form is open. */
export type FillPage = FillRead & {
  /** Whose day was read; it is saved for the same person. */
  personId: string;
  /** The `?person=` value that links carry, or null. */
  person: string | null;
  signInHref: string;
};

/**
 * The day on the screen, and the reads of it while the form is open. They are requests of the form itself: when a
 * read by the router fails, Next loads the document again, and everything that somebody entered is gone.
 */
export function useFillDay(given: FillPage) {
  const { personId } = given;
  const [own, setOwn] = useState(NOT_READ);
  /** The day to read: a date, or null for today. `over`: when the one was read that the page gave. */
  const wanted = useRef<{ day: string | null; over: string }>({ day: null, over: given.readAt });

  const start = useCallback(async (number: number, { isThere, hasFailed }: ReadEnd) => {
    const { day, over } = wanted.current;
    const answer = await readDay({ person: personId, day });
    setOwn((before) => withAnswer(before, number, answer, over));
    if ('unread' in answer) hasFailed();
    else isThere();
  }, [personId]);
  const reads = useReadQueue(start);
  const { isReading, read } = useReader(reads);
  const { readAt } = given;
  const readAgain = useCallback((day: string | null) => {
    wanted.current = { day, over: readAt };
    read();
  }, [read, readAt]);

  const shown = dayShown(given, own);
  return {
    page: shown === given ? given : { ...given, ...shown },
    /** The day is one that the form read itself, and not the one of its page, which may be an old copy. */
    isOwn: shown !== given,
    /** Why there is no form any more, or null. */
    instead: own.instead,
    isReading,
    /** Why the last read failed or took too long, or null: somebody may have saved the day since the one on the screen. */
    unread: reads.late > reads.done ? whyUnread(own, reads.late) : null,
    readAgain,
  };
}
export type FillDay = ReturnType<typeof useFillDay>;
