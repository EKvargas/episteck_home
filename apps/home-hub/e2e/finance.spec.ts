import { expect, test, type APIRequestContext, type CDPSession, type Locator, type Page } from '@playwright/test';
import { BFF, captureHubBodies, expectNoSecrets, expectTouchTarget, HUB, newRun, signIn } from './nutrition-support';

const FINANCE = 'http://127.0.0.1:9941';
const PHONE = { width: 390, height: 844 };
const THEMES = ['warm-household', 'ambient-future', 'premium-hardware', 'editorial-ledger', 'colorful-canvas', 'organic-calm'];
const TABS = ['Resumen', 'Deudas', 'Potes', 'Gastos', 'Cuentas'];
const MENU = ['Inicio', 'Finanzas', 'Memoria', 'Nutrición', 'Salud', 'Ajustes'];
/** A read is one mint and one GET of the dashboard, with neither a person nor the session cookie in it. */
const READ = { method: 'GET', path: '/dashboard', hasCookie: false };
const reads = (count: number) => ({ mints: count, calls: Array(count).fill(READ), withoutDelegation: 0 });
/** Figures and names of `fullDashboard()`, as the page writes them and as they travel in the payload. */
const PRIVATE = ['7.142', '714182', '431000', 'Banco Uno', 'Familiar A', 'Fondo F', 'Pote P', 'Socio'];

const finance = (page: Page) => page.getByTestId('finance-tabs');
const state = (page: Page) => page.getByTestId('finance-state');
const tab = (page: Page, name: string) => page.getByRole('tablist', { name: 'Finanzas' }).getByRole('tab', { name, exact: true });
const panel = (page: Page, name: string) => page.getByRole('tabpanel', { name, exact: true });
/** The menu of the phone; on a wide screen it is there but hidden. */
const bottomNav = (page: Page) => page.locator('nav').filter({ has: page.getByRole('link', { name: 'Inicio', exact: true, includeHidden: true }) });
const chart = (within: Locator) => within.locator('svg[role="img"]');
const valueBox = (page: Page) => finance(page).locator('[class*="valueBox"]');

/** What the fake BFF and the fake Finance service saw for one run. */
async function asked(request: APIRequestContext, run: string) {
  const mints = (await (await request.get(`${BFF}/__test/mints/${run}`)).json()).count as number;
  const { calls, withoutDelegation } = await (await request.get(`${FINANCE}/__test/calls/${run}`)).json() as { calls: unknown[]; withoutDelegation: number };
  return { mints, calls, withoutDelegation };
}

/** Opens the page and waits until nothing is on its way any more. */
async function open(page: Page, scenario: string, path = '/app/finance', run = newRun()) {
  await signIn(page, scenario, run);
  const response = await page.goto(path);
  await expect(finance(page).or(state(page).filter({ hasNot: page.locator('[aria-busy]') }))).toBeVisible();
  await page.waitForLoadState('networkidle');
  return { run, response };
}

/** Every request the page starts from now on, to any address. */
function requestsFromNow(page: Page) {
  const urls: string[] = [];
  page.on('request', (request) => urls.push(`${request.method()} ${request.url()}`));
  return urls;
}

const scrollsSideways = (page: Page) => page.evaluate(() => {
  const { scrollWidth, clientWidth } = document.documentElement;
  return scrollWidth > clientWidth || document.body.scrollWidth > clientWidth;
});

test('one mint, one GET; switching tabs and periods makes no request', async ({ page, request }) => {
  const { run } = await open(page, 'fin-full');
  await expect(panel(page, 'Resumen')).toContainText('≈ 7.142 €');
  await expect(finance(page)).toHaveAttribute('lang', 'es');
  await expect(page.getByRole('note', { name: 'Demo mock data' })).toHaveCount(0);
  expect(await asked(request, run)).toEqual(reads(1));

  const requests = requestsFromNow(page);
  for (const name of TABS) {
    await tab(page, name).click();
    await expect(panel(page, name)).toBeVisible();
    await expect(page.getByRole('tabpanel')).toHaveCount(1);
  }
  await page.getByRole('button', { name: 'Todo', exact: true }).click();
  await page.getByRole('button', { name: '1 mes', exact: true }).click();
  await tab(page, 'Gastos').click();
  for (const name of ['Mes pasado', '3 meses', 'Este mes']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
  }
  await page.getByRole('button', { name: '3 meses', exact: true }).click();

  // Back and Forward between tabs are tab changes too: nothing is asked and the chosen period stays.
  await page.goBack();
  await expect(panel(page, 'Cuentas')).toBeVisible();
  await page.goBack();
  await expect(panel(page, 'Gastos')).toBeVisible();
  await page.goForward();
  await page.goForward();
  await expect(panel(page, 'Gastos')).toBeVisible();
  await expect(page.getByRole('button', { name: '3 meses', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await page.waitForTimeout(500);
  expect(requests).toEqual([]);
  expect(await asked(request, run)).toEqual(reads(1));
});

test('?tab=deudas opens there, Back returns, reload stays', async ({ page }) => {
  await open(page, 'fin-full', '/app/finance?tab=deudas');
  await expect(tab(page, 'Deudas')).toHaveAttribute('aria-selected', 'true');
  await expect(panel(page, 'Deudas')).toContainText('Te deben');

  await tab(page, 'Potes').click();
  await expect(page).toHaveURL(/\/app\/finance\?tab=potes$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/finance\?tab=deudas$/);
  await expect(panel(page, 'Deudas')).toBeVisible();
  await page.goForward();
  await expect(panel(page, 'Potes')).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(/\/app\/finance\?tab=potes$/);
  await expect(panel(page, 'Potes')).toBeVisible();

  await page.goto('/app/finance?tab=nada');
  await expect(panel(page, 'Resumen')).toBeVisible();
});

test('someone who is not the owner sees "Sin acceso", no figure in the HTML and no menu entry', async ({ page, request }) => {
  const run = newRun();
  const cookie = await signIn(page, 'fin-full', run, '-other-viewer');
  const bodies = await captureHubBodies(page);
  // The owner is somebody this viewer may select, so that address is a valid one for them.
  for (const path of ['/app/finance', '/app/finance?person=PSN-00001', '/app/finance?tab=cuentas&person=PSN-00001', '/app/finance/?person=PSN-00001&person=PSN-00007']) {
    await page.goto(path);
    await expect(state(page)).toHaveAttribute('data-kind', 'DENIED');
    await expect(state(page)).toContainText('Sin acceso');
    await expect(finance(page)).toHaveCount(0);
    await expect(page.getByText('Estas son tus finanzas')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Finanzas', includeHidden: true })).toHaveCount(0);
    await expect(bottomNav(page).getByRole('link', { includeHidden: true })).toHaveCount(5);
  }
  const rsc = await page.request.get('/app/finance?person=PSN-00001', { headers: { RSC: '1' } });
  expect(rsc.headers()['content-type']).toContain('text/x-component');
  const text = `${await bodies()}\n${await rsc.text()}`;
  expect(text).toContain('Sin acceso');
  for (const secret of PRIVATE) expect(text, secret).not.toContain(secret);
  expectNoSecrets(text, cookie);
  expect(await asked(request, run)).toEqual(reads(0));
});

test('the same scan does find the figures of the owner, and no secret beside them', async ({ page }) => {
  const cookie = await signIn(page, 'fin-full', newRun());
  const bodies = await captureHubBodies(page);
  await page.goto('/app/finance');
  await expect(finance(page)).toBeVisible();
  const text = await bodies();
  for (const known of ['714182', 'Banco Uno', 'Familiar A']) expect(text, known).toContain(known);
  expectNoSecrets(text, cookie);
});

/** Holds back what the browser asks of the Hub at `path` until `release`, and notes each request. */
async function hold(page: Page, path: string) {
  let release = () => {};
  const free = new Promise<void>((resolve) => { release = resolve; });
  const held: string[] = [];
  await page.route((url) => url.pathname === path, async (route) => {
    held.push(route.request().url());
    await free;
    await route.continue();
  });
  return { held, release };
}

/** The app comes back to the front, as after a visit to another tab or app, and the Hub has said who is there. */
async function comeBack(page: Page) {
  const checked = page.waitForResponse((response) => new URL(response.url()).pathname === '/app/api/context');
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  await checked;
}

/** Like `comeBack`, and from then on notes each of `words` that is in the document, on screen or not, even for a moment. */
const comeBackWatching = (page: Page, words: string[]) => page.evaluate((forbidden) => {
  const seen: string[] = [];
  Object.assign(window, { __seen: seen });
  new MutationObserver(() => {
    const body = document.body.cloneNode(true) as HTMLElement;
    // The first answer stays in the scripts that brought it; they are not part of what the page shows.
    body.querySelectorAll('script').forEach((script) => script.remove());
    for (const word of forbidden) if (body.textContent!.includes(word)) seen.push(word);
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
}, words);
const seenSince = (page: Page) => page.evaluate(() => (window as typeof window & { __seen?: string[] }).__seen);

for (const query of ['', '?person=PSN-00001']) {
  test(`when somebody else signs in, an open page${query && ` with ${query}`} never shows them the finances of the first`, async ({ page, request }) => {
    const { run } = await open(page, 'fin-full', `/app/finance${query}`);
    await expect(panel(page, 'Resumen')).toContainText('≈ 7.142 €');
    const other = newRun();
    await signIn(page, 'fin-full', other, '-other-viewer');
    const context = await hold(page, '/app/api/context');
    const answer = await hold(page, '/app/finance');

    await comeBackWatching(page, [...PRIVATE, 'Estas son tus finanzas']);
    await expect(page.getByText('Loading context…')).toBeVisible();
    context.release();
    // The Hub now knows who is there; the server has not decided again yet.
    await expect.poll(() => answer.held.length).toBe(1);
    await expect(state(page)).toHaveAttribute('data-kind', 'LOADING');
    await expect(finance(page)).toHaveCount(0);
    answer.release();

    await expect(state(page)).toHaveAttribute('data-kind', 'DENIED');
    await expect(state(page)).toContainText('Sin acceso');
    await expect(page.getByRole('link', { name: 'Finanzas', includeHidden: true })).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await seenSince(page)).toEqual([]);
    expect(answer.held).toHaveLength(1);
    expect(await asked(request, other)).toEqual(reads(0));
    expect(await asked(request, run)).toEqual(reads(1));
  });
}

test('Back from another page shows the owner the same finances without a new read, and nobody else anything', async ({ page, request }) => {
  const { run } = await open(page, 'fin-full');
  const sidebar = page.getByRole('complementary');
  const toHealth = async () => {
    await sidebar.getByRole('link', { name: 'Salud' }).click();
    await expect(page).toHaveURL(/\/app\/health\?person=PSN-00001$/);
    await expect(sidebar.getByRole('link', { name: 'Salud' })).toHaveAttribute('aria-current', 'page');
    await expect(finance(page)).toHaveCount(0);
  };
  await toHealth();
  await page.goBack();
  await expect(panel(page, 'Resumen')).toContainText('≈ 7.142 €');
  await page.waitForTimeout(500);
  expect(await asked(request, run)).toEqual(reads(1));

  await toHealth();
  const other = newRun();
  await signIn(page, 'fin-full', other, '-other-viewer');
  await comeBackWatching(page, [...PRIVATE, 'Estas son tus finanzas']);
  await page.goBack();
  await expect(state(page)).toHaveAttribute('data-kind', 'DENIED');
  expect(await seenSince(page)).toEqual([]);
  expect(await asked(request, other)).toEqual(reads(0));
  expect(await asked(request, run)).toEqual(reads(1));
});

test('when the owner signs in over a "Sin acceso", their finances come', async ({ page, request }) => {
  await signIn(page, 'fin-full', newRun(), '-other-viewer');
  await page.goto('/app/finance');
  await expect(state(page)).toHaveAttribute('data-kind', 'DENIED');
  const run = newRun();
  await signIn(page, 'fin-full', run);
  const answer = await hold(page, '/app/finance');
  await comeBackWatching(page, ['Sin acceso']);
  await expect.poll(() => answer.held.length).toBe(1);
  await expect(state(page)).toHaveAttribute('data-kind', 'LOADING');
  answer.release();
  await expect(panel(page, 'Resumen')).toContainText('≈ 7.142 €');
  expect(await seenSince(page)).toEqual([]);
  expect(await asked(request, run)).toEqual(reads(1));
});

test('if the server keeps answering for somebody else, it is asked once and nothing is shown', async ({ page, request }) => {
  await signIn(page, 'fin-full', newRun(), '-other-viewer');
  const theirs = await (await page.request.post('/app/api/context', { data: { person: [] } })).json();
  expect(theirs.bootstrap.viewer.personId).toBe('PSN-00007');
  const { run } = await open(page, 'fin-full');
  await page.route('**/app/api/context', (route) => route.fulfill({ json: theirs }));
  await comeBackWatching(page, PRIVATE);
  await expect.poll(async () => (await asked(request, run)).mints).toBe(2);
  await page.waitForTimeout(2_000);
  await expect(state(page)).toHaveAttribute('data-kind', 'LOADING');
  expect(await seenSince(page)).toEqual([]);
  expect(await asked(request, run)).toEqual(reads(2));
});

test('coming back after six minutes reads once more; after one minute it does not', async ({ page, request }) => {
  const start = Date.now();
  await page.clock.setSystemTime(start);
  const { run } = await open(page, 'fin-full');
  await signIn(page, 'fin-empty', run);

  await page.clock.setSystemTime(start + 60_000);
  await comeBack(page);
  await expect(panel(page, 'Resumen')).toContainText('≈ 7.142 €');
  await page.waitForTimeout(1_000);
  expect(await asked(request, run)).toEqual(reads(1));

  // Six minutes after the first look: the old figures stay until the new ones are there.
  const answer = await hold(page, '/app/finance');
  await page.clock.setSystemTime(start + 6 * 60_000);
  await comeBack(page);
  await expect.poll(() => answer.held.length).toBe(1);
  await expect(panel(page, 'Resumen')).toContainText('≈ 7.142 €');
  // And once more before the answer: it is already on its way.
  await comeBack(page);
  await expect(panel(page, 'Resumen')).toContainText('≈ 7.142 €');
  answer.release();
  await expect(panel(page, 'Resumen')).toContainText('≈ 1.000 €');
  await page.waitForTimeout(1_000);
  expect(await asked(request, run)).toEqual(reads(2));

  // The new figures are new: they get five minutes of their own.
  await page.clock.setSystemTime(start + 10 * 60_000);
  await comeBack(page);
  await expect(panel(page, 'Resumen')).toContainText('≈ 1.000 €');
  await page.waitForTimeout(1_000);
  expect(await asked(request, run)).toEqual(reads(2));
});

for (const [clock, time] of [['years behind', '2020-01-01T00:00:00Z'], ['years ahead', '2035-01-01T00:00:00Z']]) {
  test(`with a clock ${clock} the page is still read once, and once more after six minutes`, async ({ page, request }) => {
    await page.clock.setSystemTime(time);
    const { run } = await open(page, 'fin-full');
    await page.waitForTimeout(1_000);
    expect(await asked(request, run)).toEqual(reads(1));
    await page.clock.setSystemTime(Date.parse(time) + 6 * 60_000);
    await comeBack(page);
    await expect.poll(async () => (await asked(request, run)).mints).toBe(2);
    await page.waitForTimeout(1_000);
    expect(await asked(request, run)).toEqual(reads(2));
  });
}

test('with another person selected the page says these are your finances', async ({ page, request }) => {
  const sentence = 'Estas son tus finanzas, no las de Synthetic Care Context.';
  await page.setViewportSize(PHONE);
  const { run } = await open(page, 'fin-full', '/app/finance?person=PSN-00007');
  await expect(page.getByText(sentence)).toHaveCount(1);
  await expect(panel(page, 'Resumen')).toContainText('≈ 7.142 €');
  expect(await asked(request, run)).toEqual(reads(1));

  // It is over the tabs, stays on every one of them, and leaves the first open question on the screen.
  const [note, tabs, nav] = await Promise.all([
    page.getByText(sentence).boundingBox(), page.getByRole('tablist', { name: 'Finanzas' }).boundingBox(), bottomNav(page).boundingBox(),
  ]);
  expect(note!.y + note!.height).toBeLessThanOrEqual(tabs!.y);
  const question = await page.locator('#finance-open-items li span').first().evaluate((el) => {
    const text = document.createRange();
    text.selectNodeContents(el.firstChild!);
    return text.getBoundingClientRect().bottom;
  });
  expect(question).toBeLessThanOrEqual(nav!.y);
  await tab(page, 'Gastos').click();
  await expect(page.getByText(sentence)).toBeVisible();

  // The person selected survives going to another page and back.
  await expect(bottomNav(page).getByRole('link', { name: 'Finanzas' })).toHaveAttribute('href', '/app/finance?person=PSN-00007');
  await bottomNav(page).getByRole('link', { name: 'Salud' }).click();
  await expect(page).toHaveURL(/\/app\/health\?person=PSN-00007$/);
  // Until the other page is there, the menu of the loading screen knows no person.
  await expect(bottomNav(page).getByRole('link', { name: 'Finanzas' })).toHaveAttribute('href', '/app/finance?person=PSN-00007');
  await bottomNav(page).getByRole('link', { name: 'Finanzas' }).click();
  await expect(page).toHaveURL(/\/app\/finance\?person=PSN-00007$/);
  await expect(page.getByText(sentence)).toBeVisible();

  await page.goto('/app/finance?person=PSN-00001');
  await expect(finance(page)).toBeVisible();
  await expect(page.getByText('Estas son tus finanzas')).toHaveCount(0);
});

test('Resumen: the three cards and the first open item fit in 390 x 844', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page, 'fin-full');
  const nav = await bottomNav(page).boundingBox();
  for (const title of ['Lo que tienes', 'Deudas', 'Este mes']) {
    const door = panel(page, 'Resumen').locator('section').filter({ has: page.getByRole('button', { name: title }) });
    await expect(door).toHaveCount(1);
    const box = await door.boundingBox();
    expect(box!.y + box!.height, title).toBeLessThanOrEqual(nav!.y);
  }
  const first = await page.locator('#finance-open-items li').first().boundingBox();
  expect(first!.y + first!.height, 'first open item').toBeLessThanOrEqual(nav!.y);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

const card = (page: Page, name: string, title: string) =>
  panel(page, name).locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true }) });

/** The row that chooses the card of Gastos, and the titles of the cards that are there. */
const cardRow = (page: Page) => panel(page, 'Gastos').getByRole('group', { name: 'Qué ver', exact: true });
const choice = (page: Page, name: string) => cardRow(page).getByRole('button', { name, exact: true });
const cardTitles = (page: Page) => panel(page, 'Gastos').getByRole('heading');
const SPENDING_CARDS = [['Viajes', 'Viajes'], ['Familia', 'Ayuda a la familia este año'], ['Meses', 'Lo que gastaste']];

test('Gastos shows one card at a time, and the months keep their period', async ({ page, request }) => {
  const { run } = await open(page, 'fin-full', '/app/finance?tab=gastos');
  const requests = requestsFromNow(page);
  await expect(cardRow(page).getByRole('button')).toHaveText(['Meses', 'Viajes', 'Familia']);
  await expect(choice(page, 'Meses')).toHaveAttribute('aria-pressed', 'true');
  await expect(cardTitles(page)).toHaveText(['Lo que gastaste']);
  const period = panel(page, 'Gastos').getByRole('group', { name: 'Período' });
  await period.getByRole('button', { name: '3 meses' }).click();

  for (const [name, title] of SPENDING_CARDS) {
    await choice(page, name).click();
    await expect(cardTitles(page)).toHaveText([title]);
    await expect(cardRow(page).locator('[aria-pressed="true"]')).toHaveText([name]);
  }
  await expect(period.locator('[aria-pressed="true"]')).toHaveText(['3 meses']);

  // Another tab does not lose the card. It is not in the address, and nothing was asked.
  await choice(page, 'Familia').click();
  await tab(page, 'Cuentas').click();
  await tab(page, 'Gastos').click();
  await expect(cardTitles(page)).toHaveText(['Ayuda a la familia este año']);
  await expect(page).toHaveURL(/\/app\/finance\?tab=gastos$/);
  expect(requests).toEqual([]);
  expect(await asked(request, run)).toEqual(reads(1));
});

test('Gastos has a button only for a card with something to show, and none for the months alone', async ({ page }) => {
  await open(page, 'fin-no-trips', '/app/finance?tab=gastos');
  await expect(cardRow(page).getByRole('button')).toHaveText(['Meses', 'Familia']);
  await open(page, 'fin-no-help', '/app/finance?tab=gastos');
  await expect(cardRow(page).getByRole('button')).toHaveText(['Meses', 'Viajes']);
  await open(page, 'fin-empty', '/app/finance?tab=gastos');
  await expect(cardTitles(page)).toHaveText(['Lo que gastaste']);
  await expect(panel(page, 'Gastos').getByRole('group')).toHaveCount(1);
  await expect(panel(page, 'Gastos').getByRole('group', { name: 'Período' })).toBeVisible();
});

for (const [next, buttons, title, chosen] of [
  ['fin-full', ['Meses', 'Viajes', 'Familia'], 'Viajes', 'Viajes'],
  ['fin-no-trips', ['Meses', 'Familia'], 'Lo que gastaste', 'Meses'],
] as const) {
  test(`with Viajes open, a new answer (${next}) leaves ${chosen}`, async ({ page }) => {
    const start = Date.now();
    await page.clock.setSystemTime(start);
    const { run } = await open(page, 'fin-trips', '/app/finance?tab=gastos');
    await signIn(page, next, run);
    const answer = await hold(page, '/app/finance');
    await page.clock.setSystemTime(start + 6 * 60_000);
    await comeBack(page);
    await expect.poll(() => answer.held.length).toBe(1);
    await choice(page, 'Viajes').click();
    await expect(panel(page, 'Gastos')).toContainText('≈ 620 €');
    answer.release();
    await expect(panel(page, 'Gastos')).not.toContainText('≈ 620 €');
    await expect(cardTitles(page)).toHaveText([title]);
    await expect(cardRow(page).getByRole('button')).toHaveText([...buttons]);
    await expect(cardRow(page).locator('[aria-pressed="true"]')).toHaveText([chosen]);
  });
}

test('the cards of Gastos change from the keyboard', async ({ page }) => {
  await open(page, 'fin-full', '/app/finance?tab=gastos');
  await choice(page, 'Meses').focus();
  for (const [key, name, title] of [['Enter', 'Viajes', 'Viajes'], ['Space', 'Familia', 'Ayuda a la familia este año']]) {
    await page.keyboard.press('Tab');
    await expect(choice(page, name)).toBeFocused();
    await page.keyboard.press(key);
    await expect(cardTitles(page)).toHaveText([title]);
    await expect(choice(page, name)).toBeFocused();
  }
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(cardTitles(page)).toHaveText(['Lo que gastaste']);
});

test('Gastos on a phone: the whole of Viajes and of Familia over the menu, and nothing wider than the screen', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page, 'fin-full', '/app/finance?tab=gastos');
  const nav = await bottomNav(page).boundingBox();
  for (const [name, title] of SPENDING_CARDS) {
    await choice(page, name).click();
    const [row, shown] = await Promise.all([cardRow(page).boundingBox(), card(page, 'Gastos', title).boundingBox()]);
    // On the page and not in the card, where the months have a row of their own.
    expect(row!.y + row!.height, name).toBeLessThanOrEqual(shown!.y);
    if (name !== 'Meses') expect(shown!.y + shown!.height, name).toBeLessThanOrEqual(nav!.y);
    expect(await page.evaluate(() => window.scrollY), name).toBe(0);
  }
  for (const width of [PHONE.width, 360]) {
    await page.setViewportSize({ width, height: PHONE.height });
    for (const [name] of SPENDING_CARDS) {
      await choice(page, name).click();
      expect(await scrollsSideways(page), `${name} at ${width}`).toBe(false);
    }
    const boxes = await Promise.all(['Meses', 'Viajes', 'Familia'].map((name) => choice(page, name).boundingBox()));
    for (const box of boxes) {
      expectTouchTarget(box);
      expect(box!.y, `one line at ${width}`).toBe(boxes[0]!.y);
    }
  }
});

test('Viajes: the newest trip by word, what is not in it yet, and one line per older trip', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page, 'fin-trips', '/app/finance?tab=gastos');
  await choice(page, 'Viajes').click();
  const trips = card(page, 'Gastos', 'Viajes');
  await expect(trips).toHaveText([
    'Viajes', 'Viaje A', '≈ 620 €', 'Vuelos', '400 €', '10 nov', 'Bolívares', '220 €', 'Tu parte de 3 cambios',
    'El cambio C9 (150 $) se suma cuando el pago salga de tu cuenta.', '«Comida» ya no cuenta: ahora es otra cosa.',
    '«Regalos» no se puede pasar a euros.', 'Viaje B', '≈ 310 €',
  ].join(''));
  // Each sentence reads on its own.
  const sentences = await trips.locator('p').filter({ hasText: /\.$/ }).evaluateAll((all) => all.map((one) => {
    const { top, bottom } = one.getBoundingClientRect();
    return { top, bottom };
  }));
  expect(sentences).toHaveLength(3);
  for (const [i, { top }] of sentences.slice(1).entries()) expect(top - sentences[i].bottom).toBeGreaterThanOrEqual(6);
  await expect(trips).not.toContainText(/falta/i);

  const bars = trips.locator('[aria-hidden="true"]');
  await expect(bars).toHaveCount(2);
  const [longest, shorter] = await bars.locator('i').evaluateAll((all) => all.map((bar) => bar.getBoundingClientRect().width));
  expect(shorter / longest).toBeCloseTo(0.55, 2);

  // Nothing to press, and nothing that scrolls on its own.
  await expect(trips.locator('button, a, summary, [tabindex]')).toHaveCount(0);
  expect(await trips.evaluate((el) => [el, ...el.querySelectorAll('*')].filter((one) => /auto|scroll/.test(getComputedStyle(one).overflow)).length)).toBe(0);
  expect(await scrollsSideways(page)).toBe(false);
});

test('Viajes: five rows at most, and a long name or word pushes no amount off the screen', async ({ page }) => {
  await open(page, 'fin-trips-long', '/app/finance?tab=gastos');
  await choice(page, 'Viajes').click();
  const trips = card(page, 'Gastos', 'Viajes');
  const rows = trips.getByRole('list').first().getByRole('listitem');
  await expect(rows).toHaveCount(5);
  await expect(rows.last()).toHaveText('Lo demás600 €5 pagos y 2 cambios');
  for (const width of [PHONE.width, 360]) {
    await page.setViewportSize({ width, height: PHONE.height });
    expect(await scrollsSideways(page), `${width}`).toBe(false);
    // Every text ends inside the padding of the card, and no amount is broken or under a name.
    const { outside, amounts } = await trips.evaluate((el) => {
      const limit = el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight) + 0.5;
      const texts = [...el.querySelectorAll('h2, p, b, small')].map((one) => {
        const range = document.createRange();
        range.selectNodeContents(one);
        return { text: one.textContent ?? '', box: range.getBoundingClientRect(), before: one.previousElementSibling?.getBoundingClientRect() };
      });
      return {
        outside: texts.filter(({ box }) => box.right > limit).map(({ text }) => text),
        amounts: texts.filter(({ text }) => /^(≈\s)?[\d.]+\s€$/.test(text))
          .map(({ box, before }) => ({ height: box.height, clear: before !== undefined && before.right <= box.left })),
      };
    });
    expect(outside, `${width}`).toEqual([]);
    expect(amounts, `${width}`).toHaveLength(7);
    for (const { height, clear } of amounts) {
      expect(clear, `${width}`).toBe(true);
      expect(height, `${width}`).toBeLessThan(40);
    }
  }
});

test('Resumen says what its figures leave out: a share to fix, an incomplete month, a bank that stopped', async ({ page }) => {
  await open(page, 'fin-full');
  await expect(card(page, 'Resumen', 'Deudas').locator('p').filter({ hasText: '2 personas' }).locator('+ p')).toHaveText('Falta fijar una parte');
  await expect(card(page, 'Resumen', 'Este mes')).toContainText('Faltan datos: el motivo está en Gastos.');
  await expect(page.locator('#finance-open-items li')).toHaveText([
    'Banco Uno no manda datos desde el 10 nov.', 'Pagaste 60 € a tu socio el 19 nov. ¿De qué cambio?Responde a Olin con P2',
  ]);

  // Without anything to fix or to miss there is no such line.
  await open(page, 'fin-empty');
  await expect(panel(page, 'Resumen')).not.toContainText(/Falta fijar|Faltan datos/);
});

test('Este mes in Resumen opens this month, where the reason is, whatever card and period were left open', async ({ page }) => {
  await open(page, 'fin-full', '/app/finance?tab=gastos');
  const spending = panel(page, 'Gastos');
  const period = spending.getByRole('group', { name: 'Período' });
  const reason = 'Falta saber de qué cambio es un pago a tu socio.'; // only this month has it
  for (const name of ['Meses', 'Viajes', 'Familia']) {
    await period.getByRole('button', { name: 'Mes pasado' }).click();
    await expect(spending).not.toContainText(reason);
    await choice(page, name).click();
    await tab(page, 'Resumen').click();
    await expect(card(page, 'Resumen', 'Este mes')).toContainText('Faltan datos: el motivo está en Gastos.');
    await card(page, 'Resumen', 'Este mes').getByRole('button').click();
    await expect(cardTitles(page)).toHaveText(['Lo que gastaste']);
    await expect(period.locator('[aria-pressed="true"]')).toHaveText(['Este mes']);
    await expect(spending).toContainText(reason);
  }

  // The bar of tabs changes neither.
  await period.getByRole('button', { name: 'Mes pasado' }).click();
  await tab(page, 'Resumen').click();
  await tab(page, 'Gastos').click();
  await expect(period.locator('[aria-pressed="true"]')).toHaveText(['Mes pasado']);
});

test('an account told apart by its type has a Spanish name on every tab', async ({ page }) => {
  await open(page, 'fin-savings-pot');
  await tab(page, 'Potes').click();
  await expect(card(page, 'Potes', 'Pote P').first()).toContainText('En Banco Uno EUR ahorro');
  await tab(page, 'Cuentas').click();
  await expect(panel(page, 'Cuentas').getByRole('listitem').filter({ hasText: 'Banco Uno EUR ahorro' })).toContainText('1.500 €');
  await expect(finance(page)).not.toContainText(/[A-Z]+_[A-Z]+|CURRENT|SAVINGS/);
});

test('money that people paid ahead is named, and two banks behind one connection are plural', async ({ page }) => {
  await open(page, 'fin-ahead');
  await expect(panel(page, 'Resumen')).toContainText('Banco Uno y Bank Two no mandan datos desde el 20 nov.');
  await tab(page, 'Potes').click();
  await expect(panel(page, 'Potes')).toContainText('No hay potes. Lo que otros te adelantaron está en Cuentas.');
  await expect(panel(page, 'Potes')).not.toContainText('No guardas dinero de nadie');
  await tab(page, 'Cuentas').click();
  await expect(panel(page, 'Cuentas')).toContainText('En tus cuentas hay ≈ 1.000 €. De eso, 70 $ son de Familiar A y 50 € de Familiar B.');
});

test('an exchange without a parallel rate says so, and the source is named only beside one', async ({ page }) => {
  await open(page, 'fin-full', '/app/finance?tab=deudas');
  const rates = card(page, 'Deudas', 'Tu tasa y el mercado');
  await expect(rates).toContainText('Referencia: DolarApi. No es una oferta.');
  await expect(chart(rates)).toHaveAttribute('aria-label', [
    '8 oct: Tu tasa 38,13 VES, Dólar paralelo sin referencia', '13 nov: Tu tasa 51 VES, Dólar paralelo 52 VES',
    '16 nov: Tu tasa 54,29 VES, Dólar paralelo sin referencia',
  ].join('; ').replace(/ VES/g, '\u00a0VES'));
  await chart(rates).focus();
  await page.keyboard.press('Home');
  await expect(valueBox(page)).toContainText('Dólar paralelo sin referencia');

  await open(page, 'fin-ahead', '/app/finance?tab=deudas');
  await expect(chart(rates)).toHaveAttribute('aria-label', '8 nov: Tu tasa 44\u00a0VES, Dólar paralelo sin referencia');
  await expect(rates).not.toContainText(/Referencia:|DolarApi/);
  // There is no line of it, so the legend does not promise one.
  await expect(rates.getByRole('listitem')).toHaveText(['Tu tasa']);
});

test('six menu labels fit at 360 px without overlap, and no tab scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await open(page, 'fin-full');
  const links = bottomNav(page).getByRole('link');
  await expect(links).toHaveText(MENU);
  for (const theme of THEMES) {
    // Set by hand, as the theme script does, so that all six are measured on one page.
    await page.evaluate((id) => document.documentElement.setAttribute('data-olin-theme', id), theme);
    await page.evaluate(() => document.fonts.ready);
    const labels = await links.locator('span').evaluateAll((spans) => spans.map((span) => {
      const text = document.createRange();
      text.selectNodeContents(span);
      const { left, right, height } = text.getBoundingClientRect();
      return { left, right, height };
    }));
    for (const [i, { left, right, height }] of labels.entries()) {
      expect(left, `${theme}: ${MENU[i]} starts after the one before it`).toBeGreaterThan(i === 0 ? 0 : labels[i - 1].right + 2);
      expect(right, `${theme}: ${MENU[i]} ends on the screen`).toBeLessThan(360);
      expect(height, `${theme}: ${MENU[i]} is on one line`).toBeLessThan(24);
    }
    for (const link of await links.all()) {
      const box = await link.boundingBox();
      expectTouchTarget(box);
      expect(box!.width).toBeGreaterThanOrEqual(43.99);
    }
    for (const name of TABS) {
      await tab(page, name).click();
      await expect(panel(page, name)).toBeVisible();
      expect(await scrollsSideways(page), `${theme}: ${name}`).toBe(false);
    }
  }
});

test('the menu entry is between Inicio and Memoria, opens the page, and no other page reads the finances', async ({ page, request }) => {
  const { run } = await open(page, 'fin-full');
  await expect(page.getByRole('complementary').getByRole('link', { name: 'Finanzas' })).toHaveAttribute('aria-current', 'page');
  // Next asks for the pages behind visible links by itself. That renders nothing, so Finance would not see it.
  const early: string[] = [];
  page.on('request', (next) => { if (new URL(next.url()).pathname === '/app/finance') early.push(next.url()); });
  await page.goto('/app/nutrition/ayuda');
  const sidebar = page.getByRole('complementary');
  await expect(sidebar.getByRole('link')).toHaveText(['Inicio', 'Finanzas', 'Memoria', 'Nutrición', 'Salud', 'Calendario', 'Ajustes']);
  const link = sidebar.getByRole('link', { name: 'Finanzas' });
  await expect(link).toHaveAttribute('href', '/app/finance?person=PSN-00001');
  await expect(link).not.toHaveAttribute('aria-current');
  await link.hover();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1_000);
  expect(early, 'asked for by the sidebar').toEqual([]);
  await page.setViewportSize(PHONE);
  await bottomNav(page).getByRole('link', { name: 'Finanzas' }).hover();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1_000);
  expect(early, 'asked for by the bottom menu').toEqual([]);
  expect(await asked(request, run)).toEqual(reads(1));

  await bottomNav(page).getByRole('link', { name: 'Finanzas' }).click();
  await expect(finance(page)).toBeVisible();
  expect(await asked(request, run)).toEqual(reads(2));
});

test('while Finance answers there are the title, the place of the tabs and a message', async ({ page }) => {
  await signIn(page, 'fin-slow', newRun());
  await page.goto('/app/finance', { waitUntil: 'commit' });
  await expect(state(page)).toHaveAttribute('data-kind', 'LOADING');
  await expect(state(page).getByRole('heading', { name: 'Finanzas' })).toBeVisible();
  await expect(state(page).getByRole('status')).toContainText('Cargando tus finanzas…');
  const waiting = await state(page).locator('[aria-hidden="true"]').first().boundingBox();
  await expect(finance(page)).toBeVisible();
  await expect(state(page)).toHaveCount(0);
  // The cards do not jump when the tabs take their place.
  const tabs = await page.getByRole('tablist', { name: 'Finanzas' }).boundingBox();
  expect(Math.abs(waiting!.y - tabs!.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(waiting!.height - tabs!.height)).toBeLessThanOrEqual(1);
});

test('a stale account and an old debt say so in words', async ({ page }) => {
  await open(page, 'fin-stale');
  await expect(panel(page, 'Resumen')).toContainText('Banco Uno no manda datos desde el 2 nov.');
  await tab(page, 'Deudas').click();
  await expect(panel(page, 'Deudas').getByRole('listitem').filter({ hasText: 'Familiar A' })).toContainText('Aparte, desde hace 172 días');
  await tab(page, 'Cuentas').click();
  await expect(panel(page, 'Cuentas').getByRole('listitem').filter({ hasText: 'Banco Uno' })).toContainText('Sin conexión desde el 2 nov');
});

test('down, bad payload and expired session show their message and a way out', async ({ page, request }) => {
  for (const scenario of ['fin-down', 'fin-bad']) {
    const { run } = await open(page, scenario);
    await expect(state(page), scenario).toHaveAttribute('data-kind', 'UNAVAILABLE');
    await expect(state(page).getByRole('alert')).toContainText('Tus finanzas no responden ahora. Inténtalo de nuevo.');
    expect(await asked(request, run)).toEqual(reads(1));
    // Finance is back: the button reads again, once.
    await signIn(page, 'fin-full', run);
    await state(page).getByRole('button', { name: 'Reintentar' }).click();
    await expect(panel(page, 'Resumen')).toContainText('≈ 7.142 €');
    expect(await asked(request, run)).toEqual(reads(2));
  }

  await open(page, 'fin-mint-401');
  await expect(state(page)).toHaveAttribute('data-kind', 'SESSION');
  await expect(state(page)).toContainText('Inicia sesión para ver tus finanzas.');
  await expect(state(page).getByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute('href', `${HUB}/login`);

  await open(page, 'fin-denied');
  await expect(state(page)).toHaveAttribute('data-kind', 'DENIED');
  await expect(state(page)).toContainText('Sin acceso');
  await expect(page.getByRole('link', { name: 'Inicio', exact: true })).toBeVisible();
});

test('fin-empty shows every empty sentence and no chart', async ({ page }) => {
  await open(page, 'fin-empty');
  const sentences: Record<string, string[]> = {
    Resumen: ['Nadie te debe nada', 'No debes nada', 'Nada pendiente'],
    Deudas: ['Nadie te debe nada', 'No debes nada', 'Todavía no hay cambios para comparar'],
    Potes: ['No guardas dinero de nadie'],
    Gastos: ['≈ 0 €'],
    Cuentas: ['≈ 1.000 €'],
  };
  for (const name of TABS) {
    await tab(page, name).click();
    for (const sentence of sentences[name]) await expect(panel(page, name)).toContainText(sentence);
    await expect(chart(panel(page, name))).toHaveCount(0);
    await expect(panel(page, name)).not.toContainText(/NaN|null|undefined/);
  }
  await tab(page, 'Gastos').click();
  for (const name of ['Mes pasado', '3 meses']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(panel(page, 'Gastos')).toContainText('≈ 0 €');
    await expect(chart(panel(page, 'Gastos'))).toHaveCount(0);
  }
  await expect(panel(page, 'Gastos')).not.toContainText('Ayuda a la familia este año');
});

test('keyboard: arrows move between tabs and between chart points', async ({ page }) => {
  await open(page, 'fin-full');
  await tab(page, 'Resumen').focus();
  for (const [key, name] of [['ArrowRight', 'Deudas'], ['End', 'Cuentas'], ['ArrowRight', 'Resumen'], ['ArrowLeft', 'Cuentas'], ['Home', 'Resumen'], ['ArrowRight', 'Deudas']]) {
    await page.keyboard.press(key);
    await expect(tab(page, name)).toBeFocused();
    await expect(panel(page, name)).toBeVisible();
  }

  // With Alt the key belongs to the browser: the tabs neither take it nor write a history entry.
  const entries = await page.evaluate(() => {
    window.addEventListener('keydown', (event) => { document.body.dataset.taken = String(event.defaultPrevented); });
    return history.length;
  });
  await page.keyboard.press('Alt+ArrowLeft');
  expect(await page.evaluate(() => document.body.dataset.taken)).toBe('false');
  expect(await page.evaluate(() => history.length)).toBe(entries);
  await expect(page).toHaveURL(/tab=deudas$/);
  await expect(tab(page, 'Deudas')).toBeFocused();

  await chart(panel(page, 'Deudas')).focus();
  await expect(valueBox(page)).toContainText('16 nov');
  await page.keyboard.press('ArrowLeft');
  await expect(valueBox(page)).toContainText('13 nov');
  await page.keyboard.press('Home');
  await expect(valueBox(page)).toContainText('8 oct');
  await expect(panel(page, 'Deudas')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(valueBox(page)).toHaveCount(0);
});

test('the response is no-store and the page writes no localStorage key', async ({ page }) => {
  const { response } = await open(page, 'fin-full');
  expect(response?.headers()['cache-control']).toContain('no-store');
  const rsc = await page.request.get('/app/finance', { headers: { RSC: '1' } });
  expect(rsc.headers()['cache-control']).toContain('no-store');
  for (const name of TABS) await tab(page, name).click();
  await page.getByRole('button', { name: 'Todo', exact: true }).click();
  await tab(page, 'Gastos').click();
  await page.getByRole('button', { name: '3 meses', exact: true }).click();
  expect(await page.evaluate(() => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage) }))).toEqual({ local: [], session: [] });
});

test.describe('with a finger', () => {
  test.use({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true });

  async function drag(touch: CDPSession, from: { x: number; y: number }, by: { x: number; y: number }) {
    const at = (part: number) => [{ x: from.x + by.x * part, y: from.y + by.y * part }];
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
    for (let step = 1; step <= 10; step += 1) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(step / 10) });
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    // A finger at rest before it lifts: otherwise Chromium reads a fling and drops the next tap.
    await new Promise((resolve) => setTimeout(resolve, 120));
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  test('a scroll that starts on a chart leaves no value open; a sideways drag closes with the next touch outside', async ({ page }) => {
    await open(page, 'fin-full', '/app/finance?tab=gastos');
    const touch = await page.context().newCDPSession(page);
    const line = chart(panel(page, 'Gastos')).first();

    await line.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const start = await line.boundingBox();
    const middle = { x: start!.x + start!.width / 2, y: start!.y + start!.height / 2 };
    const before = await page.evaluate(() => window.scrollY);
    await drag(touch, middle, { x: 0, y: -160 });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
    await expect(valueBox(page)).toHaveCount(0);

    await line.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const box = await line.boundingBox();
    await drag(touch, { x: box!.x + 60, y: box!.y + box!.height / 2 }, { x: 150, y: 0 });
    await expect(valueBox(page)).toHaveCount(1);
    await page.getByRole('heading', { name: 'Lo que gastaste' }).tap();
    await expect(valueBox(page)).toHaveCount(0);
  });
});
