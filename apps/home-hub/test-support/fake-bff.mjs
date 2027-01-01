import { createServer } from 'node:http';

const fixture = {
  version: 1,
  viewer: {
    personId: 'PSN-00001', displayName: 'Synthetic Viewer',
    access_token: 'ACCESS_TOKEN_SENTINEL', refresh_token: 'REFRESH_TOKEN_SENTINEL',
    user: { name: 'USER_NAME_SENTINEL', email: 'USER_EMAIL_SENTINEL' },
  },
  personContexts: [
    { type: 'PERSON', personId: 'PSN-00001', displayName: 'Synthetic Viewer' },
    { type: 'PERSON', personId: 'PSN-00007', displayName: 'Synthetic Care Context' },
  ],
  circleContexts: [{ type: 'CIRCLE', circleId: 'CIR-00001', displayName: 'Synthetic Circle' }],
  careRelationships: [
    { subjectPersonId: 'PSN-00007', relationshipType: 'CAREGIVER' },
  ],
  cookie: 'COOKIE_SENTINEL',
  bffUrl: 'http://BFF_URL_SENTINEL',
  home_session_id: 'HOME_SESSION_ID_SENTINEL',
  delegation: 'DELEGATION_SENTINEL',
  principals: ['PRINCIPAL_SENTINEL'],
  grants: ['GRANT_SENTINEL'],
  rawUpstreamResponse: 'RAW_UPSTREAM_SENTINEL',
};

/** The other person signed in: a caregiver of PSN-00001, so a link to that person is a valid one for them. */
const otherViewer = {
  ...fixture,
  viewer: { ...fixture.viewer, personId: 'PSN-00007', displayName: 'Synthetic Care Context' },
  personContexts: [...fixture.personContexts].reverse(),
  careRelationships: [{ subjectPersonId: 'PSN-00001', relationshipType: 'CAREGIVER' }],
};

const lastCookieHeaders = new Map();
/** Mints per run. Those of Salud are counted apart, so a test can tell a Health read from a Nutrition one. */
const commonMints = new Map();
const mints = { 'svc-nutrition': commonMints, 'svc-finance': commonMints, 'svc-health': new Map() };
const bootstraps = new Map();
const runOf = (cookie) => /run([a-z0-9]+)/.exec(cookie)?.[1] ?? 'none';
/** The cookie names the scenario of the service it is for: `...-nutr-<scenario>-run<id>`, also for Finance, or `...-health-<scenario>-run<id>`. */
const NUTR = /nutr-([a-z0-9-]+?)-run/;
const SCENARIOS = { 'svc-nutrition': NUTR, 'svc-finance': NUTR, 'svc-health': /health-([a-z0-9-]+?)-run/ };
const scenarioOf = (cookie, audience) => SCENARIOS[audience].exec(cookie)?.[1] ?? 'absent';
const bump = (map, run) => map.set(run, (map.get(run) ?? 0) + 1);

createServer((request, response) => {
  if (request.url === '/health') {
    response.writeHead(200).end('ok');
    return;
  }
  if (request.url === '/logout' && request.method === 'POST') {
    response.writeHead(200, {
      'content-type': 'application/json',
      'set-cookie': 'episteck_home_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax',
      'cache-control': 'no-store',
    }).end('{"status":"logged_out"}');
    return;
  }
  if (request.url?.startsWith('/__test/last-cookie/')) {
    const run = request.url.split('/').pop();
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ cookie: lastCookieHeaders.get(run) ?? null }));
    return;
  }
  const audience = /^\/delegation\?audience=(svc-nutrition|svc-finance|svc-health)$/.exec(request.url ?? '')?.[1];
  if (audience && request.method === 'POST') {
    const cookie = request.headers.cookie ?? '';
    if (!cookie.includes('episteck_home_session=authenticated')) {
      response.writeHead(401, { 'content-type': 'application/json' }).end('{"detail":"no active session"}');
      return;
    }
    const run = runOf(cookie);
    bump(mints[audience], run);
    const failure = /mint-(401|503)/.exec(cookie)?.[1];
    if (failure) {
      response.writeHead(Number(failure), { 'content-type': 'application/json' }).end('{"detail":"mint failed"}');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({
      delegation: `DELEGATION_SENTINEL.${scenarioOf(cookie, audience)}.${run}.${audience}`,
      audience,
      expires_at: Math.floor(Date.now() / 1000) + 60,
    }));
    return;
  }
  if (/^\/__test\/(mints|health-mints|bootstraps)\//.test(request.url ?? '')) {
    const [, , counter, run] = request.url.split('/');
    const counts = { mints: commonMints, 'health-mints': mints['svc-health'], bootstraps }[counter];
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ count: counts.get(run) ?? 0 }));
    return;
  }
  if (request.url !== '/bootstrap' || request.method !== 'GET') {
    response.writeHead(404).end();
    return;
  }

  const cookie = request.headers.cookie ?? '';
  const run = runOf(cookie);
  lastCookieHeaders.set(run, cookie);
  bump(bootstraps, run);
  if (!cookie.includes('episteck_home_session=authenticated')) {
    response.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"SESSION_INVALID"}');
  } else if (cookie.includes('status-502')) {
    response.writeHead(502, { 'content-type': 'application/json' }).end('{"error":"INVALID_RESPONSE"}');
  } else if (cookie.includes('status-503')) {
    response.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"SERVICE_UNAVAILABLE"}');
  } else if (cookie.includes('malformed')) {
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"version":1,"viewer":{}}');
  } else {
    const payload = cookie.includes('authenticated-self-only')
      ? { ...fixture, personContexts: fixture.personContexts.slice(0, 1), careRelationships: [] }
      : cookie.includes('authenticated-other-viewer') ? otherViewer
        // Somebody else signed in on the same phone: the care person, alone.
        : cookie.includes('authenticated-other-alone')
          ? { ...otherViewer, personContexts: fixture.personContexts.slice(1), careRelationships: [] }
          // The care person with a name of 31 letters.
          : cookie.includes('authenticated-long-name')
            ? { ...fixture, personContexts: [fixture.personContexts[0], { ...fixture.personContexts[1], displayName: 'Synthetic Care Context Longname' }] }
            : fixture;
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(payload));
  }
}).listen(3323, '127.0.0.1');
