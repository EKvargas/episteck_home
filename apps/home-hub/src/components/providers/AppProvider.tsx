'use client';
import React, { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { Viewer, ContextOption } from '@/domain/types';
import type { BootstrapContext } from '@/integration/home/Viewer';
import type { PersonContextView, PersonNavigation } from '@/integration/home/active-context';
import { HUB_BASE_PATH } from '@/integration/basePath';
import { ServiceUnavailableBoundary } from '@/integration/components/boundaries/ServiceUnavailableBoundary';
import { SessionEndedBoundary } from '@/integration/components/boundaries/SessionEndedBoundary';
import { isAnythingUnsaved } from './back-guard';
import { usePageRead } from './PageReadProvider';

interface AppContextState {
  viewer: Viewer;
  environment: 'MOCK' | 'LIVE';
  activeContext: PersonContextView;
  presentationContext: ContextOption;
  setContext: (personId: string) => void;
  availableContexts: ContextOption[];
  bootstrap: BootstrapContext;
  /** Another number each time somebody came back to the page and the session was found good again. */
  check: number;
  /** The page was reached by Back or Forward, so what it was given may be the copy that the browser kept. */
  cameBack: boolean;
  /** The page is there, but hidden: the session is being checked, or nobody could say who is there. */
  isHidden: boolean;
}

type ValidatedNavigation = Omit<PersonNavigation, 'activeContext'> & { activeContext: PersonContextView; bootstrap: BootstrapContext; environment: 'MOCK' | 'LIVE' };
/** `check`: which check of the session this answer belongs to. A newer one is running while the numbers differ. */
type NavigationState = { requestKey: string; check: number; cameBack: boolean; value: ValidatedNavigation };

/** How long one check of the session may take. After that it counts as no network. */
const CHECK_MS = 10_000;

const AppContext = createContext<AppContextState | undefined>(undefined);

/** Only `person` says whose data a page shows. Any other parameter, such as an open tab, needs no new check. */
function personQuery(params: Pick<URLSearchParams, 'getAll'>): string {
  return new URLSearchParams(params.getAll('person').map((person) => ['person', person])).toString();
}

/** What is left of a page that is gone: the scripts of its document have the record, and its address says whose it is. */
function clearDocument() {
  for (const script of document.querySelectorAll('script:not([src])')) {
    if (script.textContent.includes('__next_f')) script.remove();
  }
  // Not the one of Next, which would show that address.
  History.prototype.replaceState.call(window.history, null, '', window.location.pathname);
}

/** The address may end in a slash (skipTrailingSlashRedirect), and the pathname keeps it. */
const isOneOf = (pages: string[], pathname: string): boolean => pages.includes(pathname.replace(/\/+$/, '') || '/');

const addressPath = (): string => window.location.pathname.slice(HUB_BASE_PATH.length) || '/';
const addressKey = (): string => `${addressPath()}?${personQuery(new URLSearchParams(window.location.search))}`;

/**
 * Whoever leaves the app and comes back has the session checked again before anything can be read. Meanwhile the page
 * stays mounted but hidden, so that what somebody was writing survives a phone call, and also a check without an
 * answer, until one that is tried again ends well. If somebody else is there now, or nobody is, that page is gone.
 * `freshOnReturn`: pages about today, with nothing to write. They are read again, never the day they showed before.
 * `closedOnReturn`: pages that leave the document while the session is checked, because not even hidden may anybody else
 * have them. Nothing is written there, and they read again by themselves when they have to (FinanceAnswer).
 */
export function AppProvider({ children, freshOnReturn = [], closedOnReturn = [] }: {
  children: ReactNode; freshOnReturn?: string[]; closedOnReturn?: string[];
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const queryString = personQuery(searchParams);
  const requestKey = `${pathname}?${queryString}`;
  const [navigation, setNavigation] = useState<NavigationState | null>(null);
  const [pendingPersonId, setPendingPersonId] = useState<string | null>(null);
  const [contextChanged, setContextChanged] = useState(false);
  const [demoPresentation, setDemoPresentation] = useState<{ requestKey: string; id: string } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  /** The session ended with something entered: that is gone, and this says so until somebody goes on to the login. */
  const [hasEnded, setEnded] = useState(false);
  const [revalidation, setRevalidation] = useState(0);
  const selectionGeneration = useRef(0);
  const pendingPersonIdRef = useRef<string | null>(null);
  const requestKeyRef = useRef(requestKey);
  const checkingRef = useRef(false);
  const readsAgain = isOneOf(freshOnReturn, pathname);
  const closes = isOneOf(closedOnReturn, pathname);
  /** The path somebody came back to, until its context is checked. */
  const returnedTo = useRef<string | null>(null);
  /** Whether that was by Back or Forward. */
  const cameBack = useRef(false);
  /** Viewer and person each address was read for: the browser keeps the pages of earlier addresses for Back. */
  const readFor = useRef(new Map<string, string>());
  const { isReading, isLate, read } = usePageRead();
  /** The same, for a check that ends after the drawing it began in. */
  const isLateNow = useRef(false);
  useEffect(() => {
    isLateNow.current = isLate;
  }, [isLate]);

  useEffect(() => {
    requestKeyRef.current = requestKey;
  }, [requestKey]);

  /** Checks the session again, for whoever comes back or tries again. */
  const recheck = useCallback(() => {
    returnedTo.current = addressPath();
    selectionGeneration.current += 1;
    setUnavailable(false);
    setRevalidation((current) => current + 1);
  }, []);

  useEffect(() => {
    const whenVisible = () => {
      if (document.visibilityState === 'visible') recheck();
    };
    const whenHistoryChanges = () => {
      if (pendingPersonIdRef.current === null && addressKey() === requestKeyRef.current) {
        // Back from a tab inside the same page of the same person: nothing new to check. Or React already
        // shows the page of this Back: then its check has begun, and only has to know that it is a return.
        if (checkingRef.current) {
          returnedTo.current = addressPath();
          cameBack.current = true;
        }
        return;
      }
      pendingPersonIdRef.current = null;
      setPendingPersonId(null);
      setNavigation(null);
      cameBack.current = true;
      recheck();
    };
    window.addEventListener('focus', recheck);
    window.addEventListener('popstate', whenHistoryChanges);
    document.addEventListener('visibilitychange', whenVisible);
    return () => {
      window.removeEventListener('focus', recheck);
      window.removeEventListener('popstate', whenHistoryChanges);
      document.removeEventListener('visibilitychange', whenVisible);
    };
  }, [recheck]);

  useEffect(() => {
    if (hasEnded) return;
    const controller = new AbortController();
    const giveUp = setTimeout(() => controller.abort(), CHECK_MS);
    let isWanted = true;
    checkingRef.current = true;
    const generation = selectionGeneration.current;
    const person = new URLSearchParams(queryString).getAll('person');
    fetch('/app/api/context', {
      method: 'POST', cache: 'no-store', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person }), signal: controller.signal,
    }).then(async (response) => {
      if (response.status === 401) {
        if (!isWanted) return;
        const isLost = isAnythingUnsaved();
        // The page goes first: one with something unsaved would ask whether to leave, and show itself while it asks.
        flushSync(() => {
          setNavigation(null);
          setEnded(isLost);
        });
        if (isLost) clearDocument();
        else window.location.assign(new URL('/login', window.location.origin).toString());
        return;
      }
      if (!response.ok) throw new Error('context unavailable');
      const value = await response.json() as ValidatedNavigation;
      if (!isWanted || generation !== selectionGeneration.current) return;
      setUnavailable(false);
      if (value.status === 'STALE_CONTEXT') {
        pendingPersonIdRef.current = null;
        returnedTo.current = null;
        cameBack.current = false;
        setPendingPersonId(null);
        setContextChanged(true);
        setNavigation(null);
        router.replace(`${pathname}?person=${encodeURIComponent(value.activeContext.personId)}`);
        return;
      }
      if (pendingPersonIdRef.current && value.activeContext.personId !== pendingPersonIdRef.current) return;
      pendingPersonIdRef.current = null;
      checkingRef.current = false;
      setNavigation({ requestKey, check: revalidation, cameBack: cameBack.current, value });
      cameBack.current = false;
      const reader = `${value.bootstrap.viewer.personId}:${value.activeContext.personId}`;
      const readForOthers = (readFor.current.get(requestKey) ?? reader) !== reader;
      readFor.current.set(requestKey, reader);
      // Only once the server has answered: without a network a refresh leaves the app for an error page.
      if (returnedTo.current === pathname) {
        returnedTo.current = null;
        // The last read never came: what it was asked for is still to be read.
        if (readsAgain || (readForOthers && !closes) || isLateNow.current) read();
      }
      setPendingPersonId(null);
    }).catch(() => {
      if (isWanted && generation === selectionGeneration.current) setUnavailable(true);
    }).finally(() => clearTimeout(giveUp));
    return () => {
      isWanted = false;
      clearTimeout(giveUp);
      controller.abort();
    };
  }, [closes, hasEnded, pathname, queryString, read, readsAgain, requestKey, revalidation, router]);

  if (hasEnded) return <SessionEndedBoundary />;
  const checking = navigation?.check !== revalidation;
  if (isReading || isLate || !navigation || navigation.requestKey !== requestKey || (checking && (readsAgain || closes))
    || (pendingPersonId && navigation.value.activeContext.personId !== pendingPersonId)) {
    return unavailable || (isLate && !checking)
      ? <ServiceUnavailableBoundary onRetry={recheck} /> : <div role="status" aria-live="polite">Loading context…</div>;
  }

  const { bootstrap, activeContext, environment } = navigation.value;
  const availableContexts: ContextOption[] = bootstrap.personContexts
    .filter((person) => person.personId === bootstrap.viewer.personId
      || bootstrap.careRelationships.some((relationship) => relationship.subjectPersonId === person.personId))
    .map((person) => ({
      id: person.personId,
      name: person.displayName,
      mode: person.personId === bootstrap.viewer.personId ? 'PERSONAL' : 'CARE_FOR_ANOTHER_PERSON',
    }));
  if (environment === 'MOCK') {
    availableContexts.push(...bootstrap.circleContexts.map((circle) => ({
      id: circle.circleId, name: circle.displayName, mode: 'FAMILY' as const,
    })));
  }
  const presentationContext = availableContexts.find((context) => demoPresentation?.requestKey === requestKey && context.id === demoPresentation.id)
    ?? availableContexts.find((context) => context.id === activeContext.personId);
  if (!presentationContext) return <ServiceUnavailableBoundary />;

  const setContext = (personId: string) => {
    if (environment === 'MOCK' && bootstrap.circleContexts.some((circle) => circle.circleId === personId)) {
      setDemoPresentation({ requestKey, id: personId });
      return;
    }
    if (!availableContexts.some((context) => context.id === personId)) return;
    setDemoPresentation(null);
    if (personId === activeContext.personId) return;
    setContextChanged(false);
    selectionGeneration.current += 1;
    pendingPersonIdRef.current = personId;
    setNavigation(null);
    setPendingPersonId(personId);
    router.push(`${pathname}?person=${encodeURIComponent(personId)}`);
  };

  return (
    <AppContext.Provider value={{
      viewer: { id: bootstrap.viewer.personId, name: bootstrap.viewer.displayName },
      environment, activeContext, presentationContext, setContext, availableContexts, bootstrap,
      check: navigation.check, cameBack: navigation.cameBack, isHidden: checking,
    }}>
      {checking && (unavailable
        ? <ServiceUnavailableBoundary onRetry={recheck} isPageWaiting />
        : <div role="status" aria-live="polite">Loading context…</div>)}
      {contextChanged && !checking && <div role="status" aria-live="polite">Context changed. Showing your current Person context.</div>}
      <div hidden={checking} inert={checking} style={{ display: checking ? 'none' : 'contents' }}>
        <React.Fragment key={`${activeContext.personId}:${presentationContext.id}`}>{children}</React.Fragment>
      </div>
    </AppContext.Provider>
  );
}

export function useAppContext() {
  const context = useContext(AppContext);
  if (!context) throw new Error('useAppContext must be used within AppProvider');
  return context;
}

export function useOptionalAppContext() {
  return useContext(AppContext);
}
