'use client';

import { createContext, useContext, useState } from 'react';
import { usePageRead } from '@/components/providers/PageReadProvider';

/** On one line in the place of the time, also on a phone: with two the page would no longer fit. */
const SAVE_FIRST = 'Guarda o borra lo escrito.';

/**
 * Whether something is written on the page that is not saved. A read of the page that fails would take it along (see
 * PageReadProvider), so a button that reads the page reads nothing then, and says what comes first.
 */
const ReadHoldContext = createContext(false);
export const ReadHoldProvider = ReadHoldContext.Provider;

/**
 * The read of the page, for a button. `holds`: it reads nothing while something is not saved. `refusal`: why its last tap
 * read nothing, until that is saved or cleared.
 */
export function useHeldRead(holds = true) {
  const { isReading, isLate, read } = usePageRead();
  const isHeld = useContext(ReadHoldContext) && holds;
  const [isRefused, setRefused] = useState(false);
  if (isRefused && !isHeld) setRefused(false);
  return {
    isReading, isLate, isHeld,
    read: isHeld ? () => setRefused(true) : read,
    refusal: isRefused && !isReading ? SAVE_FIRST : null,
  };
}
