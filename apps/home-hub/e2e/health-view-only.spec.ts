import { expect, test, type Page } from '@playwright/test';
import { expectFitsPhone, fixtureDay, newRun, observed, signIn } from './health-support';
import { expectTouchTarget, HUB } from './nutrition-support';

// Somebody who may only look at the record of a relative. The service refuses every write of theirs in any
// case; here nobody fills a whole day to learn it at the end.

const SOMEBODY = '?person=PSN-00007';
const FORM = '/app/health/llenar';
const CLOSED = 'Puedes ver estos datos, pero no llenarlos.';
const main = (page: Page) => page.locator('main');
/** Anything that offers the form, or says that it is not there. */
const FILL = /llenar|permiso|solo puedes/i;

test.use({ viewport: { width: 390, height: 740 } });

async function open(page: Page, path: string, scenario = 'viewonly') {
  const run = newRun();
  await signIn(page, scenario, run);
  await page.goto(path);
  return run;
}

/** No way to the form, no main button, nothing that is there but cannot be used, and no word about it. */
async function expectNoFill(page: Page) {
  await expect(main(page).locator('a[href*="/llenar"], [data-main-button], :disabled, [aria-disabled="true"]')).toHaveCount(0);
  expect(await main(page).innerText()).not.toMatch(FILL);
}

test('Hoy shows the whole day, and nothing where the way to the form would be', async ({ page }) => {
  await open(page, `/app/health${SOMEBODY}`, 'care');
  await expect(page.getByRole('link', { name: 'Llenar el día' })).toBeVisible();
  const text = (await page.getByTestId('salud-today').innerText()).trim();

  await open(page, `/app/health${SOMEBODY}`);
  await expect(page.getByTestId('verdict')).toHaveText('Van 3 de 9 pastillas.');
  await expectNoFill(page);
  // Everything else is there, warnings too.
  expect((await page.getByTestId('salud-today').innerText()).trim()).toBe(text.replace(/\s*Llenar el día$/, ''));
  await expect(page.getByTestId('urgent-banner').getByRole('link', { name: 'Llamar al médico de cabecera' })).toBeVisible();
  await expectFitsPhone(page, { hasCalls: true });
});

test('Días shows a saved day and one that nobody saved, both without the way to the form', async ({ page }) => {
  await open(page, `/app/health/dias${SOMEBODY}`);
  await expect(page.getByTestId('salud-days').getByRole('listitem')).toHaveCount(7);
  await expectNoFill(page);
  await page.getByTestId('salud-days').getByRole('listitem').nth(4).getByRole('link').click();
  await expect(page.getByTestId('verdict')).toBeVisible();
  await expectNoFill(page);
  await expectFitsPhone(page);

  await page.goto(`/app/health/dias${SOMEBODY}&dia=${fixtureDay(-12)}`);
  await expect(page.getByTestId('salud-days')).toContainText('Sin datos. Nadie guardó este día.');
  await expectNoFill(page);
  await expect(page.getByTestId('salud-days').getByRole('link', { name: 'Semana' })).toBeVisible();
  await expectFitsPhone(page);
});

test('the address of the form says so, with one way back to the same person, and writes nothing', async ({ page, request }) => {
  const writes: string[] = [];
  page.on('request', (sent) => {
    if (sent.url().includes('/api/health/')) writes.push(sent.url());
  });
  for (const query of [SOMEBODY, `${SOMEBODY}&dia=${fixtureDay(-1)}`, `${SOMEBODY}&dia=${fixtureDay(-12)}`]) {
    const run = await open(page, FORM + query);
    await expect(page.getByTestId('fill-closed')).toContainText(CLOSED);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Llenar el día');
    await expect(page.getByTestId('fill')).toHaveCount(0);
    await expect(main(page).locator('button, input, textarea, [role="tab"]')).toHaveCount(0);
    const link = main(page).getByRole('link');
    await expect(link).toHaveCount(1);
    await expect(link).toHaveText('Volver a Hoy');
    expectTouchTarget(await link.boundingBox());
    await expectFitsPhone(page);
    expect((await observed(request, run)).calls.filter((call) => call.method !== 'GET')).toEqual([]);

    await link.click();
    await expect(page).toHaveURL(`${HUB}/app/health${SOMEBODY}`);
    await expect(page.getByTestId('verdict')).toBeVisible();
  }
  expect(writes).toEqual([]);
});

test('the own form is closed too when the person may only look, and Back returns to where they were', async ({ page }) => {
  await open(page, '/app/health');
  await page.goto(FORM);
  await expect(main(page).getByText(CLOSED)).toBeVisible();
  await expect(main(page).getByRole('link', { name: 'Volver a Hoy' })).toHaveAttribute('href', '/app/health');
  await page.goBack();
  await expect(page.getByTestId('verdict')).toBeVisible();
});

test('the server decides it: neither the form nor the day of the person is in what it sends', async ({ page }) => {
  const sent = async (scenario: string) => {
    await signIn(page, scenario, newRun());
    const response = await page.request.get(`${FORM}${SOMEBODY}`);
    expect(response.status()).toBe(200);
    return response.text();
  };
  // The same words are in the page of somebody who may write, so that their absence says something.
  const full = await sent('care');
  expect(full).toContain('Pastilla e');
  expect(full).toContain('waterBottleMl');
  expect(full).not.toContain(CLOSED);
  const closed = await sent('viewonly');
  expect(closed).toContain(CLOSED);
  expect(closed).not.toContain('Pastilla');
  expect(closed).not.toContain('waterBottleMl');
});
