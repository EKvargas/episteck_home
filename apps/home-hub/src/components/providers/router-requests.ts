/** One request of Next's router: the page it is for, and whether its answer has begun. */
type Asked = { page: string; isAnswered: boolean };
/**
 * Those whose answer is not whole yet, but not what the router fetches ahead: of that it makes nothing when it fails.
 * One that is taken out before its end was given up (see openInNewDocument): the router hears nothing more of it.
 */
const waiting = new Set<Asked>();
let newest: Asked | null = null;
/** Nobody waits longer than this for a read of a page (useReadQueue.ts), and the document of a page is one. */
const LEAVE_MS = 25_000;
/** Stops the document that the Hub itself asked for, as long as it may still come. */
let stopLoad: (() => void) | undefined;

const PREFETCH = ['next-router-prefetch', 'next-router-segment-prefetch'];
function isOfRouter(init: RequestInit | undefined): boolean {
  const headers = new Headers(init?.headers);
  return headers.has('rsc') && !PREFETCH.some((name) => headers.has(name));
}

/** The address of a page without its host, and without what the router adds to ask for it. */
function pageOf(address: string): string {
  const { pathname, searchParams } = new URL(address, 'http://hub');
  searchParams.delete('_rsc');
  return `${pathname}?${searchParams}`;
}

/** The same answer, read through here to its last byte or until it breaks off. */
function watched(answer: Response, asked: Asked): Response {
  if (!answer.body) {
    waiting.delete(asked);
    return answer;
  }
  const reader = answer.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (let part = await reader.read(); !part.done; part = await reader.read()) {
          if (waiting.has(asked)) controller.enqueue(part.value);
        }
        if (waiting.delete(asked)) controller.close();
      } catch (error) {
        if (waiting.delete(asked)) controller.error(error);
      }
    },
    cancel: (why) => reader.cancel(why),
  });
  const { headers, status, statusText, url, redirected } = answer;
  // The router asks an answer for both, and a new one has neither.
  return Object.defineProperties(new Response(body, { headers, status, statusText }), { url: { value: url }, redirected: { value: redirected } });
}

/**
 * Notes those requests from now on. Next never gives one up: when it fails, however late, the document of the address
 * that it was for is loaded, whatever is open by then. It can fail until its last byte, also long after the page that it
 * brought is on the screen. Nobody else can see one that hangs, so this looks at each call.
 */
export function watchRouter(scope: { fetch: typeof fetch } = window) {
  const send = scope.fetch;
  scope.fetch = async (input, init) => {
    if (!isOfRouter(init)) return send.call(scope, input, init);
    const asked: Asked = { page: pageOf(input instanceof Request ? input.url : String(input)), isAnswered: false };
    // Before the request itself: in Chromium a stop breaks off every one that is on its way.
    giveUpDocument();
    newest = asked;
    waiting.add(asked);
    const answer = await send.call(scope, input, init).catch((error) => {
      if (waiting.delete(asked)) throw error;
    });
    if (!answer || !waiting.has(asked)) return new Promise(() => {});
    asked.isAnswered = true;
    return watched(answer, asked);
  };
}

/**
 * Whether one of them may still fail: for a page where something is entered, which then would be gone. The one that
 * brought the page on the screen (`here`) does not count: it is the newest, and a new document would only ask for the same.
 */
export const isRouterWaiting = (here?: string): boolean => (
  [...waiting].some((asked) => asked !== newest || !asked.isAnswered || asked.page !== pageOf(here ?? window.location.href))
);

type Hub = Pick<Window, 'stop'> & { location: Pick<Location, 'reload'>; onpageshow: ((event: PageTransitionEvent) => void) | null };
/**
 * Opens the page that is on the screen in a document of its own, which has no older request: those of now are given up.
 * Safari breaks them off at this moment, and the router would answer that with the page of one of them, in place of the
 * document that is on its way. Nobody says when that load is stopped or fails: `onStay` is called when the page is still
 * there after the limit, or when the browser brings it back as it was. A document that comes later opens all the same.
 */
export function openInNewDocument(onStay: () => void, hub: Hub = window) {
  waiting.clear();
  const limit = setTimeout(onStay, LEAVE_MS);
  hub.onpageshow = ({ persisted }) => {
    if (!persisted) return;
    clearTimeout(limit);
    onStay();
  };
  stopLoad = () => hub.stop();
  hub.location.reload();
}

/**
 * For whoever goes away before that document is there: it would take the place of the page that is open by then, with
 * everything written in it. The router does it by asking for another page, and a page that goes away does it for a Back,
 * where the router asks for nothing. Afterwards there is nothing to stop any more.
 */
export function giveUpDocument() {
  const stop = stopLoad;
  stopLoad = undefined;
  stop?.();
}
