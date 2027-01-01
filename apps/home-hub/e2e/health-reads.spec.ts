import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, test, type Page, type Request, type Route } from '@playwright/test';
import { expectFitsPhone, fixtureDay, holdReads, isRead, loadsOf, newRun, signIn } from './health-support';
import { HUB } from './nutrition-support';

// One read of a page at a time, whoever asks for it: with two, Next may load the document again, and what somebody
// entered is gone.

/** Every read of the day form: by the router, as its first one, or by itself. */
const DAY_READS = /\/health\/(llenar|fill)/;
const { care } = JSON.parse(readFileSync(join(__dirname, '../test-support/health-fixture.json'), 'utf8'));
const actualizar = (page: Page) => page.getByRole('button', { name: /Actualizar/ });
const fillTab = (page: Page, name: string) => page.getByRole('tablist', { name: 'Qué anotar' }).getByRole('tab', { name, exact: true });

/** Somebody looks at something else and comes back, and the session is checked. */
async function comeBack(page: Page) {
  const checked = page.waitForResponse('**/api/context');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await checked;
}

async function openFill(page: Page) {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health/llenar');
  await fillTab(page, 'Presión').click();
  await page.getByLabel('Peso').fill('70,1');
}

const weight = (page: Page) => page.getByLabel('Peso');
const note = (page: Page) => page.getByTestId('fill-message');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const UNREAD = 'Salud no responde ahora. Inténtalo de nuevo.';

/** The first reads of the day from now on meet these fates, in this order; the later ones go through. */
async function meetReads(page: Page, ...fates: ((route: Route) => unknown)[]) {
  const sent: Route[] = [];
  await page.route(DAY_READS, async (route) => {
    if (!isRead(route.request())) return route.fallback();
    sent.push(route);
    await (fates[sent.length - 1] ?? ((one: Route) => one.continue()))(route);
  });
  return sent;
}
const breaksOff = (route: Route) => route.abort('internetdisconnected');
const neverComes = () => {};

/** Holds the next request of the router, no matter for what, until it is broken off. What it fetches ahead is not one. */
async function holdNext(page: Page) {
  const held: Route[] = [];
  await page.route(/\/app\/health/, async (route) => {
    const headers = route.request().headers();
    if (held.length > 0 || !('rsc' in headers) || 'next-router-prefetch' in headers) return route.fallback();
    held.push(route);
  });
  return { count: () => held.length, breakOff: () => held[0].abort('internetdisconnected').catch(() => {}) };
}
/** Nobody waited any longer for a read of the page that is there, and the next one brought it. */
async function giveUpOne(page: Page, testId: string, begin: (page: Page) => ReturnType<typeof holdNext> = holdNext) {
  const old = await begin(page);
  await comeBack(page);
  await expect.poll(old.count).toBe(1);
  await page.clock.fastForward(26_000);
  await button(page, 'Reintentar').click();
  await expect(page.getByTestId(testId)).toBeVisible();
  return old;
}

/** Somebody marks the lunch pill on another phone. */
async function markLunchElsewhere(page: Page) {
  const send = async (step: string, data: object) => {
    const response = await page.request.post(`/app/api/health/${step}`, { data: { person: 'PSN-00001', kind: 'DAY', ...data }, headers: { Origin: HUB } });
    expect(response.status()).toBe(200);
    return response.json();
  };
  const { payload } = care.summary.today;
  const { draftId } = await send('draft', {
    key: fixtureDay(), baseVersion: 1, payload: { ...payload, doses: { ...payload.doses, e: { state: 'TAKEN', time: '14:01' } } },
  });
  await send('confirm', { draftId });
}

test.beforeEach(async ({ page }) => page.setViewportSize({ width: 390, height: 740 }));

// ------------------------------------------------------------------ the day form: a read that fails

for (const [name, fate] of [
  ['breaks off', breaksOff],
  ['is answered with a 502', (route: Route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad Gateway</h1>' })],
  ['never comes', neverComes],
] as const) {
  test(`a read of the day that ${name} is said beside what was entered, and can be asked for again`, async ({ page }) => {
    await page.clock.install({ time: new Date() });
    await openFill(page);
    const loads = loadsOf(page);
    const sent = await meetReads(page, fate);
    await comeBack(page);
    await expect.poll(() => sent.length).toBe(1);
    await page.clock.fastForward(26_000);
    await expect(note(page)).toContainText(UNREAD);
    await expect(weight(page)).toHaveValue('70,1');
    for (const tab of ['Pastillas', 'Agua', 'Orina', 'Comida', 'Presión']) {
      await fillTab(page, tab).click();
      await expect(note(page)).toContainText(UNREAD);
      await expectFitsPhone(page);
    }
    await markLunchElsewhere(page);
    await button(page, 'Reintentar').click();
    // The pill that somebody else marked is there, and what was entered here beside it.
    await expect(note(page)).toContainText('Guardaste este día en otro sitio');
    await expect(note(page)).not.toContainText(UNREAD);
    await expect(weight(page)).toHaveValue('70,1');
    await button(page, 'Ver el día actualizado').click();
    await expect(page.getByRole('region', { name: 'Esto habías anotado' })).toContainText('70,1 kg');
    await fillTab(page, 'Pastillas').click();
    await expect(page.getByRole('tab', { name: /Almuerzo/ })).toContainText('1 de 1');
    expect(loads).toEqual([]);
    expect(sent).toHaveLength(2);
  });
}

test('an older read of the day that fails after a newer one came changes nothing', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  await openFill(page);
  const loads = loadsOf(page);
  const sent = await meetReads(page, neverComes);
  await comeBack(page);
  await expect.poll(() => sent.length).toBe(1);
  await page.clock.fastForward(26_000);
  const isThere = page.waitForResponse((response) => isRead(response.request()) && DAY_READS.test(response.url()));
  await comeBack(page);
  await isThere;
  await sent[0].abort('connectionreset').catch(() => {}); // or nobody waits for it any more
  await page.waitForTimeout(1_000);
  expect(loads).toEqual([]);
  expect(sent).toHaveLength(2);
  await expect(note(page)).toHaveCount(0);
  await expect(weight(page)).toHaveValue('70,1');
});

test('an older read of the day that comes after a newer one does not take its place', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  await openFill(page);
  await weight(page).fill('70,5'); // nothing is entered
  let old: Awaited<ReturnType<Route['fetch']>> | undefined;
  const sent = await meetReads(page, async (route) => { old = await route.fetch(); });
  await comeBack(page);
  await expect.poll(() => old).toBeTruthy();
  await page.clock.fastForward(26_000);
  await markLunchElsewhere(page);
  await button(page, 'Reintentar').click();
  await fillTab(page, 'Pastillas').click();
  const lunch = page.getByRole('tab', { name: /Almuerzo/ });
  await expect(lunch).toContainText('1 de 1');
  await sent[0].fulfill({ response: old! }).catch(() => {}); // or nobody waits for it any more
  await page.waitForTimeout(1_000);
  await expect(lunch).toContainText('1 de 1');
});

test('after a conflict the old day is never offered as the new one: first it is read', async ({ page }) => {
  await openFill(page);
  const loads = loadsOf(page);
  await markLunchElsewhere(page);
  await meetReads(page, breaksOff);
  await button(page, 'Revisar').click();
  await expect(note(page)).toContainText('No se guardó nada tuyo todavía.');
  await expect(note(page)).toContainText(UNREAD);
  await expect(button(page, 'Ver el día actualizado')).toHaveCount(0);
  await expectFitsPhone(page);
  await button(page, 'Reintentar').click();
  await button(page, 'Ver el día actualizado').click();
  await expect(page.getByRole('region', { name: 'Esto habías anotado' })).toContainText('70,1 kg');
  await fillTab(page, 'Pastillas').click();
  await expect(page.getByRole('tab', { name: /Almuerzo/ })).toContainText('1 de 1');
  expect(loads).toEqual([]);
});

test('past midnight the day of the entries is read, and a read that fails loses nothing', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  await openFill(page);
  const loads = loadsOf(page);
  const sent = await meetReads(page, breaksOff);
  await page.clock.fastForward('11:00:00');
  await comeBack(page);
  await expect(note(page)).toContainText(UNREAD);
  await expect(weight(page)).toHaveValue('70,1');
  await expect(page.getByLabel('Día', { exact: true })).toHaveValue('yesterday');
  await button(page, 'Reintentar').click();
  await expect(note(page)).toHaveCount(0);
  await expect(weight(page)).toHaveValue('70,1');
  expect(loads).toEqual([]);
  expect(sent.map((route) => route.request().postDataJSON())).toEqual(Array(2).fill({ person: 'PSN-00001', day: fixtureDay() }));
});

test('a session that ended before the day was read again is said, and what was entered stays', async ({ page }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  await page.goto('/app/health/llenar?tab=PRESSURE');
  await weight(page).fill('70,1');
  const loads = loadsOf(page);
  await signIn(page, 'care', run, '-mint-401');
  await comeBack(page);
  await expect(note(page)).toContainText('Tu sesión terminó.');
  await expect(note(page).getByRole('link', { name: 'Entrar en otra pestaña' })).toHaveAttribute('target', '_blank');
  await expect(weight(page)).toHaveValue('70,1');
  await expectFitsPhone(page);
  await signIn(page, 'care', run);
  await comeBack(page);
  await expect(note(page)).toHaveCount(0);
  await expect(weight(page)).toHaveValue('70,1');
  expect(loads).toEqual([]);
});

const STILL_HERE = 'Lo que anotaste sigue aquí, pero no está guardado.';
const today = (page: Page) => page.getByTestId('salud-today');
const closed = (page: Page) => page.getByTestId('fill-closed');

for (const [scenario, what, text] of [
  ['503', 'does not answer', UNREAD],
  ['badbody', 'answers something that nobody can read', 'No se pudo leer Salud. Avisa a quien administra Olin en casa.'],
]) {
  test(`when Salud ${what}, the form stays with what was entered`, async ({ page }) => {
    const run = newRun();
    await signIn(page, 'care', run);
    await page.goto('/app/health/llenar?tab=PRESSURE');
    await weight(page).fill('70,1');
    const loads = loadsOf(page);
    await signIn(page, scenario, run);
    await comeBack(page);
    await expect(note(page)).toContainText(`${text} Puede faltar algo que otra persona marcó.`);
    await expect(weight(page)).toHaveValue('70,1');
    for (const tab of ['Pastillas', 'Agua', 'Orina', 'Comida', 'Presión']) {
      await fillTab(page, tab).click();
      await expect(note(page)).toContainText(text);
      await expectFitsPhone(page);
    }
    await signIn(page, 'care', run);
    await markLunchElsewhere(page);
    await button(page, 'Reintentar').click();
    await expect(note(page)).toContainText('Guardaste este día en otro sitio');
    await expect(note(page)).not.toContainText(text);
    await expect(weight(page)).toHaveValue('70,1');
    expect(loads).toEqual([]);
  });

  test(`when Salud ${what} and nothing is entered, its message is in place of the form, with a way on`, async ({ page }) => {
    const run = newRun();
    await signIn(page, 'care', run);
    await page.goto('/app/health/llenar');
    await expect(page.getByTestId('fill')).toBeVisible();
    await signIn(page, scenario, run);
    await comeBack(page);
    await expect(today(page)).toContainText(text);
    await expect(page.getByTestId('fill')).toHaveCount(0);
    await expectFitsPhone(page);
    await signIn(page, 'care', run);
    await button(page, 'Reintentar').click();
    await expect(page.getByTestId('fill')).toBeVisible();
  });
}

for (const [scenario, what, panel, text] of [
  ['403', 'whose access ended', today, 'No tienes permiso para ver los datos de salud de esta persona.'],
  ['viewonly', 'who may only look by now', closed, 'Puedes ver estos datos, pero no llenarlos.'],
] as const) {
  test(`somebody ${what} is told that what was entered is still there, and gets it back with the permission`, async ({ page }) => {
    const run = newRun();
    await signIn(page, 'care', run);
    await page.goto('/app/health/llenar?tab=PRESSURE');
    await weight(page).fill('70,1');
    const loads = loadsOf(page);
    await signIn(page, scenario, run);
    await comeBack(page);
    await expect(panel(page)).toContainText(text);
    await expect(panel(page)).toContainText(STILL_HERE);
    await expect(page.getByTestId('fill')).toHaveCount(0);
    await expectFitsPhone(page);
    // Whoever goes now would lose it, so every way out asks.
    for (const link of await page.locator('main').getByRole('link', { name: /Volver a Hoy|Días/ }).all()) {
      await link.click();
      await expect(page.getByRole('dialog')).toContainText('Lo que anotaste no se ha guardado.');
      await button(page, 'Seguir aquí').click();
    }
    await button(page, 'Reintentar').click();
    await expect(panel(page)).toContainText(STILL_HERE);
    await signIn(page, 'care', run);
    await button(page, 'Reintentar').click();
    await expect(weight(page)).toHaveValue('70,1');
    await expect(note(page)).toHaveCount(0);
    expect(loads).toEqual([]);
  });

  test(`somebody ${what} and entered nothing is told only that`, async ({ page }) => {
    const run = newRun();
    await signIn(page, 'care', run);
    await page.goto('/app/health/llenar');
    await expect(page.getByTestId('fill')).toBeVisible();
    await signIn(page, scenario, run);
    await comeBack(page);
    await expect(panel(page)).toContainText(text);
    await expect(panel(page)).not.toContainText('Lo que anotaste');
    await expect(panel(page).getByRole('button')).toHaveCount(0);
  });
}

/** The Hub answers every read of an open form as always, by a clock that somebody set back. */
async function setHubBack(page: Page) {
  await page.route('**/api/health/fill', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const readAt = new Date(Date.parse(body.page.readAt) - 3_600_000).toISOString();
    await route.fulfill({ response, json: { page: { ...body.page, readAt } } });
  });
}

test('a Hub whose clock was set back: the day that was read last is the one on the screen', async ({ page }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health/llenar');
  const lunch = page.getByRole('tab', { name: /Almuerzo/ });
  await expect(lunch).toBeVisible();
  await expect(lunch).not.toContainText('1 de 1');
  await setHubBack(page);
  await markLunchElsewhere(page);
  await comeBack(page);
  await expect(lunch).toContainText('1 de 1');
});

test('a Hub whose clock was set back: after Back the form opens', async ({ page }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health/llenar');
  await expect(page.getByTestId('fill')).toBeVisible();
  await page.getByRole('navigation').getByRole('link', { name: 'Salud' }).click();
  await expect(today(page)).toBeVisible();
  await setHubBack(page);
  await markLunchElsewhere(page);
  await page.goBack();
  await expect(page.getByRole('tab', { name: /Almuerzo/ })).toContainText('1 de 1');
});

test('whoever may only look by now gets no form, and no day', async ({ page }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  await page.goto('/app/health/llenar');
  await expect(page.getByTestId('fill')).toBeVisible();
  await signIn(page, 'viewonly', run);
  const answer = page.waitForResponse((response) => isRead(response.request()) && DAY_READS.test(response.url()));
  await comeBack(page);
  await expect(page.getByTestId('fill-closed')).toContainText('Puedes ver estos datos, pero no llenarlos.');
  await expect(page.getByTestId('fill')).toHaveCount(0);
  expect(await (await answer).text()).not.toContain('Pastilla');
});

// ------------------------------------------------------------------ the day form: what the router still waits for

// A request of the router that fails loads the address that it was for, whatever is open by then, and however long ago
// somebody gave it up.
const fillLink = (page: Page) => page.getByRole('link', { name: 'Llenar el día' });
const healthLink = (page: Page) => page.getByRole('navigation').getByRole('link', { name: 'Salud' });
for (const [name, go] of [
  ['Hoy', async (page: Page) => {
    await page.goto('/app/health');
    await expect(today(page)).toBeVisible();
    const old = await giveUpOne(page, 'salud-today');
    await fillLink(page).click();
    return old;
  }],
  ['a day in Días', async (page: Page) => {
    await page.goto('/app/health/dias');
    await expect(page.getByTestId('salud-days')).toBeVisible();
    const old = await giveUpOne(page, 'salud-days');
    await page.getByTestId('salud-days').getByRole('link', { name: /pastillas/ }).first().click();
    await page.getByRole('link', { name: 'Llenar este día' }).click();
    return old;
  }],
  ['Back', async (page: Page) => {
    await page.goto('/app/health/llenar');
    await expect(page.getByTestId('fill')).toBeVisible();
    await healthLink(page).click();
    await expect(today(page)).toBeVisible();
    const old = await giveUpOne(page, 'salud-today');
    await page.goBack();
    return old;
  }],
  ['its own address, which could not be read at first', async (page: Page, run: string) => {
    await signIn(page, '503', run);
    await page.goto('/app/health/llenar');
    await expect(today(page)).toContainText('Salud no responde ahora.');
    const old = await holdNext(page);
    await button(page, 'Reintentar').click();
    await expect.poll(old.count).toBe(1);
    await page.clock.fastForward(26_000);
    await signIn(page, 'care', run);
    await button(page, 'Reintentar').click();
    return old;
  }],
  ['Hoy, after a tab that never came', async (page: Page) => {
    const tab = (name: string) => page.getByRole('navigation', { name: 'Salud' }).getByRole('link', { name });
    await page.goto('/app/health');
    // Somebody was there before, so the router goes there at once and waits for the page afterwards.
    await tab('Días').click();
    await expect(page.getByTestId('salud-days')).toBeVisible();
    await tab('Hoy').click();
    await expect(today(page)).toBeVisible();
    const old = await holdNext(page);
    await tab('Días').click();
    await expect.poll(old.count).toBe(1);
    await expect(page).toHaveURL(/\/dias$/);
    await healthLink(page).click();
    await fillLink(page).click();
    return old;
  }],
] as const) {
  test(`a read that somebody gave up takes nothing from the form that opens after it: from ${name}`, async ({ page }) => {
    await page.clock.install({ time: new Date() });
    const run = newRun();
    await signIn(page, 'care', run);
    const loads = loadsOf(page);
    const old = await go(page, run);
    await fillTab(page, 'Presión').click();
    await weight(page).fill('70,1');
    const before = loads.length;
    await old.breakOff();
    await page.waitForTimeout(1_500);
    expect(loads.slice(before)).toEqual([]);
    await expect(weight(page)).toHaveValue('70,1');
    // The form has a document of its own, and was not loaded again and again.
    expect(loads.slice(1).map((url) => new URL(url).pathname)).toEqual(['/app/health/llenar']);
  });
}

/** The next request of the router gets the head of an answer from a server that says nothing more, until it is broken off. */
async function beginNext(page: Page) {
  const answers: ServerResponse[] = [];
  const server = createServer((_asked, answer) => {
    answer.writeHead(200, { 'content-type': 'text/x-component' });
    answer.flushHeaders();
    answers.push(answer);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  let isBegun = false;
  await page.route(/\/app\/health/, async (route) => {
    const headers = route.request().headers();
    if (isBegun || !('rsc' in headers) || 'next-router-prefetch' in headers) return route.fallback();
    isBegun = true;
    return route.continue({ url });
  });
  return {
    count: () => answers.length,
    breakOff: async () => {
      answers[0].destroy();
      server.close();
    },
  };
}

test('a read whose answer breaks off after its first line takes nothing from the form that opens after it', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await expect(today(page)).toBeVisible();
  const old = await giveUpOne(page, 'salud-today', beginNext);
  const loads = loadsOf(page);
  await fillLink(page).click();
  await fillTab(page, 'Presión').click();
  await weight(page).fill('70,1');
  const before = loads.length;
  await old.breakOff();
  await page.waitForTimeout(1_500);
  expect(loads.slice(before)).toEqual([]);
  await expect(weight(page)).toHaveValue('70,1');
  expect(loads.map((url) => new URL(url).pathname)).toEqual(['/app/health/llenar']);
});

test('the document of the form does not come: that is said after a while, and "Reintentar" leads to the form', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await expect(today(page)).toBeVisible();
  await giveUpOne(page, 'salud-today');
  // Twice the load is stopped. The page hears as little of that as of one that hangs, and while one hangs Chromium
  // lets no test look at the page.
  let asked = 0;
  await page.route(/\/app\/health\/llenar/, (route) => {
    if (!route.request().isNavigationRequest()) return route.fallback();
    asked += 1;
    return asked > 2 ? route.fallback() : route.abort('aborted');
  });
  const unanswered = page.getByRole('alert').filter({ hasText: 'Olin no responde. Revisa la conexión y toca Reintentar.' });
  await fillLink(page).click();
  for (const times of [1, 2]) {
    await expect.poll(() => asked).toBe(times);
    await page.clock.fastForward(15_000);
    await expect(today(page)).toContainText('Cargando Salud…');
    await expect(unanswered).toHaveCount(0);
    await page.clock.fastForward(11_000);
    await expect(unanswered).toBeVisible();
    await expect(today(page)).toHaveCount(0);
    await expectFitsPhone(page);
    await button(page, 'Reintentar').click();
  }
  await fillTab(page, 'Presión').click();
  await weight(page).fill('70,1');
  await expect(unanswered).toHaveCount(0);
});

for (const [name, write] of [
  ['a question', async (page: Page) => {
    await page.getByRole('navigation', { name: 'Salud' }).getByRole('link', { name: 'Entender' }).click();
    await page.getByRole('tab', { name: 'Preguntas' }).click();
    await button(page, 'Anotar una pregunta').click();
    return page.getByLabel('Tu pregunta');
  }],
  ['the day, back in the form', async (page: Page) => {
    await fillLink(page).click();
    await fillTab(page, 'Presión').click();
    return weight(page);
  }],
] as const) {
  test(`whoever leaves the form that waits for its document by the bar and writes ${name} keeps it when that document comes`, async ({ page }) => {
    await page.clock.install({ time: new Date() });
    await signIn(page, 'care', newRun());
    await page.goto('/app/health');
    await expect(today(page)).toBeVisible();
    await giveUpOne(page, 'salud-today');
    const late: Route[] = [];
    await page.route(/\/app\/health\/llenar/, (route) => {
      if (!route.request().isNavigationRequest()) return route.fallback();
      late.push(route);
    });
    // While a document is on its way Chromium lets no test reach the page, so the page itself taps, a second after it
    // has asked for the document.
    await page.evaluate(() => {
      const { navigation } = window as unknown as { navigation: EventTarget };
      navigation.addEventListener('navigate', (event) => {
        if ((event as Event & { navigationType: string }).navigationType !== 'reload') return;
        setTimeout(() => document.querySelector<HTMLElement>('a[aria-current="location"]')!.click(), 1_000);
      });
    });
    await fillLink(page).click();
    await expect.poll(() => late.length).toBe(1);
    await expect(today(page).getByRole('link', { name: 'Llenar el día' })).toBeVisible();
    const field = await write(page);
    await field.fill('70,1');
    const loads = loadsOf(page);
    await late[0].fallback().catch(() => {});
    await page.waitForTimeout(1_500);
    await expect(field).toHaveValue('70,1');
    expect(loads).toEqual([]);
    expect(late).toHaveLength(1);
  });
}

test('the request that brought the form does not count, also while its answer has no end', async ({ page }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await expect(today(page)).toBeVisible();
  // The real answer, from a server that then never ends it.
  const open: ServerResponse[] = [];
  const server = createServer((_asked, answer) => {
    open.push(answer);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  await page.route(/\/app\/health\/llenar/, async (route) => {
    const headers = route.request().headers();
    if (open.length > 0 || !('rsc' in headers) || 'next-router-prefetch' in headers) return route.fallback();
    const real = await route.fetch();
    await route.continue({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` });
    await expect.poll(() => open.length).toBe(1);
    open[0].writeHead(200, { 'content-type': 'text/x-component' });
    open[0].write(await real.body());
  });
  const loads = loadsOf(page);
  await fillLink(page).click();
  await expect(page.getByTestId('fill')).toBeVisible();
  await page.waitForTimeout(1_000);
  await expect(page.getByTestId('fill')).toBeVisible();
  expect(open).toHaveLength(1);
  expect(loads).toEqual([]);
  open[0].destroy();
  server.close();
});

test('without such a request the form opens as every page does, without a new document', async ({ page }) => {
  const isRead = (request: Request) => {
    const headers = request.headers();
    return new URL(request.url()).pathname === '/app/health' && 'rsc' in headers && !('next-router-prefetch' in headers);
  };
  /** Hoy is read again, to the last byte of the answer: until then it is such a request.
   *  Chromium reports the end of a router request as failed, although its whole answer is there. */
  const readAfter = async (step: () => Promise<unknown>) => {
    const end = Promise.race([page.waitForEvent('requestfinished', isRead), page.waitForEvent('requestfailed', isRead)]);
    await step();
    await end;
    await expect(today(page)).toBeVisible();
  };
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await expect(today(page)).toBeVisible();
  await readAfter(() => comeBack(page));
  const loads = loadsOf(page);
  await fillLink(page).click();
  await expect(page.getByTestId('fill')).toBeVisible();
  await readAfter(() => page.goBack());
  await page.goForward();
  await expect(page.getByTestId('fill')).toBeVisible();
  expect(loads).toEqual([]);
});

test('another day that never comes: nobody fills the one that is on its way out', async ({ page }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health/llenar?tab=PRESSURE');
  await expect(weight(page)).toBeVisible();
  const old = await holdNext(page);
  await page.getByLabel('Día', { exact: true }).selectOption('yesterday');
  await expect.poll(old.count).toBe(1);
  await expect(today(page)).toContainText('Cargando Salud…');
  await expect(weight(page)).toHaveCount(0);
  await old.breakOff();
  await expect(page).toHaveURL(new RegExp(`dia=${fixtureDay(-1)}$`));
  await expect(page.getByTestId('fill')).toBeVisible();
});

test('with something entered nothing asks the router for a page', async ({ page }) => {
  await openFill(page);
  const asked: string[] = [];
  page.on('request', (request) => {
    const headers = request.headers();
    if ('rsc' in headers && !('next-router-prefetch' in headers)) asked.push(request.url());
  });
  const sent = await meetReads(page, breaksOff, (route) => route.continue(), breaksOff);
  for (const reads of [1, 2, 3, 4]) {
    await comeBack(page);
    await expect.poll(() => sent.length).toBe(reads);
    await fillTab(page, reads % 2 ? 'Agua' : 'Presión').click();
  }
  await expect(note(page)).toHaveCount(0);
  await expect(weight(page)).toHaveValue('70,1');
  expect(asked).toEqual([]);
});

// ------------------------------------------------------------------ one read at a time

test('somebody comes back twice to a form while its day is read: what was entered stays', async ({ page }) => {
  await openFill(page);
  await fillTab(page, 'Agua').click();
  const loads = loadsOf(page);
  const reads = await holdReads(page, DAY_READS);
  await comeBack(page);
  await expect.poll(reads.count).toBe(1);
  await comeBack(page);
  await page.waitForTimeout(500);
  const atOnce = reads.count();
  reads.letGo();
  await page.waitForTimeout(3_000);
  expect(loads).toEqual([]);
  await expect(fillTab(page, 'Agua')).toHaveAttribute('aria-selected', 'true');
  await fillTab(page, 'Presión').click();
  await expect(page.getByLabel('Peso')).toHaveValue('70,1');
  // The second one is read all the same: somebody else may have saved the day before it.
  expect({ atOnce, inAll: reads.count() }).toEqual({ atOnce: 1, inAll: 2 });
});

test('a tab of the form opens at once while its day is read', async ({ page }) => {
  await openFill(page);
  const reads = await holdReads(page, DAY_READS);
  await comeBack(page);
  await expect.poll(reads.count).toBe(1);
  const soon = { timeout: 2_000 };
  await fillTab(page, 'Agua').click();
  await expect(fillTab(page, 'Agua')).toHaveAttribute('aria-selected', 'true', soon);
  await page.goBack();
  await expect(fillTab(page, 'Pastillas')).toHaveAttribute('aria-selected', 'true', soon);
  await fillTab(page, 'Presión').click();
  await expect(page.getByLabel('Peso')).toHaveValue('70,1', soon);
  // The day comes, and the tab stays: here, in the address and for Back.
  reads.letGo();
  await page.waitForTimeout(1_500);
  await expect(page).toHaveURL(/tab=PRESSURE/);
  await expect(page.getByLabel('Peso')).toHaveValue('70,1');
  await page.goBack();
  await expect(fillTab(page, 'Pastillas')).toHaveAttribute('aria-selected', 'true');
});

test('Entender after Back from another page: two reads that somebody asks for come one after the other', async ({ page }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health/entender');
  await page.getByRole('tab', { name: 'Preguntas' }).click();
  await page.getByRole('navigation', { name: 'Salud' }).getByRole('link', { name: 'Hoy' }).click();
  await expect(page.getByTestId('salud-today')).toBeVisible();
  const loads = loadsOf(page);
  const reads = await holdReads(page, /\/health\/entender/);
  // Back brings the page as it was, and it is read again.
  await page.goBack();
  await expect.poll(reads.count).toBe(1);
  await comeBack(page);
  await page.waitForTimeout(500);
  const atOnce = reads.count();
  reads.letGo();
  await expect.poll(reads.count).toBe(2);
  await page.waitForTimeout(1_000);
  expect(loads).toEqual([]);
  expect({ atOnce, inAll: reads.count() }).toEqual({ atOnce: 1, inAll: 2 });
  await expect(page.getByRole('tab', { name: 'Preguntas' })).toHaveAttribute('aria-selected', 'true');
});

for (const [name, path, title] of [['Exámenes', '/app/health/examenes', 'salud-labs'], ['the day form', '/app/health/llenar', 'fill']] as const) {
  test(`a read of ${name} that never comes is said, and can be asked for again`, async ({ page }) => {
    await page.clock.install({ time: new Date() });
    await signIn(page, 'care', newRun());
    await page.goto(path);
    await expect(page.getByTestId(title)).toBeVisible();
    const reads = await holdReads(page, /\/health\//);
    await comeBack(page);
    await expect.poll(reads.count).toBe(1);
    await expect(page.getByTestId(title)).toHaveCount(0);
    await page.clock.fastForward(26_000);
    // Never the page of before as if it were the one of now.
    await expect(page.getByTestId(title)).toHaveCount(0);
    await page.getByRole('button', { name: 'Reintentar' }).click();
    await expect.poll(reads.count).toBe(2);
    reads.letGo();
    await expect(page.getByTestId(title)).toBeVisible();
  });
}

for (const [name, path, isOpen, ask] of [
  ['Exámenes', '/app/health/examenes?examen=POTASSIUM', (page: Page) => page.getByRole('tab', { name: 'mmol/L' }).click(), (page: Page) => actualizar(page).click()],
  ['the profile', '/app/health/perfil', async () => {}, comeBack],
] as const) {
  test(`two reads of ${name} are never on their way at a time`, async ({ page }) => {
    await signIn(page, 'twounits', newRun());
    await page.goto(path);
    await expect(page.locator('main')).toContainText('Salud');
    await isOpen(page);
    const loads = loadsOf(page);
    const reads = await holdReads(page, /\/health\//);
    await ask(page);
    await expect.poll(reads.count).toBe(1);
    await comeBack(page);
    await page.waitForTimeout(500);
    const atOnce = reads.count();
    reads.letGo();
    await expect.poll(reads.count).toBe(2);
    await page.waitForTimeout(1_000);
    expect(loads).toEqual([]);
    expect({ atOnce, inAll: reads.count() }).toEqual({ atOnce: 1, inAll: 2 });
  });
}

test('whoever asks at the very moment a read is given up still waits for the turn of the next one', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  await signIn(page, 'care', newRun());
  await page.goto('/app/health/examenes');
  await expect(page.getByTestId('salud-labs')).toBeVisible();
  const loads = loadsOf(page);
  const reads = await holdReads(page, /\/health\/examenes/);
  await actualizar(page).click();
  await expect.poll(reads.count).toBe(1);
  // The button is free again in the document before React has seen to what follows from it: the tap is between the two.
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('button')].find((one) => one.textContent?.includes('Actualizando'))!;
    new MutationObserver((_, observer) => {
      if (button.disabled) return;
      observer.disconnect();
      button.click();
    }).observe(button, { attributes: true });
  });
  await page.clock.fastForward(26_000);
  await expect.poll(reads.count).toBe(2);
  await comeBack(page);
  await page.waitForTimeout(500);
  const atOnce = reads.count();
  reads.letGo();
  await expect.poll(reads.count).toBe(3);
  await expect(page.getByTestId('salud-labs')).toBeVisible();
  expect({ atOnce, loads }).toEqual({ atOnce: 2, loads: [] });
});

test('"Actualizar" says that a read was late, beside the time of the page that is still there', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await expect(page.getByTestId('salud-today')).toBeVisible();
  const words = (await actualizar(page).locator('span').first().textContent())!;
  const reads = await holdReads(page, /\/health/);
  await actualizar(page).click();
  await expect.poll(reads.count).toBe(1);
  await page.clock.fastForward(26_000);
  await expect(actualizar(page)).toContainText(`No se actualizó. ${words}`);
  await expectFitsPhone(page);
  await actualizar(page).click();
  reads.letGo();
  await expect(actualizar(page)).toBeEnabled();
  await expect(actualizar(page)).not.toContainText('No se actualizó');
});

test('a read for somebody else that never comes can be asked for again, also where a return reads nothing', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  const run = newRun();
  await signIn(page, 'care', run);
  await page.goto('/app/health/perfil');
  const choice = page.getByRole('heading', { name: 'Perfil', exact: true });
  await expect(choice).toBeVisible();
  // Another one of the family takes the phone.
  await signIn(page, 'care', run, '-other-viewer');
  const reads = await holdReads(page, /\/health\/perfil/);
  await comeBack(page);
  await expect.poll(reads.count).toBe(1);
  await page.clock.fastForward(26_000);
  await expect(choice).toHaveCount(0);
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect.poll(reads.count).toBe(2);
  reads.letGo();
  await expect(choice).toBeVisible();
});
