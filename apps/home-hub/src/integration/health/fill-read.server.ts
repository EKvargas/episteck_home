import 'server-only';
import { assertIssuedContext } from '../home/active-context';
import { getBootstrapForRequest } from '../home/bootstrap.server';
import { SERVER_CONFIGURATION } from '../state/Environment.server';
import { answerFill } from './fill-read';
import { readHealthDay, readHealthSummary } from './health.server';

/** Everything the route of the day form needs, so that it imports nothing else of Health. */
export { methodNotAllowed } from './write-guard';

/** Server-only: answers an open day form that reads its day again, with what the page of the form would show. */
export function readFillAgain(request: Request): Promise<Response> {
  return answerFill(request, {
    mode: SERVER_CONFIGURATION.mode,
    publicOrigin: SERVER_CONFIGURATION.publicOrigin,
    bootstrap: getBootstrapForRequest,
    // Both only for a person this server found in the session.
    summary: (context) => {
      assertIssuedContext(context);
      return readHealthSummary(context);
    },
    day: (context, date) => {
      assertIssuedContext(context);
      return readHealthDay(context, date);
    },
  });
}
