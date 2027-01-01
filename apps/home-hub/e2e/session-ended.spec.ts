import { expect, test, type Page } from '@playwright/test';
import { expectFitsPhone, newRun, signIn } from './health-support';
import { expectTouchTarget, HUB } from './nutrition-support';

// Somebody comes back to the Hub and the session is over. What was entered is gone, and nobody finds that out alone.

const ended = (page: Page) => page.getByTestId('session-ended');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** The session ends, and somebody comes back to the page. */
async function endSession(page: Page) {
  await page.context().clearCookies();
  await page.route('**/login', (route) => route.fulfill({ body: 'the login' }));
  await comeBack(page);
}
async function comeBack(page: Page) {
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    window.dispatchEvent(new Event('focus'));
  });
}

const SCREENS = [
  ['the day form', '/app/health/llenar?person=PSN-00007&tab=MEALS', 'care', async (page: Page, text: string) => {
    await page.getByLabel('Otra cosa').fill(text);
  }, 'Falta de aire'],
  ['a question', '/app/health/entender?person=PSN-00007&parte=preguntas', 'care', async (page: Page, text: string) => {
    await button(page, 'Anotar una pregunta').click();
    await page.getByLabel('Tu pregunta').fill(text);
  }, '¿Cuánta agua puede tomar al día?'],
  ['the profile form', '/app/health/perfil?person=PSN-00007', 'care', async (page: Page, text: string) => {
    // Nothing is chosen while Nutrición has another profile.
    await page.getByRole('radio', { name: 'Con una enfermedad' }).check();
    await page.getByLabel('¿Cuál?').fill(text);
  }, 'el médico de cabecera'],
] as const;

for (const [what, address, scenario, enter, ofRecord] of SCREENS) {
  test(`the session ends with something entered in ${what}: it is said, nothing of it stays, and one button goes on`, async ({ page }) => {
    await signIn(page, scenario, newRun());
    const said: string[] = [];
    page.on('console', (line) => said.push(line.text()));
    await page.goto(address);
    await enter(page, 'Un texto de ejemplo');
    expect(await page.content()).toContain(ofRecord);
    await endSession(page);

    await expect(ended(page)).toContainText('Tu sesión terminó. Lo que no guardaste se perdió.');
    const on = page.getByRole('link', { name: 'Entrar otra vez' });
    await expect(page.locator('a, button, input, textarea')).toHaveCount(1);
    await expectFitsPhone(page);
    expectTouchTarget(await on.boundingBox());

    const left = `${await page.content()} ${page.url()} ${said.join(' ')}`;
    for (const gone of ['Un texto de ejemplo', ofRecord, 'Pastilla', 'PSN-00007', 'tab=', 'parte=']) expect(left, gone).not.toContain(gone);
    expect(page.url()).toBe(`${HUB}${address.split('?')[0]}`);

    // Whoever looks at something else and comes back still finds it.
    await comeBack(page);
    await page.waitForTimeout(700);
    await expect(ended(page)).toBeVisible();
    await on.click();
    await expect(page).toHaveURL(/\/login$/);
  });

  test(`the session ends with nothing entered in ${what}: straight to the login`, async ({ page }) => {
    await signIn(page, scenario, newRun());
    await page.goto(address);
    await expect(page.locator('main h1, main h2').first()).toBeVisible();
    await page.evaluate(() => {
      new MutationObserver(() => { if (document.body.textContent?.includes('se perdió')) console.info('said that something is lost'); })
        .observe(document.body, { childList: true, subtree: true });
    });
    const said: string[] = [];
    page.on('console', (line) => said.push(line.text()));
    await endSession(page);
    await expect(page).toHaveURL(/\/login$/);
    expect(said).not.toContain('said that something is lost');
  });
}
