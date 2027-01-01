import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { expectFitsPhone, expectFitsWidth, fixtureDay, observed as healthOf } from './health-support';
import { berlinDaysAgo, expectTouchTarget, HUB, newRun, NUTRITION, observed as nutritionOf } from './nutrition-support';

// One profile for Nutrición and Salud: chosen on one screen, reviewed, and saved in both with one yes.

const HEALTH = 'http://127.0.0.1:9938';
const PATH = '/app/health/perfil';
const SOMEBODY = '?person=PSN-00007';
const ILLNESS = 'Una condición de ejemplo';
const ONE = 'Un perfil para Nutrición y Salud.';
/** All that is said of a yes that may have saved something, or a part of it, until a save is confirmed. */
const NOT_KNOWN = 'No se sabe si todo quedó guardado. Míralo después en Perfil.';

test.use({ viewport: { width: 390, height: 740 }, timezoneId: 'America/Bogota' });

const main = (page: Page) => page.locator('main');
const form = (page: Page) => page.getByTestId('profile-choice');
const review = (page: Page) => page.getByTestId('profile-review');
const saved = (page: Page) => page.getByTestId('profile-saved');
const kind = (page: Page, name: string) => page.getByRole('radio', { name });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const message = (page: Page) => page.getByTestId('fill-message');
const dialog = (page: Page) => page.getByRole('dialog');

/** A session with a scenario for each service: `nutrition` of fake-nutrition.mjs and `health` of fake-health.mjs. */
const sessionOf = (run: string, { nutrition = 'none', health = 'standard', variant = '' } = {}) => (
  `authenticated${variant}-nutr-${nutrition}-run${run}-health-${health}-run${run}`
);
type Scenarios = Parameters<typeof sessionOf>[1];
async function open(page: Page, path: string, scenarios: Scenarios = {}) {
  const run = newRun();
  await page.context().addCookies([{
    name: 'episteck_home_session', url: HUB, httpOnly: true, sameSite: 'Lax', value: sessionOf(run, scenarios),
  }]);
  await page.goto(path);
  return run;
}

/** The same by a link of the app, so that Back is a step inside it. */
async function openFromNutrition(page: Page, scenarios: Scenarios = {}) {
  const run = await open(page, '/app/nutrition/perfil', { nutrition: 'mode-only', health: 'pregnancy', ...scenarios });
  await page.getByRole('link', { name: 'Cambiar el perfil' }).click();
  await expect(form(page)).toBeVisible();
  return run;
}

/** Everything a yes sent to the services, in the words of the service. */
async function writesOf(request: APIRequestContext, run: string) {
  const short = ({ method, path }: { method?: string; path: string }) => `${method} ${path.replace(/[0-9a-f]{32}/, 'ID')}`;
  const [nutrition, health] = await Promise.all([nutritionOf(request, run), healthOf(request, run)]);
  const isWrite = ({ method = 'GET' }: { method?: string }) => method !== 'GET';
  return { nutrition: nutrition.calls.filter(isWrite).map(short), health: health.calls.filter(isWrite).map(short) };
}
/** What the page sent to the two routes. */
function sentBy(page: Page) {
  const sent: { step: string; body: Record<string, unknown> }[] = [];
  page.on('request', (one) => {
    const step = /\/api\/profile\/(\w+)$/.exec(one.url())?.[1];
    if (step) sent.push({ step, body: one.postDataJSON() });
  });
  return sent;
}

/** Somebody changes the profile in the chat, which writes to the same service. `nutrition` is the scenario of the test. */
async function changeInChat(request: APIRequestContext, run: string, nutrition: string, mode: string, dueDate: string | null = null) {
  const answer = await request.put(`${NUTRITION}/profile/PSN-00001/mode`, {
    headers: { 'x-episteck-delegation': `chat.${nutrition}.${run}` }, data: { mode, due_date: dueDate },
  });
  expect(answer.ok()).toBe(true);
}
/** Somebody changes the size of the water bottle in Salud, which is in the same record as the profile. */
const changeBottle = (request: APIRequestContext, run: string) => changeSettings(request, run, { water_bottle_ml: 1500 });
/** Somebody changes the profile of Salud alone, as the chat can. */
const changeProfile = (request: APIRequestContext, run: string, profile: object) => changeSettings(request, run, { profile });
async function changeSettings(request: APIRequestContext, run: string, changed: object) {
  const options = { headers: { 'x-episteck-delegation': `other.care.${run}` } };
  const person = `${HEALTH}/people/PSN-00001`;
  const { settings } = await (await request.get(`${person}/summary`, options)).json();
  const draft = await request.post(`${person}/drafts`, {
    ...options, data: { kind: 'SETTINGS', key: null, base_version: settings.version, payload: { ...settings.payload, ...changed } },
  });
  expect(draft.ok()).toBe(true);
  expect((await request.post(`${person}/drafts/${(await draft.json()).draft_id}/confirm`, { ...options, data: { kind: 'SETTINGS' } })).ok()).toBe(true);
}
/** The next yes gets this answer, and never comes to the Hub. */
async function answersYes(page: Page, status: number, body: object) {
  await page.route('**/api/profile/confirm', (route) => route.fulfill({ status, json: body }), { times: 1 });
}
/** The page is read again only as in a session with these scenarios, until `end`. `next` waits for one such read. */
async function readsGet(page: Page, run: string, scenarios: Scenarios) {
  const isRead = (url: URL) => url.pathname === PATH && url.searchParams.has('_rsc');
  await page.route(isRead, async (route) => {
    const headers = { ...route.request().headers(), cookie: `episteck_home_session=${sessionOf(run, scenarios)}` };
    await route.fulfill({ response: await route.fetch({ headers }) }).catch(() => {});
  });
  return { next: () => page.waitForResponse((response) => isRead(new URL(response.url()))), end: () => page.unroute(isRead) };
}
async function comeBack(page: Page) {
  await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); });
}
/** What must not happen has no sign to wait for. */
const settle = (page: Page) => page.waitForTimeout(500);

async function chooseCare(page: Page) {
  await kind(page, 'Con una enfermedad').check();
  await page.getByLabel('¿Cuál?').fill(ILLNESS);
}
async function toReview(page: Page) {
  await button(page, 'Revisar').click();
  await expect(review(page)).toBeVisible();
}
const yes = (page: Page) => button(page, 'Sí, cambiar').click();

// ------------------------------------------------------------------ the choice

test('the profile that is set is the one chosen, and the three cards say what each one means', async ({ page }) => {
  await open(page, PATH, { nutrition: 'doctor', health: 'care' });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Perfil');
  await expect(form(page)).toContainText(ONE);
  await expect(kind(page, 'Con una enfermedad')).toBeChecked();
  await expect(kind(page, 'Estándar Metas calculadas para su edad y peso.')).toBeVisible();
  await expect(kind(page, 'Embarazo Metas del embarazo, según la semana.')).toBeVisible();
  await expect(kind(page, 'Con una enfermedad Las metas las pone el médico.')).toBeVisible();
  await expect(page.getByLabel('¿Cuál?')).toHaveValue(ILLNESS);
  await expect(page.getByLabel('¿Qué médico lo ve?')).toHaveValue('el médico de cabecera');
  await expect(page.getByRole('button', { name: '¿Qué anotamos?' })).toContainText('Todo');
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 740 });
    const hidden = await form(page).locator('input[type=text]').evaluateAll((all) => all.map((one) => one.scrollWidth - one.clientWidth));
    expect(hidden, `px of an answer that are not seen at ${width}`).toEqual([0, 0]);
  }
  await page.setViewportSize({ width: 390, height: 740 });
  await expect(page.getByTestId('profiles-disagree')).toHaveCount(0);
  await expect(page.getByLabel('Zona horaria')).toHaveCount(0);
  for (const one of await form(page).locator('label, button').all()) expectTouchTarget(await one.boundingBox());
  await expectFitsPhone(page);
});

test('standard: the form as it opens and the review of another profile fit one phone screen', async ({ page }) => {
  await open(page, PATH + SOMEBODY);
  await expect(kind(page, 'Estándar')).toBeChecked();
  await expectFitsPhone(page);
  await kind(page, 'Embarazo').check();
  await page.getByLabel('Fecha prevista de parto').fill('2027-05-07');
  await toReview(page);
  await expect(page.getByTestId('whose')).toHaveText('El perfil de Synthetic Care Context');
  await expectFitsPhone(page);
});

test('pregnancy: the form as it opens and the review of another profile fit one phone screen', async ({ page, request }) => {
  const run = await open(page, '/app/health', { health: 'pregnancy' });
  await changeInChat(request, run, 'none', 'PREGNANCY', fixtureDay(112));
  await page.goto(PATH);
  await expect(page.getByTestId('profiles-disagree')).toHaveCount(0);
  await expect(kind(page, 'Embarazo')).toBeChecked();
  await expect(page.getByLabel('Fecha prevista de parto')).toHaveValue(fixtureDay(112));
  await expectFitsPhone(page);
  await kind(page, 'Estándar').check();
  await toReview(page);
  await expect(page.getByTestId('review-nutrition')).toContainText('Se borra la fecha prevista de parto.');
  await expectFitsPhone(page);
});

test('nobody\'s words are filled in, and what is missing is said before anything is asked', async ({ page, request }) => {
  const sent = sentBy(page);
  const run = await open(page, PATH);
  await expect(kind(page, 'Estándar')).toBeChecked();
  await kind(page, 'Con una enfermedad').check();
  await expect(page.getByLabel('¿Cuál?')).toHaveValue('');
  await expect(page.getByLabel('¿Qué médico lo ve?')).toHaveValue('');
  await button(page, 'Revisar').click();
  await expect(form(page)).toContainText('Escribe cuál es.');
  await expect(page.getByLabel('¿Cuál?')).toBeFocused();
  await expect(page.getByLabel('¿Cuál?')).toHaveAttribute('aria-invalid', 'true');
  await expectFitsPhone(page);

  await kind(page, 'Embarazo').check();
  await expect(form(page)).not.toContainText('Escribe cuál es.');
  await button(page, 'Revisar').click();
  await expect(form(page)).toContainText('Falta la fecha prevista de parto.');
  await expectFitsPhone(page);

  await kind(page, 'Estándar').check();
  await button(page, 'Revisar').click();
  await expect(message(page)).toHaveText('No hay nada nuevo que guardar.');
  expect(sent.map(({ step }) => step)).toEqual(['draft']);
  expect((await writesOf(request, run)).nutrition).toEqual([]);
});

test('a pasted text that is too long stays whole, says by how much, and nothing is asked until it fits', async ({ page }) => {
  const sent = sentBy(page);
  await open(page, PATH);
  await kind(page, 'Con una enfermedad').check();
  const [label, doctor] = [page.getByLabel('¿Cuál?'), page.getByLabel('¿Qué médico lo ve?')];
  await label.fill('a'.repeat(65));
  await doctor.fill('b'.repeat(41));
  await expect(label).toHaveValue('a'.repeat(65));
  await button(page, 'Revisar').click();
  await expect(form(page)).toContainText('Es muy largo: quita 5 letras.');
  await expect(label).toBeFocused();
  await expectFitsPhone(page);
  await label.fill(ILLNESS);
  await button(page, 'Revisar').click();
  await expect(form(page)).toContainText('Es muy largo: quita 1 letra.');
  await expect(doctor).toBeFocused();
  expect(sent).toEqual([]);
  await doctor.fill('b'.repeat(40));
  await toReview(page);
});

test('what is noted: everything is on for an illness, and the list closes with "Listo" or Back', async ({ page }) => {
  await openFromNutrition(page);
  await kind(page, 'Con una enfermedad').check();
  const list = page.getByRole('button', { name: '¿Qué anotamos?' });
  await list.click();
  const boxes = page.getByRole('checkbox');
  await expect(boxes).toHaveCount(5);
  for (const box of await boxes.all()) await expect(box).toBeChecked();
  await expect(page.getByTestId('profile-sections')).toContainText('Siempre: pastillas, presión, peso, síntomas, exámenes y citas.');
  await expectFitsPhone(page);
  await page.getByRole('checkbox', { name: 'Orina' }).uncheck();
  await button(page, 'Listo').click();
  await expect(list).toContainText('4 de 5');
  await expect(list).toBeFocused();

  await list.click();
  await page.goBack();
  await expect(form(page)).toBeVisible();
  await expect(page).toHaveURL(/\/health\/perfil$/);
  await expect(list).toContainText('4 de 5');
});

// ------------------------------------------------------------------ the review and the yes

test('one yes sets both: Nutrición first, then Salud, and nothing before it', async ({ page, request }) => {
  const sent = sentBy(page);
  const run = await open(page, PATH);
  await chooseCare(page);
  await page.getByLabel('¿Qué médico lo ve?').fill('el médico de cabecera');
  await toReview(page);
  await expect(review(page)).toBeFocused();
  await expect(page.getByTestId('review-nutrition')).toHaveText('NutriciónYa no se calculan metas. Las pone el médico.');
  const health = page.getByTestId('review-health');
  await expect(health).toContainText('Perfil Con una enfermedadantes: Estándar');
  await expect(health).toContainText(`¿Cuál? ${ILLNESS}`);
  await expect(health).toContainText('Médico el médico de cabecera');
  await expect(health).toContainText('Agua, Orina, Comidas, Límites del médico y Entender');
  await expectFitsPhone(page);
  expect(await writesOf(request, run)).toEqual({ nutrition: [], health: ['POST /people/PSN-00001/drafts'] });

  await yes(page);
  await expect(saved(page)).toContainText('Guardado en Nutrición y Salud');
  await expectFitsPhone(page);
  expect(await writesOf(request, run)).toEqual({
    nutrition: ['PUT /profile/PSN-00001/mode'],
    health: ['POST /people/PSN-00001/drafts', 'POST /people/PSN-00001/drafts/ID/confirm'],
  });
  expect(sent.map(({ step, body }) => [step, Object.keys(body).sort()])).toEqual([
    ['draft', ['doctor', 'dueDate', 'kind', 'label', 'person', 'sections']], ['confirm', ['draftId', 'dueDate', 'kind', 'person']],
  ]);

  await saved(page).getByRole('link', { name: 'Ver Salud' }).click();
  await expect(page.getByTestId('salud-today')).toContainText('Agua');
  await page.goto('/app/nutrition/perfil');
  await expect(page.getByTestId('profile-panel')).toContainText('Las metas las pone el médico.');
  await expect(page.getByTestId('profile-match')).toContainText(ONE);
  await expect(page.getByTestId('profiles-disagree')).toHaveCount(0);
});

test('back to standard says what stays, and whose profile it is', async ({ page }) => {
  await open(page, PATH + SOMEBODY, { nutrition: 'doctor', health: 'care' });
  await kind(page, 'Estándar').check();
  await toReview(page);
  await expect(page.getByTestId('whose')).toHaveText('El perfil de Synthetic Care Context');
  await expect(page.getByTestId('review-nutrition')).toContainText('Se calculan metas para su edad y peso.');
  await expect(page.getByTestId('review-health')).toContainText(`¿Cuál? se quitaantes: ${ILLNESS}`);
  await expect(review(page)).toContainText('Lo que ya está anotado no se borra.');
  await expectFitsPhone(page);
  await yes(page);
  await saved(page).getByRole('link', { name: 'Ver Salud' }).click();
  await expect(page).toHaveURL(/\/health\?person=PSN-00007$/);
});

test('only the word for the doctor changes: Nutrición is left as it is', async ({ page, request }) => {
  const run = await open(page, PATH, { nutrition: 'doctor', health: 'care' });
  await page.getByLabel('¿Qué médico lo ve?').fill('la doctora');
  await toReview(page);
  await expect(page.getByTestId('review-nutrition')).toContainText('Nutrición no cambia.');
  await yes(page);
  await expect(saved(page)).toBeVisible();
  expect((await writesOf(request, run)).nutrition).toEqual([]);
});

// ------------------------------------------------------------------ the first choice

test('without settings Hoy and Días lead here, and the choice gives Salud its first day', async ({ page }) => {
  await open(page, '/app/health/dias', { nutrition: 'present', health: 'empty' });
  await expect(page.getByRole('link', { name: 'Elegir el perfil' })).toHaveAttribute('href', PATH);
  await page.goto('/app/health');
  await expect(page.getByRole('button', { name: /Copiar/ })).toHaveCount(0);
  await expectFitsPhone(page);
  await page.getByRole('link', { name: 'Elegir el perfil' }).click();

  // What Nutrición has already is no difference: nobody chose in Salud yet.
  await expect(page.getByTestId('profiles-disagree')).toHaveCount(0);
  await expect(kind(page, 'Embarazo')).toBeChecked();
  await expect(page.getByLabel('Fecha prevista de parto')).toHaveValue('2027-03-01');
  await expect(page.getByLabel('Zona horaria')).toHaveValue('America/Bogota');
  await expectFitsPhone(page);
  await toReview(page);
  await expect(page.getByTestId('review-nutrition')).toContainText('Nutrición no cambia.');
  await expect(page.getByTestId('review-health')).toContainText('Zona horaria America, Bogota');
  await expectFitsPhone(page);
  await yes(page);
  await saved(page).getByRole('link', { name: 'Ver Salud' }).click();
  await expect(page.getByRole('link', { name: 'Llenar el día' })).toBeVisible();
});

test('the time zone of this phone is not the one of somebody else', async ({ page }) => {
  await open(page, PATH + SOMEBODY, { health: 'empty' });
  await expect(page.getByLabel('Zona horaria')).toHaveValue('');
  await button(page, 'Revisar').click();
  await expect(form(page)).toContainText('Elige la zona horaria.');
  await page.getByLabel('Zona horaria').selectOption('Europe/Berlin');
  await toReview(page);
  await expect(page.getByTestId('review-health')).toContainText('Zona horaria Europe, Berlin');
});

// ------------------------------------------------------------------ what goes wrong

test('Nutrición does not answer: nothing changed, Salud is not asked, and the same yes works later', async ({ page, request }) => {
  const run = await open(page, PATH, { nutrition: 'mode-once' });
  await chooseCare(page);
  await toReview(page);
  await yes(page);
  await expect(message(page)).toHaveText('Nutrición o Salud no responden. No se cambió nada. Inténtalo de nuevo.');
  expect((await writesOf(request, run)).health).toEqual(['POST /people/PSN-00001/drafts']);
  await expect(button(page, 'Corregir')).toBeVisible();
  await expectFitsPhone(page);
  await button(page, 'Reintentar').click();
  await expect(saved(page)).toBeVisible();
});

test('Nutrición refuses the profile: the only way on is the form, with everything still in it', async ({ page }) => {
  await open(page, PATH, { nutrition: 'mode-422' });
  await chooseCare(page);
  await toReview(page);
  await yes(page);
  await expect(message(page)).toHaveText('Nutrición no acepta este perfil para esta persona. No se cambió nada.');
  await expect(button(page, 'Reintentar')).toHaveCount(0);
  await expect(button(page, 'Sí, cambiar')).toHaveCount(0);
  await expectFitsPhone(page);
  await button(page, 'Corregir').click();
  await expect(page.getByLabel('¿Cuál?')).toHaveValue(ILLNESS);
  await kind(page, 'Estándar').check();
  await expect(button(page, 'Revisar')).toBeEnabled();
});

test('without the permission in Nutrición nothing changes, and it says so', async ({ page, request }) => {
  const run = await open(page, PATH, { nutrition: 'mode-403' });
  await chooseCare(page);
  await toReview(page);
  await yes(page);
  await expect(message(page)).toContainText('No puedes cambiar el perfil de esta persona. No se cambió nada.');
  expect((await writesOf(request, run)).health).toHaveLength(1);
  await message(page).getByRole('link', { name: 'Volver a Hoy' }).click();
  await expect(dialog(page)).toContainText('Lo que elegiste no se ha guardado. Si sales, el perfil no cambia.');
  await button(page, 'Salir sin guardar').click();
  await expect(page).toHaveURL(/\/app\/health$/);
});

test('without the permission in Salud the proposal is refused before Nutrición is asked', async ({ page, request }) => {
  const run = await open(page, PATH, { health: 'draft-403' });
  await kind(page, 'Estándar').check();
  await button(page, 'Revisar').click();
  await expect(message(page)).toContainText('No puedes cambiar el perfil de esta persona. No se cambió nada.');
  expect((await writesOf(request, run)).nutrition).toEqual([]);
});

for (const [health, what] of [['confirm-once', 'fails'], ['confirm-lost', 'saves without an answer']]) {
  test(`Salud ${what}: nobody knows whether it changed, and "Reintentar" sends the same draft and changes nothing twice`, async ({ page, request }) => {
    test.setTimeout(60_000);
    const sent = sentBy(page);
    const run = await open(page, PATH, { nutrition: 'doctor', health });
    await kind(page, 'Estándar').check();
    await toReview(page);
    await yes(page);
    await expect(message(page)).toHaveText(NOT_KNOWN, { timeout: 30_000 });
    await expect(button(page, 'Corregir')).toBeVisible();
    await expect(button(page, 'Sí, cambiar')).toHaveCount(0);
    await expectFitsPhone(page);
    await button(page, 'Reintentar').click();
    await expect(saved(page)).toBeVisible();
    const [, first, second] = sent;
    expect(sent).toHaveLength(3);
    expect(second).toEqual(first);
    expect((await writesOf(request, run)).nutrition).toHaveLength(1);
  });
}

test('nobody knows whether Nutrición changed: it says so, and "Reintentar" finds out', async ({ page, request }) => {
  test.setTimeout(60_000);
  const run = await open(page, PATH, { nutrition: 'mode-lost' });
  await chooseCare(page);
  await toReview(page);
  await yes(page);
  await expect(message(page)).toHaveText(NOT_KNOWN, { timeout: 30_000 });
  await button(page, 'Reintentar').click();
  await expect(saved(page)).toBeVisible();
  expect((await writesOf(request, run)).nutrition).toHaveLength(1);
});

test('Salud refuses for certain after Nutrición changed: the way on is the form, and nobody leaves without the word about it', async ({ page }) => {
  await open(page, PATH, { nutrition: 'doctor', health: 'confirm-403' });
  await kind(page, 'Estándar').check();
  await toReview(page);
  await yes(page);
  await expect(message(page)).toContainText(NOT_KNOWN);
  await expect(button(page, 'Reintentar')).toHaveCount(0);
  await expectFitsPhone(page);
  await button(page, 'Corregir').click();
  await expect(kind(page, 'Estándar')).toBeChecked();
  await page.getByRole('link', { name: 'Nutrición', exact: true }).click();
  await expect(dialog(page)).toContainText(NOT_KNOWN);
});

test('Salud refuses for certain and Nutrición had nothing to change: nothing is half done', async ({ page }) => {
  await open(page, PATH, { health: 'confirm-403' });
  await kind(page, 'Estándar').check();
  await toReview(page);
  await yes(page);
  await expect(message(page)).toContainText('No puedes cambiar el perfil de esta persona. No se cambió nada.');
  await page.getByRole('link', { name: 'Nutrición', exact: true }).click();
  await expect(dialog(page)).toContainText('¿Salir sin guardar?');
});

test('the chat changed Nutrición after the review: the yes changes nothing, and the review is made again', async ({ page, request }) => {
  const run = await open(page, PATH, { health: 'care' });
  await kind(page, 'Estándar').check();
  await toReview(page);
  await expect(page.getByTestId('review-nutrition')).toContainText('Nutrición no cambia.');
  await changeInChat(request, run, 'none', 'PREGNANCY', '2027-03-01');
  await yes(page);
  await expect(message(page)).toHaveText('No se cambió nada. Alguien cambió los datos mientras tanto. Mira la revisión otra vez.');
  await expect(page.getByTestId('review-nutrition')).toContainText('Se borra la fecha prevista de parto.');
  await expectFitsPhone(page);
  const inChat = ['PUT /profile/PSN-00001/mode'];
  expect(await writesOf(request, run)).toEqual({ nutrition: inChat, health: Array(2).fill('POST /people/PSN-00001/drafts') });
  await yes(page);
  await expect(saved(page)).toBeVisible();
  expect((await writesOf(request, run)).nutrition).toHaveLength(2);
});

test('the review is about what Nutrición has now, and not about what it had when the page was read', async ({ page, request }) => {
  const run = await open(page, PATH, { health: 'care' });
  await changeInChat(request, run, 'none', 'PREGNANCY', '2027-03-01');
  await kind(page, 'Estándar').check();
  await toReview(page);
  await expect(page.getByTestId('review-nutrition')).toContainText('Se calculan metas para su edad y peso.');
  await expect(page.getByTestId('review-nutrition')).toContainText('Se borra la fecha prevista de parto.');
});

test('a review that is made again asks for a new yes, also after one that nobody heard of', async ({ page, request }) => {
  test.setTimeout(60_000);
  const run = await open(page, PATH, { nutrition: 'mode-lost' });
  await chooseCare(page);
  await toReview(page);
  await yes(page);
  await expect(button(page, 'Reintentar')).toBeEnabled({ timeout: 30_000 });
  await changeInChat(request, run, 'mode-lost', 'PREGNANCY', '2027-03-01');
  await button(page, 'Reintentar').click();
  await expect(page.getByTestId('review-nutrition')).toContainText('Se borra la fecha prevista de parto.');
  await expect(message(page)).toHaveText(NOT_KNOWN);
  await expect(button(page, 'Reintentar')).toHaveCount(0);
  await yes(page);
  await expect(saved(page)).toBeVisible();
});

test('somebody else changed Salud before the yes: the review is made again and shows it', async ({ page }) => {
  await open(page, PATH, { nutrition: 'doctor', health: 'confirm-raced' });
  await kind(page, 'Estándar').check();
  await toReview(page);
  await yes(page);
  await expect(message(page)).toHaveText(NOT_KNOWN);
  await expect(page.getByTestId('review-nutrition')).toContainText('Nutrición no cambia.');
  await expect(page.getByTestId('review-health')).toContainText('Médico se quitaantes: la doctora');
  await expectFitsPhone(page);
  await yes(page);
  await expect(saved(page)).toBeVisible();
});

// ------------------------------------------------------------------ a yes nobody heard of, and a change of somebody else after it


/** "Estándar" for somebody with an illness, and a yes that Nutrición has and Salud did not answer. */
async function yesWithoutAnswer(page: Page, health: string) {
  test.setTimeout(60_000);
  const run = await open(page, PATH, { nutrition: 'doctor', health });
  await kind(page, 'Estándar').check();
  await toReview(page);
  await yes(page);
  await expect(message(page)).toHaveText(NOT_KNOWN, { timeout: 30_000 });
  return run;
}
/** Somebody tries to leave, is told only what is known, and stays. */
async function leaveIsAsked(page: Page) {
  await page.getByRole('link', { name: 'Nutrición', exact: true }).click();
  await expect(dialog(page)).toContainText('¿Salir sin saber si se guardó?');
  await expect(dialog(page).getByRole('paragraph')).toHaveText(NOT_KNOWN);
  await button(page, 'Seguir aquí').click();
}

test('both have the profile by now: it says so, asks for no yes and shows the way back', async ({ page, request }) => {
  const run = await yesWithoutAnswer(page, 'confirm-lost');
  await changeBottle(request, run);
  await button(page, 'Reintentar').click();
  await expect(saved(page)).toContainText('Nutrición y Salud ya tienen este perfil.');
  await expect(saved(page)).toContainText('Estándar');
  await expect(page.getByText(/Falta Salud|Guardado en/)).toHaveCount(0);
  await expect(page.locator('[data-main-button]:visible')).toHaveCount(0);
  await expectFitsPhone(page);
  await page.getByRole('link', { name: 'Ver Salud' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/health$/);
});

test('the chat changed Nutrición again after a half-done yes: a new review, and a refusal leads back to the form', async ({ page, request }) => {
  const run = await yesWithoutAnswer(page, 'confirm-once');
  await changeInChat(request, run, 'doctor', 'PREGNANCY', '2027-03-01');
  await button(page, 'Reintentar').click();
  await expect(page.getByTestId('review-nutrition')).toContainText('Se borra la fecha prevista de parto.');
  await expect(message(page)).toHaveText(NOT_KNOWN);
  await expect(button(page, 'Corregir')).toBeVisible();
  await expectFitsPhone(page);
  await leaveIsAsked(page);

  await answersYes(page, 422, { error: 'INVALID_FIELD', field: 'nutrition', unchanged: true });
  await yes(page);
  // An earlier yes did change something, so nothing says that nothing did.
  await expect(button(page, 'Reintentar')).toHaveCount(0);
  await expect(message(page)).toHaveText(NOT_KNOWN);
  await button(page, 'Corregir').click();
  await expect(kind(page, 'Estándar')).toBeChecked();
  await leaveIsAsked(page);
});

test('a yes without an answer, and then a certain refusal: the form is never closed', async ({ page }) => {
  await yesWithoutAnswer(page, 'confirm-once');
  await answersYes(page, 403, { error: 'ACCESS_DENIED' });
  await button(page, 'Reintentar').click();
  await expect(message(page).getByRole('link', { name: 'Volver a Hoy' })).toBeVisible();
  await expect(message(page)).toContainText(NOT_KNOWN);
  await button(page, 'Corregir').click();
  await expect(kind(page, 'Estándar')).toBeChecked();
});

test('only a detail was changed in Salud after a yes without an answer: nothing says that Salud is missing', async ({ page, request }) => {
  const run = await yesWithoutAnswer(page, 'confirm-lost');
  await changeProfile(request, run, { kind: 'STANDARD', label: null, doctor: 'la cardióloga', due_date: null, sections: [] });
  await button(page, 'Reintentar').click();
  await expect(page.getByTestId('review-health')).toContainText('Médico se quitaantes: la cardióloga');
  await expect(page.getByTestId('review-nutrition')).toContainText('Nutrición no cambia.');
  await expect(message(page)).toHaveText(NOT_KNOWN);
  await leaveIsAsked(page);
});

test('"Revisar" on an old page when both have the profile by now: it says so, and leaving asks nothing', async ({ page, request }) => {
  const run = await open(page, PATH, { nutrition: 'doctor', health: 'care' });
  await kind(page, 'Estándar').check();
  await changeInChat(request, run, 'doctor', 'GENERAL');
  await changeProfile(request, run, { kind: 'STANDARD', label: null, doctor: null, due_date: null, sections: [] });
  await button(page, 'Revisar').click();
  await expect(saved(page)).toContainText('Nutrición y Salud ya tienen este perfil.');
  await page.getByRole('link', { name: 'Nutrición', exact: true }).click();
  await expect(page).toHaveURL(/\/nutrition/);
  await expect(dialog(page)).toHaveCount(0);
});

test('Salud has the profile and the chat changed Nutrición since: nothing says that it is saved in both', async ({ page, request }) => {
  const run = await yesWithoutAnswer(page, 'confirm-lost');
  await changeInChat(request, run, 'doctor', 'PREGNANCY', '2027-03-01');
  await button(page, 'Reintentar').click();
  await expect(page.getByTestId('review-nutrition')).toContainText('Se calculan metas para su edad y peso.');
  await expect(page.getByTestId('review-health')).toContainText('Salud no cambia.');
  await expect(message(page)).toHaveText(NOT_KNOWN);
  await expect(saved(page)).toHaveCount(0);
  await leaveIsAsked(page);
  await yes(page);
  // This scenario loses the answer to the first yes of every draft. Asked again, both have it now.
  await expect(button(page, 'Reintentar')).toBeEnabled({ timeout: 30_000 });
  await button(page, 'Reintentar').click();
  await expect(saved(page)).toContainText('Guardado en Nutrición y Salud');
});

test('Salud has the profile and Nutrición does not say what it has: no card says that one of them has it', async ({ page }) => {
  test.setTimeout(60_000);
  // Nutrición had nothing to change, so its card is the one that could say too much.
  await open(page, PATH, { health: 'confirm-lost' });
  await kind(page, 'Estándar').check();
  await toReview(page);
  await yes(page);
  await expect(button(page, 'Reintentar')).toBeEnabled({ timeout: 30_000 });
  await answersYes(page, 200, { nutrition: 'UNKNOWN', health: 'SAVED', error: 'SERVICE_UNAVAILABLE' });
  await button(page, 'Reintentar').click();
  await expect(button(page, 'Reintentar')).toBeEnabled();
  await expect(page.getByTestId('review-nutrition')).toContainText('Nutrición no cambia.');
  await expect(review(page)).not.toContainText('ya tiene este perfil');
  await expect(message(page)).toHaveText(NOT_KNOWN);
  await expectFitsPhone(page);
  await leaveIsAsked(page);
  await button(page, 'Reintentar').click();
  await expect(saved(page)).toContainText('Guardado en Nutrición y Salud');
});

test('the session ended: nothing changed, and the choice waits for another sign-in', async ({ page }) => {
  await open(page, PATH, { health: 'draft-401' });
  await kind(page, 'Estándar').check();
  await button(page, 'Revisar').click();
  await expect(message(page)).toContainText('Tu sesión terminó. No se cambió nada.');
  await expect(message(page).getByRole('link', { name: 'Entrar en otra pestaña' })).toBeVisible();
  await expect(kind(page, 'Estándar')).toBeChecked();
});

// ------------------------------------------------------------------ a read that fails takes nothing away

for (const down of ['nutrition', 'health']) {
  test(`coming back while ${down} does not answer: what was typed is there again after "Reintentar"`, async ({ page }) => {
    const scenarios = { nutrition: 'doctor', health: 'care' };
    const run = await open(page, PATH, scenarios);
    await page.getByLabel('¿Cuál?').fill('Otra condición');
    await page.getByLabel('¿Qué médico lo ve?').fill('la doctora');
    await page.getByRole('button', { name: '¿Qué anotamos?' }).click();
    await page.getByRole('checkbox', { name: 'Orina' }).uncheck();
    await button(page, 'Listo').click();
    const reads = await readsGet(page, run, { ...scenarios, [down]: '503' });
    await comeBack(page);
    await expect(main(page)).toContainText(/(Nutrición|Salud) no responde ahora/);
    // This page does not ask for the last days, so it does not say that they are missing.
    await expect(page.getByTestId('days-unknown')).toHaveCount(0);
    await expect(form(page)).toHaveCount(0);
    await page.getByRole('link', { name: 'Nutrición', exact: true }).click();
    await expect(dialog(page)).toContainText('¿Salir sin guardar?');
    await button(page, 'Seguir aquí').click();

    await reads.end();
    await button(page, 'Reintentar').click();
    await expect(page.getByLabel('¿Cuál?')).toHaveValue('Otra condición');
    await expect(page.getByLabel('¿Qué médico lo ve?')).toHaveValue('la doctora');
    await expect(page.getByRole('button', { name: '¿Qué anotamos?' })).toContainText('4 de 5');
    await toReview(page);
    await expect(page.getByTestId('review-health')).toContainText('Otra condición');
  });
}

test('a half-done change and the word that it was saved stay, whatever a new read says', async ({ page }) => {
  const scenarios = { nutrition: 'doctor', health: 'confirm-raced' };
  const run = await open(page, PATH, scenarios);
  await kind(page, 'Estándar').check();
  await toReview(page);
  const reads = await readsGet(page, run, { ...scenarios, health: '503' });
  let read = reads.next();
  await yes(page);
  await read;
  await settle(page);
  await expect(message(page)).toHaveText(NOT_KNOWN);
  // The read did fail, and nobody sees it.
  await expect(page.getByText('no responde ahora')).toHaveCount(1);
  await expect(page.getByText('no responde ahora')).toBeHidden();
  await leaveIsAsked(page);

  read = reads.next();
  await yes(page);
  await read;
  await settle(page);
  await expect(saved(page)).toContainText('Guardado en Nutrición y Salud');
  // The read did fail, and nobody sees it.
  await expect(page.getByText('no responde ahora')).toHaveCount(1);
  await expect(page.getByText('no responde ahora')).toBeHidden();
  await expectFitsPhone(page);
});

// ------------------------------------------------------------------ taps and late answers

test('a double tap on "Revisar" is no yes, and a double tap on the yes is one', async ({ page }) => {
  const sent = sentBy(page);
  await open(page, PATH);
  await chooseCare(page);
  await button(page, 'Revisar').dblclick();
  await expect(review(page)).toBeVisible();
  await expect(button(page, 'Sí, cambiar')).toBeEnabled();
  expect(sent.map(({ step }) => step)).toEqual(['draft']);
  await button(page, 'Sí, cambiar').evaluate((element: HTMLButtonElement) => { element.click(); element.click(); });
  await expect(saved(page)).toBeVisible();
  expect(sent.map(({ step }) => step)).toEqual(['draft', 'confirm']);
});

test('a review that arrives after the choice changed is not shown', async ({ page }) => {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  await page.route('**/api/profile/draft', async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response }).catch(() => {});
  });
  await open(page, PATH);
  await chooseCare(page);
  await button(page, 'Revisar').click();
  await expect(button(page, 'Preparando…')).toBeDisabled();
  await page.getByLabel('¿Cuál?').fill('Otra condición');
  await expect(button(page, 'Revisar')).toBeEnabled();
  letGo();
  await settle(page);
  await expect(form(page)).toBeVisible();
  await expect(page.getByLabel('¿Cuál?')).toHaveValue('Otra condición');
});

test('Back leaves the review for the form, and the form only after a question', async ({ page }) => {
  await openFromNutrition(page);
  await chooseCare(page);
  await toReview(page);
  await page.goBack();
  await expect(page.getByLabel('¿Cuál?')).toHaveValue(ILLNESS);
  await page.goBack();
  await expect(dialog(page)).toContainText('¿Salir sin guardar?');
  await expect(dialog(page)).toContainText('Si sales, el perfil no cambia.');
  await button(page, 'Seguir aquí').click();
  await page.getByRole('link', { name: 'Nutrición' }).click();
  await expect(dialog(page)).toBeVisible();
  await button(page, 'Salir sin guardar').click();
  await expect(page).toHaveURL(/\/nutrition/);
});

test('leaving while it is not known what was saved says so, in the review and back in the form', async ({ page }) => {
  await open(page, PATH, { nutrition: 'doctor', health: 'confirm-503' });
  await kind(page, 'Estándar').check();
  await toReview(page);
  await yes(page);
  await expect(message(page)).toHaveText(NOT_KNOWN);
  await leaveIsAsked(page);
  await button(page, 'Corregir').click();
  await expect(kind(page, 'Estándar')).toBeChecked();
  await leaveIsAsked(page);
});

test('Nutrición had nothing to change and Salud does not answer: the same is said, and Nutrición is not asked', async ({ page, request }) => {
  const run = await open(page, PATH, { health: 'confirm-503' });
  await kind(page, 'Estándar').check();
  await toReview(page);
  await yes(page);
  await expect(message(page)).toHaveText(NOT_KNOWN);
  expect((await writesOf(request, run)).nutrition).toEqual([]);
});

// ------------------------------------------------------------------ somebody who may only look

test('without the permission: what is set and who may change it, and no form', async ({ page, request }) => {
  const run = await open(page, PATH + SOMEBODY, { nutrition: 'doctor', health: 'viewonly' });
  const view = page.getByTestId('profile-view');
  await expect(view).toContainText('Con una enfermedad');
  await expect(view).toContainText(ILLNESS);
  await expect(view).toContainText('No puedes cambiar el perfil de esta persona.');
  await expect(view).toContainText('Lo puede cambiar quien tiene permiso para administrar su Salud y su Nutrición.');
  await expect(view.locator('input, button, [data-main-button]')).toHaveCount(0);
  await expectFitsPhone(page);
  expect(await writesOf(request, run)).toEqual({ nutrition: [], health: [] });
});

test('nothing set and no permission: every screen says who has to choose, and offers nothing to copy', async ({ page }) => {
  await open(page, `/app/health${SOMEBODY}`, { health: 'emptyview' });
  for (const path of ['/app/health', '/app/health/dias']) {
    await page.goto(path + SOMEBODY);
    await expect(main(page)).toContainText('Falta elegir el perfil. Lo puede hacer quien tiene permiso para administrar los datos de salud de esta persona.');
    await expect(page.getByRole('link', { name: 'Elegir el perfil' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Copiar/ })).toHaveCount(0);
  }
  await page.goto(PATH + SOMEBODY);
  await expect(page.getByTestId('profile-view')).toContainText('Todavía no se ha elegido un perfil.');
  await expect(page.getByRole('button', { name: /Copiar/ })).toHaveCount(0);
});

// ------------------------------------------------------------------ the two do not agree

test('when the two do not agree both Perfil screens say it, and nothing is chosen for anybody', async ({ page }) => {
  await open(page, '/app/nutrition/perfil', { nutrition: 'present', health: 'care' });
  const said = 'Nutrición y Salud no coinciden. Nutrición: Embarazo, 1 mar 2027. Salud: Con una enfermedad.';
  await expect(page.getByTestId('profiles-disagree')).toContainText(said);
  await page.getByTestId('profile-match').getByRole('link', { name: 'Cambiar el perfil' }).click();
  await expect(page).toHaveURL(/\/health\/perfil$/);
  await expect(page.getByTestId('profiles-disagree')).toContainText(said);
  await expect(page.locator('input[type=radio]:checked')).toHaveCount(0);
  await expectFitsPhone(page);
  await button(page, 'Revisar').click();
  await expect(message(page)).toHaveText('Elige un perfil.');

  // Only Nutrición has to change.
  await kind(page, 'Con una enfermedad').check();
  await toReview(page);
  await expect(page.getByTestId('review-health')).toContainText('Salud no cambia.');
  await yes(page);
  await saved(page).getByRole('link', { name: 'Ver Nutrición' }).click();
  await page.goto('/app/nutrition/perfil');
  await expect(page.getByTestId('profile-match')).toBeVisible();
  await expect(page.getByTestId('profiles-disagree')).toHaveCount(0);
});

test('two different dates: both are said, and none is filled in', async ({ page, request }) => {
  const run = await open(page, '/app/health', { health: 'pregnancy' });
  await changeInChat(request, run, 'none', 'PREGNANCY', berlinDaysAgo(-270));
  await page.goto(PATH);
  await expect(page.getByTestId('profiles-disagree')).toContainText(/Nutrición: Embarazo, .+ Salud: Embarazo, .+/);
  await kind(page, 'Embarazo').check();
  await expect(page.getByLabel('Fecha prevista de parto')).toHaveValue('');
  await button(page, 'Revisar').click();
  await expect(form(page)).toContainText('Falta la fecha prevista de parto.');
});

test('Perfil of Nutrición does not claim that both agree when Salud does not answer', async ({ page }) => {
  await open(page, '/app/nutrition/perfil', { nutrition: 'doctor', health: '503' });
  await expect(page.getByTestId('profile-match')).toContainText('No se pudo comparar con Salud ahora.');
  await expect(page.getByTestId('profile-match')).not.toContainText(ONE);
  await expect(page.getByTestId('profile-match').getByRole('link', { name: 'Ver el perfil' })).toHaveAttribute('href', PATH);
});

test('Ajustes has the way to the profile, above the themes and for the same person', async ({ page }) => {
  await open(page, `/app/settings/appearance${SOMEBODY}`);
  const link = page.getByRole('link', { name: 'Perfil de Nutrición y Salud', exact: true });
  await expect(link).toHaveAttribute('href', PATH + SOMEBODY);
  const [box, theme] = await Promise.all([link.boundingBox(), page.locator('button[aria-pressed]').first().boundingBox()]);
  expectTouchTarget(box);
  expect(box!.y + box!.height).toBeLessThanOrEqual(theme!.y);
  // The tabs over it are older and do not fit with text at 200 %, so only the link is measured.
  for (const [width, fontSize] of [[320, ''], [390, '200%']] as const) {
    await page.setViewportSize({ width, height: 740 });
    const { cut, right } = await link.evaluate((one, size) => {
      document.documentElement.style.fontSize = size;
      return { cut: one.scrollWidth - one.clientWidth, right: one.getBoundingClientRect().right };
    }, fontSize);
    expect(cut, `px cut off at ${width} ${fontSize}`).toBeLessThanOrEqual(0);
    expect(right, `right edge at ${width} ${fontSize}`).toBeLessThanOrEqual(width);
  }
  await link.click();
  await expect(form(page)).toBeVisible();
});

test('whoever may not see that Salud learns nothing of it in Nutrición', async ({ page }) => {
  await open(page, '/app/nutrition/perfil', { nutrition: 'doctor', health: '403' });
  await expect(page.getByTestId('profile-panel')).toBeVisible();
  await expect(page.getByTestId('profile-match')).toHaveCount(0);
  await page.goto('/app/nutrition/hoy');
  await expect(page.getByTestId('doctor-goals')).toBeVisible();
  await expect(page.locator('[data-testid^="doctor-"]')).toHaveCount(1);
  await expect(main(page)).not.toContainText('Salud');
});

// ------------------------------------------------------------------ Nutrición when the doctor sets the goals

test('Hoy of Nutrición has the meals of Salud and the list of the doctor, and no goal', async ({ page }) => {
  await open(page, `/app/nutrition/hoy${SOMEBODY}`, { nutrition: 'doctor', health: 'care' });
  await expect(page.getByTestId('doctor-goals')).toContainText('Olin no calcula metas de calorías ni de proteína para Synthetic Care Context.');
  await expect(page.getByTestId('doctor-meals').getByRole('listitem')).toHaveText(['Desayuno Pan']);
  const foods = page.getByTestId('doctor-foods').getByRole('listitem');
  await expect(foods).toHaveText([/^Evitar/, /^Poco/, /^Puede/]);
  // What to avoid is seen without scrolling, before anything that was eaten.
  await expect(page.locator('[data-testid^="doctor-"]')).toHaveCount(3);
  expect(await page.locator('[data-testid^="doctor-"]').evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.testid)))
    .toEqual(['doctor-goals', 'doctor-foods', 'doctor-meals']);
  for (const [width, height] of [[390, 740], [360, 640]]) {
    await page.setViewportSize({ width, height });
    const [avoid, bar] = await Promise.all([foods.first().boundingBox(), page.locator('nav').last().boundingBox()]);
    expect(avoid!.y + avoid!.height, `${width}x${height}`).toBeLessThanOrEqual(bar!.y);
  }
  expect(await main(page).innerText()).not.toMatch(/%|objetivo|kcal|crear/i);
  await expectFitsWidth(page);
  await page.getByRole('link', { name: 'Ver en Salud' }).click();
  await expect(page).toHaveURL(/\/health\/dias\?person=PSN-00007&dia=\d{4}-\d{2}-\d{2}$/);
  await expect(page.getByRole('region', { name: 'Comidas' })).toContainText('Desayuno Pan');
});

test('without a list it is missing, and without Salud the rest stays', async ({ page }) => {
  await open(page, '/app/nutrition/hoy', { nutrition: 'doctor', health: 'standard' });
  await expect(page.getByTestId('doctor-foods')).toContainText('Falta la lista de alimentos del médico.');
  await expect(page.getByTestId('doctor-meals')).toHaveCount(0);
  await open(page, '/app/nutrition/hoy', { nutrition: 'doctor', health: '503' });
  await expect(page.getByTestId('doctor-goals')).toBeVisible();
  await expect(page.getByTestId('doctor-missing')).toHaveText('Salud no responde ahora: faltan las comidas y la lista del médico.');
});
