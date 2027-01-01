'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** Nobody waits longer than this for a read, as for a save: it may have no end of its own when the connection breaks off. */
const READ_MS = 25_000;

/** How a read ends: what it brought is on the screen, or it failed. */
export type ReadEnd = { isThere: () => void; hasFailed: () => void };
/**
 * The reads are counted from 1. `done`: the last one that is on the screen. `late`: the last one that took too long or
 * failed, so that nobody waits for it any more.
 */
export type Reads = { done: number; late: number; ask: () => number };

/**
 * One read at a time. Whoever asks while one is on its way gets the next one, which begins at its end: only that one
 * surely knows what was saved before it was asked for. `start` begins a read and says how it ended, in its own time.
 */
export function useReadQueue(start: (number: number, end: ReadEnd) => void): Reads {
  const [begun, setBegun] = useState(0);
  const [done, setDone] = useState(0);
  const [late, setLate] = useState(0);
  /** The same for whoever asks before the next render. `until`: phones stop the clocks of a page that nobody sees. */
  const last = useRef({ number: 0, isRunning: false, until: 0, isNextWanted: false });

  const begin = useCallback(() => {
    const number = last.current.number + 1;
    last.current = { number, isRunning: true, until: Date.now() + READ_MS, isNextWanted: false };
    setBegun(number);
    // An older one can still end after a newer one.
    start(number, {
      isThere: () => setDone((before) => Math.max(before, number)),
      hasFailed: () => setLate((before) => Math.max(before, number)),
    });
    return number;
  }, [start]);
  const ask = useCallback(() => {
    const { number, isRunning, until } = last.current;
    if (!isRunning || Date.now() > until) return begin();
    last.current.isNextWanted = true;
    return number + 1;
  }, [begin]);

  useEffect(() => {
    // Somebody asked between the drawing that this belongs to and now: the next read runs already, and its own drawing follows.
    if (last.current.number !== begun) return;
    if (begun > Math.max(done, late)) {
      const timer = setTimeout(() => setLate(begun), READ_MS);
      return () => clearTimeout(timer);
    }
    last.current.isRunning = false;
    if (last.current.isNextWanted) begin();
  }, [begun, done, late, begin]);

  return useMemo(() => ({ done, late, ask }), [done, late, ask]);
}

/**
 * `read` asks for a read. `isReading`: the one that was asked for here is not on the screen yet. `isLate`: it took too
 * long or failed, and nobody waits for it any more. One that is only late is shown all the same when it comes.
 */
export function useReader({ done, late, ask }: Reads) {
  const [mine, setMine] = useState(0);
  const read = useCallback(() => setMine(ask()), [ask]);
  return { isReading: mine > Math.max(done, late), isLate: mine > done && mine <= late, read };
}
