'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useAppContext } from '@/components/providers/AppProvider';
import { usePageRead } from '@/components/providers/PageReadProvider';
import { changeAddress, useOwnAddress } from './address';
import { canSayYes, riskOf, yesLabel } from './fill-flow';
import { LeaveQuestion, type LeaveWords } from './FillKeeper';
import { LeavingProvider } from './leaving';
import { hasEntry, type Entry } from './question-model';
import { ReadHoldProvider } from './read-hold';
import { useLeaveGuard } from './useLeaveGuard';
import { useQuestionSave } from './useQuestionSave';
import fill from './Fill.module.css';
import day from './TodayPanel.module.css';
import styles from './StoryPanel.module.css';

const LEAVE_WORDS: LeaveWords = {
  UNKNOWN: {
    title: '¿Salir sin saber si se guardó?', text: 'Todavía no se sabe si la pregunta se guardó. Si sales, mírala después en Entender.', leave: 'Salir',
  },
  ENTRIES: { title: '¿Salir sin guardar?', text: 'Lo que anotaste no se ha guardado. Si sales, se pierde.', leave: 'Salir sin guardar' },
};

/** The last question that was saved, and its list: being read, read, or not to be read. */
type Saved = { id: string; list: 'READING' | 'READ' | 'UNREAD' };

type Keeper = {
  /** What was entered and is not saved, for each question; a new one is under NEW_QUESTION. */
  entries: Record<string, Entry>;
  keep: (id: string, entry: Entry | null) => void;
  /** The steps of the question that is being saved: there is one at a time. */
  save: ReturnType<typeof useQuestionSave>;
  saved: Saved | null;
  /** The question whose form is on the screen. A form shows its own while it is there, and calls what it got at its end. */
  shown: string | null;
  show: (id: string) => () => void;
  /** The list on the screen says when it was read, or null when it could not be. */
  showList: (readAt: string | null) => void;
  isReading: boolean;
  /** Reads the page again where it is. */
  readAgain: () => void;
  /** Opens a card or a question: one step in the history, so that the phone's Back closes it. */
  open: (change: Record<string, string>) => void;
  /** Closes it: back to where it was opened from, or without `change` in the address when a link opened it. */
  close: (change: Record<string, null>) => void;
};

/** Shows something else of this page. All of it is here already: the address changes and nobody is asked for anything. */
export function goTo(change: Record<string, string | null>, how: 'pushState' | 'replaceState' = 'replaceState') {
  const next = new URLSearchParams(window.location.search);
  for (const [name, value] of Object.entries(change)) {
    if (value === null) next.delete(name);
    else next.set(name, value);
  }
  changeAddress(next, how);
}

const KeeperContext = createContext<Keeper | null>(null);

/**
 * What somebody writes in Entender, while the page is open: in memory only, because phones are shared. It is around
 * the page, so a read that fails or another part of the page loses nothing, and nobody leaves it unasked. A yes that is
 * on its way is here too: its answer counts, whatever the page shows then.
 */
export function StoryKeeper({ children }: { children: ReactNode }) {
  const { isHidden } = useAppContext();
  const isAtQuestions = useOwnAddress().get('parte') === 'preguntas';
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [saved, setSaved] = useState<Saved | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  /** The same, for an answer that comes before the next render. */
  const shownNow = useRef<string | null>(null);
  /** When the list on the screen was read, the newest one there was, and the newest before the read that is awaited. */
  const listAt = useRef<string | null>(null);
  const newestList = useRef('');
  const listBefore = useRef('');
  /** Whether a save waits for its list, for a Back that comes before the next render. */
  const isListAwaited = useRef(false);
  /** By a tap, and not by the address. */
  const openedHere = useRef(false);
  const { isReading, read: readAgain } = usePageRead();
  // A read that began before the save may end first, and its list knows nothing of it.
  useLayoutEffect(() => {
    if (isReading) listBefore.current = newestList.current;
  });

  const keep = useCallback((id: string, entry: Entry | null) => setEntries((before) => {
    const others = Object.entries(before).filter(([one]) => one !== id);
    return Object.fromEntries(entry ? [...others, [id, entry]] : others);
  }), []);
  const open = useCallback((change: Record<string, string>) => {
    openedHere.current = true;
    // "Guardado" was seen. That the list is old is still so.
    setSaved((last) => (last?.list === 'READ' ? null : last));
    goTo(change, 'pushState');
  }, []);
  const close = useCallback((change: Record<string, null>) => {
    if (openedHere.current) window.history.back();
    else goTo(change);
  }, []);

  const isShown = useCallback((id: string) => shownNow.current === id, []);
  const readList = useCallback((id: string) => {
    setSaved({ id, list: 'READING' });
    isListAwaited.current = true;
    readAgain();
  }, [readAgain]);
  const save = useQuestionSave({
    isShown,
    readAgain,
    // The question closes when the list was read, so that the list never shows how it was before.
    onSaved: (id) => {
      keep(id, null);
      readList(id);
    },
  });
  const { flow, latest, stop, isUnknown, unknownId } = save;

  const show = useCallback((id: string) => {
    // Whoever left a question is not brought back to it by a late answer. Only a yes that is on its way goes on.
    const settle = () => {
      if (!isUnknown()) stop();
    };
    shownNow.current = id;
    setShown(id);
    settle();
    return () => {
      shownNow.current = null;
      setShown(null);
      settle();
    };
  }, [isUnknown, stop]);

  /** Over another question, "Guardado" would be about that one. */
  const asRead = useCallback((last: Saved): Saved | null => (
    shownNow.current === null || shownNow.current === last.id ? { ...last, list: 'READ' } : null
  ), []);
  const showList = useCallback((readAt: string | null) => {
    listAt.current = readAt;
    if (readAt === null || readAt <= newestList.current) return;
    newestList.current = readAt;
    // Somebody read the page again, and now it went well.
    setSaved((last) => (last?.list === 'UNREAD' ? asRead(last) : last));
  }, [asRead]);
  useEffect(() => {
    if (saved?.list !== 'READING' || isReading) return;
    isListAwaited.current = false;
    setSaved(listAt.current !== null && listAt.current > listBefore.current ? asRead(saved) : { ...saved, list: 'UNREAD' });
    // The save is over also when its answer came while its form was away: nothing else waits for it then.
    if (shownNow.current === null && latest.current.step.at === 'SAVED') stop();
    const address = new URLSearchParams(window.location.search);
    if (address.get('pregunta') !== saved.id) return;
    // Whoever opened the emergency sheet or a card meanwhile stays there.
    if (address.get('parte') === 'preguntas' && !address.has('tarjeta')) close({ pregunta: null });
    else goTo({ pregunta: null });
  }, [saved, isReading, asRead, close, latest, stop]);

  const isAnyLeft = Object.values(entries).some(hasEntry);
  const { question, ask, stay, go } = useLeaveGuard({
    risk: (isHere) => {
      // Inside the page nothing is lost: what was written is kept here, and so is a yes. Only its own form asks.
      if (isHere) return unknownId !== null && shown === unknownId ? 'UNKNOWN' : 'NONE';
      return latest.current.step.at === 'SAVED' && isAnyLeft ? 'ENTRIES' : riskOf(latest.current, isAnyLeft);
    },
    goBack: () => {
      if (shown === null) return false;
      const { at } = latest.current.step;
      if (at === 'REVIEW' || at === 'RENEWING') stop();
      // After a save a step in the history would end the reading of the page. The question closes by itself.
      return at === 'REVIEW' || at === 'RENEWING' || (saved?.id === shown && isListAwaited.current);
    },
    // Whoever leaves without knowing whether one question was saved said nothing about the others.
    drop: () => {
      const others = unknownId === null ? [] : Object.entries(entries).filter(([id, entry]) => id !== unknownId && hasEntry(entry));
      stop();
      setEntries(Object.fromEntries(others));
      return others.length > 0;
    },
    // Whether the question was saved can be seen in the list.
    showDay: () => {
      goTo({ pregunta: null });
      readAgain();
    },
    // Its own tab at the top: how the page starts, and read again as every tab is that somebody opens, unless something
    // is written that the read could take along.
    openHere: (query) => {
      const isOpen = query.toString() === new URLSearchParams(window.location.search).toString();
      changeAddress(query, isOpen ? 'replaceState' : 'pushState');
      window.scrollTo(0, 0);
      if (!isAnyLeft) readAgain();
    },
  });
  // The answer came while somebody was asked about it.
  const isAnswered = question?.risk === 'UNKNOWN' && unknownId === null;
  useEffect(() => {
    if (isAnswered) stay();
  }, [isAnswered, stay]);

  return (
    <KeeperContext.Provider value={{ entries, keep, save, saved, shown, show, showList, isReading, readAgain, open, close }}>
      {unknownId !== null && shown !== unknownId ? (
        <KeeperNote
          label={yesLabel(flow.step)} isBusy={!canSayYes(flow.step)} isSignedOut={flow.message?.action === 'SIGN_IN'}
          onTap={() => void save.confirm()}
        >
          {flow.message?.text ?? 'Todavía no se sabe si la pregunta se guardó.'}
        </KeeperNote>
      ) : saved && saved.list !== 'READ' && shown === null && isAtQuestions && (
        <KeeperNote label={saved.list === 'READING' ? 'Leyendo…' : 'Reintentar'} isBusy={saved.list === 'READING'} onTap={() => readList(saved.id)}>
          {saved.list === 'READING' ? 'Guardado. Leyendo la lista otra vez…' : 'Guardado. No se pudo leer la lista otra vez.'}
        </KeeperNote>
      )}
      <LeavingProvider value={ask}>
        <ReadHoldProvider value={isAnyLeft}>{children}</ReadHoldProvider>
      </LeavingProvider>
      {/* An open dialog stops everything else on the screen, so none is open while the page is hidden behind an error. */}
      {question && !isAnswered && !isHidden && (
        <LeaveQuestion key={question.risk} question={question} words={LEAVE_WORDS} onStay={stay} onLeave={go} />
      )}
    </KeeperContext.Provider>
  );
}

/** What became of a question whose form is not on the screen, above all that is. */
function KeeperNote({ children, label, isBusy, isSignedOut = false, onTap }: {
  children: string; label: string; isBusy: boolean; isSignedOut?: boolean; onTap: () => void;
}) {
  return (
    <div lang="es" className={`${day.card} ${styles.keeper}`} role="alert" data-testid="keeper-note">
      <p>{children}</p>
      {isSignedOut && <a className={fill.link} href="/login" target="_blank" rel="noreferrer">Entrar en otra pestaña</a>}
      <button type="button" className={day.action} disabled={isBusy} onClick={onTap}>{label}</button>
    </div>
  );
}

export function useStoryKeeper(): Keeper {
  const keeper = useContext(KeeperContext);
  if (!keeper) throw new Error('useStoryKeeper must be used within StoryKeeper');
  return keeper;
}
