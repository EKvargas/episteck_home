'use client';

import { useSyncExternalStore } from 'react';

type Zones = { own: string; all: string[] };
const NONE: Zones = { own: '', all: [] };
let known: Zones | null = null;

/** The time zones that this browser knows, and the one it is in. */
function zonesHere(): Zones {
  if (known) return known;
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  const all = Intl.supportedValuesOf('timeZone');
  known = { own, all: own === '' || all.includes(own) ? all : [own, ...all] };
  return known;
}

const never = () => () => {};

/** Empty on the server, which is in another zone and may know other names: they come with the first render in the browser. */
export const useZones = (): Zones => useSyncExternalStore(never, zonesHere, () => NONE);
