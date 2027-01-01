'use client';

import { useRouter } from 'next/navigation';
import { createContext, startTransition, useCallback, useContext, type ReactNode } from 'react';
import { useReader, useReadQueue, type ReadEnd, type Reads } from './useReadQueue';

const ReadsContext = createContext<Reads | null>(null);

/**
 * Reads the page again where it is, one read at a time for the whole Hub: with two on their way Next may load the
 * document again, and then everything is gone that somebody entered. It does so too when its one read fails, so a page
 * with something entered is better off with a read of its own, as the day form has (useFillDay). No other file calls
 * `router.refresh()` (see eslint.config.mjs).
 */
export function PageReadProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const start = useCallback((_number: number, { isThere }: ReadEnd) => startTransition(() => {
    router.refresh();
    isThere(); // together with what was read
  }), [router]);
  const reads = useReadQueue(start);
  return <ReadsContext.Provider value={reads}>{children}</ReadsContext.Provider>;
}

/** The reads of the page, for one who asks for them: see `useReader`. */
export function usePageRead() {
  const reads = useContext(ReadsContext);
  if (!reads) throw new Error('usePageRead must be used within PageReadProvider');
  return useReader(reads);
}
