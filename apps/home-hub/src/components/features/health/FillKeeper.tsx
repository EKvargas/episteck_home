'use client';

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type RefObject,
  type SetStateAction,
} from 'react';
import { useAppContext } from '@/components/providers/AppProvider';
import { useOwnAddress } from './address';
import { riskOf, START, type Flow } from './fill-flow';
import { hasEntries, type FillState } from './fill-model';
import { LeavingProvider } from './leaving';
import { useLeaveGuard, type Question } from './useLeaveGuard';
import styles from './Fill.module.css';

/** `readAt` is the read of the day it was entered on. `outdated`: the service said that this day is not the last one any more. */
export type Kept = { state: FillState; readAt: string; outdated: 'DAY' | 'LIST' | null };
/** What the open form is doing, for whoever wants to leave: `stop` ends it, `showDay` goes to where the day can be seen. */
export type Doing = { flow: Flow; stop: () => void; goBack: () => boolean; showDay: () => void };

type Keeper = {
  kept: Kept | null;
  keep: (kept: Kept | null) => void;
  /** What had been entered each time that somebody else saved the day first, the oldest first. Listed until "Quitar". */
  earlier: FillState[];
  setEarlier: Dispatch<SetStateAction<FillState[]>>;
  doing: RefObject<Doing | null>;
};

const KeeperContext = createContext<Keeper | null>(null);

/**
 * What somebody enters into the day form, while the page is open: in memory only, because phones are shared. It is
 * around the form, so a read that fails or another address of the same page loses nothing, and nobody leaves it unasked.
 */
export function FillKeeper({ children }: { children: ReactNode }) {
  // A tab opens at once, also while the day is read again.
  useOwnAddress();
  const [kept, keep] = useState<Kept | null>(null);
  const [earlier, setEarlier] = useState<FillState[]>([]);
  const doing = useRef<Doing | null>(null);
  const { isHidden } = useAppContext();
  const { question, ask, stay, go } = useLeaveGuard({
    risk: () => riskOf(doing.current?.flow ?? START, hasUnsaved(kept, earlier)),
    goBack: () => doing.current?.goBack() ?? false,
    drop: () => {
      doing.current?.stop();
      keep(null);
      setEarlier([]);
    },
    showDay: () => doing.current?.showDay(),
  });
  const value = useMemo(() => ({ kept, keep, earlier, setEarlier, doing }), [kept, earlier]);
  return (
    <KeeperContext.Provider value={value}>
      <LeavingProvider value={ask}>{children}</LeavingProvider>
      {/* An open dialog stops everything else on the screen, so none is open while the page is hidden behind an error. */}
      {question && !isHidden && <LeaveQuestion question={question} onStay={stay} onLeave={go} />}
    </KeeperContext.Provider>
  );
}

export const hasUnsaved = (kept: Kept | null, earlier: FillState[]): boolean => (
  earlier.length > 0 || (kept !== null && hasEntries(kept.state))
);

export function useFillKeeper(): Keeper {
  const keeper = useContext(KeeperContext);
  if (!keeper) throw new Error('useFillKeeper must be used within FillKeeper');
  return keeper;
}

/** What the question before leaving says for each risk that asks one. */
export type LeaveWords = Record<'UNKNOWN' | 'ENTRIES', { title: string; text: string; leave: string }>;
const DAY_WORDS: LeaveWords = {
  UNKNOWN: { title: '¿Salir sin saber si se guardó?', text: 'Todavía no se sabe si el día se guardó. Si sales, míralo después en Salud.', leave: 'Salir' },
  ENTRIES: { title: '¿Salir sin guardar?', text: 'Lo que anotaste no se ha guardado. Si sales, se pierde.', leave: 'Salir sin guardar' },
};

/** Asks whether to leave. `words`, where it is not about a day. */
export function LeaveQuestion({ question: { risk }, words = DAY_WORDS, onStay, onLeave }: {
  question: Question; words?: LeaveWords; onStay: () => void; onLeave: () => void;
}) {
  const { title, text, leave } = words[risk === 'UNKNOWN' ? 'UNKNOWN' : 'ENTRIES'];
  const open = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const stayButton = useRef<HTMLButtonElement>(null);
  useEffect(() => stayButton.current?.focus(), []);
  return (
    <dialog ref={open} lang="es" className={styles.dialog} aria-labelledby="fill-leave" onCancel={onStay} onClose={onStay}>
      <h2 id="fill-leave">{title}</h2>
      <p>{text}</p>
      <div className={styles.buttons}>
        <button type="button" className={styles.side} onClick={onLeave}>{leave}</button>
        <button ref={stayButton} type="button" className={styles.main} onClick={onStay}>Seguir aquí</button>
      </div>
    </dialog>
  );
}
