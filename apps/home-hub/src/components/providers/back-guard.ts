/** What the one page with something to lose does before it is left. */
type Guard = {
  onBack: (event: PopStateEvent) => void;
  /** Something is entered and not saved, or nobody knows whether it was. */
  isUnsaved: () => boolean;
};

let guard: Guard | null = null;

/**
 * The one page that wants to see the phone's Back button before the router does, or null for none.
 * Chromium calls the popstate listeners of the window in the order they were added, also the ones for the capture
 * phase, so a listener of a page comes after the router of Next, which has taken the page away by then.
 */
export function setLeaveGuard(next: Guard | null) {
  guard = next;
}

/** For the end of the session, which asks nobody. */
export const isAnythingUnsaved = (): boolean => guard?.isUnsaved() ?? false;

/** Once, before the app starts (see src/instrumentation-client.ts). */
export function watchBack() {
  window.addEventListener('popstate', (event) => guard?.onBack(event), { capture: true });
}
