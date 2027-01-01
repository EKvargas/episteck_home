import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';

async function authenticate(page: Page, value = 'authenticated') {
  await page.context().addCookies([{
    name: 'episteck_home_session', value,
    url: 'http://127.0.0.1:3322', httpOnly: true, sameSite: 'Lax',
  }]);
}

test('a care Person survives refresh and child navigation after validation', async ({ page }) => {
  await authenticate(page);
  await page.goto('/app?person=PSN-00007');
  await expect(page.getByRole('tab', { name: /Synthetic Care Context/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('tab', { name: /Synthetic Care Context/ })).toBeVisible();
  await page.getByRole('link', { name: 'Nutrición', exact: true }).first().click();
  await expect(page).toHaveURL(/\/app\/nutrition\/hoy\?person=PSN-00007$/);
  await expect(page.getByRole('tab', { name: /Synthetic Care Context/ })).toBeVisible();
});

test('stale and malformed Person URLs canonicalize to self with a notice', async ({ page }) => {
  await authenticate(page);
  for (const person of ['PSN-00999', 'CIR-00001', 'broken']) {
    await page.goto(`/app?person=${person}`);
    await expect(page).toHaveURL(/\/app\/?\?person=PSN-00001$/);
    await expect(page.getByRole('status').filter({ hasText: 'Context changed' })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Synthetic Viewer/ })).toBeVisible();
  }
});

test('two tabs keep separate URL selections and actor query noise has no effect', async ({ page, context }) => {
  await authenticate(page);
  const second = await context.newPage();
  await page.goto('/app?person=PSN-00001');
  await second.goto('/app?person=PSN-00007&actorPersonId=PSN-00999');
  await expect(page.getByRole('tab', { name: /Synthetic Viewer/ })).toBeVisible();
  await expect(second.getByRole('tab', { name: /Synthetic Care Context/ })).toBeVisible();
  await expect(second.getByRole('heading', { name: 'Good afternoon, Synthetic Viewer' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('tab', { name: /Synthetic Viewer/ })).toBeVisible();
  await expect(second.getByRole('tab', { name: /Synthetic Care Context/ })).toBeVisible();
});

test('Person selection changes no browser persistence or BFF session cookie', async ({ page }) => {
  const run = randomUUID().replace(/-/g, '');
  const session = `authenticated-run${run}`;
  await authenticate(page, session);
  await page.goto('/app');
  await expect(page.getByRole('tab', { name: /Synthetic Viewer/ })).toBeVisible();
  const before = await page.evaluate(() => ({
    local: { ...localStorage }, session: { ...sessionStorage },
    cookie: document.cookie,
  }));
  await page.getByRole('tab', { name: /Synthetic Care Context/ }).click();
  await expect(page.getByRole('tab', { name: /Synthetic Care Context/ })).toBeVisible();
  const after = await page.evaluate(() => ({
    local: { ...localStorage }, session: { ...sessionStorage },
    cookie: document.cookie,
  }));
  expect(after).toEqual(before);
  const forwarded = await page.request.get(`http://127.0.0.1:3323/__test/last-cookie/${run}`).then((response) => response.json());
  expect(forwarded.cookie).toBe(`episteck_home_session=${session}`);
});

test('an open tab clears an obsolete subject when focus revalidates its session', async ({ page }) => {
  await authenticate(page);
  await page.goto('/app?person=PSN-00007');
  await expect(page.getByRole('tab', { name: /Synthetic Care Context/ })).toBeVisible();
  await page.context().addCookies([{
    name: 'episteck_home_session', value: 'authenticated-self-only',
    url: 'http://127.0.0.1:3322', httpOnly: true, sameSite: 'Lax',
  }]);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page).toHaveURL(/\/app\/?\?person=PSN-00001$/);
  await expect(page.getByRole('status').filter({ hasText: 'Context changed' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /Synthetic Care Context/ })).toHaveCount(0);
});

/** What a phone does when its owner comes back from a call: it tells the page twice. */
const comeBack = (page: Page) => page.evaluate(() => {
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  window.dispatchEvent(new Event('focus'));
});

/** Holds the check of the session until the returned function lets it go. */
async function holdContextCheck(page: Page) {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  await page.route('**/app/api/context', async (route) => {
    await held;
    await route.continue().catch(() => {}); // the first of two checks was given up
  });
  return letGo;
}

/** Records every state of the page in which `text` can be read. */
async function watchFor(page: Page, text: string) {
  await page.evaluate((wanted) => {
    const seen = window as typeof window & { __read: number };
    seen.__read = 0;
    const look = () => { if (document.body.innerText.includes(wanted)) { seen.__read += 1; console.log(`could read: ${wanted}`); } };
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  }, text);
  return () => page.evaluate(() => (window as typeof window & { __read: number }).__read);
}

test('what somebody was writing survives going away and coming back, and cannot be read meanwhile', async ({ page }) => {
  await authenticate(page);
  await page.goto('/app/ask');
  const box = page.getByRole('textbox');
  await box.fill('a sentence that is half');
  const letGo = await holdContextCheck(page);
  await comeBack(page);
  await expect(page.getByRole('status').filter({ hasText: 'Loading context' })).toBeVisible();
  await expect(box).toHaveCount(0); // not for a screen reader either
  expect(await page.evaluate(() => document.body.innerText.trim())).toBe('Loading context…');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');

  letGo();
  await expect(box).toHaveValue('a sentence that is half');
  await comeBack(page);
  await expect(box).toHaveValue('a sentence that is half');
});

test('coming back as somebody else reads the page again and never shows the one of before', async ({ page }) => {
  await authenticate(page, 'authenticated-nutr-today-two-subjects-runcomingback');
  await page.goto('/app/nutrition/hoy');
  const diary = page.getByTestId('today-panel');
  await expect(diary).toContainText('17 de 50 g');
  await authenticate(page, 'authenticated-other-viewer-nutr-today-two-subjects-runcomingback');
  const timesRead = await watchFor(page, '17 de 50 g');
  const letGo = await holdContextCheck(page);
  await comeBack(page);
  await expect(page.getByRole('status').filter({ hasText: 'Loading context' })).toBeVisible();
  const before = await timesRead();
  letGo();
  await expect(diary).toContainText('No tienes acceso a este diario.');
  expect(await timesRead()).toBe(before);
});

test('coming back after the session ended goes to the login and never shows the page again', async ({ page }) => {
  await authenticate(page);
  await page.goto('/app/ask');
  await page.getByRole('textbox').fill('a sentence that is half');
  await page.context().clearCookies();
  const read: string[] = [];
  page.on('console', (message) => { if (message.text().startsWith('could read')) read.push(message.text()); });
  await page.route('**/login', (route) => route.fulfill({ body: 'the login' }));
  const letGo = await holdContextCheck(page);
  await comeBack(page);
  await expect(page.getByRole('status').filter({ hasText: 'Loading context' })).toBeVisible();
  await watchFor(page, 'Olin');
  letGo();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator('body')).toHaveText('the login');
  expect(read).toEqual([]);
});

test('coming back when nobody can say who is there shows that, and not the page', async ({ page }) => {
  await authenticate(page);
  await page.goto('/app/ask');
  await expect(page.getByRole('textbox')).toBeVisible();
  await page.route('**/app/api/context', (route) => route.fulfill({ status: 503, json: { error: 'SERVICE_UNAVAILABLE' } }));
  await comeBack(page);
  await expect(page.getByRole('status').filter({ hasText: 'Loading context' })).toHaveCount(0);
  await expect(page.getByPlaceholder('Ask Olin anything')).toBeHidden();
});

const retry = (page: Page) => page.getByRole('button', { name: 'Reintentar' });

for (const what of ['no network', '503'] as const) {
  test(`coming back with ${what} keeps the page behind an error, and trying again brings it back`, async ({ page, context }) => {
    await authenticate(page);
    await page.goto('/app/ask');
    const box = page.getByRole('textbox');
    await box.fill('a sentence that is half');
    const failing = (route: Route) => route.fulfill({ status: 503, json: { error: 'SERVICE_UNAVAILABLE' } });
    if (what === '503') await page.route('**/app/api/context', failing);
    else await context.setOffline(true);
    await comeBack(page);
    await expect(retry(page)).toBeVisible();
    // Nothing of the page behind it: not to the eye, not to a screen reader, not to the keyboard.
    await expect(box).toHaveCount(0);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    expect(await page.evaluate(() => document.body.innerText.trim().split(/\n+/))).toEqual([
      'Olin no responde. Revisa la conexión y toca Reintentar.', 'Lo que estabas haciendo sigue aquí.', 'Reintentar',
    ]);
    for (let step = 0; step < 4; step += 1) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.closest('[inert]') === null)).toBe(true);
    }

    // Tried again too early, it says so again and still has everything.
    await retry(page).click();
    await expect(retry(page)).toBeVisible();
    await page.unroute('**/app/api/context', failing);
    await context.setOffline(false);
    await retry(page).click();
    await expect(box).toHaveValue('a sentence that is half');
    await expect(retry(page)).toHaveCount(0);
  });
}

test('a check of the session without an answer ends after ten seconds', async ({ page }) => {
  await page.clock.install();
  await authenticate(page);
  await page.goto('/app/ask');
  await page.getByRole('textbox').fill('a sentence that is half');
  const letGo = await holdContextCheck(page);
  await comeBack(page);
  await expect(page.getByRole('status').filter({ hasText: 'Loading context' })).toBeVisible();
  await page.clock.fastForward(9_000);
  await expect(retry(page)).toHaveCount(0);
  await page.clock.fastForward(1_500);
  await expect(retry(page)).toBeVisible();
  letGo();
  await retry(page).click();
  await expect(page.getByRole('textbox')).toHaveValue('a sentence that is half');
});

test('without a network and then as somebody else, the page of before is never shown', async ({ page, context }) => {
  await authenticate(page, 'authenticated-nutr-today-two-subjects-runofflinethenother');
  await page.goto('/app/nutrition/hoy');
  const diary = page.getByTestId('today-panel');
  await expect(diary).toContainText('17 de 50 g');
  await context.setOffline(true);
  await comeBack(page);
  await expect(retry(page)).toBeVisible();
  const timesRead = await watchFor(page, '17 de 50 g');
  await authenticate(page, 'authenticated-other-viewer-nutr-today-two-subjects-runofflinethenother');
  await context.setOffline(false);
  await retry(page).click();
  await expect(diary).toContainText('No tienes acceso a este diario.');
  expect(await timesRead()).toBe(0);
});

test('without a network and then as somebody else, nothing that was being written is left', async ({ page, context }) => {
  await authenticate(page);
  await page.goto('/app/ask?person=PSN-00007');
  await page.getByRole('textbox').fill('a sentence that is half');
  await context.setOffline(true);
  await comeBack(page);
  await expect(retry(page)).toBeVisible();
  // Both may see the same person, so only who is signed in tells them apart.
  await authenticate(page, 'authenticated-other-viewer');
  await context.setOffline(false);
  await retry(page).click();
  await expect(page.getByRole('textbox')).toHaveValue('');
});

test('without a network and then without a session it goes to the login', async ({ page, context }) => {
  await authenticate(page);
  await page.goto('/app/ask');
  await page.getByRole('textbox').fill('a sentence that is half');
  await context.setOffline(true);
  await comeBack(page);
  await expect(retry(page)).toBeVisible();
  await page.context().clearCookies();
  await page.route('**/login', (route) => route.fulfill({ body: 'the login' }));
  await context.setOffline(false);
  await retry(page).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator('body')).toHaveText('the login');
});

test('structured context requests reject actor fields', async ({ page }) => {
  await authenticate(page);
  const response = await page.request.post('/app/api/context', {
    data: { person: ['PSN-00001'], actorPersonId: 'PSN-00999' },
  });
  expect(response.status()).toBe(400);
  expect(await response.text()).not.toContain('PSN-00001');
});

test('a subject is carried through an internal detail link', async ({ page }) => {
  await authenticate(page);
  await page.goto('/app?person=PSN-00007');
  await page.getByRole('link', { name: 'Abrir diario de nutrición' }).click();
  await expect(page).toHaveURL(/\/app\/nutrition\/hoy\?person=PSN-00007$/);
});

test('browser Back during a pending selection restores the previous Person', async ({ page }) => {
  await authenticate(page);
  await page.goto('/app?person=PSN-00001');
  await expect(page.getByRole('tab', { name: /Synthetic Viewer/ })).toBeVisible();
  await page.route('**/app/api/context', async (route) => {
    const body = route.request().postDataJSON();
    if (body.person?.[0] === 'PSN-00007') await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.getByRole('tab', { name: /Synthetic Care Context/ }).click();
  await expect(page).toHaveURL(/person=PSN-00007$/);
  await page.goBack();
  await expect(page).toHaveURL(/person=PSN-00001$/);
  await expect(page.getByRole('tab', { name: /Synthetic Viewer/ })).toBeVisible();
});

test('changing the Home context clears the previous diary and runs the new access check', async ({ page }) => {
  await page.context().addCookies([{
    name: 'episteck_home_session', value: 'authenticated-nutr-today-two-subjects-runcontextswapping',
    url: 'http://127.0.0.1:3322', httpOnly: true, sameSite: 'Lax',
  }]);
  await page.goto('/app');
  const diary = page.getByTestId('today-panel');
  const sugars = diary.locator('[data-code="free_sugars_g"]');
  await expect(sugars).toContainText('17 de 50 g');
  await page.getByRole('tab', { name: /Synthetic Care Context/ }).click();
  await expect(page).toHaveURL(/\/app\/?\?person=PSN-00007$/);
  await expect(diary).toContainText('No tienes acceso a este diario.');
  await expect(diary).not.toContainText('17 de 50 g');
  await expect(page.getByText('Telegram usa tu propio diario.')).toBeVisible();
  await expect(page.getByText('Registrar una comida', { exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: /Synthetic Viewer/ }).click();
  await expect(page).toHaveURL(/\/app\/?\?person=PSN-00001$/);
  await expect(sugars).toContainText('17 de 50 g');
});

test('context route rejects unavailable bootstrap without mock identity', async ({ request }) => {
  const response = await request.post('/app/api/context', { data: { person: ['PSN-00001'] } });
  expect(response.status()).toBe(401);
  expect(await response.text()).not.toContain('Synthetic Viewer');
});

test('Person navigation keeps no-referrer and no-store response headers', async ({ page }) => {
  await authenticate(page);
  const response = await page.goto('/app?person=PSN-00007');
  expect(response?.headers()['referrer-policy']).toBe('no-referrer');
  const contextResponse = await page.request.post('/app/api/context', { data: { person: ['PSN-00007'] } });
  expect(contextResponse.headers()['cache-control']).toBe('no-store');
  expect(contextResponse.headers()['referrer-policy']).toBe('no-referrer');
});
