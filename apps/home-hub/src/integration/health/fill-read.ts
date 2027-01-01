import { fillShown, readFill } from '../../components/features/health/fill-page.ts';
import { resolveExactPerson, type F3ActiveContext } from '../home/active-context.ts';
import { PERSON_ID } from '../home/delegation.ts';
import type { BootstrapContext } from '../home/Viewer.ts';
import type { DataEnvelope } from '../state/DataEnvelope.ts';
import type { DayView, FillAnswer, HealthSummary, NoDay } from './health-contract.ts';
import { checkWriteRequest, readWriteBody, WRITE_ERRORS, writeAnswer, type WriteErrorCode } from './write-guard.ts';

/** Where a read of the day form comes from, and the reads of the page. Only these use the cookie. */
export interface FillSource {
  mode: 'MOCK' | 'LIVE';
  publicOrigin: string;
  bootstrap: () => Promise<DataEnvelope<BootstrapContext>>;
  summary: (context: F3ActiveContext) => Promise<DataEnvelope<HealthSummary>>;
  day: (context: F3ActiveContext, date: string) => Promise<DataEnvelope<DayView>>;
}

/** The body when it has exactly a person and a day; null is today. What is no day before today is today, as on the page. */
function askedFor(body: unknown): { person: string; day: string | null } | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body) || Object.keys(body).length !== 2) return null;
  const { person, day } = body as Record<string, unknown>;
  if (typeof person !== 'string' || !PERSON_ID.test(person)) return null;
  return day === null || typeof day === 'string' ? { person, day } : null;
}

/** `outcome` is the word for the log: a fixed one, never a value. */
type Result = { outcome: string; answer: FillAnswer } | { error: WriteErrorCode };

const noDay = (unread: NoDay): Result => ({ outcome: unread, answer: { unread } });

/** The checks of a write, in the same order, because the cookie is used for the record here too. */
async function read(request: Request, o: FillSource): Promise<Result> {
  const guard = checkWriteRequest(request.headers, o.publicOrigin);
  if (guard !== 'OK') return { error: guard };
  const body = await readWriteBody(request);
  if ('error' in body) return { error: body.error };
  const asked = askedFor(body.body);
  if (!asked) return { error: 'BAD_REQUEST' };
  if (o.mode !== 'LIVE') return noDay('NOT_CONFIGURED');

  const session = await o.bootstrap();
  if (session.delivery !== 'READY' || !session.data) {
    const isOver = session.errorCode === 'SESSION_INVALID' || session.errorCode === 'SESSION_REQUIRED';
    return { error: isOver ? 'SESSION_INVALID' : 'SERVICE_UNAVAILABLE' };
  }
  const context = resolveExactPerson(asked.person, session.data);
  if (!context) return { error: 'ACCESS_DENIED' };

  const now = new Date();
  const shown = fillShown(await readFill(asked.day, now, {
    summary: () => o.summary(context), day: (date) => o.day(context, date),
  }), now);
  if ('page' in shown) return { outcome: shown.kind, answer: { page: shown.page } };
  switch (shown.kind) {
    case 'VIEW_ONLY': return { outcome: shown.kind, answer: { instead: shown.kind } };
    case 'SESSION': return { error: 'SESSION_INVALID' };
    case 'DENIED': return { error: 'ACCESS_DENIED' };
    case 'LOADING': return noDay('UNAVAILABLE');
    default: return noDay(shown.kind);
  }
}

/** One read of an open form, its answer and its one log line. */
export async function answerFill(request: Request, source: FillSource): Promise<Response> {
  let outcome: string;
  let response: Response;
  try {
    const result = await read(request, source);
    if ('answer' in result) {
      outcome = result.outcome;
      response = writeAnswer(200, result.answer);
    } else {
      outcome = result.error;
      response = writeAnswer(WRITE_ERRORS[result.error], result);
    }
  } catch {
    // The exception stays here: its text may hold what was read.
    outcome = 'THREW';
    response = writeAnswer(WRITE_ERRORS.SERVICE_UNAVAILABLE, { error: 'SERVICE_UNAVAILABLE' });
  }
  // Fixed words only: never a person, a date or a value.
  console.info(`health.fill-again outcome=${outcome}`);
  return response;
}
