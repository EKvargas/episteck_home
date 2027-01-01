import 'server-only';
import { cookies } from 'next/headers';
import { assertIssuedContext, type F3ActiveContext } from '../home/active-context';
import { getBootstrapForRequest } from '../home/bootstrap.server';
import { SERVER_CONFIGURATION } from '../state/Environment.server';
import { answerWrite, type WriteStep } from './health-write';

/** Everything the two write routes need, so that they import nothing else of Health. */
export { methodNotAllowed } from './write-guard';

/** The session cookie, only for a person this server found in the session. */
async function sessionCookie(context: F3ActiveContext): Promise<string | undefined> {
  assertIssuedContext(context);
  return (await cookies()).get('episteck_home_session')?.value;
}

/** Server-only: answers one request to propose (`draft`) or to save (`confirm`) a day or a question. */
export function writeHealth(step: WriteStep, request: Request): Promise<Response> {
  return answerWrite(step, request, {
    mode: SERVER_CONFIGURATION.mode,
    publicOrigin: SERVER_CONFIGURATION.publicOrigin,
    bffBaseUrl: SERVER_CONFIGURATION.bffBaseUrl,
    healthBaseUrl: SERVER_CONFIGURATION.healthBaseUrl,
    fetcher: fetch,
    bootstrap: getBootstrapForRequest,
    sessionCookie,
  });
}
