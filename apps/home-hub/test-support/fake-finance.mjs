import { createServer } from 'node:http';
import {
  aheadDashboard, emptyDashboard, fullDashboard, longTripsDashboard, savingsPotDashboard, staleDashboard, tripsDashboard,
} from './finance-fixtures.mjs';

/** What the Hub asked for with a delegation, by run: refused requests too. */
const calls = new Map();
/** Requests without a usable delegation. They name no run, so any of them counts against every test. */
let withoutDelegation = 0;

/** A payload that breaks the contract in one field, far from the top. */
function badDashboard() {
  const body = fullDashboard();
  body.debts.owed_to_me[0].total_minor = 'SYNTHETIC-BAD-VALUE';
  return body;
}

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1:9941');
  if (url.pathname === '/health') {
    response.writeHead(200).end('ok');
    return;
  }
  const json = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  if (url.pathname.startsWith('/__test/calls/')) {
    json(200, { calls: calls.get(url.pathname.split('/').pop()) ?? [], withoutDelegation });
    return;
  }
  const token = request.headers['x-episteck-delegation'];
  const [, scenario, run, audience] = typeof token === 'string' ? token.split('.') : [];
  if (run) {
    calls.set(run, [...calls.get(run) ?? [], {
      method: request.method, path: url.pathname + url.search, hasCookie: 'cookie' in request.headers,
    }]);
  } else withoutDelegation += 1;

  if (url.pathname !== '/dashboard') return json(404, { detail: 'NOT_FOUND' });
  if (request.method !== 'GET') return json(405, { detail: 'METHOD_NOT_ALLOWED' });
  if (audience !== 'svc-finance') return json(401, { detail: 'DELEGATION_REQUIRED' });
  switch (scenario) {
    case 'fin-full': return json(200, fullDashboard());
    case 'fin-slow': return setTimeout(() => json(200, fullDashboard()), 2_500);
    case 'fin-empty': return json(200, emptyDashboard());
    case 'fin-stale': return json(200, staleDashboard());
    case 'fin-savings-pot': return json(200, savingsPotDashboard());
    case 'fin-ahead': return json(200, aheadDashboard());
    case 'fin-trips': return json(200, tripsDashboard());
    case 'fin-trips-long': return json(200, longTripsDashboard());
    case 'fin-no-trips': return json(200, { ...fullDashboard(), trips: [] });
    case 'fin-no-help': return json(200, { ...emptyDashboard(), trips: tripsDashboard().trips });
    case 'fin-bad': return json(200, badDashboard());
    case 'fin-denied': return json(403, { detail: 'ACCESS_DENIED' });
    case 'fin-down': return json(503, { detail: 'SERVICE_UNAVAILABLE' });
    default: return json(404, { detail: 'NOT_FOUND' });
  }
}).listen(9941, '127.0.0.1');
