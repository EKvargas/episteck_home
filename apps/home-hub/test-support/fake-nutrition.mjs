import { createServer } from 'node:http';

import {
  DOCTOR_DAY, DOCTOR_DAY_EMPTY, DOCTOR_PROFILE, EMPTY_DAY, LONG_TEXT, MODE_ONLY, NO_PROFILE_DAY, PARTIAL_DAY,
  PERIOD_DOCTOR, PERIOD_FOURTEEN, PERIOD_NO_PROFILE, PERIOD_THREE, PERIOD_WEEK_PREGNANCY, PREGNANCY_DAY, PREGNANCY_DAY_LUNCH, PRESENT,
} from './nutrition-fixtures.mjs';

const calls = new Map();
/** The profile that each run of a test saved, for each person. */
const saved = new Map();
/** What there is before a run saves anything. */
const PROFILES = {
  present: PRESENT, 'mode-only': MODE_ONLY, doctor: DOCTOR_PROFILE, 'doctor-diary': DOCTOR_PROFILE, 'long-text': LONG_TEXT,
};
const REFUSALS = { 401: 'SESSION_INVALID', 403: 'ACCESS_DENIED', 503: 'SERVICE_UNAVAILABLE' };

/**
 * PUT /profile/{id}/mode: a new version of the profile. Any scenario can save but these: mode-401, mode-403, mode-422 and mode-503 refuse, mode-hang
 * never answers, mode-lost saves the first one and never answers, mode-once refuses the first one with 503.
 */
async function saveMode(request, scenario, key) {
  let text = '';
  for await (const chunk of request.setEncoding('utf8')) text += chunk;
  const refusals = { ...REFUSALS, 422: 'due_date is not valid for this person' };
  const what = /^mode-(.+)$/.exec(scenario)?.[1];
  if (what === 'hang') return null;
  if (what in refusals) return [Number(what), { detail: refusals[what] }];
  const isFirst = !saved.has(key);
  if (what === 'once' && isFirst) {
    saved.set(key, null);
    return [503, { detail: refusals[503] }];
  }
  const before = saved.get(key) ?? PROFILES[scenario];
  const { mode, due_date } = JSON.parse(text);
  saved.set(key, { ...(before ?? MODE_ONLY), version: (before?.version ?? 0) + 1, mode, due_date, trimester: mode === 'PREGNANCY' ? 2 : null });
  return what === 'lost' && isFirst ? null : [200, saved.get(key)];
}

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1:9930');
  if (url.pathname === '/health') {
    response.writeHead(200).end('ok');
    return;
  }
  if (url.pathname.startsWith('/__test/calls/')) {
    const run = url.pathname.split('/').pop();
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ calls: calls.get(run) ?? [] }));
    return;
  }
  const isMode = request.method === 'PUT';
  const match = (isMode ? /^\/profile\/([A-Za-z0-9-]+)\/mode$/ : /^\/profile\/([A-Za-z0-9-]+)$/).exec(url.pathname) ?? /^\/diary\/([A-Za-z0-9-]+)\/days\/today$/.exec(url.pathname)
    ?? /^\/diary\/([A-Za-z0-9-]+)\/period$/.exec(url.pathname);
  if (!match || (request.method !== 'GET' && !isMode)) {
    response.writeHead(404).end();
    return;
  }
  const token = request.headers['x-episteck-delegation'];
  const [, scenario = 'absent', run = 'none'] = typeof token === 'string' ? token.split('.') : [];
  const list = calls.get(run) ?? [];
  list.push({ ...(isMode && { method: 'PUT' }), path: url.pathname + url.search, hasCookie: 'cookie' in request.headers });
  calls.set(run, list);

  const json = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const key = `${run}/${match[1]}`;
  if (isMode) {
    saveMode(request, scenario, key).then((answer) => answer && json(...answer), () => json(503, { detail: 'SERVICE_UNAVAILABLE' }));
    return undefined;
  }
  if (url.pathname.endsWith('/period')) {
    switch (scenario) {
      case 'days-three': return json(200, PERIOD_THREE);
      case 'days-no-profile': return json(200, PERIOD_NO_PROFILE);
      case 'days-pregnancy':
      case 'today-pregnancy': return json(200, PERIOD_WEEK_PREGNANCY);
      case 'days-fourteen': return json(200, PERIOD_FOURTEEN);
      case 'doctor': // the doctor sets the goals; -diary: and the meals are also logged by chat
      case 'doctor-diary': return json(200, PERIOD_DOCTOR);
      case 'days-denied':
      case 'today-denied': return json(403, { detail: 'ACCESS_DENIED' });
      case 'days-error':
      case 'today-week-error': return json(500, { detail: 'boom' });
      case 'today-two-subjects':
        return match[1] === 'PSN-00001' ? json(200, PERIOD_THREE) : json(403, { detail: 'ACCESS_DENIED' });
      default:
        return scenario.startsWith('today-') ? json(200, PERIOD_THREE) : json(404, { detail: 'no period' });
    }
  }
  if (url.pathname.startsWith('/diary/')) {
    switch (scenario) {
      case 'today-two-subjects':
        return match[1] === 'PSN-00001' ? json(200, PARTIAL_DAY) : json(403, { detail: 'ACCESS_DENIED' });
      case 'today-updated': // count day reads only: the weekly panel reads the period for the same run
        return json(200, list.filter((call) => call.path.includes('/days/today')).length === 1 ? EMPTY_DAY : PARTIAL_DAY);
      case 'today-no-profile': return json(200, NO_PROFILE_DAY);
      case 'doctor': return json(200, DOCTOR_DAY_EMPTY);
      case 'doctor-diary': return json(200, DOCTOR_DAY);
      case 'today-partial':
      case 'today-week-error': return json(200, PARTIAL_DAY);
      case 'today-pregnancy': return json(200, PREGNANCY_DAY);
      case 'today-denied': return json(403, { detail: 'ACCESS_DENIED' });
      case 'today-error': return json(500, { detail: 'boom' });
      case 'today-hang': return undefined; // never answer: Hoy shows its loading state until the Hub times out
      case 'today-meal-added': // the second day read carries a breakfast logged before the lunch already shown
        return json(200, list.filter((call) => call.path.includes('/days/today')).length === 1 ? PREGNANCY_DAY_LUNCH : PREGNANCY_DAY);
      default: return json(200, EMPTY_DAY);
    }
  }
  if (scenario in REFUSALS) return json(Number(scenario), { detail: REFUSALS[scenario] });
  if (scenario === 'badbody') return json(200, { context: 'general' });
  if (scenario === 'hang') return undefined; // never answer; the Hub must time out
  const profile = saved.get(key) ?? PROFILES[scenario];
  return profile ? json(200, profile) : json(404, { detail: 'no profile' });
}).listen(9930, '127.0.0.1');
