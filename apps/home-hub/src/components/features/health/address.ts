'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react';

/**
 * What is open inside a page is in its address. Next shows an address that it was told of only with the newest content:
 * while the page is read again a tap would wait for that read, and so would every tap after it. Somebody may be here
 * for an emergency number. And two reads at a time from such an address end with Next loading the document again, which
 * forgets what the page knew. So a page can keep its address itself (`useOwnAddress`): for Next it stays where it was
 * opened, and what is open now is in the browser and here.
 */

/** `over`: the address that Next has, `query`: the one of the page. */
type Own = { over: string; query: string };
let own: Own | null = null;
let isKept = false;
/** The address that Next has, and its path in the browser. */
let known = { key: '', path: '', query: '' };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const queryNow = () => new URLSearchParams(window.location.search).toString();
const urlOf = (query: string) => (query ? `?${query}` : window.location.pathname);

/** Shows what the browser's address says. */
function look() {
  own = { over: known.key, query: queryNow() };
  listeners.forEach((listener) => listener());
}

/** Another address for the same page, which has everything to show it: nobody is asked for anything. */
export function changeAddress(query: URLSearchParams, how: 'pushState' | 'replaceState') {
  // Next takes an entry with its own state for one that it wrote itself.
  window.history[how](isKept ? window.history.state : null, '', urlOf(query.toString()));
  if (isKept) look();
}

/** A Back inside the page. True when the page shows it already, and nobody else is to see it. */
export function followBack(): boolean {
  if (isKept) look();
  return isKept;
}

/** With new content Next writes the address that it has over the one of the page. Any other is of a page that somebody went to. */
function putBack() {
  const isOver = window.location.pathname === known.path && queryNow() === known.query;
  if (own && own.query !== known.query && isOver) window.history.replaceState(window.history.state, '', urlOf(own.query));
}

/**
 * The same, and the page keeps its address itself. For what is around the page as long as it is open. Its links to
 * itself are then for `changeAddress` too: Next would see no difference.
 */
export function useOwnAddress(): URLSearchParams {
  const address = useAddress();
  useLayoutEffect(() => {
    isKept = true;
    // The page was away for a moment, and Next knows nothing of what was open.
    if (queryNow() !== known.query) look();
    return () => {
      isKept = false;
      own = null;
    };
  }, []);
  useLayoutEffect(putBack);
  return address;
}

/** The parameters of the address, whoever keeps it. */
export function useAddress(): URLSearchParams {
  const params = useSearchParams().toString();
  const key = `${usePathname()}?${params}`;
  const mine = useSyncExternalStore(subscribe, () => own, () => null);
  useLayoutEffect(() => {
    known = { key, path: window.location.pathname, query: params };
    if (own?.over !== key) own = null;
  }, [key, params]);
  const query = mine?.over === key ? mine.query : params;
  return useMemo(() => new URLSearchParams(query), [query]);
}
