/**
 * What every route that writes checks and answers in the same way: whether the request comes from
 * this app, how much of a body is read, and the headers of the answer. Nothing here knows a session.
 */

/** Why a write was not done, each with its status. The browser gets the name, never a text. */
export const WRITE_ERRORS = {
  BAD_REQUEST: 400,
  SESSION_INVALID: 401,
  ACCESS_DENIED: 403,
  FORBIDDEN_ORIGIN: 403,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  DRAFT_EXPIRED: 409,
  TOO_LARGE: 413,
  INVALID_FIELD: 422,
  SERVICE_UNAVAILABLE: 503,
} as const;
export type WriteErrorCode = keyof typeof WRITE_ERRORS;
/** `field` and `reason` come with INVALID_FIELD only: which entry was refused, and a static code. */
export type WriteError = { error: WriteErrorCode; field?: string; reason?: string };

export const MAX_BODY_BYTES = 64 * 1024;

/**
 * Whether the app itself sent this. A page of another site can make the browser send the session
 * cookie along, but it cannot choose `Origin`, and it cannot send JSON without asking first.
 */
export function checkWriteRequest(headers: Headers, publicOrigin: string): 'OK' | 'FORBIDDEN_ORIGIN' | 'BAD_REQUEST' {
  if (headers.get('origin') !== publicOrigin) return 'FORBIDDEN_ORIGIN';
  const site = headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return 'FORBIDDEN_ORIGIN';
  const mediaType = headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  return mediaType === 'application/json' ? 'OK' : 'BAD_REQUEST';
}

/** The JSON of a body. The limit counts the bytes that arrive, whatever Content-Length says. */
export async function readWriteBody(
  request: Request,
): Promise<{ body: unknown } | { error: 'TOO_LARGE' | 'BAD_REQUEST' }> {
  const reader = request.body?.getReader();
  if (!reader) return { error: 'BAD_REQUEST' };
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        reader.cancel().catch(() => {}); // nobody reads the rest
        return { error: 'TOO_LARGE' };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { body: JSON.parse(text + decoder.decode()) };
  } catch {
    return { error: 'BAD_REQUEST' }; // broken off, not UTF-8 or not JSON
  }
}

const HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

export function writeAnswer(status: number, body: object): Response {
  return Response.json(body, { status, headers: HEADERS });
}

/** For every method but POST, OPTIONS included: no other origin is ever told that it may write. */
export function methodNotAllowed(): Response {
  return new Response(null, { status: 405, headers: { ...HEADERS, Allow: 'POST' } });
}
