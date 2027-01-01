'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { awaits, reduce, START, type Flow, type FlowEvent } from './fill-flow';

/** The steps of one form, from what was entered to a saved record: see fill-flow.ts. */
export function useFlow() {
  const [flow, showFlow] = useState(START);
  /** The same, for a second tap or an answer that comes before the next render. */
  const latest = useRef(START);
  const requests = useRef(0);

  const send = useCallback((event: FlowEvent): Flow => {
    latest.current = reduce(latest.current, event);
    showFlow(latest.current);
    return latest.current;
  }, []);
  const stop = useCallback(() => void send({ type: 'STOP' }), [send]);
  /** Begins a question to the service and gives its number, or null while it is not the time for it. */
  const begin = useCallback((type: 'PREPARE' | 'YES'): number | null => {
    requests.current += 1;
    const mine = requests.current;
    return awaits(send({ type, request: mine }), mine) ? mine : null;
  }, [send]);

  return useMemo(() => ({ flow, latest, send, stop, begin }), [flow, send, stop, begin]);
}
