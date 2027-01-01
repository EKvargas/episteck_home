import 'server-only';
import { cookies } from 'next/headers';
import { assertIssuedContext, type F3ActiveContext } from '../home/active-context';
import { getBootstrapForRequest } from '../home/bootstrap.server';
import { SERVER_CONFIGURATION } from '../state/Environment.server';
import { answerProfile, type ProfileStep } from './mode-write';

/** Everything the two profile routes need, so that they import nothing else of Health, Nutrition or this folder. */
export { methodNotAllowed } from '../health/write-guard';

/** The session cookie, only for a person this server found in the session. */
async function sessionCookie(context: F3ActiveContext): Promise<string | undefined> {
  assertIssuedContext(context);
  return (await cookies()).get('episteck_home_session')?.value;
}

/** Server-only: answers one request to propose (`draft`) or to save (`confirm`) the profile of one person. */
export function writeProfile(step: ProfileStep, request: Request): Promise<Response> {
  return answerProfile(step, request, {
    mode: SERVER_CONFIGURATION.mode,
    publicOrigin: SERVER_CONFIGURATION.publicOrigin,
    bffBaseUrl: SERVER_CONFIGURATION.bffBaseUrl,
    healthBaseUrl: SERVER_CONFIGURATION.healthBaseUrl,
    nutritionBaseUrl: SERVER_CONFIGURATION.nutritionBaseUrl,
    fetcher: fetch,
    bootstrap: getBootstrapForRequest,
    sessionCookie,
  });
}
