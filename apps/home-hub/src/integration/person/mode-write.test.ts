import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { assertIssuedContext } from '../home/active-context.ts';
import type { BootstrapContext } from '../home/Viewer.ts';
import type { DataEnvelope } from '../state/DataEnvelope.ts';
import { answerProfile, type ProfileSource, type ProfileStep } from './mode-write.ts';

type Json = Record<string, unknown>;
type Step = 'GET health' | 'POST draft' | 'POST confirm' | 'GET nutrition' | 'PUT nutrition' | 'mint svc-health' | 'mint svc-nutrition';

const ORIGIN = 'https://home.example.test';
const BFF = 'http://127.0.0.1:9933';
const HEALTH = 'http://127.0.0.1:9938';
const NUTRITION = 'http://127.0.0.1:9930';
const VIEWER = 'PSN-00001';
const RELATIVE = 'PSN-00002';
const STEPS: ProfileStep[] = ['draft', 'confirm'];
const START = Date.UTC(2027, 0, 15, 12);
const MINUTE = 60_000;

const { care, standard } = JSON.parse(readFileSync(new URL('../../../test-support/health-fixture.json', import.meta.url), 'utf8'));
/** Every setting of somebody with all of them, and two that this app does not know. */
const SETTINGS: Json = {
  ...care.summary.settings.payload, future_setting: { deep: [1, 'dos', null] },
  profile: { ...care.summary.settings.payload.profile, future_word: 'x' },
};

const bootstrap: BootstrapContext = {
  viewer: { personId: VIEWER, displayName: 'Viewer' },
  personContexts: [
    { type: 'PERSON', personId: VIEWER, displayName: 'Viewer' }, { type: 'PERSON', personId: RELATIVE, displayName: 'Relative' },
  ],
  careRelationships: [{ subjectPersonId: RELATIVE, relationshipType: 'CAREGIVER' }],
  circleContexts: [],
};
const ready: DataEnvelope<BootstrapContext> = {
  delivery: 'READY', authorization: 'GRANTED', freshness: 'FRESH', environment: 'LIVE', data: bootstrap,
};
const refusedSession = (errorCode: DataEnvelope<unknown>['errorCode']): DataEnvelope<BootstrapContext> => ({
  delivery: 'ERROR', authorization: 'INDETERMINATE', freshness: 'UNKNOWN', environment: 'LIVE', errorCode,
});
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const CHOICE = {
  person: RELATIVE, kind: 'CARE', label: 'Una condición de ejemplo', doctor: 'el médico de cabecera', dueDate: null, sections: ['MEALS', 'LIMITS'],
};
const PREGNANCY = { person: RELATIVE, kind: 'PREGNANCY', label: null, doctor: null, dueDate: '2027-05-07', sections: ['EXPLANATION'] };
const STANDARD = { person: RELATIVE, kind: 'STANDARD', label: null, doctor: null, dueDate: null, sections: [] };
/** A profile in Nutrition as the service gives it, without what the Hub does not read here. */
const nutritionOf = (part: Json = {}): Json => ({
  version: 7, mode: 'GENERAL', due_date: null, inputs: { goal: null, pre_pregnancy_weight_kg: null, weight_kg: '60' }, ...part,
});

/** The two services with what they hold, and everything the Hub asked them. `fail` answers one step in place of them, once. */
function home(o: { settings?: Json | null; nutrition?: Json | null; mayManage?: boolean } = {}) {
  const settings = o.settings === undefined ? SETTINGS : o.settings;
  const state = {
    settings, version: settings ? 3 : 0, nutrition: o.nutrition === undefined ? nutritionOf() as Json | null : o.nutrition && nutritionOf(o.nutrition),
    now: START, cookie: 'opaque-session' as string | undefined, mayManage: o.mayManage ?? true,
    drafts: new Map<string, { base: number; payload: Json; at: number; saved: number | null }>(),
    modes: [] as Json[], drafted: [] as Json[],
  };
  const fail: Partial<Record<Step, () => Response>> = {};
  /** Does its work, and then nobody hears of it. */
  const lost = new Set<Step>();
  const did: string[] = [];
  const requests: { url: string; init: RequestInit | undefined }[] = [];

  function serve(step: Step, body: Json, id: string): Response {
    switch (step) {
      case 'GET health':
        return json(200, {
          ...care.summary, may_manage: state.mayManage,
          settings: state.settings && { ...care.summary.settings, version: state.version, payload: state.settings },
        });
      case 'POST draft': {
        if (body.base_version !== state.version) return json(409, { detail: 'VERSION_CONFLICT' });
        const draftId = String(state.drafts.size + 1).padStart(32, '0');
        state.drafted.push(body);
        const payload = body.payload as Json;
        const names = Object.keys(payload).filter((name) => JSON.stringify(payload[name]) !== JSON.stringify(state.settings?.[name]));
        state.drafts.set(draftId, { base: state.version, payload, at: state.now, saved: null });
        return json(200, {
          draft_id: draftId, key: 'current', payload, alerts: [],
          changes: names.map((name) => ({ field: name === 'profile' ? 'profile.kind' : name, before: null, after: 'x' })),
        });
      }
      case 'POST confirm': {
        const draft = state.drafts.get(id);
        if (!draft) return json(404, { detail: 'NOT_FOUND' });
        if (draft.saved === null) {
          if (state.now >= draft.at + 30 * MINUTE) return json(409, { detail: 'DRAFT_EXPIRED' });
          if (draft.base !== state.version) return json(409, { detail: 'VERSION_CONFLICT' });
          state.version += 1;
          state.settings = draft.payload;
          draft.saved = state.version;
        }
        return json(200, { key: 'current', version: draft.saved });
      }
      case 'GET nutrition':
        return state.nutrition ? json(200, state.nutrition) : json(404, { detail: 'no profile' });
      case 'PUT nutrition':
        state.modes.push(body);
        state.nutrition = nutritionOf({ ...body, version: Number(state.nutrition?.version ?? 0) + 1 });
        return json(200, { ...body, trimester: null, version: state.nutrition.version });
      default:
        return json(200, { delegation: 'tok-opaque', audience: step.slice('mint '.length), expires_at: 1 });
    }
  }

  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({ url: String(input), init });
    const id = /\/drafts\/([^/]+)\/confirm$/.exec(url.pathname)?.[1] ?? '';
    const step: Step = url.origin === BFF ? `mint ${url.searchParams.get('audience')}` as Step
      : url.origin === NUTRITION ? `${init?.method} nutrition` as Step
        : init?.method === 'GET' ? 'GET health' : id ? 'POST confirm' : 'POST draft';
    did.push(step);
    const failure = fail[step];
    delete fail[step];
    if (failure) return failure();
    const answer = serve(step, init?.body ? JSON.parse(String(init.body)) : {}, id);
    if (lost.delete(step)) throw new TypeError('fetch failed');
    return answer;
  }) as typeof fetch;

  /** One request to a route, with the services as they are now. */
  async function send(step: ProfileStep, body: unknown, more: { headers?: Record<string, string>; source?: Partial<ProfileSource> } = {}) {
    did.length = 0;
    requests.length = 0;
    const source: ProfileSource = {
      mode: 'LIVE', publicOrigin: ORIGIN, bffBaseUrl: BFF, healthBaseUrl: HEALTH, nutritionBaseUrl: NUTRITION, fetcher,
      now: () => state.now,
      bootstrap: async () => { did.push('session'); return ready; },
      sessionCookie: async (context) => { did.push('cookie'); assertIssuedContext(context); return state.cookie; },
      ...more.source,
    };
    const request = new Request(`${ORIGIN}/app/api/profile/${step}`, {
      method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...more.headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    const lines: string[] = [];
    const names = ['log', 'info', 'warn', 'error', 'debug'] as const;
    const originals = names.map((name) => console[name]);
    names.forEach((name) => { console[name] = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); }; });
    try {
      const response = await answerProfile(step, request, source);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return { status: response.status, body: await response.json() as Json, did: did.filter((one) => !one.startsWith('mint')), all: [...did], lines };
    } finally {
      names.forEach((name, index) => { console[name] = originals[index]; });
    }
  }
  /** The draft of `choice`, and the yes that belongs to it. */
  async function propose(choice: Json = CHOICE) {
    const { status, body } = await send('draft', choice);
    assert.equal(status, 200, JSON.stringify(body));
    return { person: choice.person, kind: choice.kind, dueDate: choice.dueDate, draftId: body.draftId } as Json;
  }
  return { state, fail, lost, requests, send, propose };
}

/** Nobody used the cookie: neither the session nor a mint. */
async function refusedUnread(step: ProfileStep, body: unknown, status: number, error: string, headers?: Record<string, string>) {
  const result = await home().send(step, body, { headers });
  assert.deepEqual([result.status, result.body, result.all], [status, { error }, []], JSON.stringify(body)?.slice(0, 200));
  assert.deepEqual(result.lines, [`profile.write step=${step} outcome=${error}`]);
}
const DRAFT_ID = `${'0'.repeat(32)}.3.7.${START}.${'a'.repeat(64)}`;
const BODIES: Record<ProfileStep, Json> = { draft: CHOICE, confirm: { person: RELATIVE, kind: 'CARE', dueDate: null, draftId: DRAFT_ID } };

// --- the draft ---

test('draft: only the profile changes, and every other setting goes back as it was read, also one nobody knows here', async () => {
  const at = home();
  const { status, body, did, lines } = await at.send('draft', CHOICE);
  assert.equal(status, 200);
  assert.deepEqual(did, ['session', 'cookie', 'GET health', 'GET nutrition', 'POST draft']);
  assert.deepEqual(at.state.drafted, [{
    kind: 'SETTINGS', key: null, base_version: 3,
    payload: {
      ...SETTINGS,
      profile: {
        future_word: 'x', kind: 'CARE', label: CHOICE.label, doctor: CHOICE.doctor, due_date: null, sections: ['MEALS', 'LIMITS'],
      },
    },
  }]);
  assert.deepEqual(body, {
    draftId: body.draftId,
    before: { kind: 'CARE', label: CHOICE.label, doctor: CHOICE.doctor, dueDate: null, sections: ['WATER', 'URINE', 'MEALS', 'LIMITS', 'EXPLANATION'] },
    after: { kind: 'CARE', label: CHOICE.label, doctor: CHOICE.doctor, dueDate: null, sections: ['MEALS', 'LIMITS'] },
    nutrition: { mode: 'GENERAL', dueDate: null, hasGoal: false, hasEarlierWeight: false },
  });
  assert.match(String(body.draftId), /^[0-9a-f]{32}\.3\.7\.\d{13}\.[0-9a-f]{64}$/);
  assert.deepEqual([at.state.version, at.state.modes], [3, []]);
  assert.deepEqual(lines, ['profile.write step=draft outcome=OK']);
});

test('draft: one delegation for each call, for the exact person, and the token goes only to the service', async () => {
  const at = home();
  const { all } = await at.send('draft', CHOICE);
  assert.deepEqual(all, [
    'session', 'cookie', 'mint svc-health', 'GET health', 'mint svc-nutrition', 'GET nutrition', 'mint svc-health', 'POST draft',
  ]);
  assert.deepEqual(at.requests.map(({ url }) => url), [
    `${BFF}/delegation?audience=svc-health`, `${HEALTH}/people/${RELATIVE}/summary`,
    `${BFF}/delegation?audience=svc-nutrition`, `${NUTRITION}/profile/${RELATIVE}`,
    `${BFF}/delegation?audience=svc-health`, `${HEALTH}/people/${RELATIVE}/drafts`,
  ]);
  for (const { url, init } of at.requests) {
    const headers = init?.headers as Record<string, string>;
    assert.equal('Cookie' in headers, url.startsWith(BFF), url);
    assert.equal('X-Episteck-Delegation' in headers, !url.startsWith(BFF), url);
  }
});

test('draft: the first settings are the time zone and the profile, and say so when the time zone is missing', async () => {
  const at = home({ settings: null });
  const missing = await at.send('draft', CHOICE);
  assert.deepEqual([missing.status, missing.body], [422, { error: 'INVALID_FIELD', field: 'timezone', reason: 'REQUIRED' }]);
  assert.deepEqual(at.state.drafted, []);
  const { status, body } = await at.send('draft', { ...PREGNANCY, timezone: 'America/Bogota' });
  assert.equal(status, 200);
  assert.equal(body.before, null);
  assert.deepEqual(at.state.drafted, [{
    kind: 'SETTINGS', key: null, base_version: 0,
    payload: { timezone: 'America/Bogota', profile: { kind: 'PREGNANCY', label: null, doctor: null, due_date: '2027-05-07', sections: ['EXPLANATION'] } },
  }]);
});

test('draft: a time zone for somebody who has settings by now is a conflict, and never replaces theirs', async () => {
  const at = home();
  const { status, body, did } = await at.send('draft', { ...CHOICE, timezone: 'Europe/Berlin' });
  assert.deepEqual([status, body], [409, { error: 'VERSION_CONFLICT' }]);
  assert.deepEqual(did, ['session', 'cookie', 'GET health']);
});

test('draft: settings saved before there were profiles have none before', async () => {
  const { body } = await home({ settings: standard.summary.settings.payload }).send('draft', CHOICE);
  assert.equal(body.before, null);
});

test('draft: what Nutrition has now goes with it, and nothing more of that profile', async () => {
  for (const [nutrition, said] of [
    [
      { mode: 'PREGNANCY', due_date: '2027-05-01', inputs: { goal: 'MAINTAIN', pre_pregnancy_weight_kg: '58', weight_kg: '60' } },
      { mode: 'PREGNANCY', dueDate: '2027-05-01', hasGoal: true, hasEarlierWeight: true },
    ],
    // Somebody without a profile there is counted as GENERAL.
    [null, { mode: 'GENERAL', dueDate: null, hasGoal: false, hasEarlierWeight: false }],
  ] as const) {
    const { status, body } = await home({ nutrition }).send('draft', CHOICE);
    assert.deepEqual([status, body.nutrition], [200, said]);
  }
});

test('draft: without what Nutrition has now there is no review', async () => {
  const cases: [() => Response, number, string][] = [
    [() => json(403, { detail: 'ACCESS_DENIED' }), 403, 'ACCESS_DENIED'], [() => json(401, {}), 401, 'SESSION_INVALID'],
    [() => json(503, {}), 503, 'SERVICE_UNAVAILABLE'], [() => json(404, { detail: 'Not Found' }), 503, 'SERVICE_UNAVAILABLE'],
    ...[{ version: 0 }, { version: null }, { version: '7' }, { mode: 'OTHER' }, { due_date: 'soon' }, { inputs: null }, { inputs: {} }]
      .map((part): [() => Response, number, string] => [() => json(200, nutritionOf(part)), 503, 'SERVICE_UNAVAILABLE']),
  ];
  for (const [failure, status, error] of cases) {
    const at = home();
    at.fail['GET nutrition'] = failure;
    const refused = await at.send('draft', CHOICE);
    assert.deepEqual([refused.status, refused.body], [status, { error }], String(failure));
    assert.deepEqual(at.state.drafted, []);
  }
});

test('without the permission to manage, neither step asks for anything more', async () => {
  const at = home();
  const yes = await at.propose();
  at.state.mayManage = false;
  for (const [step, body] of [['draft', CHOICE], ['confirm', yes]] as const) {
    const refused = await at.send(step, body);
    assert.deepEqual([refused.status, refused.body.error], [403, 'ACCESS_DENIED']);
    assert.deepEqual(refused.did, ['session', 'cookie', 'GET health']);
  }
  assert.deepEqual([at.state.version, at.state.modes], [3, []]);
});

test('draft: a service that would change more than the profile, or another one, is not believed', async () => {
  for (const change of [
    { changes: [{ field: 'water_bottle_ml', before: 2000, after: null }] }, { changes: [{ field: 'timezone', before: 'a', after: 'b' }] },
    { payload: { ...SETTINGS, profile: { ...PREGNANCY, due_date: null } } }, { payload: { ...SETTINGS, profile: null } }, { draft_id: 'x' },
  ]) {
    const at = home();
    const profile = { kind: 'CARE', label: 'x', doctor: null, due_date: null, sections: [] };
    at.fail['POST draft'] = () => json(200, { draft_id: '1'.repeat(32), key: 'current', alerts: [], changes: [], payload: { ...SETTINGS, profile }, ...change });
    const { status, body } = await at.send('draft', CHOICE);
    assert.deepEqual([status, body], [503, { error: 'SERVICE_UNAVAILABLE' }], JSON.stringify(change).slice(0, 80));
  }
});

// --- the yes ---

test('confirm: Nutrition first, then the draft of Salud', async () => {
  const at = home();
  const { status, body, did, lines } = await at.send('confirm', await at.propose());
  assert.deepEqual([status, body], [200, { nutrition: 'SAVED', health: 'SAVED' }]);
  assert.deepEqual(did, ['session', 'cookie', 'GET health', 'GET nutrition', 'PUT nutrition', 'POST confirm']);
  assert.deepEqual(at.state.modes, [{ mode: 'DOCTOR', due_date: null }]);
  assert.equal(at.state.version, 4);
  assert.equal((at.state.settings?.profile as Json).kind, 'CARE');
  assert.deepEqual(at.state.settings?.future_setting, SETTINGS.future_setting);
  assert.deepEqual(lines, ['profile.write step=confirm outcome=OK']);
  const put = at.requests.find(({ init }) => init?.method === 'PUT');
  assert.equal(put?.url, `${NUTRITION}/profile/${RELATIVE}/mode`);
});

test('confirm: each kind has its mode, and the date goes to both', async () => {
  for (const [choice, sent] of [
    [PREGNANCY, { mode: 'PREGNANCY', due_date: '2027-05-07' }], [STANDARD, { mode: 'GENERAL', due_date: null }], [CHOICE, { mode: 'DOCTOR', due_date: null }],
  ] as const) {
    const at = home({ nutrition: { mode: 'PREGNANCY', due_date: '2027-05-01' } });
    assert.equal((await at.send('confirm', await at.propose(choice))).status, 200);
    assert.deepEqual(at.state.modes, [sent]);
  }
});

test('confirm: Nutrition is not written when it is right already, also for somebody it has no profile of', async () => {
  for (const [choice, nutrition] of [
    [CHOICE, { mode: 'DOCTOR', due_date: null }], [PREGNANCY, { mode: 'PREGNANCY', due_date: '2027-05-07' }], [STANDARD, null],
  ] as const) {
    const at = home({ nutrition });
    const { body, did } = await at.send('confirm', await at.propose(choice));
    assert.deepEqual(body, { nutrition: 'SAVED', health: 'SAVED' });
    assert.ok(!did.includes('PUT nutrition'));
  }
});

test('confirm: the same yes again changes nothing twice', async () => {
  const at = home();
  const yes = await at.propose();
  await at.send('confirm', yes);
  // Something else of the Nutrition profile, a weight for example, is newer by now.
  at.state.nutrition = nutritionOf({ version: 9, mode: 'DOCTOR' });
  const { status, body, did } = await at.send('confirm', yes);
  assert.deepEqual([status, body], [200, { nutrition: 'SAVED', health: 'SAVED' }]);
  assert.deepEqual(did, ['session', 'cookie', 'GET health', 'POST confirm', 'GET nutrition']);
  assert.deepEqual([at.state.version, at.state.modes.length], [4, 1]);
});

test('confirm: a yes that was saved, and a mode that the chat changed since then, is not "saved", and the chat keeps its mode', async () => {
  for (const [choice, theirs] of [
    [CHOICE, null], [CHOICE, nutritionOf({ version: 9 })], [PREGNANCY, nutritionOf({ version: 9, mode: 'PREGNANCY', due_date: '2027-05-09' })],
  ] as const) {
    const at = home();
    const yes = await at.propose(choice);
    at.lost.add('POST confirm');
    await at.send('confirm', yes);
    at.state.nutrition = theirs;
    const { status, body, did } = await at.send('confirm', yes);
    assert.deepEqual([status, body], [409, { error: 'VERSION_CONFLICT', unchanged: true }]);
    assert.ok(!did.includes('PUT nutrition'));
    assert.deepEqual([at.state.nutrition, at.state.version], [theirs, 4]);
  }
});

test('confirm: a yes that was saved, while Nutrition does not say what it has now, is said of Salud alone', async () => {
  for (const [failure, error] of [
    [() => json(503, {}), 'SERVICE_UNAVAILABLE'], [() => json(200, {}), 'SERVICE_UNAVAILABLE'],
    [() => json(401, {}), 'SESSION_INVALID'], [() => json(403, {}), 'ACCESS_DENIED'],
  ] as const) {
    const at = home();
    const yes = await at.propose();
    await at.send('confirm', yes);
    at.fail['GET nutrition'] = failure;
    const { status, body, lines } = await at.send('confirm', yes);
    assert.deepEqual([status, body], [200, { nutrition: 'UNKNOWN', health: 'SAVED', error }]);
    assert.deepEqual(lines, [`profile.write step=confirm outcome=HALF_${error}`]);
    // And the same yes again, once it says so.
    assert.deepEqual((await at.send('confirm', yes)).body, { nutrition: 'SAVED', health: 'SAVED' });
    assert.deepEqual([at.state.version, at.state.modes.length], [4, 1]);
  }
});

test('confirm: settings that somebody saved since the draft are a conflict, and nothing changes', async () => {
  const at = home();
  const yes = await at.propose();
  at.state.version = 4;
  at.state.settings = { ...SETTINGS, water_bottle_ml: 1500 };
  const { status, body } = await at.send('confirm', yes);
  assert.deepEqual([status, body], [409, { error: 'VERSION_CONFLICT', unchanged: true }]);
  assert.deepEqual([at.state.version, at.state.settings.water_bottle_ml, at.state.modes], [4, 1500, []]);
});

test('confirm: a profile that changed in Nutrition since the review is a conflict, and is never overwritten', async () => {
  // The review of "standard" said that Nutrition does not change. Then somebody sets a pregnancy in the chat.
  const at = home();
  const yes = await at.propose(STANDARD);
  const theirs = nutritionOf({ version: 8, mode: 'PREGNANCY', due_date: '2027-05-07', inputs: { goal: null, pre_pregnancy_weight_kg: '58' } });
  at.state.nutrition = theirs;
  const { status, body, did } = await at.send('confirm', yes);
  assert.deepEqual([status, body], [409, { error: 'VERSION_CONFLICT', unchanged: true }]);
  assert.deepEqual(did, ['session', 'cookie', 'GET health', 'GET nutrition']);
  assert.deepEqual([at.state.nutrition, at.state.modes, at.state.version], [theirs, [], 3]);

  // Also a first profile, and one of the same mode: the review was made without what it says now.
  for (const [before, after] of [[null, nutritionOf({ version: 1 })], [nutritionOf(), nutritionOf({ version: 8 })]]) {
    const other = home({ nutrition: before });
    const otherYes = await other.propose(CHOICE);
    other.state.nutrition = after;
    assert.deepEqual((await other.send('confirm', otherYes)).body, { error: 'VERSION_CONFLICT', unchanged: true });
    assert.deepEqual(other.state.modes, []);
  }
});

test('confirm: a newer version that has this mode already is no conflict', async () => {
  const at = home();
  const yes = await at.propose();
  at.state.nutrition = nutritionOf({ version: 8, mode: 'DOCTOR' });
  assert.deepEqual((await at.send('confirm', yes)).body, { nutrition: 'SAVED', health: 'SAVED' });
  assert.deepEqual(at.state.modes, []);
});

test('confirm: a yes that was saved, and that somebody replaced since then, does not say "saved" again', async () => {
  const at = home();
  const yes = await at.propose();
  at.lost.add('POST confirm');
  await at.send('confirm', yes);
  // Somebody else saves another profile before the same yes comes again.
  at.state.version = 5;
  at.state.settings = { ...SETTINGS, profile: { ...STANDARD, due_date: null } };
  const { status, body } = await at.send('confirm', yes);
  assert.deepEqual([status, body], [409, { error: 'VERSION_CONFLICT', unchanged: true }]);
  assert.equal(at.state.version, 5);
});

test('confirm: a draft that is about to expire is not begun, so it cannot expire between the two', async () => {
  const at = home();
  const yes = await at.propose();
  at.state.now += 28 * MINUTE;
  assert.equal((await at.send('confirm', yes)).status, 200);

  const late = home();
  const lateYes = await late.propose();
  late.state.now += 29 * MINUTE;
  const { status, body, did } = await late.send('confirm', lateYes);
  assert.deepEqual([status, body], [409, { error: 'DRAFT_EXPIRED', unchanged: true }]);
  assert.deepEqual(did, ['session', 'cookie', 'GET health']);
  // One that was saved in time still answers so, hours later.
  at.state.now += 5 * 60 * MINUTE;
  assert.deepEqual((await at.send('confirm', yes)).body, { nutrition: 'SAVED', health: 'SAVED' });
});

// --- the yes belongs to its draft ---

test('confirm: another kind, date, person, draft, version of either area, time or session than those of the draft is no yes', async () => {
  const at = home();
  const yes = await at.propose(PREGNANCY);
  const [id, base, nutrition, time, proof] = String(yes.draftId).split('.');
  const other = await at.propose({ ...PREGNANCY, dueDate: '2027-06-01' });
  for (const change of [
    { kind: 'CARE' }, { kind: 'STANDARD', dueDate: null }, { dueDate: '2027-05-08' }, { dueDate: null }, { person: VIEWER },
    { draftId: [String(other.draftId).split('.')[0], base, nutrition, time, proof].join('.') }, { draftId: other.draftId },
    { draftId: [id, '4', nutrition, time, proof].join('.') }, { draftId: [id, base, '8', time, proof].join('.') },
    { draftId: [id, base, nutrition, Number(time) + 1, proof].join('.') }, { draftId: [id, base, nutrition, time, '0'.repeat(64)].join('.') },
  ]) {
    const { status, body, did } = await at.send('confirm', { ...yes, ...change });
    assert.deepEqual([status, body], [404, { error: 'NOT_FOUND', unchanged: true }], JSON.stringify(change));
    assert.deepEqual(did, ['session', 'cookie']);
  }
  at.state.cookie = 'another-session';
  assert.equal((await at.send('confirm', yes)).status, 404);
  assert.deepEqual([at.state.version, at.state.modes], [3, []]);
  at.state.cookie = 'opaque-session';
  assert.equal((await at.send('confirm', yes)).status, 200);
});

// --- half done ---

test('Nutrition fails for certain: nothing changed, and the answer says so', async () => {
  const cases: [Step, () => Response, number, Json][] = [
    ['GET nutrition', () => json(403, { detail: 'ACCESS_DENIED' }), 403, { error: 'ACCESS_DENIED' }],
    ['GET nutrition', () => json(503, { detail: 'SERVICE_UNAVAILABLE' }), 503, { error: 'SERVICE_UNAVAILABLE' }],
    ['GET nutrition', () => json(500, {}), 503, { error: 'SERVICE_UNAVAILABLE' }],
    ['GET nutrition', () => json(200, { mode: 'OTHER' }), 503, { error: 'SERVICE_UNAVAILABLE' }],
    ['GET nutrition', () => { throw new TypeError('fetch failed'); }, 503, { error: 'SERVICE_UNAVAILABLE' }],
    ['mint svc-nutrition', () => json(401, {}), 401, { error: 'SESSION_INVALID' }],
    ['PUT nutrition', () => json(403, { detail: 'ACCESS_DENIED' }), 403, { error: 'ACCESS_DENIED' }],
    ['PUT nutrition', () => json(401, { detail: 'SESSION_INVALID' }), 401, { error: 'SESSION_INVALID' }],
    ['PUT nutrition', () => json(503, { detail: 'SERVICE_UNAVAILABLE' }), 503, { error: 'SERVICE_UNAVAILABLE' }],
    ['PUT nutrition', () => json(400, { detail: { error: 'INVALID_FIELD', field: 'sex', reason: 'NOT_ALLOWED_IN_MODE' } }), 422, { error: 'INVALID_FIELD', field: 'nutrition' }],
  ];
  for (const [step, failure, status, error] of cases) {
    const at = home();
    const yes = await at.propose();
    at.fail[step] = failure;
    const result = await at.send('confirm', yes);
    assert.deepEqual([result.status, result.body], [status, { ...error, unchanged: true }], `${step} ${failure}`);
    assert.ok(!result.did.includes('POST confirm'));
    assert.deepEqual([at.state.version, at.state.modes], [3, []]);
    // The same yes goes through once it can.
    assert.deepEqual((await at.send('confirm', yes)).body, { nutrition: 'SAVED', health: 'SAVED' });
    assert.equal(at.state.modes.length, 1);
  }
});

test('Nutrition may have changed and nobody knows: the answer does not say that nothing did, and the same yes settles it', async () => {
  const unknown: (() => Response)[] = [
    () => { throw new TypeError('fetch failed'); }, () => json(500, {}), () => json(503, {}), () => json(200, {}), () => json(200, { mode: 'GENERAL', due_date: null }),
  ];
  for (const failure of unknown) {
    const at = home();
    const yes = await at.propose();
    at.fail['PUT nutrition'] = failure;
    const { status, body, did } = await at.send('confirm', yes);
    assert.deepEqual([status, body], [503, { error: 'SERVICE_UNAVAILABLE' }]);
    assert.ok(!did.includes('POST confirm'));
  }
  const at = home();
  const yes = await at.propose();
  at.lost.add('PUT nutrition');
  assert.deepEqual((await at.send('confirm', yes)).body, { error: 'SERVICE_UNAVAILABLE' });
  assert.deepEqual((await at.send('confirm', yes)).body, { nutrition: 'SAVED', health: 'SAVED' });
  assert.equal(at.state.modes.length, 1);
});

test('Salud fails after Nutrition: both are said, and the same yes finishes it without a second mode', async () => {
  const cases: [() => Response, string][] = [
    [() => json(503, { detail: 'SERVICE_UNAVAILABLE' }), 'SERVICE_UNAVAILABLE'], [() => { throw new TypeError('fetch failed'); }, 'SERVICE_UNAVAILABLE'],
    [() => json(200, { key: 'current' }), 'SERVICE_UNAVAILABLE'], [() => json(403, { detail: 'ACCESS_DENIED' }), 'ACCESS_DENIED'],
    [() => json(409, { detail: 'VERSION_CONFLICT' }), 'VERSION_CONFLICT'], [() => json(409, { detail: 'DRAFT_EXPIRED' }), 'DRAFT_EXPIRED'],
  ];
  for (const [failure, error] of cases) {
    const at = home();
    const yes = await at.propose();
    at.fail['POST confirm'] = failure;
    const { status, body, lines } = await at.send('confirm', yes);
    assert.deepEqual([status, body], [200, { nutrition: 'SAVED', health: 'FAILED', error }]);
    assert.deepEqual(lines, [`profile.write step=confirm outcome=HALF_${error}`]);
    assert.deepEqual([at.state.version, at.state.modes.length], [3, 1]);
    assert.deepEqual((await at.send('confirm', yes)).body, { nutrition: 'SAVED', health: 'SAVED' });
    assert.deepEqual([at.state.version, at.state.modes.length], [4, 1]);
  }
});

test('Salud was saved and nobody heard it: the same yes says so', async () => {
  const at = home();
  const yes = await at.propose();
  at.lost.add('POST confirm');
  assert.deepEqual((await at.send('confirm', yes)).body, { nutrition: 'SAVED', health: 'FAILED', error: 'SERVICE_UNAVAILABLE' });
  assert.deepEqual((await at.send('confirm', yes)).body, { nutrition: 'SAVED', health: 'SAVED' });
  assert.deepEqual([at.state.version, at.state.modes.length], [4, 1]);
});

test('a half-done profile whose draft is gone is finished by a new draft', async () => {
  const at = home();
  const yes = await at.propose();
  at.fail['POST confirm'] = () => json(503, {});
  await at.send('confirm', yes);
  at.state.now += 40 * MINUTE;
  assert.equal((await at.send('confirm', yes)).body.error, 'DRAFT_EXPIRED');
  assert.deepEqual((await at.send('confirm', await at.propose())).body, { nutrition: 'SAVED', health: 'SAVED' });
  assert.deepEqual([at.state.version, at.state.modes.length], [4, 1]);
});

// --- what is refused before the cookie is read ---

test('a request from elsewhere, or that is not JSON, is refused before the cookie is read', async () => {
  for (const step of STEPS) {
    for (const origin of ['', 'null', 'https://other.example.test']) await refusedUnread(step, BODIES[step], 403, 'FORBIDDEN_ORIGIN', { Origin: origin });
    await refusedUnread(step, BODIES[step], 403, 'FORBIDDEN_ORIGIN', { 'Sec-Fetch-Site': 'cross-site' });
    await refusedUnread(step, BODIES[step], 400, 'BAD_REQUEST', { 'Content-Type': 'text/plain' });
    await refusedUnread(step, `"${'x'.repeat(65_536)}"`, 413, 'TOO_LARGE');
    await refusedUnread(step, 'not json', 400, 'BAD_REQUEST');
  }
});

test('a field too many, one too few or one of another type is BAD_REQUEST: no other setting passes', async () => {
  const people = [undefined, null, '', 7, [RELATIVE], 'PSN 00002', 'PSN-00002/..', 'PSN-00002\n', 'x'.repeat(65)].map((person) => ({ person }));
  const kinds = [undefined, null, '', 'care', 'DOCTOR', 'GENERAL', ['CARE'], 1].map((kind) => ({ kind }));
  const dates = [undefined, '', '7/5/2027', '2027-05-07T00:00', '2027-05-07\n', 20270507, []].map((dueDate) => ({ dueDate }));
  const more = [
    { settings: {} }, { payload: {} }, { water_bottle_ml: 1 }, { waterBottleMl: 1 }, { people: [] }, { moment_times: {} }, { profile: {} }, { mode: 'DOCTOR' },
    { key: 'current' }, { baseVersion: 3 }, { actor: VIEWER },
  ];
  const changes: Record<ProfileStep, Json[]> = {
    draft: [
      ...people, ...kinds, ...dates, ...more, { draftId: DRAFT_ID },
      ...[undefined, 7, [], {}].flatMap((text) => [{ label: text }, { doctor: text }]),
      ...[undefined, null, 'MEALS', {}, ['PILLS'], ['meals'], [1], ['MEALS', 'MEALS', 'MEALS', 'MEALS', 'MEALS', 'MEALS']].map((sections) => ({ sections })),
      ...['', 7, 'America/Bogotá', 'a b', 'x'.repeat(65), {}].map((timezone) => ({ timezone })),
    ],
    confirm: [
      ...people, ...kinds, ...dates, ...more, { timezone: 'America/Bogota' }, { sections: [] }, { label: null },
      ...[undefined, null, '', 7, '0'.repeat(32), `${DRAFT_ID}\n`, `${DRAFT_ID}0`, `../${DRAFT_ID}`, DRAFT_ID.replace('.3.', '.-3.'), DRAFT_ID.replace('.3.', '..')]
        .map((draftId) => ({ draftId })),
    ],
  };
  for (const step of STEPS) {
    for (const change of changes[step]) await refusedUnread(step, { ...BODIES[step], ...change }, 400, 'BAD_REQUEST');
    for (const body of ['null', '[]', '"CARE"', '7', '{}']) await refusedUnread(step, body, 400, 'BAD_REQUEST');
    await refusedUnread(step, JSON.stringify(BODIES[step]).replace('{', '{"__proto__":{},'), 400, 'BAD_REQUEST');
  }
});

// --- the session and the person ---

test('the session, the exact person and the cookie, in this order, before any service', async () => {
  for (const step of STEPS) {
    const at = home();
    for (const [code, status, error] of [
      ['SESSION_REQUIRED', 401, 'SESSION_INVALID'], ['SESSION_INVALID', 401, 'SESSION_INVALID'], ['SERVICE_UNAVAILABLE', 503, 'SERVICE_UNAVAILABLE'],
    ] as const) {
      const refused = await at.send(step, BODIES[step], { source: { bootstrap: async () => refusedSession(code) } });
      assert.deepEqual([refused.status, refused.body.error, refused.did], [status, error, []]);
    }
    // Somebody this session does not know is refused, and never replaced by who is signed in.
    for (const person of ['PSN-00009', 'nobody']) {
      const stranger = await at.send(step, { ...BODIES[step], person });
      assert.deepEqual([stranger.status, stranger.body.error, stranger.did], [403, 'ACCESS_DENIED', ['session']]);
    }
    at.state.cookie = undefined;
    const without = await at.send(step, BODIES[step]);
    assert.deepEqual([without.status, without.body.error, without.did], [401, 'SESSION_INVALID', ['session', 'cookie']]);
  }
});

test('without LIVE or one of the services nothing is asked and nothing is said to be saved', async () => {
  for (const step of STEPS) {
    for (const source of [{ mode: 'MOCK' as const }, { bffBaseUrl: undefined }, { healthBaseUrl: undefined }, { nutritionBaseUrl: undefined }]) {
      const { status, body, all } = await home().send(step, BODIES[step], { source });
      assert.deepEqual([status, body.error, all], [503, 'SERVICE_UNAVAILABLE', []]);
    }
  }
});

test('a refusal of svc-health keeps its name; one it cannot give with that status says nothing', async () => {
  for (const [answer, status, body] of [
    [[401, { detail: 'SESSION_INVALID' }], 401, { error: 'SESSION_INVALID' }], [[403, { detail: 'ACCESS_DENIED' }], 403, { error: 'ACCESS_DENIED' }],
    [[409, { detail: 'VERSION_CONFLICT' }], 409, { error: 'VERSION_CONFLICT' }], [[200, { detail: 'ACCESS_DENIED' }], 503, { error: 'SERVICE_UNAVAILABLE' }],
    [[500, { detail: 'ACCESS_DENIED' }], 503, { error: 'SERVICE_UNAVAILABLE' }], [[302, {}], 503, { error: 'SERVICE_UNAVAILABLE' }],
    [[422, { detail: 'INVALID_FIELD', field: 'profile.label', reason: 'TOO_LONG', value: 'private' }], 422, { error: 'INVALID_FIELD', field: 'profile.label', reason: 'TOO_LONG' }],
    // About the saved record, and not about what this browser sent: which field it was is not said.
    [[422, { detail: 'INVALID_FIELD', field: 'people.0.name', reason: 'TOO_LONG' }], 422, { error: 'INVALID_FIELD' }],
    [[422, { detail: 'INVALID_FIELD', field: 'timezone', reason: 'texto privado' }], 422, { error: 'INVALID_FIELD', field: 'timezone' }],
  ] as [[number, Json], number, Json][]) {
    const at = home();
    at.fail['POST draft'] = () => json(...answer);
    const result = await at.send('draft', CHOICE);
    assert.deepEqual([result.status, result.body], [status, body]);
  }
});

// --- what nobody may read ---

test('no log line and no refusal carries the record, a person, a cookie, a token or the text of an error', async () => {
  const secret = 'texto privado de ejemplo';
  const failing = () => { throw new Error(`${secret} ${RELATIVE} tok-opaque opaque-session`); };
  const steps: Step[] = ['GET health', 'POST draft', 'GET nutrition', 'PUT nutrition', 'POST confirm', 'mint svc-health', 'mint svc-nutrition'];
  for (const step of steps) {
    for (const failure of [failing, () => json(422, { detail: 'INVALID_FIELD', field: secret, reason: secret }), () => json(400, { detail: { error: secret, field: secret } })]) {
      const at = home();
      const results = [];
      const yes = await at.propose({ ...CHOICE, label: secret });
      at.fail[step] = failure;
      if (['POST draft', 'GET health', 'mint svc-health'].includes(step)) results.push(await at.send('draft', { ...CHOICE, label: secret }));
      at.fail[step] = failure;
      results.push(await at.send('confirm', yes));
      for (const { body, lines } of results) {
        assert.equal(lines.length, 1);
        for (const text of [JSON.stringify(body), ...lines]) assert.doesNotMatch(text, /texto privado|PSN-|tok-opaque|opaque-session|condici/);
      }
    }
  }
  for (const source of [{ bootstrap: failing }, { sessionCookie: failing }]) {
    const { status, body, lines } = await home().send('confirm', BODIES.confirm, { source });
    assert.deepEqual([status, body, lines], [503, { error: 'SERVICE_UNAVAILABLE' }, ['profile.write step=confirm outcome=THREW']]);
  }
});
