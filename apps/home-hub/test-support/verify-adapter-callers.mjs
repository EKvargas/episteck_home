import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Who may reach personal data: the server adapters, their loaders and the calls behind them, by the text of
 * each module in src. It reads names and paths, it does not run anything, so a path or a name put together
 * from two strings stays out of its reach, and so does an area reached through a path in backticks. The probes
 * of verify-server-only-client-import.mjs and the checks of the services themselves stand behind it.
 */

export const ALLOWED_ADAPTER_IMPORTERS = ['src/app/nutrition/perfil/LiveProfilePanel.tsx', 'src/app/health/perfil/LiveChoicePanel.tsx'];
/**
 * Each private read is a pair: one server adapter, one loader only that adapter may reach. An adapter without a
 * loader leaves `loader` and `loaderPattern` out. A route handler named in `allowed` may import that adapter and
 * nothing else of its area. `calls`: the services that its loader may call; none when it gets its reads from
 * another adapter.
 */
export const PAIRS = [
  {
    name: 'profile',
    area: 'nutrition',
    adapter: 'src/integration/nutrition/profile.server.ts',
    loader: 'src/integration/nutrition/profile-loader.ts',
    adapterPattern: /profile\.server/,
    loaderPattern: /profile-loader/,
    calls: ['svc-nutrition'],
    allowed: ALLOWED_ADAPTER_IMPORTERS,
  },
  {
    name: 'diary',
    area: 'nutrition',
    adapter: 'src/integration/nutrition/diary.server.ts',
    loader: 'src/integration/nutrition/diary-loader.ts',
    adapterPattern: /diary\.server/,
    loaderPattern: /diary-loader/,
    calls: ['svc-nutrition'],
    allowed: ['src/app/nutrition/hoy/LiveTodayPanel.tsx'],
  },
  {
    name: 'period',
    area: 'nutrition',
    adapter: 'src/integration/nutrition/period.server.ts',
    loader: 'src/integration/nutrition/period-loader.ts',
    adapterPattern: /period\.server/,
    loaderPattern: /period-loader/,
    calls: ['svc-nutrition'],
    allowed: [
      'src/app/nutrition/dias/LivePeriodPanel.tsx',
      'src/app/nutrition/hoy/LiveWeeklyPanel.tsx',
      'src/app/nutrition/nutriente/LiveNutrientPanel.tsx',
    ],
  },
  {
    name: 'health',
    area: 'health',
    adapter: 'src/integration/health/health.server.ts',
    loader: 'src/integration/health/health-loader.ts',
    adapterPattern: /(?<![\w-])health\.server(?![\w-])/,
    loaderPattern: /(?<![\w-])health-loader(?![\w-])/,
    calls: ['svc-health'],
    allowed: [
      'src/app/health/LiveTodayPanel.tsx',
      'src/app/health/dias/LiveDaysPanel.tsx',
      'src/app/health/examenes/LiveLabsPanel.tsx',
      'src/app/health/llenar/LiveFillPanel.tsx',
      'src/app/health/citas/LiveVisitsPanel.tsx',
      'src/app/health/entender/LiveStoryPanel.tsx',
      'src/app/health/perfil/LiveChoicePanel.tsx',
      'src/app/health/imprimir/LivePrintPanel.tsx',
      // Nutrición: what the doctor allows and the meals of the day, and whether the two profiles agree.
      'src/app/nutrition/hoy/LiveDoctorPanel.tsx',
      'src/app/nutrition/perfil/LiveProfileMatch.tsx',
    ],
  },
  {
    name: 'health-write',
    area: 'health',
    adapter: 'src/integration/health/health-write.server.ts',
    loader: 'src/integration/health/health-write.ts',
    adapterPattern: /(?<![\w-])health-write\.server(?![\w-])/,
    loaderPattern: /(?<![\w-])health-write(?![\w-]|\.server)/,
    calls: ['svc-health'],
    allowed: ['src/app/api/health/draft/route.ts', 'src/app/api/health/confirm/route.ts'],
  },
  {
    // An open day form reads its day again: through the adapter of the reads, which is closed to route handlers.
    name: 'fill-read',
    area: 'health',
    adapter: 'src/integration/health/fill-read.server.ts',
    loader: 'src/integration/health/fill-read.ts',
    adapterPattern: /(?<![\w-])fill-read\.server(?![\w-])/,
    loaderPattern: /(?<![\w-])fill-read(?![\w-]|\.server)/,
    calls: [],
    allowed: ['src/app/api/health/fill/route.ts'],
  },
  {
    // One profile, saved in Nutrition and in Health.
    name: 'mode-write',
    area: 'person',
    adapter: 'src/integration/person/mode-write.server.ts',
    loader: 'src/integration/person/mode-write.ts',
    adapterPattern: /(?<![\w-])mode-write\.server(?![\w-])/,
    loaderPattern: /(?<![\w-])mode-write(?![\w-]|\.server)/,
    calls: ['svc-health', 'svc-nutrition'],
    allowed: ['src/app/api/profile/draft/route.ts', 'src/app/api/profile/confirm/route.ts'],
  },
  {
    name: 'finance',
    area: 'finance',
    adapter: 'src/integration/finance/finance.server.ts',
    loader: 'src/integration/finance/finance-loader.ts',
    adapterPattern: /finance\.server/,
    loaderPattern: /finance-loader/,
    calls: ['svc-finance'],
    allowed: ['src/app/finance/LiveFinancePanel.tsx'],
    // It reads the signed-in person only, so it is given no context to check.
    takesNoPerson: true,
  },
];
/**
 * What mints a delegation, or calls a service with one: any kind of record can be saved with it. Besides the
 * loaders of PAIRS only the two modules that define these functions name them.
 */
const CALLS = /\b(?:callService|mintDelegation|mintNutritionDelegation)\b/g;
/** Each service by its name, and by what Nutrición calls its own. */
const SERVICES = {
  'svc-nutrition': /['"`]svc-nutrition['"`]|\b(?:mintNutritionDelegation|NUTRITION_AUDIENCE)\b/,
  'svc-finance': /['"`]svc-finance['"`]/,
  'svc-health': /['"`]svc-health['"`]/,
};
const CALLS_DEFINED_IN = ['src/integration/home/delegation.ts', 'src/integration/nutrition/nutrition-delegation.ts'];
/** The path of an import that ends in a route handler, or in a test. */
const ROUTE_PATH = /['"`](?:\.{1,2}|@)\/(?:[^'"`\n]*\/)?route(?:\.[cm]?[jt]sx?)?['"`]/;
const TEST_PATH = /['"`](?:\.{1,2}|@)\/[^'"`\n]*\.test(?:\.[cm]?[jt]sx?)?['"`]/;
const USE_SERVER = /^\s*['"]use server['"]/m;
const USE_CLIENT = /^\s*['"]use client['"]/m;
/** The areas closed to route handlers and 'use server' modules: any module specifier that reaches into their directory. */
const AREAS = [
  { area: 'nutrition', label: 'Nutrition', specifier: /['"][^'"\n]*\bnutrition\/[^'"\n]*['"]/g },
  { area: 'finance', label: 'Finance', specifier: /['"][^'"\n]*\bfinance\/[^'"\n]*['"]/g },
  { area: 'health', label: 'Health', specifier: /['"][^'"\n]*\bhealth\/[^'"\n]*['"]/g },
  { area: 'person', label: 'Person', specifier: /['"][^'"\n]*\bperson\/[^'"\n]*['"]/g },
];
const fileName = (path) => path.split('/').pop().replace(/\.ts$/, '');

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path));
    else if (/\.[cm]?[jt]sx?$/.test(entry.name)) files.push(path);
  }
  return files;
}

/**
 * Static proof that each server adapter is reachable only from the server components it names, each loader
 * only through its adapter, and the calls behind them only from the loaders, each to its own services. An
 * adapter that is given a person checks the context first.
 */
export async function findViolations(root, pairs = PAIRS) {
  const violations = [];
  const seenAdapters = new Set();
  for (const file of await walk(join(root, 'src'))) {
    const rel = relative(root, file).split(sep).join('/');
    if (/\.test\.(ts|tsx)$/.test(rel)) continue;
    const text = await readFile(file, 'utf8');

    if (!CALLS_DEFINED_IN.includes(rel)) {
      const calls = pairs.find((pair) => pair.loader === rel)?.calls ?? [];
      if (calls.length === 0) {
        for (const name of new Set(text.match(CALLS))) violations.push(`${rel}: uses ${name}; only the loaders may`);
      }
      for (const [service, pattern] of Object.entries(SERVICES)) {
        if (pattern.test(text) && !calls.includes(service)) violations.push(`${rel}: names ${service}, which it may not call`);
      }
    }
    if (ROUTE_PATH.test(text)) violations.push(`${rel}: a route handler is for the browser; no module may import one`);
    if (TEST_PATH.test(text)) violations.push(`${rel}: imports a test file, whose own imports are not checked`);

    const ownPair = pairs.find((pair) => pair.adapter === rel);
    if (ownPair) {
      seenAdapters.add(ownPair.name);
      for (const pair of pairs.filter((other) => other !== ownPair)) {
        if (pair.area !== ownPair.area && pair.adapterPattern.test(text)) {
          violations.push(`${rel}: imports ${fileName(pair.adapter)}, which is of another area`);
        }
        if (pair.loader && pair.loaderPattern.test(text)) {
          violations.push(`${rel}: imports ${fileName(pair.loader)}; only ${fileName(pair.adapter)} may`);
        }
      }
      if (ownPair.takesNoPerson) continue;
      const beforeEachRead = text.split('cookies()').slice(0, -1);
      if (!text.includes('assertIssuedContext(') || beforeEachRead.some((part) => !part.includes('assertIssuedContext('))) {
        violations.push(`${rel}: must call assertIssuedContext(...) before reading cookies`);
      }
      continue;
    }

    for (const pair of pairs) {
      const mentionsAdapter = pair.adapterPattern.test(text);
      const adapterName = fileName(pair.adapter);
      if (mentionsAdapter && !pair.allowed.includes(rel)) {
        violations.push(`${rel}: imports ${adapterName} but is not an allowed importer`);
      }
      if (mentionsAdapter && USE_CLIENT.test(text)) {
        violations.push(`${rel}: a client component must never import ${adapterName}`);
      }
      if (pair.loader && rel !== pair.loader && pair.loaderPattern.test(text)) {
        violations.push(`${rel}: imports ${fileName(pair.loader)}; only ${adapterName} may`);
      }
    }
    for (const { area, label, specifier } of AREAS) {
      const specifiers = (text.match(specifier) ?? []).map((quoted) => quoted.slice(1, -1).replace(/\.ts$/, ''));
      if (specifiers.length === 0) continue;
      if (USE_SERVER.test(text)) {
        violations.push(`${rel}: a 'use server' module must not import the ${label} integration`);
      }
      const own = pairs.filter((pair) => pair.area === area && pair.allowed.includes(rel)).map((pair) => `${area}/${fileName(pair.adapter)}`);
      if (/\/route\.[cm]?[jt]sx?$/.test(rel) && specifiers.some((path) => !own.some((name) => path.endsWith(`/${name}`)))) {
        violations.push(`${rel}: a route handler must not import the ${label} integration${own.length > 0 ? ` beyond ${own.join(', ')}` : ''}`);
      }
    }
  }
  if (seenAdapters.size === 0) {
    // Nothing at all to verify: one violation (the original behaviour), naming the first adapter.
    violations.push(`${pairs[0].adapter}: not found, so there is nothing to verify`);
  } else {
    for (const pair of pairs) {
      if (!seenAdapters.has(pair.name)) violations.push(`${pair.adapter}: not found, so there is nothing to verify`);
    }
  }
  return violations;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const violations = await findViolations(process.cwd());
  if (violations.length > 0) {
    process.stderr.write(`${violations.join('\n')}\n`);
    process.exit(1);
  }
  const adapters = PAIRS.map((pair) => fileName(pair.adapter)).join(', ');
  process.stdout.write(`Adapter callers verified: ${adapters} are each reached only by the files they allow, each loader only by its own adapter, and the calls to the services only by the loaders.\n`);
}
