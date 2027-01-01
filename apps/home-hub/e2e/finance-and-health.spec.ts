import { expect, test, type Page } from '@playwright/test';
import { expectFitsPhone, newRun, observed } from './health-support';
import { expectTouchTarget, HUB } from './nutrition-support';

// Somebody with a finance page and a health record: what the pages of one do to those of the other.

const FINANCE = 'http://127.0.0.1:9941';
const SIX = ['Inicio', 'Finanzas', 'Memoria', 'Nutrición', 'Salud', 'Ajustes'];
const THEMES = ['warm-household', 'ambient-future', 'premium-hardware', 'editorial-ledger', 'colorful-canvas', 'organic-calm'];
/** Figures and names of `fullDashboard()`, as the page writes them. */
const PRIVATE = ['7.142', 'Banco Uno', 'Familiar A', 'Fondo F', 'Pote P'];

test.use({ viewport: { width: 390, height: 740 } });

/** One session with an answer of both services. */
async function signIn(page: Page, run: string, { health = 'care', variant = '' } = {}) {
  await page.context().addCookies([{
    name: 'episteck_home_session', value: `authenticated${variant}-nutr-fin-full-run${run}-health-${health}-run${run}`, url: HUB,
    httpOnly: true, sameSite: 'Lax',
  }]);
}
const financeReads = async (page: Page, run: string) => (
  (await (await page.request.get(`${FINANCE}/__test/calls/${run}`)).json()).calls as unknown[]
).length;

const bar = (page: Page) => page.locator('nav').filter({ has: page.getByRole('link', { name: 'Ajustes', exact: true }) }).last();
const entry = (page: Page, name: string) => bar(page).getByRole('link', { name, exact: true });
const finance = (page: Page) => page.getByTestId('finance-tabs');
const today = (page: Page) => page.getByTestId('salud-today');
const dialog = (page: Page) => page.getByRole('dialog');

/** Leaves the app and comes back, and notes each of `words` that is in the document from then on, seen or not. */
const comeBackWatching = (page: Page, words: string[]) => page.evaluate((forbidden) => {
  const seen: string[] = [];
  Object.assign(window, { __seen: seen });
  new MutationObserver(() => {
    const body = document.body.cloneNode(true) as HTMLElement;
    body.querySelectorAll('script').forEach((script) => script.remove());
    for (const word of forbidden) if (body.textContent!.includes(word)) seen.push(word);
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
}, words);
const seenSince = (page: Page) => page.evaluate(() => (window as typeof window & { __seen?: string[] }).__seen);

test('an address of Finanzas with a slash at its end leaves the document on a return too', async ({ page }) => {
  await signIn(page, newRun());
  await page.goto('/app/finance/');
  await expect(finance(page)).toContainText('7.142');
  expect(new URL(page.url()).pathname).toBe('/app/finance/');
  await signIn(page, newRun(), { variant: '-other-viewer' });
  await comeBackWatching(page, PRIVATE);
  await expect(page.getByTestId('finance-state')).toHaveAttribute('data-kind', 'DENIED');
  expect(await seenSince(page)).toEqual([]);
});

test('Back from Finanzas reads the day again, and Forward brings the finances of the same viewer', async ({ page }) => {
  const run = newRun();
  await signIn(page, run);
  await page.goto('/app/health');
  await expect(today(page)).toBeVisible();
  const before = (await observed(page.request, run)).mints;
  await entry(page, 'Finanzas').click();
  await expect(finance(page)).toContainText('7.142');
  // The day goes on elsewhere meanwhile.
  await signIn(page, run, { health: 'standard' });
  await page.goBack();
  await expect(page.getByTestId('verdict')).toHaveText('Va 1 de 2 pastillas.');
  expect((await observed(page.request, run)).mints).toBeGreaterThan(before);
  await page.goForward();
  await expect(finance(page)).toContainText('7.142');
  await page.waitForTimeout(500);
  // Whoever reads one page again makes Next forget every other one, so this asks Finance as opening it does.
  expect(await financeReads(page, run)).toBe(2);
});

test('whoever entered something in the day form is asked before Finanzas opens, and until then nothing is read there', async ({ page }) => {
  const run = newRun();
  await signIn(page, run);
  await page.goto('/app/health/llenar');
  const taken = page.getByTestId('fill').getByRole('group', { name: /^Pastilla e/ }).getByRole('button', { name: 'Tomada' });
  await taken.click();
  await entry(page, 'Finanzas').click();
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado.');
  await page.getByRole('button', { name: 'Seguir aquí', exact: true }).click();
  await expect(taken).toHaveAttribute('aria-pressed', 'true');
  expect(await financeReads(page, run)).toBe(0);
  await entry(page, 'Finanzas').click();
  await page.getByRole('button', { name: 'Salir sin guardar', exact: true }).click();
  await expect(finance(page)).toBeVisible();
  expect(await financeReads(page, run)).toBe(1);
});

/** The names of the bar as they are drawn: in their order, whole, each on one line and apart from the one before it. */
async function expectWholeBar(page: Page, names: string[], width: number, what: string) {
  await expect(bar(page).getByRole('link')).toHaveText(names);
  const labels = await bar(page).getByRole('link').locator('span').evaluateAll((spans) => spans.map((span) => {
    const text = document.createRange();
    text.selectNodeContents(span);
    const { left, right, height } = text.getBoundingClientRect();
    return { left, right, lines: height / parseFloat(getComputedStyle(span).fontSize) };
  }));
  for (const [i, { left, right, lines }] of labels.entries()) {
    expect(left, `${what}: ${names[i]} starts after the one before it`).toBeGreaterThan(i === 0 ? 0 : labels[i - 1].right + 2);
    expect(right, `${what}: ${names[i]} ends on the screen`).toBeLessThan(width);
    expect(lines, `${what}: ${names[i]} is on one line`).toBeLessThan(2);
  }
  for (const link of await bar(page).getByRole('link').all()) expectTouchTarget(await link.boundingBox());
}

// The name of the page that is open is drawn bold, so it takes more room.
for (const [who, variant, path, screen, names] of [
  ['the six names of somebody with a finance page, in Salud', '', '/app/health', 'salud-today', SIX],
  ['the six names of somebody with a finance page, in Finanzas', '', '/app/finance', 'finance-tabs', SIX],
  ['the five names of anybody else', '-other-viewer', '/app/health', 'salud-today', SIX.filter((name) => name !== 'Finanzas')],
] as const) {
  test(`${who}, are whole at 390, 360 and 320 px, also with text at 200 %, in every theme`, async ({ page }) => {
    await signIn(page, newRun(), { variant });
    await page.goto(path);
    await expect(page.getByTestId(screen)).toBeVisible();
    for (const theme of THEMES) {
      await page.evaluate((id) => document.documentElement.setAttribute('data-olin-theme', id), theme);
      await page.evaluate(() => document.fonts.ready);
      for (const width of [390, 360, 320]) {
        await page.setViewportSize({ width, height: 740 });
        for (const size of ['', '200%']) {
          await page.evaluate((text) => { document.documentElement.style.fontSize = text; }, size);
          await expectWholeBar(page, [...names], width, `${theme} at ${width} px ${size}`);
        }
      }
    }
  });
}

test('with six names in the bar the screens of Salud fit a phone as they did', async ({ page }) => {
  await signIn(page, newRun());
  for (const [path, screen] of [
    ['/app/health', 'salud-today'], ['/app/health/llenar', 'fill'], ['/app/health/examenes', 'salud-labs'], ['/app/health/dias', 'salud-days'],
  ]) {
    await page.goto(path);
    await expect(page.getByTestId(screen)).toBeVisible();
    await expect(bar(page).getByRole('link')).toHaveText(SIX);
    await expectFitsPhone(page);
  }
});
