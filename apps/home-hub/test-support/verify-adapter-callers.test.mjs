import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findViolations, PAIRS } from './verify-adapter-callers.mjs';

const APP_ROOT = fileURLToPath(new URL('..', import.meta.url));
const GOOD_SERVER = "import 'server-only';\nimport { loadNutritionProfile } from './profile-loader';\nexport async function readNutritionProfile(context) {\n  assertIssuedContext(context);\n  return cookies();\n}\n";
const ALLOWED = 'src/app/nutrition/perfil/LiveProfilePanel.tsx';
const GOOD_DIARY_SERVER = "import 'server-only';\nimport { loadDiaryToday } from './diary-loader';\nexport async function readDiaryToday(context) {\n  assertIssuedContext(context);\n  return cookies();\n}\n";
const GOOD_PERIOD_SERVER = "import 'server-only';\nimport { loadDiaryPeriod } from './period-loader';\nexport async function readDiaryPeriod(context) {\n  assertIssuedContext(context);\n  return cookies();\n}\n";
const GOOD_HEALTH_SERVER = "import 'server-only';\nimport { loadHealthSummary } from './health-loader';\nexport async function readHealthSummary(context) {\n  assertIssuedContext(context);\n  return cookies();\n}\n";
const GOOD_HEALTH_WRITE_SERVER = "import 'server-only';\nimport { answerWrite } from './health-write';\nexport async function writeHealth(context) {\n  assertIssuedContext(context);\n  return cookies();\n}\n";
const GOOD_FILL_READ_SERVER = "import 'server-only';\nimport { answerFill } from './fill-read';\nimport { readHealthDay } from './health.server';\nexport async function readFillAgain(context) {\n  assertIssuedContext(context);\n  return readHealthDay(context);\n}\n";
const GOOD_MODE_WRITE_SERVER = "import 'server-only';\nimport { answerProfile } from './mode-write';\nexport async function writeProfile(context) {\n  assertIssuedContext(context);\n  return cookies();\n}\n";
const PERIOD_ALLOWED = 'src/app/nutrition/dias/LivePeriodPanel.tsx';
const GOOD_FINANCE_SERVER = "import 'server-only';\nimport { loadFinanceDashboard } from './finance-loader';\nexport async function readFinanceDashboard() {\n  return loadFinanceDashboard(cookies());\n}\n";
const FINANCE_ALLOWED = 'src/app/finance/LiveFinancePanel.tsx';
const DIARY_ALLOWED = 'src/app/nutrition/hoy/LiveTodayPanel.tsx';

async function tree(files) {
  const root = await mkdtemp(join(tmpdir(), 'adapter-callers-'));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

async function violationsFor(files) {
  const root = await tree({
    'src/integration/nutrition/profile.server.ts': GOOD_SERVER,
    'src/integration/nutrition/diary.server.ts': GOOD_DIARY_SERVER,
    'src/integration/nutrition/period.server.ts': GOOD_PERIOD_SERVER,
    'src/integration/health/health.server.ts': GOOD_HEALTH_SERVER,
    'src/integration/health/health-write.server.ts': GOOD_HEALTH_WRITE_SERVER,
    'src/integration/health/fill-read.server.ts': GOOD_FILL_READ_SERVER,
    'src/integration/person/mode-write.server.ts': GOOD_MODE_WRITE_SERVER,
    'src/integration/finance/finance.server.ts': GOOD_FINANCE_SERVER,
    ...files,
  });
  try { return await findViolations(root); } finally { await rm(root, { recursive: true, force: true }); }
}

test('the single allowed server importer is clean', async () => {
  assert.deepEqual(await violationsFor({
    [ALLOWED]: "import { readNutritionProfile } from '@/integration/nutrition/profile.server';\nexport async function LiveProfilePanel() { return readNutritionProfile(); }\n",
  }), []);
});

test('any other importer is a violation', async () => {
  const v = await violationsFor({ 'src/app/other/page.tsx': "import { readNutritionProfile } from '@/integration/nutrition/profile.server';\n" });
  assert.equal(v.length, 1);
  assert.match(v[0], /src\/app\/other\/page\.tsx/);
});

test('a route handler that touches the nutrition integration is a violation', async () => {
  const v = await violationsFor({ 'src/app/api/profile/route.ts': "import { parseProfileWire } from '@/integration/nutrition/profile-contract';\n" });
  assert.equal(v.length, 1);
});

test("a 'use server' module that imports the Nutrition integration is a violation", async () => {
  const v = await violationsFor({ 'src/actions.ts': "'use server';\nimport { periodStart } from '@/integration/nutrition/period-range';\n" });
  assert.equal(v.length, 1);
});

test("a 'use server' module reaching Nutrition through a relative path is a violation", async () => {
  const v = await violationsFor({ 'src/integration/home/actions.ts': "'use server';\nimport { parseProfileWire } from '../nutrition/profile-contract';\n" });
  assert.equal(v.length, 1);
});

test("a 'use server' module may use other server modules (the rule is scoped to Nutrition)", async () => {
  assert.deepEqual(await violationsFor({ 'src/actions.ts': "'use server';\nimport { getBootstrapForRequest } from '@/integration/home/bootstrap.server';\n" }), []);
});

test('the allowed importer must not be a client component', async () => {
  const v = await violationsFor({ [ALLOWED]: "'use client';\nimport { readNutritionProfile } from '@/integration/nutrition/profile.server';\n" });
  assert.equal(v.length, 1);
});

test('profile.server.ts must verify the context before reading cookies', async () => {
  const root = await tree({ 'src/integration/nutrition/diary.server.ts': GOOD_DIARY_SERVER, 'src/integration/nutrition/period.server.ts': GOOD_PERIOD_SERVER, 'src/integration/health/health.server.ts': GOOD_HEALTH_SERVER, 'src/integration/health/health-write.server.ts': GOOD_HEALTH_WRITE_SERVER, 'src/integration/health/fill-read.server.ts': GOOD_FILL_READ_SERVER, 'src/integration/person/mode-write.server.ts': GOOD_MODE_WRITE_SERVER, 'src/integration/finance/finance.server.ts': GOOD_FINANCE_SERVER, 'src/integration/nutrition/profile.server.ts': "export async function readNutritionProfile(context) {\n  const c = cookies();\n  assertIssuedContext(context);\n}\n" });
  try { assert.equal((await findViolations(root)).length, 1); } finally { await rm(root, { recursive: true, force: true }); }
});

test('the allowed server component must not reach profile-loader past the context check', async () => {
  const v = await violationsFor({ [ALLOWED]: "import { loadNutritionProfile } from '@/integration/nutrition/profile-loader';\n" });
  assert.equal(v.length, 1);
  assert.match(v[0], /profile-loader/);
});

test('a sibling module importing profile-loader by relative path is a violation', async () => {
  const v = await violationsFor({ 'src/integration/nutrition/shortcut.ts': "import { loadNutritionProfile } from './profile-loader';\n" });
  assert.equal(v.length, 1);
  assert.match(v[0], /src\/integration\/nutrition\/shortcut\.ts/);
});

test('a tree without profile.server.ts is a violation, not a vacuous pass', async () => {
  const root = await tree({ 'src/app/page.tsx': 'export default function Page() { return null; }\n' });
  try { assert.equal((await findViolations(root)).length, 1); } finally { await rm(root, { recursive: true, force: true }); }
});

test('the Home Hub source tree has no adapter-caller violations', async () => {
  assert.deepEqual(await findViolations(APP_ROOT), []);
});

test('LiveTodayPanel may import diary.server', async () => {
  assert.deepEqual(await violationsFor({
    [DIARY_ALLOWED]: "import { readDiaryToday } from '@/integration/nutrition/diary.server';\n",
  }), []);
});

test('the guard rejects diary.server imported outside LiveTodayPanel and diary-loader imported outside diary.server', async () => {
  const a = await violationsFor({ 'src/app/other/page.tsx': "import { readDiaryToday } from '@/integration/nutrition/diary.server';\n" });
  assert.equal(a.length, 1);
  assert.match(a[0], /diary\.server/);
  const b = await violationsFor({ 'src/integration/nutrition/shortcut.ts': "import { loadDiaryToday } from './diary-loader';\n" });
  assert.equal(b.length, 1);
  assert.match(b[0], /diary-loader/);
  const c = await violationsFor({ [DIARY_ALLOWED]: "'use client';\nimport { readDiaryToday } from '@/integration/nutrition/diary.server';\n" });
  assert.equal(c.length, 1);
});

test('diary.server.ts must verify the context before reading cookies', async () => {
  const v = await violationsFor({ 'src/integration/nutrition/diary.server.ts': "export async function readDiaryToday(context) {\n  const c = cookies();\n  assertIssuedContext(context);\n}\n" });
  assert.equal(v.length, 1);
});

test('each panel may import only its own adapter', async () => {
  assert.equal((await violationsFor({ [DIARY_ALLOWED]: "import { readNutritionProfile } from '@/integration/nutrition/profile.server';\n" })).length, 1);
  assert.equal((await violationsFor({ [ALLOWED]: "import { readDiaryToday } from '@/integration/nutrition/diary.server';\n" })).length, 1);
});

test('a tree with only profile.server.ts reports diary.server.ts as missing', async () => {
  const root = await tree({ 'src/integration/nutrition/profile.server.ts': GOOD_SERVER });
  try {
    const v = await findViolations(root);
    assert.equal(v.length, PAIRS.length - 1);
    assert.match(v.join(' '), /diary\.server\.ts: not found/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a tree with only diary.server.ts reports profile.server.ts as missing', async () => {
  const root = await tree({ 'src/integration/nutrition/diary.server.ts': GOOD_DIARY_SERVER });
  try {
    const v = await findViolations(root);
    assert.equal(v.length, PAIRS.length - 1);
    assert.match(v.join(' '), /profile\.server\.ts: not found/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('LivePeriodPanel may import period.server; no other panel may', async () => {
  assert.deepEqual(await violationsFor({
    [PERIOD_ALLOWED]: "import { readDiaryPeriod } from '@/integration/nutrition/period.server';\n",
  }), []);
  assert.equal((await violationsFor({ [DIARY_ALLOWED]: "import { readDiaryPeriod } from '@/integration/nutrition/period.server';\n" })).length, 1);
  assert.equal((await violationsFor({ [PERIOD_ALLOWED]: "import { readDiaryToday } from '@/integration/nutrition/diary.server';\n" })).length, 1);
});

test('period-loader is reachable only through period.server, which checks the context first', async () => {
  const v = await violationsFor({ 'src/app/nutrition/dias/page.tsx': "import { loadDiaryPeriod } from '@/integration/nutrition/period-loader';\n" });
  assert.equal(v.length, 1);
  assert.match(v[0], /period-loader/);
  const bad = await violationsFor({ 'src/integration/nutrition/period.server.ts': "export async function readDiaryPeriod(context) {\n  const c = cookies();\n  assertIssuedContext(context);\n}\n" });
  assert.equal(bad.length, 1);
});

test('a tree with only profile.server.ts and diary.server.ts reports period.server.ts as missing', async () => {
  const root = await tree({
    'src/integration/nutrition/profile.server.ts': GOOD_SERVER,
    'src/integration/nutrition/diary.server.ts': GOOD_DIARY_SERVER,
    'src/integration/health/health.server.ts': GOOD_HEALTH_SERVER,
    'src/integration/health/health-write.server.ts': GOOD_HEALTH_WRITE_SERVER,
    'src/integration/health/fill-read.server.ts': GOOD_FILL_READ_SERVER,
    'src/integration/person/mode-write.server.ts': GOOD_MODE_WRITE_SERVER,
    'src/integration/finance/finance.server.ts': GOOD_FINANCE_SERVER,
  });
  try {
    const v = await findViolations(root);
    assert.equal(v.length, 1);
    assert.match(v[0], /period\.server\.ts: not found/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('LiveWeeklyPanel may import period.server; LiveTodayPanel still may not', async () => {
  const WEEKLY_ALLOWED = 'src/app/nutrition/hoy/LiveWeeklyPanel.tsx';
  assert.deepEqual(await violationsFor({
    [WEEKLY_ALLOWED]: "import { readDiaryPeriod } from '@/integration/nutrition/period.server';\n",
  }), []);
  const today = await violationsFor({ [DIARY_ALLOWED]: "import { readDiaryPeriod } from '@/integration/nutrition/period.server';\n" });
  assert.equal(today.length, 1);
  assert.match(today[0], /LiveTodayPanel/);
  // the weekly panel may not read the day or the profile
  assert.equal((await violationsFor({ [WEEKLY_ALLOWED]: "import { readDiaryToday } from '@/integration/nutrition/diary.server';\n" })).length, 1);
});

test('LiveNutrientPanel may import period.server; the profile and day adapters stay closed to it', async () => {
  const NUTRIENT_ALLOWED = 'src/app/nutrition/nutriente/LiveNutrientPanel.tsx';
  assert.deepEqual(await violationsFor({
    [NUTRIENT_ALLOWED]: "import { readDiaryPeriod } from '@/integration/nutrition/period.server';\n",
  }), []);
  assert.equal((await violationsFor({ [NUTRIENT_ALLOWED]: "import { readDiaryToday } from '@/integration/nutrition/diary.server';\n" })).length, 1);
});

const HEALTH_ALLOWED = [
  'src/app/health/LiveTodayPanel.tsx',
  'src/app/health/dias/LiveDaysPanel.tsx',
  'src/app/health/examenes/LiveLabsPanel.tsx',
  'src/app/health/llenar/LiveFillPanel.tsx',
  'src/app/health/citas/LiveVisitsPanel.tsx',
  'src/app/health/entender/LiveStoryPanel.tsx',
  'src/app/health/perfil/LiveChoicePanel.tsx',
  'src/app/nutrition/hoy/LiveDoctorPanel.tsx',
  'src/app/nutrition/perfil/LiveProfileMatch.tsx',
];
const USES_HEALTH = "import { readHealthSummary } from '@/integration/health/health.server';\n";

test('the panels of Salud and the two of Nutrición that show it may import health.server, as server components only', async () => {
  for (const panel of HEALTH_ALLOWED) {
    assert.deepEqual(await violationsFor({ [panel]: USES_HEALTH }), [], panel);
    const client = await violationsFor({ [panel]: `'use client';\n${USES_HEALTH}` });
    assert.equal(client.length, 1, panel);
    assert.match(client[0], /client component must never import health\.server/);
  }
});

test('nothing else may import health.server: not a page, a Nutrition panel, a client component or a route handler', async () => {
  for (const file of ['src/app/health/page.tsx', DIARY_ALLOWED]) {
    const v = await violationsFor({ [file]: USES_HEALTH });
    assert.equal(v.length, 1, file);
    assert.match(v[0], /imports health\.server but is not an allowed importer/);
  }
  const client = await violationsFor({ 'src/components/Button.tsx': `'use client';\n${USES_HEALTH}` });
  assert.match(client.join('\n'), /client component must never import health\.server/);
  const route = await violationsFor({ 'src/app/api/health/day/route.ts': USES_HEALTH });
  assert.match(route.join('\n'), /not an allowed importer/);
  assert.match(route.join('\n'), /route handler must not import the Health integration/);
});

test('health-loader is reachable only through health.server', async () => {
  for (const file of ['src/app/health/LiveTodayPanel.tsx', 'src/integration/health/shortcut.ts']) {
    const v = await violationsFor({ [file]: "import { loadHealthSummary } from '@/integration/health/health-loader';\n" });
    assert.equal(v.length, 1, file);
    assert.match(v[0], /health-loader; only health\.server may/);
  }
});

test('health.server.ts must check the context before every cookie read, not only the first', async () => {
  const guarded = 'export async function a(context) {\n  assertIssuedContext(context);\n  return cookies();\n}\n';
  for (const text of [
    'export async function a(context) {\n  const c = cookies();\n  assertIssuedContext(context);\n}\n',
    'export async function a() {\n  return cookies();\n}\n',
    `${guarded}export async function b() {\n  return cookies();\n}\n`,
  ]) {
    const v = await violationsFor({ 'src/integration/health/health.server.ts': text });
    assert.equal(v.length, 1, text);
    assert.match(v[0], /health\.server\.ts: must call assertIssuedContext/);
  }
  assert.deepEqual(await violationsFor({ 'src/integration/health/health.server.ts': guarded + guarded.replace(' a(', ' b(') }), []);
});

test("route handlers and 'use server' modules may not import anything of Health", async () => {
  const contract = "import { parseDay } from '@/integration/health/health-parsers';\n";
  const route = await violationsFor({ 'src/app/api/day/route.ts': contract });
  assert.equal(route.length, 1);
  assert.match(route[0], /route handler must not import the Health integration/);
  const action = await violationsFor({ 'src/integration/home/actions.ts': "'use server';\nimport { parseDay } from '../health/health-parsers';\n" });
  assert.equal(action.length, 1);
  assert.match(action[0], /'use server' module must not import the Health integration/);
});

test('a module with a name like health.server, health-loader or health-write is not taken for it', async () => {
  assert.deepEqual(await violationsFor({
    'src/integration/health/notes.ts': "import { x } from './health-draft.server';\nimport { y } from './my-health.server';\nimport { z } from './health-loader-types';\nimport { w } from './health-write-types';\n",
  }), []);
});

const WRITE_ROUTES = ['src/app/api/health/draft/route.ts', 'src/app/api/health/confirm/route.ts'];
const USES_WRITE = "import { writeHealth } from '@/integration/health/health-write.server';\n";

test('the two write routes may import health-write.server and nothing else of Health', async () => {
  for (const route of WRITE_ROUTES) {
    assert.deepEqual(await violationsFor({ [route]: USES_WRITE }), []);
    for (const other of ['health.server', 'health-loader', 'health-write', 'health-contract', 'health-parsers', 'write-guard']) {
      for (const text of [
        `import { x } from '@/integration/health/${other}';\n`, `${USES_WRITE}import { x } from '../../../../integration/health/${other}.ts';\n`,
        `${USES_WRITE}export async function GET() { return import("@/integration/health/${other}"); }\n`,
      ]) {
        const v = await violationsFor({ [route]: text });
        assert.match(v.join('\n'), /route handler must not import the Health integration beyond health\/health-write\.server/, `${route} ${text}`);
      }
    }
    for (const [other, said] of [['health.server', /imports health\.server but is not an allowed importer/], ['health-loader', /health-loader; only health\.server may/]]) {
      const v = await violationsFor({ [route]: `${USES_WRITE}import { x } from '@/integration/health/${other}';\n` });
      assert.equal(v.length, 2);
      assert.match(v[0], said);
    }
    const nutrition = await violationsFor({ [route]: `${USES_WRITE}import { periodStart } from '@/integration/nutrition/period-range';\n` });
    assert.equal(nutrition.length, 1);
    assert.match(nutrition[0], /route handler must not import the Nutrition integration$/);
  }
});

test('health-write.server stays closed to a third route, a page, a client component and a \'use server\' module', async () => {
  const refused = async (file, text = USES_WRITE) => (await violationsFor({ [file]: text })).join('\n');
  for (const file of ['src/app/api/health/save/route.ts', 'src/app/api/health/draft/other/route.ts', 'src/app/api/health/draft/route.js', 'src/app/api/context/route.ts']) {
    assert.match(await refused(file), /imports health-write\.server but is not an allowed importer/, file);
    assert.match(await refused(file), /route handler must not import the Health integration$/m, file);
  }
  for (const file of ['src/app/health/llenar/page.tsx', 'src/app/health/LiveTodayPanel.tsx', 'src/integration/health/shortcut.ts']) {
    assert.match(await refused(file), /imports health-write\.server but is not an allowed importer/, file);
  }
  const client = `'use client';\n${USES_WRITE}`;
  assert.match(await refused('src/components/features/health/FillForm.tsx', client), /client component must never import health-write\.server/);
  const action = `'use server';\n${USES_WRITE}`;
  assert.match(await refused('src/actions.ts', action), /'use server' module must not import the Health integration/);
  // Not even under the name of a route that may import it.
  assert.match(await refused(WRITE_ROUTES[0], client), /client component must never import health-write\.server/);
  assert.match(await refused(WRITE_ROUTES[0], action), /'use server' module must not import the Health integration/);
});

test('health-write is reachable only through health-write.server, which checks the context before the cookie', async () => {
  for (const file of ['src/app/health/llenar/LiveFillPanel.tsx', 'src/integration/health/shortcut.ts']) {
    const v = await violationsFor({ [file]: "import { answerWrite } from '@/integration/health/health-write';\n" });
    assert.equal(v.length, 1, file);
    assert.match(v[0], /health-write; only health-write\.server may/);
  }
  const v = await violationsFor({ 'src/integration/health/health-write.server.ts': 'export async function writeHealth() {\n  return cookies();\n}\n' });
  assert.equal(v.length, 1);
  assert.match(v[0], /health-write\.server\.ts: must call assertIssuedContext/);
});

// --- the day form reads its day again ---

const FILL_ROUTE = 'src/app/api/health/fill/route.ts';
const USES_FILL_READ = "import { readFillAgain } from '@/integration/health/fill-read.server';\n";

test('only the route of the day form reads a day again, and it imports nothing else of Health', async () => {
  assert.deepEqual(await violationsFor({ [FILL_ROUTE]: USES_FILL_READ }), []);
  for (const other of ['health.server', 'health-loader', 'health-write.server', 'fill-read', 'health-parsers', 'write-guard']) {
    const v = await violationsFor({ [FILL_ROUTE]: `${USES_FILL_READ}import { x } from '@/integration/health/${other}';\n` });
    assert.match(v.join('\n'), /route handler must not import the Health integration beyond health\/fill-read\.server/, other);
  }
  for (const file of ['src/app/api/health/draft/route.ts', 'src/app/health/llenar/LiveFillPanel.tsx', 'src/components/features/health/useFillDay.ts']) {
    assert.match((await violationsFor({ [file]: USES_FILL_READ })).join('\n'), /imports fill-read\.server but is not an allowed importer/, file);
  }
});

test('fill-read is reachable only through fill-read.server, which checks the context', async () => {
  const v = await violationsFor({ 'src/app/health/llenar/LiveFillPanel.tsx': "import { answerFill } from '@/integration/health/fill-read';\n" });
  assert.equal(v.length, 1);
  assert.match(v[0], /fill-read; only fill-read\.server may/);
  const unchecked = await violationsFor({ 'src/integration/health/fill-read.server.ts': "import { readHealthDay } from './health.server';\nexport const readFillAgain = readHealthDay;\n" });
  assert.equal(unchecked.length, 1);
  assert.match(unchecked[0], /fill-read\.server\.ts: must call assertIssuedContext/);
});

// --- the write of the profile, in both services ---

const PROFILE_ROUTES = ['src/app/api/profile/draft/route.ts', 'src/app/api/profile/confirm/route.ts'];
const USES_MODE_WRITE = "import { writeProfile } from '@/integration/person/mode-write.server';\n";

test('the two profile routes may import mode-write.server, and nothing else of Person, Health or Nutrition', async () => {
  for (const route of PROFILE_ROUTES) {
    assert.deepEqual(await violationsFor({ [route]: USES_MODE_WRITE }), [], route);
    for (const [other, said] of [
      ['person/profile-kinds', /route handler must not import the Person integration beyond person\/mode-write\.server$/],
      ['health/write-guard', /route handler must not import the Health integration$/],
      ['nutrition/profile-contract', /route handler must not import the Nutrition integration$/],
    ]) {
      const v = await violationsFor({ [route]: `${USES_MODE_WRITE}import { x } from '@/integration/${other}';\n` });
      assert.equal(v.length, 1, other);
      assert.match(v[0], said);
    }
  }
});

test('mode-write.server stays closed to another route, a page, a client component and a \'use server\' module', async () => {
  const refused = async (file, text = USES_MODE_WRITE) => (await violationsFor({ [file]: text })).join('\n');
  for (const file of ['src/app/api/profile/route.ts', ...WRITE_ROUTES, 'src/app/health/perfil/LiveChoicePanel.tsx', 'src/integration/person/shortcut.ts']) {
    assert.match(await refused(file), /imports mode-write\.server but is not an allowed importer/, file);
  }
  assert.match(await refused(PROFILE_ROUTES[0], `'use client';\n${USES_MODE_WRITE}`), /client component must never import mode-write\.server/);
  assert.match(await refused(PROFILE_ROUTES[0], `'use server';\n${USES_MODE_WRITE}`), /'use server' module must not import the Person integration/);
});

test('mode-write is reachable only through mode-write.server, which checks the context before the cookie', async () => {
  const v = await violationsFor({ 'src/app/health/perfil/LiveChoicePanel.tsx': "import { answerProfile } from '@/integration/person/mode-write';\n" });
  assert.equal(v.length, 1);
  assert.match(v[0], /mode-write; only mode-write\.server may/);
  const unchecked = await violationsFor({ 'src/integration/person/mode-write.server.ts': 'export async function writeProfile() {\n  return cookies();\n}\n' });
  assert.equal(unchecked.length, 1);
  assert.match(unchecked[0], /mode-write\.server\.ts: must call assertIssuedContext/);
  // The kinds of profile are for everybody, also for the browser.
  assert.deepEqual(await violationsFor({ 'src/components/Choice.tsx': "'use client';\nimport { nutritionMode } from '@/integration/person/profile-kinds';\n" }), []);
});

test('a tree without health.server.ts reports it as missing', async () => {
  const root = await tree({
    'src/integration/nutrition/profile.server.ts': GOOD_SERVER,
    'src/integration/nutrition/diary.server.ts': GOOD_DIARY_SERVER,
    'src/integration/nutrition/period.server.ts': GOOD_PERIOD_SERVER,
    'src/integration/health/health-write.server.ts': GOOD_HEALTH_WRITE_SERVER,
    'src/integration/health/fill-read.server.ts': GOOD_FILL_READ_SERVER,
    'src/integration/person/mode-write.server.ts': GOOD_MODE_WRITE_SERVER,
    'src/integration/finance/finance.server.ts': GOOD_FINANCE_SERVER,
  });
  try {
    const v = await findViolations(root);
    assert.equal(v.length, 1);
    assert.match(v[0], /health\.server\.ts: not found/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

// --- the call behind the adapters ---

const DELEGATION = '@/integration/home/delegation';

test('only the loaders mint and call: an action, a route, a page, what answers an open form or another module that names those functions is a violation', async () => {
  for (const file of ['src/actions.ts', 'src/app/api/save/route.ts', 'src/app/health/llenar/page.tsx', 'src/integration/home/shortcut.ts', FILL_ROUTE, 'src/integration/health/fill-read.ts', ...WRITE_ROUTES, ...PROFILE_ROUTES]) {
    const start = file === 'src/actions.ts' ? "'use server';\n" : '';
    for (const name of ['callService', 'mintDelegation', 'mintNutritionDelegation']) {
      for (const text of [
        `import { ${name} } from '${DELEGATION}';\n`, `import { ${name} as go } from '${DELEGATION}';\n`, `export { ${name} } from '${DELEGATION}';\n`,
        `import * as home from '${DELEGATION}';\nhome.${name}({});\n`, `const { ${name} } = await import(\`${DELEGATION}\`);\n`,
      ]) {
        assert.match((await violationsFor({ [file]: start + text })).join('\n'), new RegExp(`${file}: uses ${name}; only the loaders may`), text);
      }
    }
  }
  // Who reads an answer or a person id does not call anything.
  assert.deepEqual(await violationsFor({ 'src/app/page.tsx': `import { PERSON_ID, readJson } from '${DELEGATION}';\n` }), []);
  assert.deepEqual(await violationsFor({
    'src/integration/health/health-loader.ts': `import { callService } from '../home/delegation.ts';\n`,
    'src/integration/health/health-write.ts': `import { callService } from '../home/delegation.ts';\n`,
    'src/integration/person/mode-write.ts': `import { callService } from '../home/delegation.ts';\n`,
    'src/integration/nutrition/diary-loader.ts': `import { mintNutritionDelegation } from './nutrition-delegation.ts';\n`,
    'src/integration/nutrition/nutrition-delegation.ts': `import { mintDelegation } from '../home/delegation.ts';\nexport function mintNutritionDelegation() {}\n`,
    'src/integration/home/delegation.ts': 'export async function mintDelegation() {}\nexport async function callService() { return mintDelegation(); }\n',
  }), []);
});

test('no module imports a route: neither a page, nor a client component, nor another route', async () => {
  for (const [file, text] of [
    ['src/app/health/llenar/page.tsx', "import { POST } from '@/app/api/health/confirm/route';\n"],
    ['src/components/features/health/FillForm.tsx', "'use client';\nimport { POST } from '../../../app/api/health/confirm/route.ts';\n"],
    ['src/app/api/health/draft/route.ts', "export { POST } from '../confirm/route';\n"],
    ['src/app/api/health/draft/other.ts', "export * from '../confirm/route.js';\n"],
    ['src/app/api/health/draft/again.ts', "import './route';\n"],
    ['src/app/health/llenar/lazy.ts', 'export const save = () => import(`@/app/api/health/confirm/route`);\n'],
  ]) {
    const v = await violationsFor({ [file]: text });
    assert.deepEqual(v, [`${file}: a route handler is for the browser; no module may import one`], text);
  }
  for (const text of ["import { route } from './routes';\n", "import { x } from './my-route';\n", "const path = '/health/route';\n"]) {
    assert.deepEqual(await violationsFor({ 'src/app/page.tsx': text }), [], text);
  }
});

test('a module is checked whatever its ending', async () => {
  for (const ending of ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs']) {
    assert.match((await violationsFor({ [`src/app/other/save.${ending}`]: USES_WRITE })).join('\n'), /imports health-write\.server but is not an allowed importer/, ending);
  }
});

test('a production module may not import a test, whose own imports nobody checks', async () => {
  for (const text of ["import { save } from './save.test.ts';\n", "export * from '@/app/other/save.test';\n", "const { save } = await import('../other/save.test.tsx');\n"]) {
    const v = await violationsFor({ 'src/app/other/save.test.ts': USES_WRITE, 'src/app/other/page.tsx': text });
    assert.deepEqual(v, ['src/app/other/page.tsx: imports a test file, whose own imports are not checked'], text);
  }
  assert.deepEqual(await violationsFor({ 'src/app/other/save.test.ts': USES_WRITE, 'src/app/other/more.test.ts': "import './save.test.ts';\n" }), []);
});

test('only LiveFinancePanel may import finance.server, and never as a client component', async () => {
  const read = "import { readFinanceDashboard } from '@/integration/finance/finance.server';\n";
  assert.deepEqual(await violationsFor({ [FINANCE_ALLOWED]: read }), []);
  for (const file of ['src/app/finance/page.tsx', 'src/app/layout.tsx', 'src/components/features/finance/SummaryTab.tsx', PERIOD_ALLOWED]) {
    const v = await violationsFor({ [file]: read });
    assert.equal(v.length, 1, file);
    assert.match(v[0], /imports finance\.server but is not an allowed importer/);
  }
  assert.equal((await violationsFor({ [FINANCE_ALLOWED]: `'use client';\n${read}` })).length, 1);
  assert.equal((await violationsFor({ [FINANCE_ALLOWED]: "import { readDiaryPeriod } from '@/integration/nutrition/period.server';\n" })).length, 1);
});

test('finance-loader is reachable only through finance.server', async () => {
  const load = "import { loadFinanceDashboard } from '@/integration/finance/finance-loader';\n";
  for (const file of [FINANCE_ALLOWED, 'src/integration/finance/shortcut.ts']) {
    const v = await violationsFor({ [file]: load });
    assert.equal(v.length, 1, file);
    assert.match(v[0], /finance-loader/);
  }
});

test("a route handler or a 'use server' module that touches the finance integration is a violation", async () => {
  const contract = "import { parseFinanceDashboard } from '@/integration/finance/finance-contract';\n";
  assert.equal((await violationsFor({ 'src/app/api/finance/route.ts': contract })).length, 1);
  assert.equal((await violationsFor({ 'src/actions.ts': `'use server';\n${contract}` })).length, 1);
});

test('a tree without finance.server.ts reports it as missing', async () => {
  const root = await tree({
    'src/integration/nutrition/profile.server.ts': GOOD_SERVER,
    'src/integration/nutrition/diary.server.ts': GOOD_DIARY_SERVER,
    'src/integration/nutrition/period.server.ts': GOOD_PERIOD_SERVER,
    'src/integration/health/health.server.ts': GOOD_HEALTH_SERVER,
    'src/integration/health/health-write.server.ts': GOOD_HEALTH_WRITE_SERVER,
    'src/integration/health/fill-read.server.ts': GOOD_FILL_READ_SERVER,
    'src/integration/person/mode-write.server.ts': GOOD_MODE_WRITE_SERVER,
  });
  try {
    const v = await findViolations(root);
    assert.equal(v.length, 1);
    assert.match(v[0], /finance\.server\.ts: not found/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

// --- Finance and Salud stay out of each other's service ---

const HEALTH_PANEL = 'src/app/health/LiveTodayPanel.tsx';
const USES_FINANCE = "import { readFinanceDashboard } from '@/integration/finance/finance.server';\n";

test('a page of Finance reads nothing of Salud, and a page of Salud nothing of Finance', async () => {
  for (const [file, text, adapter] of [[FINANCE_ALLOWED, USES_HEALTH, 'health'], [HEALTH_PANEL, USES_FINANCE, 'finance']]) {
    const v = await violationsFor({ [file]: text });
    assert.equal(v.length, 1, file);
    assert.match(v[0], new RegExp(`imports ${adapter}\\.server but is not an allowed importer`));
  }
});

test('an adapter reaches neither an adapter of another area nor the loader of another adapter', async () => {
  const finance = 'src/integration/finance/finance.server.ts';
  const health = 'src/integration/health/health.server.ts';
  for (const [file, text, said] of [
    [finance, `${GOOD_FINANCE_SERVER}import { readHealthSummary } from '../health/health.server';\n`, /finance\.server\.ts: imports health\.server, which is of another area/],
    [finance, `${GOOD_FINANCE_SERVER}import { loadHealthSummary } from '../health/health-loader';\n`, /finance\.server\.ts: imports health-loader; only health\.server may/],
    [health, `${GOOD_HEALTH_SERVER}import { readFinanceDashboard } from '../finance/finance.server';\n`, /health\.server\.ts: imports finance\.server, which is of another area/],
    [health, `${GOOD_HEALTH_SERVER}import { loadFinanceDashboard } from '../finance/finance-loader';\n`, /health\.server\.ts: imports finance-loader; only finance\.server may/],
  ]) {
    const v = await violationsFor({ [file]: text });
    assert.equal(v.length, 1, text);
    assert.match(v[0], said);
  }
});

test('each loader calls only its own services: Finance never svc-health, Salud and the profile never svc-finance', async () => {
  const calls = (service, from = '../home/delegation.ts') => `import { callService } from '${from}';\nexport const go = (o) => callService({ ...o, audience: '${service}' });\n`;
  const LOADERS = {
    'src/integration/finance/finance-loader.ts': ['svc-finance'],
    'src/integration/health/health-loader.ts': ['svc-health'],
    'src/integration/health/health-write.ts': ['svc-health'],
    'src/integration/person/mode-write.ts': ['svc-health', 'svc-nutrition'],
    'src/integration/nutrition/diary-loader.ts': ['svc-nutrition'],
  };
  for (const [file, own] of Object.entries(LOADERS)) {
    for (const service of ['svc-finance', 'svc-health', 'svc-nutrition']) {
      const v = await violationsFor({ [file]: calls(service) });
      if (own.includes(service)) assert.deepEqual(v, [], `${file} ${service}`);
      else assert.deepEqual(v, [`${file}: names ${service}, which it may not call`]);
    }
  }
  // Nor by the name that Nutrición gives its own, nor through a module that hands the name over.
  assert.deepEqual(
    await violationsFor({ 'src/integration/finance/finance-loader.ts': "import { mintNutritionDelegation } from '../nutrition/nutrition-delegation.ts';\n" }),
    ['src/integration/finance/finance-loader.ts: names svc-nutrition, which it may not call'],
  );
  for (const service of ['svc-finance', 'svc-health']) {
    assert.equal((await violationsFor({ 'src/integration/home/services.ts': `export const TO = "${service}";\n` })).length, 1, service);
  }
});
