import { expect, test, type Page } from '@playwright/test';
import { expectFitsPhone, fixtureDay, newRun, observed, potassiumWarning, signIn, spanishDay } from './health-support';
import { expectTouchTarget } from './nutrition-support';

const PHONE = { width: 390, height: 740 };
const panel = (page: Page) => page.getByTestId('salud-today');
const banner = (page: Page) => page.getByTestId('urgent-banner');
const tabs = (page: Page) => page.getByRole('navigation', { name: 'Salud' }).getByRole('link');
const moments = (page: Page) => page.getByRole('tablist', { name: 'Momentos del día' }).getByRole('tab');
const moment = (page: Page, name: string | RegExp) => page.getByRole('tab', { name });
const pills = (page: Page) => page.getByRole('tabpanel');
const read = (page: Page) => page.getByRole('button', { name: 'Actualizar' });
const main = (page: Page) => page.getByRole('link', { name: 'Llenar el día' });
const person = (page: Page) => page.getByRole('combobox', { name: 'Persona' });

test.use({ viewport: PHONE });

test('a person who is followed: the whole day on one phone screen', async ({ page }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await expect(page.getByTestId('verdict')).toHaveText('Van 3 de 9 pastillas.');
  await expect(tabs(page)).toHaveText(['Hoy', 'Días', 'Exámenes', 'Citas', 'Entender']);
  await expect(tabs(page).first()).toHaveAttribute('aria-current', 'page');

  await expect(pills(page)).toContainText('Ahora: almuerzo');
  await expect(pills(page)).toContainText('toca');
  await expect(pills(page)).toContainText('Pastilla e 1 tableta');
  await expect(moments(page)).toHaveText([
    'Desayuno sin marcar', 'Mediodía tomada 12:02 p. m.', 'Almuerzo ahora', '6 p. m. más tarde', 'Cena más tarde',
    'Noche más tarde',
  ]);

  const tiles = panel(page).locator('li').filter({ hasText: /^(Agua|Orina|Presión)/ });
  await expect(tiles).toHaveCount(3);
  await expect(tiles.nth(0)).toHaveText(/^Agua\s+falta una medida$/);
  await expect(tiles.nth(1)).toContainText('2 veces');
  await expect(tiles.nth(1)).toContainText('unos 750 ml');
  await expect(tiles.nth(2)).toContainText('121/79');
  await expect(tiles.nth(2).locator('line')).toHaveCount(7);

  await expect(panel(page)).toContainText('Pastilla c sin marcar. Llamar antes de darla tarde.');
  await expect(panel(page)).toContainText('Falta 1 dato del médico: agua');
  await expect(panel(page).getByText('Peso 70,5 kg', { exact: true })).toBeVisible();
  await expect(panel(page)).toContainText(`Medicina x: última vez ${spanishDay(fixtureDay(-7))}`);
  await expect(main(page)).toHaveAttribute('href', '/app/health/llenar');
  await expect(page.getByRole('note', { name: 'Demo mock data' })).toHaveCount(0);
  await expectFitsPhone(page);
});

test('a result beyond the limit of the doctor is on top, with the call', async ({ page }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await expect(banner(page)).toContainText(potassiumWarning());
  const call = banner(page).getByRole('link', { name: 'Llamar al médico de cabecera' });
  await expect(call).toHaveAttribute('href', 'tel:000111222');
  // The phone as somebody wrote it, not as it is dialed.
  await expect(call).toContainText('000 111 222');
  expectTouchTarget(await call.boundingBox());
});

test('breathlessness: the call to the doctor and to emergencies, side by side', async ({ page }) => {
  await signIn(page, 'callnow', newRun());
  await page.goto('/app/health');
  await expect(banner(page).getByRole('listitem')).toHaveText([
    'Falta de aire: llama al médico o a emergencias ahora', potassiumWarning(),
  ]);
  await expect(banner(page).getByRole('link', { name: 'Llamar a emergencias' })).toHaveAttribute('href', 'tel:000');
  await expect(banner(page).getByRole('link', { name: 'Llamar al médico de cabecera' })).toHaveAttribute('href', 'tel:000111222');
  await page.setViewportSize({ width: 360, height: 640 });
  for (const call of await banner(page).getByRole('link').all()) await expect(call).toBeInViewport({ ratio: 1 });
});

test('a phone that nobody wrote down is said, for the doctor and for emergencies', async ({ page }) => {
  await signIn(page, 'nophones', newRun());
  await page.goto('/app/health');
  await expect(banner(page)).toContainText('Falta el teléfono del médico');
  await expect(banner(page)).toContainText('Falta el teléfono de emergencias');
  await expect(banner(page).getByRole('link')).toHaveCount(0);
});

test('a pill already taken today with another dose is said beside the new one, and above the moments', async ({ page }) => {
  await signIn(page, 'changed', newRun());
  await page.goto('/app/health');
  const changes = page.getByRole('list', { name: 'Cambios en la lista de pastillas' });
  await expect(changes.getByRole('listitem')).toHaveText([
    'Pastilla e 1 tableta ya no está en la lista. Hoy: tomada 1:10 p. m.', 'La lista de pastillas cambió hoy',
  ]);
  await expect(pills(page)).toContainText('Ahora: almuerzo');
  await expect(pills(page).getByRole('listitem')).toHaveText([
    'Pastilla e 2 tabletasHoy ya tomada a la 1:10 p. m. con otra dosis. Pregunta antes de darla.',
  ]);
  await expect(pills(page)).not.toContainText('toca');
  const [above, now] = [(await changes.boundingBox())!, (await pills(page).boundingBox())!];
  expect(above.y + above.height).toBeLessThanOrEqual(now.y);
  await expect(page.getByRole('list', { name: 'Pastillas que revisar' })).toHaveText(/^Pastilla c sin marcar/);

  await moment(page, /Desayuno/).click();
  await expect(pills(page)).not.toContainText('ya tomada');
});

test('when the last days cannot be read, the top of the screen says that a warning may be missing', async ({ page }) => {
  await signIn(page, 'daysdown', newRun());
  await page.goto('/app/health');
  await expect(page.getByTestId('verdict')).toHaveText('Van 3 de 9 pastillas.');
  await expect(banner(page)).toContainText(potassiumWarning());
  const unknown = page.getByTestId('days-unknown');
  await expect(unknown).toContainText('No se pudieron leer los días anteriores. Puede faltar un aviso.');
  await page.setViewportSize({ width: 360, height: 640 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(unknown).toBeInViewport({ ratio: 1 });
  expect((await unknown.boundingBox())!.y).toBeLessThan((await page.getByTestId('verdict').boundingBox())!.y);
  // Days that were not read are no days without a reading: no dots.
  await expect(panel(page).locator('circle')).toHaveCount(0);

  await signIn(page, 'care', newRun());
  await unknown.getByRole('button', { name: 'Reintentar' }).click();
  await expect(unknown).toHaveCount(0);
});

test('the standard screen: four tabs, five tiles and nothing about an illness', async ({ page }) => {
  await signIn(page, 'standard', newRun());
  await page.goto('/app/health');
  await expect(page.getByTestId('verdict')).toHaveText('Va 1 de 2 pastillas.');
  await expect(tabs(page)).toHaveText(['Hoy', 'Días', 'Exámenes', 'Citas']);
  await expect(moments(page)).toHaveText(['Desayuno tomada 8:05', 'Noche sin marcar']);
  // Nobody said when each moment is, so none is "now" and no pills are open.
  await expect(pills(page)).toHaveCount(0);
  await expect(panel(page)).not.toContainText(/ahora/i);

  await expect(panel(page)).toContainText(/Presión\s+121\/79/);
  await expect(panel(page)).toContainText(/Peso\s+70,5 kg\s+hace 2 días: 70,4 kg/);
  await expect(panel(page)).toContainText(/Síntomas\s+nada anotado/);
  // With the year when it is not this one.
  const named = (days: number) => spanishDay(fixtureDay(days), fixtureDay(days).slice(0, 4) !== fixtureDay().slice(0, 4));
  await expect(panel(page)).toContainText(`${named(5)} 9:00, Dr X`);
  await expect(panel(page)).toContainText(`${named(-4)} 2 resultados`);
  await expect(panel(page)).not.toContainText(/Agua|Orina|límite/);
  await expect(banner(page)).toHaveCount(0);
  await expect(page.getByTestId('pregnancy')).toHaveCount(0);
  await expectFitsPhone(page);
});

test('pregnancy: the weeks and the due date on top of the standard screen', async ({ page }) => {
  await signIn(page, 'pregnancy', newRun());
  await page.goto('/app/health');
  await expect(page.getByTestId('pregnancy')).toHaveText(`24 semanas Fecha prevista: ${spanishDay(fixtureDay(112), true)}`);
  await expect(panel(page)).toContainText(/Peso\s+70,5 kg/);
  await expectFitsPhone(page);
});

test('a moment opens its pills without asking the server, and Back returns', async ({ page, request }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  await page.goto('/app/health?person=PSN-00001');
  await expect(moment(page, /Almuerzo/)).toHaveAttribute('aria-selected', 'true');
  await page.waitForLoadState('networkidle');
  const before = await observed(request, run);
  const requests: string[] = [];
  page.on('request', (one) => requests.push(one.url()));

  await moment(page, /Desayuno/).click();
  await expect(page).toHaveURL(/\/app\/health\?person=PSN-00001&momento=BREAKFAST$/);
  await expect(moment(page, /Desayuno/)).toHaveAttribute('aria-selected', 'true');
  await expect(pills(page).getByRole('listitem')).toHaveText([
    'Pastilla a 1 tabletatomada 8:05', 'Pastilla b 1 tabletatomada 8:05', 'Pastilla c 1 tabletasin marcar',
  ]);
  await expectFitsPhone(page);
  await moment(page, /Noche/).click();
  await expect(pills(page)).toContainText('Pastilla h');

  await page.goBack();
  await expect(page).toHaveURL(/\/app\/health\?person=PSN-00001$/);
  await expect(pills(page)).toContainText('Ahora: almuerzo');
  await page.waitForTimeout(500);
  expect(requests).toEqual([]);
  expect(await observed(request, run)).toEqual(before);
});

test('without a "now" a moment opens on a tap and Back closes it', async ({ page }) => {
  await signIn(page, 'standard', newRun());
  await page.goto('/app/health');
  await moment(page, /Noche/).click();
  await expect(pills(page)).toContainText('Pastilla b');
  await expectFitsPhone(page);
  await page.goBack();
  await expect(moments(page)).toHaveCount(2);
  await expect(pills(page)).toHaveCount(0);
});

test('pregnancy: a moment that is open fits too, under the weeks', async ({ page }) => {
  await signIn(page, 'pregnancy', newRun());
  await page.goto('/app/health');
  await expect(tabs(page)).toHaveText(['Hoy', 'Días', 'Exámenes', 'Citas', 'Entender']);
  await moment(page, /Noche/).click();
  await expect(pills(page)).toContainText('Pastilla b');
  await expectFitsPhone(page);
});

test('a link can open a moment, and an unknown one is ignored', async ({ page }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health?momento=NIGHT');
  await expect(moment(page, /Noche/)).toHaveAttribute('aria-selected', 'true');
  await expect(pills(page)).toContainText('Pastilla i');
  await page.goto('/app/health?momento=nada');
  await expect(pills(page)).toContainText('Ahora: almuerzo');
});

test('the moments work from the keyboard', async ({ page }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await moment(page, /Almuerzo/).focus();
  await page.keyboard.press('ArrowRight');
  await expect(moment(page, /6 p\. m\./)).toBeFocused();
  await expect(pills(page)).toContainText('Ahora: almuerzo');
  await page.keyboard.press('Enter');
  await expect(pills(page)).toContainText('Pastilla f');
  await page.keyboard.press('End');
  await expect(moment(page, /Noche/)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(moment(page, /Desayuno/)).toBeFocused();
  // One stop for the whole group: Tab goes on to the open pills.
  await moment(page, /6 p\. m\./).focus();
  await page.keyboard.press('Tab');
  await expect(pills(page)).toBeFocused();
});

test('everything that is tapped is at least 44 px', async ({ page }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await expect(panel(page)).toBeVisible();
  const targets = page.locator('main').locator('a, button, select');
  expect(await targets.count()).toBeGreaterThan(12);
  for (const box of await targets.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON()))) {
    expectTouchTarget(box);
    expect(box.width).toBeGreaterThanOrEqual(43.99);
  }
});

test('one read of the summary and one of the last days, without the session cookie', async ({ page, request }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  await page.goto('/app/health');
  await expect(panel(page)).toContainText('Van 3 de 9');
  const { mints, calls } = await observed(request, run);
  expect(mints).toBe(2);
  expect(calls.map((call) => call.path).sort()).toEqual([
    `/people/PSN-00001/days?start=${fixtureDay(-7)}&end=${fixtureDay(1)}`, '/people/PSN-00001/summary',
  ]);
  expect(calls.every((call) => !call.hasCookie)).toBe(true);
});

test('no permission, an ended session and a service that is down each say what to do', async ({ page }) => {
  await signIn(page, '403', newRun());
  await page.goto('/app/health');
  await expect(panel(page)).toHaveText('No tienes permiso para ver los datos de salud de esta persona. Pídelo a quien administra Olin en casa.');
  await expect(tabs(page)).toHaveCount(4);

  await signIn(page, '401', newRun());
  await page.goto('/app/health');
  await expect(panel(page)).toContainText('Tu sesión terminó. Inicia sesión para ver Salud.');
  await expect(panel(page).getByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute('href', 'http://127.0.0.1:3322/login');

  await signIn(page, 'badbody', newRun());
  await page.goto('/app/health');
  await expect(panel(page)).toHaveText('No se pudo leer Salud. Avisa a quien administra Olin en casa.');

  await signIn(page, '503', newRun());
  await page.goto('/app/health');
  await expect(panel(page)).toContainText('Salud no responde ahora. Inténtalo de nuevo.');
  await signIn(page, 'standard', newRun());
  await panel(page).getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.getByTestId('verdict')).toHaveText('Va 1 de 2 pastillas.');
});

test('a person with nothing set up starts with the profile, and reads nothing about an illness', async ({ page }) => {
  await signIn(page, 'empty', newRun());
  await page.goto('/app/health');
  await expect(panel(page)).toContainText('Todavía no hay nada anotado.');
  await expect(tabs(page)).toHaveText(['Hoy', 'Días', 'Exámenes', 'Citas']);
  await expect(panel(page).getByRole('link', { name: 'Elegir el perfil' })).toHaveAttribute('href', '/app/health/perfil');
  expect(await page.locator('main').innerText()).not.toMatch(/enferm|condición|límite|médico|embarazo|pastilla|error/i);
  await expectFitsPhone(page);
});

test('with tests and limits but no settings, "nothing yet" would be false', async ({ page }) => {
  await signIn(page, 'unset', newRun());
  await page.goto('/app/health');
  await expect(banner(page)).toContainText('Potasio 5,9 del');
  await expect(banner(page).getByRole('link', { name: 'Llamar al médico' })).toHaveAttribute('href', 'tel:000111222');
  await expect(panel(page)).toContainText('Salud todavía no está configurada.');
  await expect(panel(page)).not.toContainText('nada anotado');
  await expect(page.getByRole('link', { name: 'Elegir el perfil' })).toBeVisible();
  // Without a time zone the service has no days at all: that is no failed read.
  await expect(page.getByTestId('days-unknown')).toHaveCount(0);
});

test('the screen says which day it is about and when it was read, and reads again when somebody returns', async ({ page, request }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  await page.goto('/app/health');
  await expect(read(page)).toBeVisible();
  await expect(page.locator('main header')).toContainText(new RegExp(`${spanishDay(fixtureDay())}, leído 2(:\\d\\d)? p\\. m\\.`));
  expectTouchTarget(await read(page).boundingBox());
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 360, height: 640 });
  expect((await read(page).boundingBox())!.height, 'one line on a small phone').toBeLessThan(50);
  await page.setViewportSize(size);
  await moment(page, /Desayuno/).click();
  const before = await observed(request, run);
  expect(before.mints).toBe(2);

  // A phone that comes back tells the page twice; the record changed meanwhile.
  await signIn(page, 'standard', run);
  await page.evaluate(() => {
    const kept = window as typeof window & { verdicts: string[] };
    kept.verdicts = [];
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    window.dispatchEvent(new Event('focus'));
    new MutationObserver(() => {
      const verdict = document.querySelector('[data-testid="verdict"]')?.textContent;
      if (verdict) kept.verdicts.push(verdict);
    }).observe(document.body, { subtree: true, childList: true });
  });
  await expect(page.getByTestId('verdict')).toHaveText('Va 1 de 2 pastillas.');
  // The day that was on the screen before never comes back as if it were today's.
  const verdicts = await page.evaluate(() => (window as typeof window & { verdicts: string[] }).verdicts);
  expect([...new Set(verdicts)]).toEqual(['Va 1 de 2 pastillas.']);
  await expect(pills(page)).toContainText('Desayuno');
  await page.waitForTimeout(1_500);
  expect((await observed(request, run)).mints).toBe(4);

  await signIn(page, 'care', run);
  await read(page).click();
  await expect(page.getByTestId('verdict')).toHaveText('Van 3 de 9 pastillas.');
  expect((await observed(request, run)).mints).toBe(6);
});

test('a phone that comes back without a network reads the day when it has one again', async ({ page, context }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await expect(read(page)).toBeVisible();
  const asked: string[] = [];
  page.on('request', (one) => { if (new URL(one.url()).pathname.startsWith('/app/health')) asked.push(one.url()); });
  const comeBack = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await context.setOffline(true);
  await comeBack();
  await expect(panel(page)).toHaveCount(0);
  // Asking for the page now would leave the app for the error page of the browser.
  await page.waitForTimeout(500);
  expect(asked).toEqual([]);

  await context.setOffline(false);
  await signIn(page, 'standard', newRun());
  await comeBack();
  await expect(page.getByTestId('verdict')).toHaveText('Va 1 de 2 pastillas.');
  expect(asked).toHaveLength(1);
});

test('coming back to Hoy with Back from another page reads the day again', async ({ page, request }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  await page.goto('/app/health');
  await expect(read(page)).toBeVisible();
  await page.getByRole('link', { name: 'Ajustes', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/settings/);
  await signIn(page, 'standard', run);
  await page.goBack();
  await expect(page.getByTestId('verdict')).toHaveText('Va 1 de 2 pastillas.');
  expect((await observed(request, run)).mints).toBe(4);
});

test('showing or hovering the Salud link reads nothing, and it is active inside the area', async ({ page, request }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  const asked: string[] = [];
  page.on('request', (one) => { if (new URL(one.url()).pathname.startsWith('/app/health')) asked.push(one.url()); });
  await page.goto('/app/calendar');
  const link = page.getByRole('link', { name: 'Salud', exact: true });
  await expect(link).toBeVisible();
  await link.hover();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1_000);
  expect(asked).toEqual([]);
  expect(await observed(request, run)).toEqual({ mints: 0, calls: [] });
  await link.click();
  await expect(panel(page)).toContainText('Van 3 de 9');
  await expect(link).toHaveAttribute('aria-current', 'page');
});

test('the record on the screen is always the one of the person named above it', async ({ page }) => {
  await signIn(page, 'family', newRun());
  await page.goto('/app/health');
  await expect(person(page)).toHaveValue('PSN-00001');
  await expect(page.getByTestId('verdict')).toHaveText('Va 1 de 2 pastillas.');

  // Every state the page passes through on the way to the other person and back.
  await page.evaluate(() => {
    const seen = window as typeof window & { mixed: string[] };
    seen.mixed = [];
    const VERDICTS: Record<string, string> = { 'PSN-00001': 'Va 1 de 2 pastillas.', 'PSN-00007': 'Van 3 de 9 pastillas.' };
    new MutationObserver(() => {
      const name = document.querySelector<HTMLSelectElement>('select[aria-label="Persona"]')?.value;
      const verdict = document.querySelector('[data-testid="verdict"]')?.textContent;
      if (name && verdict && VERDICTS[name] !== verdict) seen.mixed.push(`${name}: ${verdict}`);
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await person(page).selectOption('PSN-00007');
  await expect(page).toHaveURL(/\/app\/health\?person=PSN-00007$/);
  await expect(page.getByTestId('verdict')).toHaveText('Van 3 de 9 pastillas.');
  await expect(tabs(page).nth(1)).toHaveAttribute('href', '/app/health/dias?person=PSN-00007');
  await expect(main(page)).toHaveAttribute('href', '/app/health/llenar?person=PSN-00007');
  await page.goBack();
  await expect(page.getByTestId('verdict')).toHaveText('Va 1 de 2 pastillas.');
  await expect(banner(page)).toHaveCount(0);
  expect(await page.evaluate(() => (window as typeof window & { mixed: string[] }).mixed)).toEqual([]);
});

test('one person alone sees no list of people', async ({ page }) => {
  await signIn(page, 'standard', newRun(), '-self-only');
  await page.goto('/app/health');
  await expect(panel(page)).toBeVisible();
  await expect(person(page)).toHaveCount(0);
});

/** The name has 31 letters, and the line with the hour is the widest one of the year. */
async function openWide(page: Page, scenario: string, path: string) {
  await signIn(page, scenario, newRun(), '-long-name');
  await page.goto(`/app/health${path}${path.includes('?') ? '&' : '?'}person=PSN-00007`);
  const line = page.locator('header').filter({ has: person(page) }).getByRole('button').locator('span').first();
  await line.evaluate((one) => { one.textContent = '28 sept, leído 12:52 p. m.'; });
  return line;
}

test('the line with the hour stays one line: the name beside it gives way, and is whole in its list', async ({ page }) => {
  const line = await openWide(page, 'care', '');
  await expect(person(page).locator('option:checked')).toHaveText('Synthetic Care Context Longname');
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 740 });
    expect((await line.boundingBox())!.height, `px of the line at ${width}`).toBeLessThan(20);
    const [text, name] = [(await line.boundingBox())!, (await person(page).boundingBox())!];
    expect(text.x + text.width, `the line beside the name at ${width}`).toBeLessThanOrEqual(name.x);
    expect(name.height, `px of the name at ${width}`).toBeLessThanOrEqual(46);
  }
});

for (const [what, path] of [
  ['Hoy with the pills of a moment open', '?momento=BREAKFAST'], ['La historia', '/entender'],
  ...['datos', 'cuidados', 'pastillas', 'examenes'].map((part) => [`Urgencias, ${part}`, `/entender?parte=urgencias&ficha=${part}`]),
]) {
  test(`${what} fits one phone screen also with a long name`, async ({ page }) => {
    await openWide(page, 'care', path);
    await expectFitsPhone(page);
  });
}
