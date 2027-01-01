'use client';

import { createContext, useContext } from 'react';

/** Leaves the page by something that is no link. A page with something entered (FillKeeper) asks first; any other just goes. */
const LeavingContext = createContext<(leave: () => void) => void>((leave) => leave());

export const LeavingProvider = LeavingContext.Provider;
export const useLeaving = () => useContext(LeavingContext);
