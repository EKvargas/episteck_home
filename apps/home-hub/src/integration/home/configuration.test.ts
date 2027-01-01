import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { getHomeHubServerConfiguration } from './server-config.ts';

function importNextConfig(env: NodeJS.ProcessEnv) {
  const configPath = resolve('next.config.ts');
  return spawnSync(process.execPath, [
    '--experimental-strip-types',
    '--input-type=module',
    '-e',
    `await import(${JSON.stringify(new URL(`file:///${configPath.replaceAll('\\', '/')}`).href)})`,
  ], { encoding: 'utf8', env: { ...process.env, ...env } });
}

test('production build configuration fails closed when data mode is MOCK', () => {
  const result = importNextConfig({ NODE_ENV: 'production', HOME_HUB_DATA_MODE: 'MOCK' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /HOME_HUB_DATA_MODE must be LIVE/);
});

test('production configuration import fails before server startup without valid origins', () => {
  const valid: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    HOME_HUB_DATA_MODE: 'LIVE',
    HOME_HUB_BFF_BASE_URL: 'http://127.0.0.1:9933',
    HOME_HUB_NUTRITION_BASE_URL: 'http://127.0.0.1:9930',
    HOME_HUB_HEALTH_BASE_URL: 'http://127.0.0.1:9938',
    HOME_HUB_PUBLIC_ORIGIN: 'https://home.example.test',
  };
  for (const [env, error] of [
    [{ ...valid, HOME_HUB_BFF_BASE_URL: undefined }, /HOME_HUB_BFF_BASE_URL/],
    [{ ...valid, HOME_HUB_BFF_BASE_URL: 'https://remote.example.test' }, /HOME_HUB_BFF_BASE_URL/],
    [{ ...valid, HOME_HUB_NUTRITION_BASE_URL: undefined }, /HOME_HUB_NUTRITION_BASE_URL/],
    [{ ...valid, HOME_HUB_NUTRITION_BASE_URL: 'https://remote.example.test' }, /HOME_HUB_NUTRITION_BASE_URL/],
    [{ ...valid, HOME_HUB_HEALTH_BASE_URL: undefined }, /HOME_HUB_HEALTH_BASE_URL/],
    [{ ...valid, HOME_HUB_HEALTH_BASE_URL: 'https://remote.example.test' }, /HOME_HUB_HEALTH_BASE_URL/],
    [{ ...valid, HOME_HUB_PUBLIC_ORIGIN: undefined }, /HOME_HUB_PUBLIC_ORIGIN/],
    [{ ...valid, HOME_HUB_PUBLIC_ORIGIN: 'http://remote.example.test' }, /HOME_HUB_PUBLIC_ORIGIN/],
  ] as const) {
    const result = importNextConfig(env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, error);
  }
});

test('production LIVE requires a valid local BFF origin and public origin', () => {
  const base: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    HOME_HUB_DATA_MODE: 'LIVE',
    HOME_HUB_NUTRITION_BASE_URL: 'http://127.0.0.1:9930',
    HOME_HUB_HEALTH_BASE_URL: 'http://127.0.0.1:9938',
    HOME_HUB_PUBLIC_ORIGIN: 'https://home.example.test',
  };

  for (const bffUrl of [undefined, 'not a URL', 'ftp://127.0.0.1:9933', 'http://user:pass@127.0.0.1:9933', 'https://remote.example.test']) {
    assert.throws(
      () => getHomeHubServerConfiguration({ ...base, HOME_HUB_BFF_BASE_URL: bffUrl }),
      /HOME_HUB_BFF_BASE_URL/,
    );
  }

  assert.throws(
    () => getHomeHubServerConfiguration({ ...base, HOME_HUB_BFF_BASE_URL: 'http://127.0.0.1:9933', HOME_HUB_PUBLIC_ORIGIN: undefined }),
    /HOME_HUB_PUBLIC_ORIGIN/,
  );
  assert.throws(
    () => getHomeHubServerConfiguration({ ...base, HOME_HUB_BFF_BASE_URL: 'http://127.0.0.1:9933', HOME_HUB_PUBLIC_ORIGIN: 'http://remote.example.test' }),
    /HOME_HUB_PUBLIC_ORIGIN/,
  );
});

test('development MOCK remains available without production-only config', () => {
  assert.deepEqual(
    getHomeHubServerConfiguration({ NODE_ENV: 'development', HOME_HUB_DATA_MODE: 'MOCK' }),
    {
      mode: 'MOCK',
      bffBaseUrl: undefined,
      nutritionBaseUrl: undefined,
      healthBaseUrl: undefined,
      financeBaseUrl: undefined,
      financePersonIds: [],
      publicOrigin: 'http://127.0.0.1:3000',
    },
  );
});

const liveDev = {
  NODE_ENV: 'development',
  HOME_HUB_DATA_MODE: 'LIVE',
  HOME_HUB_BFF_BASE_URL: 'http://127.0.0.1:9933',
} as NodeJS.ProcessEnv;

test('LIVE configuration requires the Nutrition origin', () => {
  assert.throws(
    () => getHomeHubServerConfiguration(liveDev),
    /HOME_HUB_NUTRITION_BASE_URL is required/,
  );
});

test('LIVE configuration exposes the validated Nutrition origin', () => {
  const config = getHomeHubServerConfiguration({
    ...liveDev,
    HOME_HUB_NUTRITION_BASE_URL: 'http://127.0.0.1:9930',
    HOME_HUB_HEALTH_BASE_URL: 'http://127.0.0.1:9938',
  } as NodeJS.ProcessEnv);
  assert.equal(config.nutritionBaseUrl, 'http://127.0.0.1:9930');
});

test('production Nutrition origin must be loopback', () => {
  assert.throws(
    () => getHomeHubServerConfiguration({
      NODE_ENV: 'production',
      HOME_HUB_DATA_MODE: 'LIVE',
      HOME_HUB_BFF_BASE_URL: 'http://127.0.0.1:9933',
      HOME_HUB_PUBLIC_ORIGIN: 'https://bff.home.episteck.com',
      HOME_HUB_NUTRITION_BASE_URL: 'https://nutrition.example.com',
    } as NodeJS.ProcessEnv),
    /HOME_HUB_NUTRITION_BASE_URL must be a trusted HTTP origin/,
  );
});

test('MOCK configuration has no Nutrition origin', () => {
  const config = getHomeHubServerConfiguration({ NODE_ENV: 'development', HOME_HUB_DATA_MODE: 'MOCK' } as NodeJS.ProcessEnv);
  assert.equal(config.nutritionBaseUrl, undefined);
});

const liveWithNutrition = { ...liveDev, HOME_HUB_NUTRITION_BASE_URL: 'http://127.0.0.1:9930' } as NodeJS.ProcessEnv;

test('LIVE configuration requires the Health origin and exposes it', () => {
  assert.throws(
    () => getHomeHubServerConfiguration(liveWithNutrition),
    /HOME_HUB_HEALTH_BASE_URL is required/,
  );
  const config = getHomeHubServerConfiguration({ ...liveWithNutrition, HOME_HUB_HEALTH_BASE_URL: 'http://127.0.0.1:9938' });
  assert.equal(config.healthBaseUrl, 'http://127.0.0.1:9938');
});

test('production Health origin must be loopback', () => {
  assert.throws(
    () => getHomeHubServerConfiguration({
      ...liveWithNutrition,
      NODE_ENV: 'production',
      HOME_HUB_PUBLIC_ORIGIN: 'https://bff.home.episteck.com',
      HOME_HUB_HEALTH_BASE_URL: 'https://health.example.com',
    }),
    /HOME_HUB_HEALTH_BASE_URL must be a trusted HTTP origin/,
  );
});

test('MOCK configuration has no Health origin', () => {
  const config = getHomeHubServerConfiguration({ NODE_ENV: 'development', HOME_HUB_DATA_MODE: 'MOCK' } as NodeJS.ProcessEnv);
  assert.equal(config.healthBaseUrl, undefined);
});

const liveFinance = { ...liveWithNutrition, HOME_HUB_HEALTH_BASE_URL: 'http://127.0.0.1:9938' } as NodeJS.ProcessEnv;

test('the Finance origin is optional', () => {
  for (const value of [undefined, '']) {
    assert.equal(getHomeHubServerConfiguration({ ...liveFinance, HOME_HUB_FINANCE_BASE_URL: value }).financeBaseUrl, undefined);
  }
  assert.equal(
    getHomeHubServerConfiguration({ ...liveFinance, HOME_HUB_FINANCE_BASE_URL: 'http://127.0.0.1:9941' }).financeBaseUrl,
    'http://127.0.0.1:9941',
  );
});

test('a Finance origin that is present but wrong is fatal', () => {
  for (const [value, nodeEnv] of [['not a URL', 'development'], ['http://127.0.0.1:9941/x', 'development'], ['https://finance.example.test', 'production']] as const) {
    assert.throws(
      () => getHomeHubServerConfiguration({
        ...liveFinance, NODE_ENV: nodeEnv, HOME_HUB_PUBLIC_ORIGIN: 'https://home.example.test', HOME_HUB_FINANCE_BASE_URL: value,
      }),
      /HOME_HUB_FINANCE_BASE_URL must be a trusted HTTP origin/,
    );
  }
});

test('person ids are split, trimmed and validated', () => {
  const ids = (value: string | undefined) =>
    getHomeHubServerConfiguration({ ...liveFinance, HOME_HUB_FINANCE_PERSON_IDS: value }).financePersonIds;
  assert.deepEqual(ids(' PSN-1 ,PSN-2'), ['PSN-1', 'PSN-2']);
  assert.deepEqual(ids(undefined), []);
  assert.deepEqual(ids('  '), []);
  for (const bad of ['PSN 1', 'PSN-1,,PSN-2', 'PSN-1,', 'PSN/1']) {
    assert.throws(() => ids(bad), /HOME_HUB_FINANCE_PERSON_IDS/, bad);
  }
});
