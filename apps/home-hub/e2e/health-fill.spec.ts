import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
import { expectCallsInView, expectFitsPhone, expectFitsWidth, fixtureDay, newRun, notInView, observed, signIn, spanishDay } from './health-support';
import { expectTouchTarget, HUB } from './nutrition-support';

const FORM = '/app/health/llenar';
const form = (page: Page) => page.getByTestId('fill');
const review = (page: Page) => page.getByTestId('fill-review');
const message = (page: Page) => page.getByTestId('fill-message');
const tab = (page: Page, name: string) => page.getByRole('tablist', { name: 'Qué anotar' }).getByRole('tab', { name, exact: true });
const moment = (page: Page, name: RegExp) => form(page).getByRole('tablist', { name: 'Momentos del día' }).getByRole('tab', { name });
const pill = (page: Page, name: string) => form(page).getByRole('group', { name: new RegExp(`^${name}`) });
const group = (page: Page, name: string) => form(page).getByRole('group', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const dialog = (page: Page) => page.getByRole('dialog');
const { care } = JSON.parse(readFileSync(join(__dirname, '../test-support/health-fixture.json'), 'utf8'));
/** Hours of the fixture are between 14:00 and 14:59 where the person lives. */
const AFTERNOON = /(?<!\d)2(:\d\d)? p\. m\./;

/** Every write the page sends, in order. */
function writesOf(page: Page) {
  const sent: { step: string; body: Record<string, unknown> }[] = [];
  page.on('request', (request: Request) => {
    const step = /\/api\/health\/(draft|confirm)$/.exec(request.url())?.[1];
    if (step) sent.push({ step, body: request.postDataJSON() });
  });
  return sent;
}

async function openForm(page: Page, scenario: string, query = '', run = newRun()) {
  await signIn(page, scenario, run);
  await page.goto(FORM + query);
  await expect(form(page)).toBeVisible();
  return run;
}

/** Marks the lunch pill of the care record, which is due now. */
const markLunch = (page: Page) => pill(page, 'Pastilla e').getByRole('button', { name: 'Tomada' }).click();
async function toReview(page: Page) {
  await button(page, 'Revisar').click();
  await expect(review(page)).toBeVisible();
}
const isMarked = (page: Page, name = 'Pastilla e') => (
  expect(pill(page, name).getByRole('button', { name: 'Tomada' })).toHaveAttribute('aria-pressed', 'true')
);
async function comeBack(page: Page) {
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    window.dispatchEvent(new Event('focus'));
  });
}

/** Holds what the service answers to one step, until the returned function lets it go and the page has it. */
async function holdAnswer(page: Page, step: 'draft' | 'confirm') {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  let arrived = () => {};
  const isThere = new Promise<void>((resolve) => { arrived = resolve; });
  await page.route(`**/api/health/${step}`, async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response }).catch(() => {}); // nobody waits for it any more
    arrived();
  });
  return async () => {
    letGo();
    await isThere;
    // What it must not do has no sign to wait for.
    await page.waitForTimeout(500);
  };
}
const dayChip = (page: Page) => page.getByLabel('Día', { exact: true });
async function enterWeight(page: Page, kilos = '70,1') {
  await tab(page, 'Presión').click();
  await page.getByLabel('Peso').fill(kilos);
}

test.beforeEach(async ({ page }) => page.setViewportSize({ width: 390, height: 740 }));

// ------------------------------------------------------------------ every tab on one phone screen

const TABS = {
  care: ['Pastillas', 'Agua', 'Orina', 'Presión', 'Comida'],
  standard: ['Pastillas', 'Presión', 'Síntomas'],
  pregnancy: ['Pastillas', 'Presión', 'Síntomas'],
};
for (const [scenario, tabs] of Object.entries(TABS)) {
  test(`the ${scenario} form has its tabs, and each fits one phone screen`, async ({ page }) => {
    // The day of somebody else has one line more: whose it is.
    await openForm(page, scenario, '?person=PSN-00007');
    await expect(page.getByRole('tablist', { name: 'Qué anotar' }).getByRole('tab')).toHaveText(tabs);
    for (const [index, name] of tabs.entries()) {
      await tab(page, name).click();
      await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true');
      await expect(button(page, 'Revisar')).toBeVisible();
      const next = form(page).getByTestId('next-tab');
      if (index + 1 < tabs.length) await expect(next).toHaveText(new RegExp(`^${tabs[index + 1]}`));
      else await expect(next).toHaveCount(0);
      await expectFitsPhone(page);
    }
    await expect(page.getByText('La comida se anota en Nutrición')).toHaveCount(scenario === 'care' ? 0 : 1);
  });
}

test('everything that is tapped is at least 44 px', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openForm(page, 'care');
  await markLunch(page);
  for (const name of TABS.care) {
    await tab(page, name).click();
    for (const one of await form(page).locator('button, input, textarea, select, a').all()) expectTouchTarget(await one.boundingBox());
  }
});

// ------------------------------------------------------------------ whose day, and which

test('the form of somebody else says whose day it is, and so does the review', async ({ page }) => {
  await openForm(page, 'care', '?person=PSN-00007');
  await expect(page.getByTestId('whose')).toHaveText('El día de Synthetic Care Context');
  await expect(page.getByLabel('Día', { exact: true })).toHaveValue('today');
  await markLunch(page);
  await toReview(page);
  await expect(page.getByTestId('whose')).toHaveText('El día de Synthetic Care Context');
  await expect(review(page)).toContainText(`Hoy, ${spanishDay(fixtureDay())}`);
});

test('the own day needs no name', async ({ page }) => {
  await openForm(page, 'care');
  await expect(page.getByRole('heading', { name: 'Llenar el día' })).toBeVisible();
  await expect(page.getByTestId('whose')).toHaveCount(0);
});

test('the date offers today, yesterday and another day, and asks before it drops what was entered', async ({ page }) => {
  await openForm(page, 'care', '?person=PSN-00001');
  const day = page.getByLabel('Día', { exact: true });
  await expect(day.locator('option')).toHaveText([`Hoy, ${spanishDay(fixtureDay())}`, `Ayer, ${spanishDay(fixtureDay(-1))}`, 'Otro día']);
  await day.selectOption('yesterday');
  await expect(page).toHaveURL(`${HUB}${FORM}?person=PSN-00001&dia=${fixtureDay(-1)}`);
  await expect(day).toHaveValue('yesterday');
  await pill(page, 'Pastilla a').getByRole('button', { name: /Cambiar|Tomada/ }).first().click();
  await tab(page, 'Agua').click();
  await group(page, '¿Cuánto quedó?').getByRole('button', { name: 'medio L' }).click();
  await day.selectOption('other');
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado.');
  await button(page, 'Seguir aquí').click();
  await expect(day).toHaveValue('yesterday');
  await expect(group(page, '¿Cuánto quedó?').getByRole('button', { name: 'medio L' })).toHaveAttribute('aria-pressed', 'true');
  await day.selectOption('other');
  await button(page, 'Salir sin guardar').click();
  await expect(page).toHaveURL(`${HUB}/app/health/dias?person=PSN-00001`);
});

test('a day chosen in Días opens that day at its first unmarked pill, and saves under its date', async ({ page }) => {
  const writes = writesOf(page);
  const run = newRun();
  await signIn(page, 'care', run);
  const date = fixtureDay(-2);
  await page.goto(`/app/health/dias?dia=${date}`);
  await page.getByRole('link', { name: 'Llenar este día' }).click();
  await expect(form(page)).toBeVisible();
  await expect(page.getByLabel('Día', { exact: true }).locator('option:checked')).toContainText(spanishDay(date));
  await expect(button(page, 'Ahora')).toHaveCount(0);
  await tab(page, 'Presión').click();
  await page.getByLabel('Peso').fill('70,1');
  await toReview(page);
  await button(page, 'Sí, guardar').click();
  await expect(page).toHaveURL(new RegExp(`/app/health/dias\\?dia=${date}&guardado=\\d+$`));
  await expect(page.getByTestId('saved-note')).toHaveText(/^Guardado a las 2(:\d\d)? p\. m\.$/);
  expect(writes[0].body.key).toBe(date);
});

test('an address that is not a day before today is today', async ({ page }) => {
  for (const dia of ['2027-02-31', 'ayer', fixtureDay(1), fixtureDay()]) {
    await openForm(page, 'care', `?dia=${dia}`);
    await expect(page.getByLabel('Día', { exact: true })).toHaveValue('today');
  }
});

test('past midnight the form still is the day in its title, and offers no "Ahora"', async ({ page }) => {
  const writes = writesOf(page);
  await page.clock.install({ time: new Date() });
  await openForm(page, 'care');
  await markLunch(page);
  await expect(button(page, 'Ahora')).toBeVisible();
  await page.clock.fastForward('11:00:00');
  await expect(button(page, 'Ahora')).toHaveCount(0);
  await expect(page.getByLabel('Día', { exact: true }).locator('option:checked')).toHaveText(`Ayer, ${spanishDay(fixtureDay())}`);
  await isMarked(page);
  await toReview(page);
  expect(writes).toHaveLength(1);
  expect(writes[0].body.key).toBe(fixtureDay());
  await expect(review(page)).toContainText(`Ayer, ${spanishDay(fixtureDay())}`);
});

// ------------------------------------------------------------------ what is entered

test('Pastillas opens at what is due now, and a new mark has no hour until somebody says one', async ({ page }) => {
  const writes = writesOf(page);
  await openForm(page, 'care');
  await expect(moment(page, /Almuerzo/)).toHaveAttribute('aria-selected', 'true');
  await markLunch(page);
  await toReview(page);
  await expect(review(page)).toContainText('Pastilla e, almuerzo');
  await expect(review(page)).toContainText('tomada, sin hora');
  expect((writes[0].body.payload as { doses: Record<string, unknown> }).doses.e).toEqual({ state: 'TAKEN' });

  await button(page, 'Corregir').click();
  await button(page, 'Ahora').click();
  await expect(form(page)).toContainText(AFTERNOON);
  await toReview(page);
  await expect(review(page)).toContainText(new RegExp(`tomada ${AFTERNOON.source}`));
  expect((writes[1].body.payload as { doses: Record<string, { time: string }> }).doses.e.time).toMatch(/^14:\d\d$/);
});

test('the answers stay under the finger when one of them is marked', async ({ page }) => {
  await openForm(page, 'care', '?momento=NIGHT');
  const answers = form(page).getByRole('button', { name: /^(Tomada|No tomó)$/ });
  const boxes = async () => Promise.all((await answers.all()).map((one) => one.boundingBox()));
  const before = await boxes();
  expect(before).toHaveLength(4);
  await answers.nth(0).click();
  await answers.nth(3).click();
  await expect(answers.nth(3)).toHaveAttribute('aria-pressed', 'true');
  expect(await boxes()).toEqual(before);
  await button(page, 'Ahora').click();
  await expect(form(page).getByText(AFTERNOON)).toHaveCount(1);
  expect(await boxes()).toEqual(before);
});

test('an hour can be chosen, but not one that has not come yet', async ({ page }) => {
  const writes = writesOf(page);
  await openForm(page, 'care');
  await markLunch(page);
  await page.getByLabel('Otra hora').fill('23:30');
  await expect(form(page)).toContainText('Esa hora todavía no ha llegado.');
  await button(page, 'Revisar').click();
  await expect(review(page)).toHaveCount(0);
  expect(writes).toEqual([]);
  await page.getByLabel('Otra hora').fill('13:15');
  await toReview(page);
  await expect(review(page)).toContainText('tomada 1:15 p. m.');
});

test('"Ahora" is an hour that has come, also when the minute just turned', async ({ page }) => {
  const minute = Math.floor(Date.now() / 60_000) * 60_000;
  await page.clock.setFixedTime(minute + 58_000);
  await openForm(page, 'care');
  await markLunch(page);
  await page.clock.setFixedTime(minute + 61_000);
  await button(page, 'Ahora').click();
  await expect(page.getByLabel('Otra hora')).toHaveValue(/^\d\d:\d\d$/);
  expect(await form(page).getByText('Esa hora todavía no ha llegado.').count()).toBe(0);
});

test('a saved pill says that it was taken, never who gave it, and changes only through "Cambiar"', async ({ page }) => {
  await openForm(page, 'care');
  await moment(page, /Desayuno/).click();
  const saved = pill(page, 'Pastilla a');
  await expect(saved).toContainText('ya tomada 8:05');
  await expect(form(page).getByTestId('last-saved')).toHaveText('Último en guardar: Luz, 12 p. m.');
  await expect(form(page).getByText('Luz')).toHaveCount(1);
  await expect(saved.getByRole('button', { name: 'Tomada' })).toHaveCount(0);
  await saved.getByRole('button', { name: 'Cambiar' }).click();
  await expect(saved.getByRole('button', { name: 'Tomada' })).toHaveAttribute('aria-pressed', 'true');
  await saved.getByRole('button', { name: 'No tomó' }).click();
  await toReview(page);
  await expect(review(page)).toContainText('no la tomó');
  await expect(review(page)).toContainText('antes: tomada 8:05');
});

test('the hour of a pill that was saved changes only by its own buttons', async ({ page }) => {
  await openForm(page, 'care', '?momento=BREAKFAST');
  await pill(page, 'Pastilla c').getByRole('button', { name: 'Tomada' }).click();
  await pill(page, 'Pastilla a').getByRole('button', { name: 'Cambiar' }).click();
  const [own, saved] = [group(page, '¿A qué hora? Pastilla c'), group(page, '¿A qué hora? Pastilla a')];
  await expect(saved.getByLabel('Otra hora')).toHaveValue('08:05');
  await expect(own.getByLabel('Otra hora')).toHaveValue('');
  await own.getByRole('button', { name: 'Ahora' }).click();
  await expect(own.getByLabel('Otra hora')).toHaveValue(/^14:\d\d$/);
  await expect(saved.getByLabel('Otra hora')).toHaveValue('08:05');
  await toReview(page);
  await expect(review(page).getByRole('region', { name: 'Vas a guardar' }).getByRole('listitem')).toHaveCount(1);
});

test('an hour that has not come is asked at its own pill, also after another one was marked', async ({ page }) => {
  await openForm(page, 'care', '?momento=NIGHT');
  await pill(page, 'Pastilla h').getByRole('button', { name: 'Tomada' }).click();
  await page.getByLabel('Otra hora').fill('23:30');
  await pill(page, 'Pastilla i').getByRole('button', { name: 'Tomada' }).click();
  await tab(page, 'Agua').click();
  await button(page, 'Revisar').click();
  const late = group(page, '¿A qué hora? Pastilla h');
  await expect(late).toContainText('Esa hora todavía no ha llegado.');
  await expect(late.getByLabel('Otra hora')).toBeFocused();
  await expect(group(page, '¿A qué hora? Pastilla i')).not.toContainText('Esa hora');
});

test('a day nobody filled says so, never 0', async ({ page }) => {
  await openForm(page, 'care', `?dia=${fixtureDay(-30)}&tab=URINE`);
  const elsewhere = group(page, 'En otro sitio').getByLabel('Veces en otro sitio');
  await expect(form(page)).toContainText('En la botella: nada anotado');
  await expect(elsewhere).toHaveText(/^—/);
  await form(page).getByRole('button', { name: 'media', exact: true }).click();
  await button(page, 'Una vez más en otro sitio').click();
  await expect(form(page)).toContainText('En la botella: 1 vez');
  await expect(elsewhere).toHaveText('1');
  for (const name of TABS.care) {
    await tab(page, name).click();
    await expect(form(page).getByTestId('last-saved')).toHaveCount(0);
    expect(await form(page).innerText(), name).not.toMatch(/(^|[^\d.,:])0 (veces|L|ml|kg)/m);
  }
});

test('a saved level is still there after a wrong tap', async ({ page }) => {
  await signIn(page, 'care', newRun());
  await saveElsewhere(page, { water: { opening_ml: 2000, closing_ml: 1700 } });
  await page.goto(`${FORM}?tab=WATER`);
  const levels = group(page, '¿Cuánto queda ahora?');
  await expect(levels.getByRole('button', { name: '1,7 L' })).toHaveAttribute('aria-pressed', 'true');
  await levels.getByRole('button', { name: '1,5 L' }).click();
  await levels.getByRole('button', { name: '1,7 L' }).click();
  await button(page, 'Revisar').click();
  await expect(message(page)).toContainText('Todavía no has anotado nada nuevo.');
});

test('another drink that somebody saved is shown, also when it comes after the tab was opened', async ({ page }) => {
  await openForm(page, 'care', '?tab=WATER');
  await expect(button(page, 'Otro líquido')).toBeVisible();
  await group(page, '¿Cuánto queda ahora?').getByRole('button', { name: '1 L', exact: true }).click();
  await saveElsewhere(page, { water: { opening_ml: 2000, other_ml: 200, other_text: 'Jugo' } });
  await comeBack(page);
  await button(page, 'Ver el día actualizado').click();
  await expect(page.getByLabel('¿Qué tomó?')).toHaveValue('Jugo');
  await expect(page.getByLabel('Cuántos ml')).toHaveValue('200');
  // Clearing a field does not take it away from under the finger.
  await page.getByLabel('¿Qué tomó?').fill('');
  await page.getByLabel('Cuántos ml').fill('');
  await expect(page.getByLabel('Cuántos ml')).toBeFocused();
});

test('the words of the levels stay inside their buttons on a small phone', async ({ page }) => {
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await openForm(page, 'care', '?tab=WATER');
    for (const one of await group(page, '¿Cuánto queda ahora?').getByRole('button').all()) {
      const room = await one.evaluate((node) => {
        const words = document.createRange();
        words.selectNodeContents(node.lastElementChild!);
        const [text, box] = [words.getBoundingClientRect(), node.getBoundingClientRect()];
        return { side: Math.min(text.left - box.left, box.right - text.right), lines: words.getClientRects().length };
      });
      const name = `${await one.innerText()} at ${width}`;
      expect(room.side, name).toBeGreaterThanOrEqual(6);
      expect(room.lines, name).toBe(1);
    }
  }
});

test('a pill already taken today under its old dose warns on the new one', async ({ page }) => {
  await openForm(page, 'changed');
  await moment(page, /Almuerzo/).click();
  await expect(form(page)).toContainText('Hoy ya tomada a la 1:10 p. m. con otra dosis. Pregunta antes de darla.');
  await expect(form(page)).toContainText('Ya no está en la lista');
});

test('a pill that left the list at one moment is never called gone alone, on Hoy, in the form and in the review', async ({ page }) => {
  await signIn(page, 'lessoften', newRun());
  await page.goto('/app/health');
  await expect(page.getByRole('list', { name: 'Cambios en la lista de pastillas' }).getByRole('listitem')).toHaveText([
    'Pastilla c 1 tableta, mediodía: ya no está en la lista. Hoy: no la tomó.', 'La lista de pastillas cambió hoy',
  ]);
  await expect(page.getByRole('list', { name: 'Pastillas que revisar' })).toHaveText('Pastilla c, desayuno: sin marcar. Llamar antes de darla tarde.');
  await page.getByRole('link', { name: 'Llenar el día' }).click();
  await moment(page, /Mediodía/).click();
  await expect(form(page).getByRole('heading', { name: 'Ya no está en la lista' })).toBeVisible();
  const gone = form(page).getByRole('group', { name: 'Pastilla c, 1 tableta, mediodía' });
  await expect(gone).toContainText('Pastilla c 1 tableta, mediodía');
  await expectFitsPhone(page);
  await gone.getByRole('button', { name: 'Cambiar' }).click();
  await gone.getByRole('button', { name: 'Tomada' }).click();
  await toReview(page);
  await expect(review(page)).toContainText('Pastilla c 1 tableta, mediodía');
  await expect(review(page)).toContainText('Pastilla c 1 tableta, desayuno: sigue sin marcar. Hoy ya tomada. Pregunta antes de darla.');
  await expectFitsPhone(page);
});

test('a pill that came into the list after the day was saved is never called gone, in the form and after it', async ({ page }) => {
  const writes = writesOf(page);
  await openForm(page, 'added', `?dia=${fixtureDay(-1)}`);
  await moment(page, /Noche/).click();
  await expect(form(page).getByRole('heading', { name: 'Entró en la lista después' })).toBeVisible();
  await pill(page, 'Pastilla n').getByRole('button', { name: 'Tomada' }).click();
  await expect(form(page)).not.toContainText('Ya no está en la lista');
  await expectFitsPhone(page);
  await toReview(page);
  await expect(review(page)).toContainText('Pastilla n, noche');
  await expect(review(page)).not.toContainText('lista');
  await button(page, 'Sí, guardar').click();
  await expect(page).toHaveURL(new RegExp(`/app/health/dias\\?dia=${fixtureDay(-1)}`));
  expect((writes[0].body.payload as { doses: Record<string, unknown> }).doses.n).toEqual({ state: 'TAKEN' });
  const changes = page.getByRole('list', { name: 'Cambios en la lista de pastillas' });
  await expect(changes).toContainText('Pastilla n entró en la lista después. Ese día: tomada.');
  await expect(page.locator('main')).not.toContainText('ya no está en la lista');
  await expect(page.getByTestId('verdict')).toHaveText('8 de 9 pastillas tomadas.');
  await expectFitsPhone(page);
});

test('changing tabs keeps what was entered, and Back closes a tab before it leaves', async ({ page }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  await page.goto('/app/health');
  await page.getByRole('link', { name: 'Llenar el día' }).click();
  await markLunch(page);
  await form(page).getByTestId('next-tab').click();
  await expect(tab(page, 'Agua')).toHaveAttribute('aria-selected', 'true');
  await group(page, '¿Cuánto queda ahora?').getByRole('button', { name: '1 L', exact: true }).click();
  await expect(form(page)).toContainText('Ha tomado 1 L');
  await page.goBack();
  await expect(tab(page, 'Pastillas')).toHaveAttribute('aria-selected', 'true');
  await isMarked(page);
  await tab(page, 'Agua').click();
  await expect(group(page, '¿Cuánto queda ahora?').getByRole('button', { name: '1 L', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // Everything lives in memory: phones are shared.
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toMatch(/1000|TAKEN|doses/);
});

test('every section goes out as the service takes it', async ({ page }) => {
  const writes = writesOf(page);
  await openForm(page, 'care');
  await tab(page, 'Agua').click();
  await button(page, 'La rellené').click();
  await expect(form(page)).toContainText('Falta una medida para saber cuánto ha tomado.');
  await group(page, 'La rellené: ¿cuánto quedaba?').getByRole('button', { name: 'medio L' }).click();
  await group(page, '¿Cuánto queda ahora?').getByRole('button', { name: '1,5 L' }).click();
  await button(page, 'Otro líquido').click();
  await page.getByLabel('¿Qué tomó?').fill('Jugo');
  await page.getByLabel('Cuántos ml').fill('200');
  await expect(form(page)).toContainText('Ha tomado 2,2 L');
  await tab(page, 'Orina').click();
  await form(page).getByRole('button', { name: 'media', exact: true }).click();
  await form(page).getByRole('button', { name: 'llena', exact: true }).click();
  await button(page, 'Quitar la última: llena').click();
  await button(page, 'Una vez más en otro sitio').click();
  await tab(page, 'Presión').click();
  await group(page, 'Noche').getByLabel('Alta').fill('119');
  await group(page, 'Noche').getByLabel('Baja').fill('78');
  await page.getByLabel('Peso').fill('70.1');
  await tab(page, 'Comida').click();
  await page.getByLabel('Almuerzo').fill('Arroz');
  await button(page, 'Mareo').click();
  await toReview(page);
  const payload = writes[0].body.payload as Record<string, unknown>;
  expect(payload.water).toEqual({ opening_ml: 2000, closing_ml: 1500, refills_left_ml: [500], other_ml: 200, other_text: 'Jugo' });
  expect(payload.urine).toEqual({ voids: [{ fill: 'FULL', time: '07:00' }, { fill: 'HALF', time: null }, { fill: 'HALF' }], elsewhere: 1 });
  expect(payload.bp).toEqual([
    { moment: 'MORNING', systolic: 121, diastolic: 79, pulse: 70, time: '08:10' }, { moment: 'NIGHT', systolic: 119, diastolic: 78 },
  ]);
  expect([payload.weight_g, payload.meals, payload.symptoms]).toEqual([70_100, { BREAKFAST: 'Pan', LUNCH: 'Arroz' }, { flags: ['DIZZINESS'] }]);
  await expect(review(page)).toContainText('2,2 L');
  await expect(review(page)).toContainText('4 veces');
});

test('without the size of the bottle the levels are typed in ml', async ({ page }) => {
  const writes = writesOf(page);
  await openForm(page, 'nobottle', '?tab=WATER');
  const now = group(page, '¿Cuánto queda ahora?').getByRole('textbox');
  await now.fill('1.500');
  await button(page, 'Revisar').click();
  await expect(form(page)).toContainText('Escribe los ml solo con números, sin puntos ni comas.');
  expect(writes).toEqual([]);
  await now.fill('700');
  await expectFitsPhone(page);
  await toReview(page);
  await expect(review(page)).toContainText('1,3 L');
});

test('a number that could mean two things is refused in its field before anything is sent', async ({ page }) => {
  const writes = writesOf(page);
  await openForm(page, 'care', '?tab=PRESSURE');
  await page.getByLabel('Peso').fill('705');
  await tab(page, 'Pastillas').click();
  await button(page, 'Revisar').click();
  await expect(tab(page, 'Presión')).toHaveAttribute('aria-selected', 'true');
  await expect(form(page)).toContainText('El peso va de 20 a 300 kg. ¿Falta la coma?');
  await expect(page.getByLabel('Peso')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Peso')).toBeFocused();
  expect(writes).toEqual([]);
});

test('nothing new is said, and nothing is asked of the service', async ({ page }) => {
  const writes = writesOf(page);
  await openForm(page, 'care');
  await button(page, 'Revisar').click();
  await expect(message(page)).toContainText('Todavía no has anotado nada nuevo.');
  expect(writes).toEqual([]);
});

test('"Falta de aire" asks to call at once, also without a network', async ({ page, context }) => {
  await openForm(page, 'care', '?person=PSN-00007');
  await tab(page, 'Comida').click();
  await context.setOffline(true);
  await button(page, 'Falta de aire').click();
  const warning = page.getByRole('region', { name: 'Avisos urgentes' });
  await expect(warning).toContainText('Falta de aire: llama al médico o a emergencias ahora');
  await expect(warning.getByRole('link', { name: /Llamar a emergencias/ })).toHaveAttribute('href', /^tel:/);
  await expect(warning.getByRole('link', { name: /Llamar al médico/ })).toHaveAttribute('href', 'tel:000111222');
  await context.setOffline(false);
  await expectFitsPhone(page, { hasCalls: true });
  // Nobody has to scroll to it on a small phone, and it does not go away with the tab.
  await page.setViewportSize({ width: 360, height: 640 });
  for (const name of TABS.care) {
    await tab(page, name).click();
    await expect(warning).toBeInViewport({ ratio: 0.99 });
  }
  // Comida is open: what was tapped is still there to be seen, and to be taken back.
  const [tapped, card] = [await button(page, 'Falta de aire').boundingBox(), await warning.boundingBox()];
  expect(tapped!.y + tapped!.height).toBeLessThanOrEqual(card!.y);
  await button(page, 'Falta de aire').click();
  await expect(warning).toHaveCount(0);
});

test('"Falta de aire" and a read that failed: the call stays on the screen at any text size, and nothing is cut', async ({ page }) => {
  await openForm(page, 'care');
  await tab(page, 'Comida').click();
  await button(page, 'Falta de aire').click();
  await page.route('**/api/health/fill', (route) => route.abort());
  await comeBack(page);
  await expect(page.getByTestId('fill-message')).toContainText('Salud no responde ahora.');
  const emergency = 'main a[href="tel:000"]';
  await expect(page.locator(emergency)).toHaveText(/Llamar a emergencias/);
  const textSize = (size: string) => page.evaluate((to) => { document.documentElement.style.fontSize = to; }, size);
  // Comida is the longest tab. The others have one button more under the card, the one to the next tab.
  for (const name of ['Comida', 'Presión']) {
    await page.setViewportSize({ width: 390, height: 740 });
    await tab(page, name).click();
    await expectCallsInView(page);
    expect(await notInView(page, '[data-main-button]'), name).toEqual([]);
    // With both cards it may scroll, and nothing of it is cut.
    await expectFitsWidth(page, { hasCalls: true });
    for (const [width, height] of [[390, 740], [360, 640], [320, 640], [320, 568]]) {
      await page.setViewportSize({ width, height });
      await textSize('200%');
      for (const part of [0, 0.5, 1]) {
        await page.evaluate((at) => {
          const root = document.scrollingElement!;
          window.scrollTo(0, at * (root.scrollHeight - root.clientHeight));
        }, part);
        await page.waitForTimeout(200);
        expect.soft(await notInView(page, emergency), `${name}, ${width}x${height}, scrolled to ${part}`).toEqual([]);
      }
      await textSize('');
    }
  }
});

test('"Falta de aire" that was not saved keeps its call after "Ver el día actualizado", on every tab and in the review', async ({ page }) => {
  await openForm(page, 'draft-raced', '?tab=MEALS');
  await button(page, 'Falta de aire').click();
  await button(page, 'Revisar').click();
  await button(page, 'Ver el día actualizado').click();
  await expect(page.getByRole('region', { name: 'Esto habías anotado' })).toContainText('falta de aire');
  await expect(button(page, 'Falta de aire')).toHaveAttribute('aria-pressed', 'false');
  const calls = page.getByRole('region', { name: 'Avisos urgentes' });
  for (const name of TABS.care) {
    await tab(page, name).click();
    await expect(calls.getByRole('link', { name: /Llamar a emergencias/ })).toBeVisible();
  }
  await enterWeight(page);
  await toReview(page);
  await expect(calls.getByRole('link', { name: /Llamar a emergencias/ })).toBeVisible();
  await button(page, 'Corregir').click();
  await button(page, 'Quitar').click();
  await expect(calls).toHaveCount(0);
});

test('a second "Ver el día actualizado" adds to what is listed, and the call for "Falta de aire" stays', async ({ page }) => {
  await openForm(page, 'care', '?tab=MEALS');
  await button(page, 'Falta de aire').click();
  await markLunchElsewhere(page);
  await comeBack(page);
  await button(page, 'Ver el día actualizado').click();
  await enterWeight(page);
  await saveElsewhere(page, { water: { opening_ml: 2000, closing_ml: 1700 } }, 1);
  await comeBack(page);
  await button(page, 'Ver el día actualizado').click();
  const listed = page.getByRole('region', { name: 'Esto habías anotado' }).getByRole('listitem');
  await expect(listed).toHaveText([/falta de aire/, /70,1 kg/]);
  const calls = page.getByRole('region', { name: 'Avisos urgentes' });
  await expect(calls.getByRole('link', { name: /Llamar a emergencias/ })).toBeVisible();
  await button(page, 'Quitar').click();
  await expect(listed).toHaveCount(0);
  await expect(calls).toHaveCount(0);
});

// ------------------------------------------------------------------ the review and the yes

test('the review says what will be saved, how the day stays and what is still unmarked', async ({ page, request }) => {
  const run = await openForm(page, 'care');
  await markLunch(page);
  await button(page, 'Ahora').click();
  await tab(page, 'Agua').click();
  await group(page, '¿Cuánto queda ahora?').getByRole('button', { name: '1 L', exact: true }).click();
  await toReview(page);
  await expect(page.getByRole('heading', { name: '¿Está bien?' })).toBeVisible();
  await expect(review(page).getByRole('region', { name: 'Vas a guardar' })).toContainText(/Pastilla e, almuerzo\s*tomada 2.*Agua en la botella\s*1\sL/);
  await expect(review(page).getByRole('region', { name: 'El día queda así' })).toContainText(/Pastillas\s*4 de 9\s*Agua\s*1\sL\s*Orina\s*2 veces/);
  await expect(review(page)).toContainText('Pastilla c sigue sin marcar. Llamar antes de darla tarde.');
  await expect(review(page).getByRole('link')).toHaveCount(0);
  await expectFitsPhone(page);

  await button(page, 'Corregir').click();
  await expect(tab(page, 'Agua')).toHaveAttribute('aria-selected', 'true');
  await expect(group(page, '¿Cuánto queda ahora?').getByRole('button', { name: '1 L', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await toReview(page);
  await page.goBack(); // on a phone, the same as "Corregir"
  await expect(form(page)).toBeVisible();
  await expect(tab(page, 'Agua')).toHaveAttribute('aria-selected', 'true');
  expect((await observed(request, run)).calls.filter((call) => call.path.endsWith('/confirm'))).toEqual([]);
});

test('what is still unmarked is in view at once, however much will be saved', async ({ page }) => {
  await openForm(page, 'care');
  await markLunch(page);
  await tab(page, 'Agua').click();
  await group(page, '¿Cuánto queda ahora?').getByRole('button', { name: '1 L', exact: true }).click();
  await enterWeight(page);
  for (const [name, high, low] of [['Mañana', '123', '78'], ['Noche', '122', '77']]) {
    await group(page, name).getByLabel('Alta').fill(high);
    await group(page, name).getByLabel('Baja').fill(low);
  }
  await tab(page, 'Comida').click();
  for (const meal of ['Desayuno', 'Almuerzo', 'Cena']) await page.getByLabel(meal).fill('Arroz con pollo, ensalada y un vaso de jugo');
  await toReview(page);
  expect((await review(page).getByRole('region', { name: 'Vas a guardar' }).getByRole('listitem').all()).length).toBeGreaterThan(6);
  const [note, save] = [
    await review(page).getByText('Pastilla c sigue sin marcar.').boundingBox(), await button(page, 'Sí, guardar').boundingBox(),
  ];
  expect(note!.y + note!.height).toBeLessThanOrEqual(save!.y);
});

test('with text at 200 % the main button lies over nothing, in the form and in its review', async ({ page }) => {
  await openForm(page, 'care', '?tab=PRESSURE');
  await group(page, 'Noche').getByLabel('Alta').fill('185');
  await group(page, 'Noche').getByLabel('Baja').fill('79');
  const isLastOf = async (screen: ReturnType<typeof form>) => {
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(300);
    const [all, main] = [await screen.boundingBox(), await page.locator('[data-main-button]').boundingBox()];
    expect(main!.y + main!.height).toBeGreaterThan(all!.y + all!.height - 40);
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  };
  await isLastOf(form(page));
  await toReview(page);
  await isLastOf(review(page));
});

for (const scenario of ['standard', 'pregnancy']) {
  test(`${scenario}: the review of a whole day fits one phone screen, also the one of somebody else`, async ({ page }) => {
    await openForm(page, scenario, '?person=PSN-00007');
    await pill(page, 'Pastilla b').getByRole('button', { name: 'Tomada' }).click();
    await enterWeight(page);
    for (const [name, high, low] of [['Mañana', '123', '78'], ['Noche', '122', '77']]) {
      await group(page, name).getByLabel('Alta').fill(high);
      await group(page, name).getByLabel('Baja').fill(low);
    }
    await tab(page, 'Síntomas').click();
    await button(page, 'Mareo').click();
    await toReview(page);
    await expect(review(page).getByRole('region', { name: 'Vas a guardar' })).toContainText(/Pastilla b.*70,1 kg/s);
    await expectFitsPhone(page);
  });
}

test('a warning of the service stands above the save button, with the call', async ({ page }) => {
  await openForm(page, 'care', '?tab=PRESSURE');
  await group(page, 'Noche').getByLabel('Alta').fill('185');
  await group(page, 'Noche').getByLabel('Baja').fill('79');
  await toReview(page);
  const warning = page.getByRole('region', { name: 'Avisos urgentes' });
  await expect(warning).toContainText('Presión 185/79: llama al médico');
  await expect(warning.getByRole('link', { name: /Llamar al médico/ })).toBeVisible();
  const [card, save] = [await warning.boundingBox(), await button(page, 'Sí, guardar').boundingBox()];
  expect(card!.y + card!.height).toBeLessThanOrEqual(save!.y);
  await expectFitsPhone(page, { hasCalls: true });
});

test('after a yes Hoy shows the new day and when it was saved', async ({ page, request }) => {
  const writes = writesOf(page);
  const run = await openForm(page, 'care', '?person=PSN-00001');
  await markLunch(page);
  await toReview(page);
  await button(page, 'Sí, guardar').click();
  await expect(page).toHaveURL(`${HUB}/app/health?person=PSN-00001&guardado=2`);
  await expect(page.getByTestId('saved-note')).toHaveText(new RegExp(`^Guardado a las ${AFTERNOON.source}$`));
  await expect(page.getByTestId('verdict')).toHaveText('Van 4 de 9 pastillas.');
  await expectFitsPhone(page);
  expect(writes.map((one) => one.step)).toEqual(['draft', 'confirm']);
  expect((await observed(request, run)).calls.filter((call) => call.method === 'POST')).toHaveLength(2);
});

test('the note of a save is only about the version it saved', async ({ page }) => {
  await signIn(page, 'care', newRun());
  for (const version of ['7', '0', 'x', '']) {
    await page.goto(`/app/health?guardado=${version}`);
    await expect(page.getByTestId('verdict')).toBeVisible();
    await expect(page.getByTestId('saved-note')).toHaveCount(0);
  }
});

test('two quick taps on the yes send one request', async ({ page }) => {
  const writes = writesOf(page);
  await openForm(page, 'care');
  await markLunch(page);
  await button(page, 'Revisar').dblclick();
  await expect(review(page)).toBeVisible();
  await page.route('**/api/health/confirm', async (route) => {
    await new Promise((resolve) => { setTimeout(resolve, 400); });
    await route.continue();
  });
  await button(page, 'Sí, guardar').dblclick();
  await expect(button(page, 'Guardando…')).toBeDisabled();
  await expect(page).toHaveURL(/guardado=2$/);
  expect(writes.map((one) => one.step)).toEqual(['draft', 'confirm']);
});

test('a yes whose answer got lost is asked again with the same draft, and saved once', async ({ page, request }) => {
  test.setTimeout(60_000);
  const writes = writesOf(page);
  const run = await openForm(page, 'confirm-lost');
  await markLunch(page);
  await toReview(page);
  await button(page, 'Sí, guardar').click();
  await expect(message(page)).toContainText('no se sabe si el día se guardó', { timeout: 30_000 });
  await expect(page.getByText(/no se guardó/i)).toHaveCount(0);
  await expect(button(page, 'Corregir')).toHaveCount(0);
  await expect(button(page, 'Sí, guardar')).toHaveCount(0);
  await button(page, 'Reintentar').click();
  await expect(page.getByTestId('saved-note')).toContainText('Guardado');
  const [draft, first, second] = writes;
  expect(writes).toHaveLength(3);
  expect(draft.step).toBe('draft');
  expect(first).toEqual(second);
  await expect(page).toHaveURL(/guardado=2$/);
  expect((await observed(request, run)).calls.filter((call) => call.path.endsWith('/drafts'))).toHaveLength(1);
});

// ------------------------------------------------------------------ what goes wrong

for (const step of ['draft', 'confirm'] as const) {
  test(`somebody saves the day first (${step}): it says who, and nothing is merged`, async ({ page }) => {
    const writes = writesOf(page);
    await openForm(page, `${step}-raced`);
    await markLunch(page);
    await tab(page, 'Agua').click();
    await group(page, '¿Cuánto queda ahora?').getByRole('button', { name: '1 L', exact: true }).click();
    await button(page, 'Revisar').click();
    if (step === 'confirm') await button(page, 'Sí, guardar').click();
    await expect(message(page)).toContainText('Luz guardó este día hace 2 minutos. No se guardó nada tuyo todavía.');
    await expect(button(page, 'Revisar')).toHaveCount(0);
    await button(page, 'Ver el día actualizado').click();
    const kept = page.getByRole('region', { name: 'Esto habías anotado' });
    await expect(kept).toContainText('Pastilla e, almuerzo');
    await expect(kept).toContainText('Agua en la botella');
    await tab(page, 'Pastillas').click();
    await expect(pill(page, 'Pastilla e').getByRole('button', { name: 'Tomada' })).toHaveAttribute('aria-pressed', 'false');
    await moment(page, /Desayuno/).click();
    await expect(pill(page, 'Pastilla c')).toContainText('ya tomada 2 p. m.');

    await moment(page, /Almuerzo/).click();
    await markLunch(page);
    await toReview(page);
    await button(page, 'Sí, guardar').click();
    await expect(page).toHaveURL(/guardado=3$/);
    const drafts = writes.filter((one) => one.step === 'draft');
    expect(drafts.map((one) => one.body.baseVersion)).toEqual([1, 2]);
  });
}

test('a review that expired is made again and has to be looked at again', async ({ page }) => {
  const writes = writesOf(page);
  const run = await openForm(page, 'confirm-expired');
  await markLunch(page);
  await toReview(page);
  await button(page, 'Sí, guardar').click();
  await expect(message(page)).toContainText('La revisión caducó');
  await expect(review(page)).toContainText('Pastilla e, almuerzo');
  expect(writes.map((one) => one.step)).toEqual(['draft', 'confirm', 'draft']);
  await signIn(page, 'care', run);
  await button(page, 'Sí, guardar').click();
  await expect(page).toHaveURL(/guardado=2$/);
  expect(writes[3].body.draftId).not.toBe(writes[1].body.draftId);
});

test('two changes without words are two lines, also when the review is made again', async ({ page }) => {
  await openForm(page, 'confirm-expired');
  await markLunch(page);
  const weight = { field: 'weight_g', before: 70_500, after: 70_100 };
  const unknown = [1, 2].map((after) => ({ field: `future.${after}`, before: null, after }));
  let isAgain = false;
  await page.route('**/api/health/draft', async (route) => {
    const response = await route.fetch();
    const draft = await response.json();
    await route.fulfill({ response, json: { ...draft, changes: [...draft.changes, ...(isAgain ? [weight] : []), ...unknown] } });
    isAgain = true;
  });
  const lines = review(page).getByRole('region', { name: 'Vas a guardar' }).getByRole('listitem');
  await toReview(page);
  await expect(lines).toHaveText([/^Pastilla e/, /^Otro dato/, /^Otro dato/]);
  await button(page, 'Sí, guardar').click();
  await expect(message(page)).toContainText('La revisión caducó');
  await expect(lines).toHaveText([/^Pastilla e/, /^Peso/, /^Otro dato/, /^Otro dato/]);
});

for (const scenario of ['draft-422', 'confirm-422']) {
  test(`a refused field opens the tab that has it (${scenario})`, async ({ page }) => {
    await openForm(page, scenario);
    await markLunch(page);
    await button(page, 'Revisar').click();
    if (scenario.startsWith('confirm')) await button(page, 'Sí, guardar').click();
    await expect(tab(page, 'Agua')).toHaveAttribute('aria-selected', 'true');
    await expect(group(page, '¿Cuánto queda ahora?')).toContainText('Este dato no se aceptó: va de 0 a 10000 ml.');
    await expect(message(page)).toContainText('No se guardó nada');
    await tab(page, 'Pastillas').click();
    await isMarked(page);
  });
}

test('an ended session keeps every entry and says how to go on', async ({ page }) => {
  const run = await openForm(page, 'draft-401');
  await markLunch(page);
  await button(page, 'Revisar').click();
  await expect(message(page)).toContainText('Tu sesión terminó. No se guardó nada, y lo que anotaste sigue aquí.');
  await expect(message(page).getByRole('link', { name: 'Entrar en otra pestaña' })).toHaveAttribute('target', '_blank');
  await isMarked(page);
  await signIn(page, 'care', run);
  await comeBack(page);
  await toReview(page);
  await expect(review(page)).toContainText('Pastilla e, almuerzo');
});

test('a service that does not answer keeps every entry, and the same button tries again', async ({ page }) => {
  const run = await openForm(page, 'draft-503');
  await markLunch(page);
  await button(page, 'Revisar').click();
  await expect(message(page)).toContainText('Salud no responde. No se guardó nada, y lo que anotaste sigue aquí.');
  await isMarked(page);
  await expectFitsPhone(page);
  await signIn(page, 'care', run);
  await toReview(page);
});

test('who may only look is told so, with the way back', async ({ page }) => {
  await openForm(page, 'draft-403', '?person=PSN-00007');
  await markLunch(page);
  await button(page, 'Revisar').click();
  await expect(message(page)).toContainText('Solo puedes ver los datos de Synthetic Care Context. No se guardó nada.');
  await message(page).getByRole('link', { name: 'Volver a Hoy' }).click();
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado. Si sales, se pierde.');
  await button(page, 'Seguir aquí').click();
  await isMarked(page);
  await message(page).getByRole('link', { name: 'Volver a Hoy' }).click();
  await button(page, 'Salir sin guardar').click();
  await expect(page).toHaveURL(`${HUB}/app/health?person=PSN-00007`);
  await expect(page.getByTestId('salud-today')).toBeVisible();
});

test('while the day is prepared it says so, and nothing can be sent twice', async ({ page }) => {
  const writes = writesOf(page);
  await openForm(page, 'care');
  await markLunch(page);
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  await page.route('**/api/health/draft', async (route) => { await held; await route.continue(); });
  await button(page, 'Revisar').click();
  await expect(button(page, 'Preparando…')).toBeDisabled();
  letGo();
  await expect(review(page)).toBeVisible();
  expect(writes).toHaveLength(1);
});

// ------------------------------------------------------------------ an answer counts only for the screen that asked

test('a yes that is answered after its form was left moves nobody', async ({ page }) => {
  await openForm(page, 'care');
  await markLunch(page);
  await toReview(page);
  const letGo = await holdAnswer(page, 'confirm');
  await button(page, 'Sí, guardar').click();
  await expect(button(page, 'Guardando…')).toBeVisible();
  await page.getByRole('navigation').getByRole('link', { name: 'Salud' }).click();
  await expect(dialog(page)).toContainText('¿Salir sin saber si se guardó?');
  await button(page, 'Salir').click();
  await page.getByLabel('Persona').selectOption('PSN-00007');
  await expect(page).toHaveURL(/\/app\/health\?person=PSN-00007$/);
  await page.getByRole('link', { name: 'Llenar el día' }).click();
  await moment(page, /Noche/).click();
  await pill(page, 'Pastilla h').getByRole('button', { name: 'Tomada' }).click();
  await letGo();
  await expect(page).toHaveURL(/\/app\/health\/llenar\?person=PSN-00007/);
  await isMarked(page, 'Pastilla h');
  await expect(message(page)).toHaveCount(0);
});

test('a refusal that comes after another day was opened puts nothing of the first day into it', async ({ page }) => {
  await openForm(page, 'draft-raced', `?dia=${fixtureDay(-1)}`);
  await enterWeight(page);
  const letGo = await holdAnswer(page, 'draft');
  await button(page, 'Revisar').click();
  await expect(button(page, 'Preparando…')).toBeVisible();
  await dayChip(page).selectOption('today');
  await button(page, 'Salir sin guardar').click();
  await expect(dayChip(page)).toHaveValue('today');
  await markLunch(page);
  await letGo();
  await expect(dayChip(page)).toHaveValue('today');
  await isMarked(page);
  await expect(message(page)).toHaveCount(0);
  await enterWeight(page, '70,2');
  await expect(button(page, 'Revisar')).toBeEnabled();
});

test('a refusal that comes after "Ver el día actualizado" does not bring the old entries back', async ({ page }) => {
  await openForm(page, 'care', '?tab=PRESSURE');
  await page.getByLabel('Peso').fill('70,1');
  await markLunchElsewhere(page);
  let letReadGo = () => {};
  const read = new Promise<void>((resolve) => { letReadGo = resolve; });
  await page.route('**/api/health/fill', async (route) => { await read; await route.continue().catch(() => {}); });
  const isReading = page.waitForRequest(/api\/health\/fill$/);
  await comeBack(page);
  await isReading;
  const letGo = await holdAnswer(page, 'draft');
  await button(page, 'Revisar').click();
  letReadGo();
  await button(page, 'Ver el día actualizado').click();
  await expect(page.getByLabel('Peso')).toHaveValue('70,5');
  await letGo();
  await expect(page.getByLabel('Peso')).toHaveValue('70,5');
  await expect(message(page)).toHaveCount(0);
  await expect(button(page, 'Revisar')).toBeEnabled();
});

test('a review that comes after its entries were thrown away does not open', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  await openForm(page, 'care');
  await enterWeight(page);
  // Past midnight the address without a date is another day, and the same form.
  await page.clock.fastForward('11:00:00');
  await expect(dayChip(page)).toHaveValue('yesterday');
  const letGo = await holdAnswer(page, 'draft');
  await button(page, 'Revisar').click();
  await expect(button(page, 'Preparando…')).toBeVisible();
  await dayChip(page).selectOption('today');
  await button(page, 'Salir sin guardar').click();
  await expect(page.getByLabel('Peso')).toHaveValue('70,5');
  await Promise.all([letGo(), page.clock.runFor(2_000)]);
  await expect(review(page)).toHaveCount(0);
  await expect(page.getByLabel('Peso')).toHaveValue('70,5');
  await expect(button(page, 'Revisar')).toBeEnabled();
});

for (const way of ['Corregir', 'Back']) {
  test(`${way} while an expired review is made again is the last word`, async ({ page }) => {
    await signIn(page, 'confirm-expired', newRun());
    await page.goto('/app/health');
    await page.getByRole('link', { name: 'Llenar el día' }).click();
    await markLunch(page);
    await toReview(page);
    const letGo = await holdAnswer(page, 'draft');
    await button(page, 'Sí, guardar').click();
    await expect(button(page, 'Preparando…')).toBeVisible();
    if (way === 'Corregir') await button(page, 'Corregir').click();
    else await page.goBack();
    await expect(form(page)).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    await letGo();
    await expect(review(page)).toHaveCount(0);
    await isMarked(page);
  });
}

test('coming back during the review reads the day again as soon as the review is over', async ({ page }) => {
  await openForm(page, 'care');
  await enterWeight(page);
  await toReview(page);
  await markLunchElsewhere(page);
  await comeBack(page);
  await expect(review(page)).toBeVisible();
  await button(page, 'Corregir').click();
  await expect(message(page)).toContainText('Guardaste este día en otro sitio');
  await button(page, 'Ver el día actualizado').click();
  await tab(page, 'Pastillas').click();
  await expect(moment(page, /Almuerzo/)).toContainText('1 de 1');
});

test('coming back while the day is prepared reads it again as soon as that is over', async ({ page }) => {
  await openForm(page, 'draft-503');
  await enterWeight(page);
  const letGo = await holdAnswer(page, 'draft');
  await button(page, 'Revisar').click();
  await expect(button(page, 'Preparando…')).toBeVisible();
  await comeBack(page);
  await expect(button(page, 'Preparando…')).toBeVisible();
  let reads = 0;
  page.on('request', (request) => { if (/api\/health\/fill$/.test(request.url())) reads += 1; });
  await letGo();
  await expect(message(page)).toContainText('Salud no responde.');
  await expect.poll(() => reads).toBe(1);
  await expect(page.getByLabel('Peso')).toHaveValue('70,1');
});

// ------------------------------------------------------------------ leaving

test('a call starts at once, whatever the form is doing, and the entries are still there', async ({ page }) => {
  const asked: string[] = [];
  page.on('dialog', (one) => { asked.push(one.type()); void one.accept(); });
  await openForm(page, 'confirm-503');
  await tab(page, 'Comida').click();
  await button(page, 'Falta de aire').click();
  const callBoth = async (where: string) => {
    for (const name of [/Llamar a emergencias/, /Llamar al médico/]) {
      await page.getByRole('region', { name: 'Avisos urgentes' }).getByRole('link', { name }).click();
      await page.waitForTimeout(300);
      expect(asked, `${where}: ${name}`).toEqual([]);
      await expect(dialog(page)).toHaveCount(0);
    }
  };
  await callBoth('form');
  await expect(button(page, 'Falta de aire')).toHaveAttribute('aria-pressed', 'true');
  await toReview(page);
  await callBoth('review');
  await button(page, 'Sí, guardar').click();
  await expect(button(page, 'Reintentar')).toBeVisible();
  await callBoth('a yes without an answer');
  await expect(review(page)).toContainText('Falta de aire');
  // Everything else that takes the page away still asks.
  await page.waitForTimeout(1_000);
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
});

test('a call starts at once also when the phone was busy at the tap', async ({ page }) => {
  const asked: string[] = [];
  page.on('dialog', (one) => { asked.push(one.type()); void one.accept(); });
  await openForm(page, 'care');
  await tab(page, 'Comida').click();
  await button(page, 'Falta de aire').click();
  const call = (await page.getByRole('link', { name: /Llamar a emergencias/ }).boundingBox())!;
  await page.evaluate(() => {
    window.addEventListener('click', () => { document.documentElement.dataset.tapped = String(Date.now()); }, { capture: true, once: true });
    setTimeout(() => {
      const end = performance.now() + 2_500;
      while (performance.now() < end); // nothing else runs in the page meanwhile
    });
  });
  await page.waitForTimeout(500);
  const touched = Date.now();
  await page.mouse.click(call.x + call.width / 2, call.y + call.height / 2);
  await expect(page.locator('html[data-tapped]')).toBeAttached();
  const handled = Number(await page.locator('html').getAttribute('data-tapped'));
  expect(handled - touched).toBeGreaterThan(1_200); // later than a call may say that the page is left
  await page.waitForTimeout(300);
  expect(asked).toEqual([]);
  await expect(button(page, 'Falta de aire')).toHaveAttribute('aria-pressed', 'true');
  // A second later the guard is on again.
  await page.waitForTimeout(1_000);
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
});

test('Back to another day, and "Salir sin guardar", is that day with nothing entered', async ({ page }) => {
  await openForm(page, 'care');
  await dayChip(page).selectOption('yesterday');
  await expect(dayChip(page)).toHaveValue('yesterday');
  await enterWeight(page);
  await page.goBack(); // closes the tab
  await expect(tab(page, 'Pastillas')).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await button(page, 'Salir sin guardar').click();
  await expect(page).toHaveURL(new RegExp(`${FORM}$`));
  await expect(dayChip(page)).toHaveValue('today');
  await tab(page, 'Presión').click();
  await expect(page.getByLabel('Peso')).toHaveValue('70,5');
  // Nothing is entered any more, so nothing is asked.
  await page.getByRole('navigation').getByRole('link', { name: 'Salud' }).click();
  await expect(page.getByTestId('salud-today')).toBeVisible();
});

test('"Salir" while nobody knows whether the day was saved leaves with one answer, also with tabs open', async ({ page }) => {
  await signIn(page, 'confirm-503', newRun());
  await page.goto('/app/health');
  await page.getByRole('link', { name: 'Llenar el día' }).click();
  await moment(page, /Noche/).click();
  await pill(page, 'Pastilla h').getByRole('button', { name: 'Tomada' }).click();
  await tab(page, 'Agua').click();
  await toReview(page);
  await button(page, 'Sí, guardar').click();
  await expect(button(page, 'Reintentar')).toBeVisible();
  await page.goBack();
  await expect(dialog(page)).toContainText('¿Salir sin saber si se guardó?');
  await expect(review(page)).toBeVisible();
  await button(page, 'Salir').click();
  await expect(page).toHaveURL(/\/app\/health$/);
  await expect(page.getByTestId('salud-today')).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});

test('when the day cannot be read again, its message is in the form, and another day or page asks before the entries are lost', async ({ page }) => {
  const run = await openForm(page, 'care');
  await markLunch(page);
  await signIn(page, '503', run);
  await comeBack(page);
  await expect(page.getByTestId('fill-message')).toContainText('Salud no responde ahora.');
  await isMarked(page);
  await dayChip(page).selectOption('yesterday');
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado.');
  await button(page, 'Seguir aquí').click();
  await expect(dayChip(page)).toHaveValue('today');
  await page.getByRole('navigation').getByRole('link', { name: 'Salud' }).click();
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado.');
  await button(page, 'Seguir aquí').click();
  await isMarked(page);
  await signIn(page, 'care', run);
  await dayChip(page).selectOption('yesterday');
  await button(page, 'Salir sin guardar').click();
  await expect(dayChip(page)).toHaveValue('yesterday');
  await dayChip(page).selectOption('today');
  await expect(dayChip(page)).toHaveValue('today');
  await expect(pill(page, 'Pastilla e').getByRole('button', { name: 'Tomada' })).toHaveAttribute('aria-pressed', 'false');
});

test('when the access is gone, another person or tab asks before the entries are lost', async ({ page }) => {
  const isDenied = () => expect(page.getByTestId('salud-today')).toContainText('No tienes permiso para ver los datos de salud de esta persona.');
  const run = await openForm(page, 'care');
  await markLunch(page);
  await signIn(page, '403', run);
  await comeBack(page);
  await isDenied();
  await page.getByLabel('Persona').selectOption('PSN-00007');
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado.');
  await button(page, 'Seguir aquí').click();
  await expect(page.getByLabel('Persona')).toHaveValue('PSN-00001');
  await page.getByRole('navigation', { name: 'Salud' }).getByRole('link', { name: 'Días' }).click();
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado.');
  await button(page, 'Seguir aquí').click();
  await signIn(page, 'care', run);
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await moment(page, /Almuerzo/).click(); // the form is a new one, and opens where a pill is unmarked
  await isMarked(page);

  await signIn(page, '403', run);
  await comeBack(page);
  await isDenied();
  await signIn(page, 'care', run);
  await page.getByLabel('Persona').selectOption('PSN-00007');
  await button(page, 'Salir sin guardar').click();
  await expect(page).toHaveURL(/person=PSN-00007$/);
  await expect(form(page)).toBeVisible();
  await expect(pill(page, 'Pastilla e').getByRole('button', { name: 'Tomada' })).toHaveAttribute('aria-pressed', 'false');
});

test('leaving with something entered asks first, inside the page: a link, Back, and a yes to leave', async ({ page }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  await page.goto('/app/health');
  await page.getByRole('link', { name: 'Llenar el día' }).click();
  await markLunch(page);

  await page.getByRole('navigation').getByRole('link', { name: 'Inicio' }).click();
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado.');
  await button(page, 'Seguir aquí').click();
  await expect(dialog(page)).toHaveCount(0);
  await isMarked(page);

  await page.goBack();
  await expect(dialog(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${FORM}$`));
  await button(page, 'Seguir aquí').click();
  await isMarked(page);
  await page.goBack();
  await button(page, 'Salir sin guardar').click();
  await expect(page).toHaveURL(/\/app\/health$/);
  await expect(page.getByTestId('salud-today')).toBeVisible();
});

test('leaving without anything entered asks nothing', async ({ page }) => {
  await openForm(page, 'care');
  await markLunch(page);
  await markLunch(page);
  await page.getByRole('navigation').getByRole('link', { name: 'Salud' }).click();
  await expect(page.getByTestId('salud-today')).toBeVisible();
});

/** A pill was entered, somebody else saved the day first, and what was entered is only listed. */
async function listEarlier(page: Page) {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await page.getByRole('link', { name: 'Llenar el día' }).click();
  await markLunch(page);
  await saveElsewhere(page, { weight_g: 70100 });
  await comeBack(page);
  await button(page, 'Ver el día actualizado').click();
  await expect(earlier(page)).toContainText('Pastilla e, almuerzo');
}
const earlier = (page: Page) => page.getByRole('region', { name: 'Esto habías anotado' });

for (const [way, leave] of [
  ['a link of the bar at the bottom', (page: Page) => page.getByRole('navigation').getByRole('link', { name: 'Inicio' }).click()],
  ['another day', async (page: Page) => { await dayChip(page).selectOption('yesterday'); }],
  ['Back', async (page: Page) => { await page.goBack(); }],
] as const) {
  test(`what is only listed in "Esto habías anotado" is not lost unasked: ${way}`, async ({ page }) => {
    await listEarlier(page);
    await leave(page);
    await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado. Si sales, se pierde.');
    await button(page, 'Seguir aquí').click();
    await expect(earlier(page)).toContainText('Pastilla e, almuerzo');
    await leave(page);
    await button(page, 'Salir sin guardar').click();
    await expect(earlier(page)).toHaveCount(0);
  });
}

test('closing the page asks too while "Esto habías anotado" is listed, and nothing asks after "Quitar"', async ({ page }) => {
  await listEarlier(page);
  const asked = page.waitForEvent('dialog', { timeout: 5_000 });
  await page.close({ runBeforeUnload: true });
  expect((await asked).type()).toBe('beforeunload');
  await (await asked).dismiss();
  await expect(earlier(page)).toContainText('Pastilla e, almuerzo');
  await button(page, 'Quitar').click();
  await page.getByRole('navigation').getByRole('link', { name: 'Inicio' }).click();
  await expect(page).toHaveURL(/\/app\/?(\?|$)/);
});

const LONG = `Le dolió la cabeza al levantarse.\n${'Durmió mal y bebió poco. '.repeat(6)}\nPor la tarde estaba mejor.`;
/** The text as somebody reads it, line by line. */
const linesOf = async (found: Locator) => (await found.innerText()).split('\n').map((line) => line.trim()).filter(Boolean);

test('a long note is whole and keeps its lines, in the review and in "Esto habías anotado"', async ({ page }) => {
  await openForm(page, 'care', '?tab=MEALS');
  await page.getByLabel('Otra cosa').fill(LONG);
  await toReview(page);
  const said = LONG.split('\n').map((line) => line.trim());
  const inReview = review(page).getByRole('listitem').filter({ hasText: 'Nota de síntomas' });
  expect(await linesOf(inReview)).toEqual(['Nota de síntomas', ...said]);
  await expectFitsWidth(page);
  await button(page, 'Corregir').click();
  await markLunchElsewhere(page);
  await comeBack(page);
  await button(page, 'Ver el día actualizado').click();
  expect(await linesOf(earlier(page).getByRole('listitem'))).toEqual(['Nota de síntomas', ...said]);
  await expectFitsWidth(page);
});

test('the review says that the rest of "Esto habías anotado" is not saved, and where it is', async ({ page }) => {
  const rest = (from: Page) => review(from).getByText(/Lo de «Esto habías anotado»/);
  await listEarlier(page);
  await enterWeight(page, '69,9');
  await toReview(page);
  await expect(rest(page)).toHaveText('Lo de «Esto habías anotado» que no está aquí no se guarda. Para verlo, toca Corregir.');
  await expectFitsPhone(page);
  await button(page, 'Corregir').click();
  await expect(earlier(page)).toContainText('Pastilla e, almuerzo');
  await button(page, 'Quitar').click();
  await toReview(page);
  await expect(rest(page)).toHaveCount(0);
});

test('a pasted text that is too long stays whole, says by how much, and is not sent until it fits', async ({ page }) => {
  const writes = writesOf(page);
  await openForm(page, 'care', '?tab=MEALS');
  const [note, lunch] = [page.getByLabel('Otra cosa'), page.getByLabel('Almuerzo')];
  await note.fill('a'.repeat(1012));
  await lunch.fill('b'.repeat(1001));
  await expect(note).toHaveValue('a'.repeat(1012));
  await button(page, 'Revisar').click();
  await expect(message(page)).toContainText('Hay 2 datos que corregir.');
  await expect(form(page)).toContainText('Es muy largo: quita 12 letras.');
  await expect(form(page)).toContainText('Es muy largo: quita 1 letra.');
  await expect(note).toHaveAttribute('aria-invalid', 'true');
  await expect(lunch).toBeFocused();
  expect(writes).toEqual([]);
  await lunch.fill('Arroz');
  await note.fill('a'.repeat(1000));
  await toReview(page);
  expect(writes).toHaveLength(1);
});

test('a form that is half filled survives a phone call', async ({ page }) => {
  await openForm(page, 'care');
  await markLunch(page);
  await button(page, 'Ahora').click();
  await comeBack(page);
  await isMarked(page);
  await expect(form(page)).toContainText(AFTERNOON);
});

/** Somebody saves other sections of the same day on another phone, after `saves` others. */
async function saveElsewhere(page: Page, sections: Record<string, object>, saves = 0) {
  const { payload, version } = care.summary.today;
  const send = async (step: string, data: object) => {
    const answer = await page.request.post(`${HUB}/app/api/health/${step}`, { headers: { Origin: HUB }, data: { person: 'PSN-00001', kind: 'DAY', ...data } });
    expect(answer.status(), step).toBe(200);
    return answer.json();
  };
  const { draftId } = await send('draft', {
    key: fixtureDay(), baseVersion: version + saves, payload: { ...payload, ...sections },
  });
  await send('confirm', { draftId });
}
/** Somebody marks the lunch pill there. */
const markLunchElsewhere = (page: Page) => saveElsewhere(page, { doses: { ...care.summary.today.payload.doses, e: { state: 'TAKEN', time: '14:01' } } });

test('whoever comes back to the form sees the pills that were marked elsewhere meanwhile', async ({ page }) => {
  await openForm(page, 'care');
  await expect(pill(page, 'Pastilla e').getByRole('button', { name: 'Tomada' })).toBeVisible();
  await markLunchElsewhere(page);
  await comeBack(page);
  await expect(pill(page, 'Pastilla e')).toContainText('ya tomada 2:01 p. m.');
  await expect(form(page).getByTestId('last-saved')).toContainText('Último en guardar: tú, ');
});

test('a pill that was marked elsewhere leaves the list of what to look at, also when it was there twice', async ({ page }) => {
  await signIn(page, 'twice', newRun());
  await page.goto('/app/health');
  const notes = page.getByRole('list', { name: 'Pastillas que revisar' }).getByRole('listitem');
  const last = 'Pastilla d sin marcar. Pregunta antes de darla.';
  await expect(notes).toHaveText([
    'Pastilla c, desayuno: sin marcar. Llamar antes de darla tarde.', 'Pastilla c, mediodía: sin marcar. Llamar antes de darla tarde.', last,
  ]);
  const taken = { state: 'TAKEN', time: '14:01' };
  const { d: _d, ...marked } = care.summary.today.payload.doses;
  void _d;
  await saveElsewhere(page, { doses: { ...marked, c: taken, c2: taken } });
  await page.getByRole('button', { name: 'Actualizar' }).click();
  await expect(page.getByTestId('verdict')).toHaveText('Van 4 de 10 pastillas.');
  await expect(notes).toHaveText([last]);
});

test('with something entered, coming back says that the day changed and keeps the entries until they are seen', async ({ page }) => {
  await openForm(page, 'care', '?tab=PRESSURE');
  await page.getByLabel('Peso').fill('70,1');
  await markLunchElsewhere(page);
  await comeBack(page);
  await expect(message(page)).toContainText('Guardaste este día en otro sitio hace un momento.');
  await expect(page.getByLabel('Peso')).toHaveValue('70,1');
  await button(page, 'Ver el día actualizado').click();
  await expect(page.getByRole('region', { name: 'Esto habías anotado' })).toContainText('70,1 kg');
  await tab(page, 'Pastillas').click();
  await expect(moment(page, /Almuerzo/)).toContainText('1 de 1');
});

test('without a network the entries wait behind the error, and nothing is asked over it', async ({ page, context }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await page.getByRole('link', { name: 'Llenar el día' }).click();
  await markLunch(page);
  await context.setOffline(true);
  await comeBack(page);
  const retry = page.getByRole('button', { name: 'Reintentar' });
  await expect(retry).toBeVisible();
  await expect(form(page)).toBeHidden();
  // Back would lose them, and its question cannot be seen here: it waits for the form.
  await page.goBack();
  await expect(retry).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await context.setOffline(false);
  await retry.click();
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado.');
  await button(page, 'Seguir aquí').click();
  await isMarked(page);
  await toReview(page);
});

test('Back to a form that was left shows the day as it is now, never the copy of before', async ({ page }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  await page.goto('/app/health');
  await page.getByRole('link', { name: 'Llenar el día' }).click();
  await expect(form(page)).toBeVisible();
  await page.getByRole('navigation').getByRole('link', { name: 'Salud' }).click();
  await expect(page.getByTestId('salud-today')).toBeVisible();
  await signIn(page, 'standard', run);
  await page.goBack();
  await expect(tab(page, 'Síntomas')).toBeVisible();
});

test('Forward to a form that somebody left before it was there reads the day again too', async ({ page }) => {
  const run = newRun();
  await signIn(page, 'care', run);
  await page.goto('/app/health');
  await expect(page.getByTestId('salud-today')).toBeVisible();
  // The read of the form arrives, but the check of the session does not let it be seen.
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  await page.route('**/api/context', async (route) => { await held; await route.continue().catch(() => {}); });
  await page.getByRole('link', { name: 'Llenar el día' }).click();
  await expect(page).toHaveURL(new RegExp(`${FORM}$`));
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/health$/);
  letGo();
  await expect(page.getByTestId('salud-today')).toBeVisible();
  await signIn(page, 'standard', run);
  await page.goForward();
  await expect(tab(page, 'Síntomas')).toBeVisible();
});

test('without settings there is no form, and it says what Hoy says', async ({ page }) => {
  for (const [scenario, text] of [['empty', 'Todavía no hay nada anotado.'], ['unset', 'Salud todavía no está configurada.'], ['503', 'Salud no responde ahora.']]) {
    await signIn(page, scenario, newRun());
    await page.goto(FORM);
    await expect(page.getByTestId('salud-today')).toContainText(text);
    await expect(form(page)).toHaveCount(0);
  }
});

test('one read of the record for the form of today, and one more for another day', async ({ page, request }) => {
  const run = await openForm(page, 'care');
  expect((await observed(request, run)).calls.map((call) => call.path)).toEqual(['/people/PSN-00001/summary']);
  const other = await openForm(page, 'care', `?dia=${fixtureDay(-1)}`);
  expect((await observed(request, other)).calls.map((call) => call.path).sort()).toEqual([
    `/people/PSN-00001/days/${fixtureDay(-1)}`, '/people/PSN-00001/summary',
  ]);
});
