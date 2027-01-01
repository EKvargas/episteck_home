import { expect, test, type Page, type Route } from '@playwright/test';
import { expectFitsPhone, holdReads as holdReadsOf, loadsOf, signIn } from './health-support';
import { expectTouchTarget } from './nutrition-support';
import {
  answerElsewhere, answered, button, card, comeBack, dialog, form, holdAnswer, message, open, openQuestion, part, requestsOf, review, sheet, sheetTab, story,
  tile, tiles, toReview, visit, writesOf,
} from './story-support';

// A question that is being written, while the page is read again, a read fails or an answer is late.

const NEW = '¿Puede viajar?';
const NOT_KNOWN = 'no se sabe si la pregunta se guardó';
const NOT_LISTED = 'Guardado. No se pudo leer la lista otra vez.';
const GIVE_UP = 26_000;

/** What the keeper of the page says above everything else. */
const keeperNote = (page: Page) => page.getByTestId('keeper-note');
const retry = (page: Page) => keeperNote(page).getByRole('button', { name: 'Reintentar' });
const refresh = (page: Page) => page.getByRole('button', { name: /Actualizar/ });
const unread = (page: Page) => page.getByText('No se pudieron leer las preguntas.');
const topTab = (page: Page, name: string) => page.getByRole('navigation', { name: 'Salud' }).getByRole('link', { name });
const listed = (page: Page, text = NEW) => open(page).filter({ hasText: text });

const answer = (page: Page) => page.getByLabel('Lo que dijo el médico');
const openFirst = (page: Page) => open(page).filter({ hasText: '¿Cuánta agua puede tomar al día?' }).getByRole('button').click();

/** A new question in its review, ready for the yes. */
async function newInReview(page: Page) {
  const run = await visit(page, 'care', '?parte=preguntas');
  await writeNew(page);
  return run;
}
async function writeNew(page: Page) {
  await button(page, 'Anotar una pregunta').click();
  await page.getByLabel('Tu pregunta').fill(NEW);
  await toReview(page);
  await expect(button(page, 'Sí, guardar')).toBeEnabled();
}
/** The list, and a read of it that is on its way before anybody writes: with something written nobody begins one. */
async function whileReading(page: Page) {
  const run = await visit(page, 'care', '?parte=preguntas');
  const reads = await holdReads(page);
  await refresh(page).click();
  await expect.poll(reads.count).toBe(1);
  return { run, letGo: reads.letGo };
}
/** The service saves at the first yes, and its answer is lost on the way. */
async function loseFirstAnswer(page: Page) {
  let isLost = false;
  await page.route('**/api/health/confirm', async (route) => {
    if (isLost) return route.continue();
    isLost = true;
    await route.fetch();
    return route.abort();
  });
}
const holdReads = (page: Page) => holdReadsOf(page, /\/health\/entender/);

test.beforeEach(async ({ page }) => page.setViewportSize({ width: 390, height: 740 }));

// ------------------------------------------------------------------ the page is read again

test('the page is read again during a review: the review stays, and one question is saved', async ({ page }) => {
  const read = await whileReading(page);
  await writeNew(page);
  read.letGo();
  await expect(refresh(page)).toBeEnabled();
  await expect(review(page)).toContainText(NEW);
  await button(page, 'Sí, guardar').click();
  await expect(listed(page)).toHaveCount(1);
});

test('the page is read again while a yes is on its way: nobody is told that nothing was saved', async ({ page }) => {
  const read = await whileReading(page);
  await openFirst(page);
  await button(page, 'Yo pregunto').click();
  await toReview(page);
  await expect(button(page, 'Sí, guardar')).toBeEnabled();
  const sent = requestsOf(page);
  const letGo = await holdAnswer(page, 'confirm');
  await button(page, 'Sí, guardar').click();
  // The service has it already; the read that comes now shows the question as this very yes left it.
  await expect.poll(() => sent.length).toBe(1);
  await page.waitForTimeout(500);
  read.letGo();
  await expect(refresh(page)).toBeEnabled();
  await expect(button(page, 'Guardando…')).toBeVisible();
  await expect(story(page)).not.toContainText('No se guardó nada');
  await letGo();
  await expect(open(page).nth(0)).toContainText('Synthetic Viewer');
});

for (const [scenario, what] of [['questionsdown', 'the list'], ['503', 'the whole record']]) {
  test(`${what} cannot be read with text typed: the text is there when it can`, async ({ page }) => {
    const read = await whileReading(page);
    await openFirst(page);
    await answer(page).fill('Litro y medio.');
    await signIn(page, scenario, read.run);
    read.letGo();
    await expect(form(page)).toHaveCount(0);
    await expect(keeperNote(page)).toHaveCount(0);
    await signIn(page, 'care', read.run);
    await button(page, 'Reintentar').click();
    await expect(answer(page)).toHaveValue('Litro y medio.');
    await expect(button(page, 'Revisar')).toBeEnabled();
  });
}

test('the record cannot be read while a yes is on its way: it is said, and the same review comes back', async ({ page }) => {
  const { run, letGo: endRead } = await whileReading(page);
  await writeNew(page);
  const writes = writesOf(page);
  const letGo = await holdAnswer(page, 'confirm');
  await button(page, 'Sí, guardar').click();
  await signIn(page, '503', run);
  endRead();
  await expect(page.getByText('Salud no responde ahora.')).toBeVisible();
  await expect(keeperNote(page)).toContainText(NOT_KNOWN);
  await signIn(page, 'care', run);
  await button(page, 'Reintentar').click();
  await expect(review(page)).toContainText(NEW);
  await expect(button(page, 'Guardando…')).toBeVisible();
  await expect(keeperNote(page)).toHaveCount(0);
  await letGo();
  await expect(listed(page)).toHaveCount(1);
  expect(writes.map(({ step }) => step)).toEqual(['confirm']);
});

test('the answer to a yes comes while the record cannot be read: it counts, and one question is stored', async ({ page }) => {
  const { run, letGo: endRead } = await whileReading(page);
  await writeNew(page);
  const letGo = await holdAnswer(page, 'confirm');
  await button(page, 'Sí, guardar').click();
  await signIn(page, '503', run);
  endRead();
  await expect(keeperNote(page)).toContainText(NOT_KNOWN);
  await letGo();
  await expect(keeperNote(page)).toContainText(NOT_LISTED);
  await expect(keeperNote(page)).not.toContainText(NOT_KNOWN);
  await signIn(page, 'care', run);
  await retry(page).click();
  await expect(listed(page)).toHaveCount(1);
  await expect(story(page).getByText('Guardado', { exact: true })).toBeVisible();
  await expect(form(page)).toHaveCount(0);
});

test('a yes without an answer, and then the record cannot be read: the same draft is asked again', async ({ page }) => {
  const { run, letGo } = await whileReading(page);
  await writeNew(page);
  const writes = writesOf(page);
  await loseFirstAnswer(page);
  await button(page, 'Sí, guardar').click();
  await expect(message(page)).toContainText('No llegó respuesta: no se sabe si la pregunta se guardó.');
  await signIn(page, '503', run);
  letGo();
  await expect(keeperNote(page)).toContainText(NOT_KNOWN);
  // Leaving still asks, in the words of what is not known.
  await topTab(page, 'Hoy').click();
  await expect(dialog(page)).toContainText('¿Salir sin saber si se guardó?');
  await button(page, 'Seguir aquí').click();
  await signIn(page, 'care', run);
  await retry(page).click();
  await expect(listed(page)).toHaveCount(1);
  expect(writes.map(({ step }) => step)).toEqual(['confirm', 'confirm']);
  expect(writes[1].body.draftId).toBe(writes[0].body.draftId);
});

test('the list cannot be read after a yes without an answer: nothing else is written until it is known', async ({ page }) => {
  const run = await unknownWithoutForm(page);
  await expect(button(page, 'Anotar una pregunta')).toHaveCount(0);
  await expect(button(page, 'Quitar')).toHaveCount(0);
  await signIn(page, 'care', run);
  await story(page).getByRole('button', { name: 'Reintentar' }).click();
  // It was saved by the first yes. Nobody knows that yet, and nobody says that it was not.
  await expect(review(page)).toContainText('Litro y medio.');
  await expect(message(page)).toContainText('no se sabe si la pregunta se guardó');
  await expect(story(page)).not.toContainText('Cambiaste esta pregunta');
  await button(page, 'Reintentar').click();
  await expect(answered(page).filter({ hasText: 'Cuánta agua' })).toContainText('Litro y medio.');
});

test('the yes is answered while somebody is asked whether to leave without knowing: nobody is asked any more', async ({ page }) => {
  await newInReview(page);
  const letGo = await holdAnswer(page, 'confirm');
  await button(page, 'Sí, guardar').click();
  await expect(button(page, 'Guardando…')).toBeVisible();
  await page.goBack();
  await expect(dialog(page)).toContainText('¿Salir sin saber si se guardó?');
  await letGo();
  await expect(dialog(page)).toHaveCount(0);
  await expect(listed(page)).toHaveCount(1);
});

/** An answer to a question of the list, ready for the yes, while the page is read. */
async function answerInReview(page: Page) {
  const read = await whileReading(page);
  await openFirst(page);
  await answer(page).fill('Litro y medio.');
  await toReview(page);
  await expect(button(page, 'Sí, guardar')).toBeEnabled();
  return read;
}
const isSaved = (page: Page) => expect(answered(page).filter({ hasText: 'Cuánta agua' })).toContainText('Litro y medio.');

/** A yes without an answer, and then a list that cannot be read: its form is not on the screen any more. */
async function unknownWithoutForm(page: Page) {
  const { run, letGo } = await answerInReview(page);
  await loseFirstAnswer(page);
  await button(page, 'Sí, guardar').click();
  await expect(button(page, 'Reintentar')).toBeEnabled();
  await signIn(page, 'questionsdown', run);
  letGo();
  await expect(unread(page)).toBeVisible();
  await expect(keeperNote(page)).toContainText(NOT_KNOWN);
  return run;
}

test('inside Entender nobody is asked about a yes without an answer whose form is not there', async ({ page }) => {
  const run = await unknownWithoutForm(page);
  await part(page, 'La historia').click();
  for (const close of [() => page.goBack(), () => button(page, 'Todas').click(), () => topTab(page, 'Entender').click()]) {
    await tiles(page).first().click();
    await expect(card(page)).toBeVisible();
    await close();
    await expect(card(page)).toHaveCount(0);
    await expect(dialog(page)).toHaveCount(0);
  }
  // Whoever goes to another page is asked, and nothing was given up meanwhile.
  await topTab(page, 'Hoy').click();
  await expect(dialog(page)).toContainText('¿Salir sin saber si se guardó?');
  await button(page, 'Seguir aquí').click();
  await signIn(page, 'care', run);
  await retry(page).click();
  await expect(keeperNote(page)).toHaveCount(0);
  await part(page, 'Preguntas').click();
  await isSaved(page);
});

test('the note says why the last try failed, and where to sign in again', async ({ page }) => {
  const run = await unknownWithoutForm(page);
  await expect(keeperNote(page)).toContainText('No llegó respuesta');
  await expect(keeperNote(page).getByRole('link')).toHaveCount(0);
  // It stands over every page of Entender, so it stays low and leaves the page its room.
  expect((await keeperNote(page).boundingBox())!.height).toBeLessThan(130);
  await signIn(page, 'confirm-401', run);
  await retry(page).click();
  await expect(keeperNote(page)).toContainText('Tu sesión terminó');
  const link = keeperNote(page).getByRole('link', { name: 'Entrar en otra pestaña' });
  await expect(link).toHaveAttribute('href', /\/login$/);
  await expect(link).toHaveAttribute('target', '_blank');
  expectTouchTarget(await link.boundingBox());
  await signIn(page, 'care', run);
  await retry(page).click();
  await isSaved(page);
  await expect(keeperNote(page)).toHaveCount(0);
});

test('a yes that is answered while its form is not there: whoever comes back then reads the page again', async ({ page }) => {
  const { run, letGo: endRead } = await answerInReview(page);
  const letGo = await holdAnswer(page, 'confirm');
  await button(page, 'Sí, guardar').click();
  await signIn(page, 'questionsdown', run);
  endRead();
  await expect(unread(page)).toBeVisible();
  await signIn(page, 'care', run);
  await letGo();
  await isSaved(page);
  await expect(refresh(page)).toBeEnabled();
  const reads = await holdReads(page);
  await comeBack(page);
  await expect.poll(reads.count).toBe(1);
  reads.letGo();
});

for (const [what, go, opened] of [
  ['the emergency sheet', (page: Page) => part(page, 'Urgencias').click(), sheet],
  ['a card', async (page: Page) => {
    await part(page, 'La historia').click();
    await tiles(page).first().click();
  }, card],
] as const) {
  test(`a yes that is answered late does not close ${what}`, async ({ page }) => {
    const { run, letGo: endRead } = await answerInReview(page);
    const letGo = await holdAnswer(page, 'confirm');
    await button(page, 'Sí, guardar').click();
    await expect(button(page, 'Guardando…')).toBeVisible();
    await signIn(page, 'questionsdown', run);
    endRead();
    await expect(unread(page)).toBeVisible();
    await go(page);
    await expect(opened(page)).toBeVisible();
    await signIn(page, 'care', run);
    await letGo();
    // The list was read, so the question is closed, and only that.
    await expect.poll(() => new URL(page.url()).searchParams.get('pregunta')).toBeNull();
    await expect(refresh(page)).toBeEnabled();
    await expect(opened(page)).toBeVisible();
    await topTab(page, 'Entender').click();
    await part(page, 'Preguntas').click();
    await isSaved(page);
    await expect(form(page)).toHaveCount(0);
  });
}

test('its own tab is a step for Back only when it changes something', async ({ page }) => {
  await visit(page);
  await part(page, 'Preguntas').click();
  await expect(open(page).first()).toBeVisible();
  for (let taps = 0; taps < 3; taps += 1) {
    await topTab(page, 'Entender').click();
    await expect(tiles(page)).toHaveCount(6);
    await expect(refresh(page)).toBeEnabled();
  }
  await page.goBack();
  await expect(open(page).first()).toBeVisible();
});

// ------------------------------------------------------------------ after a save

test('the list never comes after a save: it closes, says so, and can be asked again', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  await newInReview(page);
  const reads = await holdReads(page);
  await button(page, 'Sí, guardar').click();
  await expect(button(page, 'Guardado')).toBeVisible();
  await expect(message(page)).toContainText('Leyendo la lista otra vez…');
  await expect.poll(reads.count).toBe(1);
  await page.clock.fastForward(GIVE_UP);
  await expect(keeperNote(page)).toContainText(NOT_LISTED);
  await expect(form(page)).toHaveCount(0);
  await expect(review(page)).toHaveCount(0);
  await expect(open(page)).toHaveCount(2);
  expect(new URL(page.url()).searchParams.get('pregunta')).toBeNull();
  await retry(page).click();
  reads.letGo();
  await expect(listed(page)).toHaveCount(1);
  await expect(keeperNote(page)).toHaveCount(0);
  await expect(story(page).getByText('Guardado', { exact: true })).toBeVisible();
});

/** A save while the page is read: that read comes, without the question, and the one after it is on its way. */
async function olderListFirst(page: Page) {
  await visit(page, 'care', '?parte=preguntas');
  // Each read has its answer from the moment it was asked for, and comes when it is let go.
  const reads: (() => void)[] = [];
  await page.route(/\/health\/entender/, async (route) => {
    if (!route.request().headers().rsc) return route.fallback();
    const response = await route.fetch();
    await new Promise<void>((resolve) => reads.push(resolve));
    return route.fulfill({ response }).catch(() => {});
  });
  await refresh(page).click();
  await expect.poll(() => reads.length).toBe(1);
  await writeNew(page);
  await button(page, 'Sí, guardar').click();
  await expect(button(page, 'Guardado')).toBeVisible();
  reads[0]();
  await expect.poll(() => reads.length).toBe(2);
  await page.waitForTimeout(500);
  return reads;
}

test('an older list that comes after a save does not stand for the new one, when that one never comes', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  const reads = await olderListFirst(page);
  await page.clock.fastForward(GIVE_UP);
  await expect(keeperNote(page)).toContainText(NOT_LISTED);
  await expect(form(page)).toHaveCount(0);
  await expect(listed(page)).toHaveCount(0);
  await expect(story(page).getByText('Guardado', { exact: true })).toHaveCount(0);
  await retry(page).click();
  await expect.poll(() => reads.length).toBe(3);
  reads[2]();
  await expect(listed(page)).toHaveCount(1);
  await expect(keeperNote(page)).toHaveCount(0);
});

test('the list after a save is one that was read after it, also when an older one comes first', async ({ page }) => {
  const reads = await olderListFirst(page);
  await expect(message(page)).toContainText('Leyendo la lista otra vez…');
  await expect(button(page, 'Guardado')).toBeVisible();
  reads[1]();
  await expect(listed(page)).toHaveCount(1);
  await expect(keeperNote(page)).toHaveCount(0);
  await expect(story(page).getByText('Guardado', { exact: true })).toBeVisible();
});

for (const [scenario, what] of [['questionsdown', 'the list'], ['503', 'the whole record']]) {
  test(`after a save ${what} cannot be read: the save is said, and the list comes with "Reintentar"`, async ({ page }) => {
    const run = await newInReview(page);
    await page.route('**/api/health/confirm', async (route) => {
      const response = await route.fetch();
      await signIn(page, scenario, run);
      await route.fulfill({ response });
    });
    await button(page, 'Sí, guardar').click();
    await expect(keeperNote(page)).toContainText(NOT_LISTED);
    await expect(form(page)).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get('pregunta')).toBeNull();
    // One "Reintentar" for one list.
    await expect(unread(page)).toHaveCount(0);
    await signIn(page, 'care', run);
    await retry(page).click();
    await expect(listed(page)).toHaveCount(1);
    await expect(keeperNote(page)).toHaveCount(0);
    await expect(story(page).getByText('Guardado', { exact: true })).toBeVisible();
  });
}

test('whoever goes to the cards while the list is read after a save stays there', async ({ page }) => {
  await newInReview(page);
  const reads = await holdReads(page);
  await button(page, 'Sí, guardar').click();
  await expect.poll(reads.count).toBe(1);
  await topTab(page, 'Entender').click();
  await expect(tiles(page)).toHaveCount(6, { timeout: 2_000 });
  reads.letGo();
  await page.waitForTimeout(1_000);
  await expect(tiles(page)).toHaveCount(6);
  expect(new URL(page.url()).search).toBe('');
  await part(page, 'Preguntas').click();
  await expect(listed(page)).toHaveCount(1);
  await expect(form(page)).toHaveCount(0);
});

// ------------------------------------------------------------------ more than one question

/** What the doctor said to one question, written and not saved. */
async function writeToFirst(page: Page) {
  const run = await openQuestion(page);
  await page.getByLabel('Lo que dijo el médico').fill('Litro y medio.');
  await button(page, 'Preguntas').click();
  await expect(open(page).nth(0)).toContainText('sin guardar');
  return run;
}
async function newWithYes(page: Page) {
  await button(page, 'Anotar una pregunta').click();
  await page.getByLabel('Tu pregunta').fill(NEW);
  await toReview(page);
  await expect(button(page, 'Sí, guardar')).toBeEnabled();
  await button(page, 'Sí, guardar').click();
}

test('one question is saved and another is not: leaving still asks', async ({ page }) => {
  await writeToFirst(page);
  // Only the read after the save waits here, and not the one of the tab that somebody goes to.
  const reads = await holdReads(page);
  await newWithYes(page);
  await expect(button(page, 'Guardado')).toBeVisible();
  await expect.poll(reads.count).toBe(1);
  await topTab(page, 'Hoy').click();
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado.');
  await button(page, 'Seguir aquí').click();
  reads.letGo();
  await expect(listed(page)).toHaveCount(1);
  await expect(open(page).nth(0)).toContainText('sin guardar');
});

test('"Salir" after a yes without an answer leaves that question only', async ({ page }) => {
  await writeToFirst(page);
  await loseFirstAnswer(page);
  await newWithYes(page);
  await expect(button(page, 'Reintentar')).toBeEnabled();
  await page.goBack();
  await expect(dialog(page)).toContainText('¿Salir sin saber si se guardó?');
  await button(page, 'Salir').click();
  await expect(listed(page)).toHaveCount(1);
  await expect(dialog(page)).toHaveCount(0);
  await expect(button(page, 'Anotar una pregunta')).toBeVisible();
  await expect(open(page).nth(0)).toContainText('sin guardar');
  await open(page).nth(0).getByRole('button').click();
  await expect(page.getByLabel('Lo que dijo el médico')).toHaveValue('Litro y medio.');
});

test('leaving Entender after a yes without an answer asks for the other questions too', async ({ page }) => {
  await writeToFirst(page);
  await loseFirstAnswer(page);
  await newWithYes(page);
  await expect(button(page, 'Reintentar')).toBeEnabled();
  await topTab(page, 'Hoy').click();
  await button(page, 'Salir').click();
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado.');
  await button(page, 'Seguir aquí').click();
  // In the list, where it can be seen whether the question was saved.
  await expect(listed(page)).toHaveCount(1);
  await expect(open(page).nth(0)).toContainText('sin guardar');
  await topTab(page, 'Hoy').click();
  await button(page, 'Salir sin guardar').click();
  await expect(page.getByTestId('salud-today')).toBeVisible();
});

test('somebody else answers first: what was written waits with its question and can be saved', async ({ page }) => {
  await openQuestion(page);
  await page.getByLabel('Lo que dijo el médico').fill('Dos litros.');
  await answerElsewhere(page, 'Litro y medio.');
  await button(page, 'Revisar').click();
  await expect(message(page)).toContainText('No se guardó nada de esta pantalla todavía.');
  await button(page, 'Preguntas').click();
  const mine = answered(page).filter({ hasText: 'Cuánta agua' });
  await expect(mine).toContainText('sin guardar');
  await expect(mine).toContainText('Litro y medio.');
  // An answer that nobody is changing is only read.
  await expect(answered(page).getByRole('button')).toHaveCount(1);
  await mine.getByRole('button').click();
  const answer = page.getByLabel('Lo que dijo el médico');
  await expect(answer).toHaveValue('Dos litros.');
  // An empty field is no reason to take the question away from whoever writes in it.
  await answer.fill('');
  await expect(answer).toBeVisible();
  await answer.fill('Dos litros y medio.');
  await toReview(page);
  await expect(button(page, 'Sí, guardar')).toBeEnabled();
  await button(page, 'Sí, guardar').click();
  await expect(mine).toContainText('Dos litros y medio.');
  await expect(answered(page).getByRole('button')).toHaveCount(0);
});

// ------------------------------------------------------------------ nothing here waits for a read

test('while the page is read again, "Urgencias", a card and Back open at once', async ({ page }) => {
  await visit(page);
  const reads = await holdReads(page);
  await refresh(page).click();
  await expect.poll(reads.count).toBe(1);
  const soon = { timeout: 2_000 };
  await part(page, 'Urgencias').click();
  await expect(sheet(page)).toBeVisible(soon);
  await sheetTab(page, 'Pastillas').click();
  await expect(sheet(page).getByRole('listitem')).toHaveCount(10, soon);
  await part(page, 'La historia').click();
  await tile(page, 'Cuándo pedir ayuda').click();
  await expect(card(page)).toBeVisible(soon);
  await page.goBack();
  await expect(card(page)).toHaveCount(0, soon);
  await tile(page, 'Qué puede comer').click();
  await button(page, 'Tarjeta siguiente').click();
  await expect(card(page)).toContainText('6 de 6', soon);
  // The new content comes, and what is open stays: here, in the address and for Back.
  reads.letGo();
  await expect(refresh(page)).toBeEnabled();
  await expect(card(page)).toContainText('6 de 6');
  await expect(page).toHaveURL(/tarjeta=6/);
  await button(page, 'Tarjeta anterior').click();
  await expect(card(page)).toContainText('5 de 6');
  await page.goBack();
  await expect(tiles(page)).toHaveCount(6);
  await page.reload();
  await expect(tiles(page)).toHaveCount(6);
});

const SAVE_FIRST = 'Guarda o borra lo escrito.';
const isUnsaved = (page: Page) => expect(open(page).filter({ hasText: '¿Cuánta agua puede tomar al día?' })).toContainText('sin guardar');

/** Every read of the page from now on, and what it does when it breaks off: Next loads the document again. */
async function breakReads(page: Page) {
  const held: Route[] = [];
  const loads = loadsOf(page);
  await page.route(/\/health\/entender/, (route) => ('rsc' in route.request().headers() ? void held.push(route) : route.fallback()));
  return {
    loads, held,
    breakOff: async () => {
      // Time enough for a read that should not be there.
      await page.waitForTimeout(700);
      await Promise.all(held.map((route) => route.abort('internetdisconnected')));
      await page.waitForTimeout(1_000);
    },
  };
}

for (const [what, openIt, field] of [
  ['a question of the list', openFirst, 'Lo que dijo el médico'],
  ['a new question', (page: Page) => button(page, 'Anotar una pregunta').click(), 'Tu pregunta'],
] as const) {
  test(`coming back to ${what} reads nothing, also before anything is written in it`, async ({ page }) => {
    await visit(page, 'care', '?parte=preguntas');
    await openIt(page);
    const text = page.getByLabel(field);
    await expect(text).toBeVisible();
    const { loads, held, breakOff } = await breakReads(page);
    await comeBack(page);
    await text.fill('Litro y medio.');
    await breakOff();
    expect(loads).toEqual([]);
    await expect(text).toHaveValue('Litro y medio.');
    expect(held).toHaveLength(0);
  });
}

test('its own tab shows the cards and reads nothing while something is not saved', async ({ page }) => {
  await openQuestion(page);
  await answer(page).fill('Litro y medio.');
  const { loads, held, breakOff } = await breakReads(page);
  await topTab(page, 'Entender').click();
  await expect(tiles(page)).toHaveCount(6);
  await breakOff();
  expect(loads).toEqual([]);
  await part(page, 'Preguntas').click();
  await isUnsaved(page);
  expect(held).toHaveLength(0);
});

test('"Actualizar" says what comes first while something is not saved, on every part, and reads again after it', async ({ page }) => {
  await openQuestion(page);
  await answer(page).fill('Litro y medio.');
  const { loads, held, breakOff } = await breakReads(page);
  const height = async () => (await refresh(page).boundingBox())?.height;
  const ofOneLine = await height();
  await refresh(page).click();
  await breakOff();
  expect(loads).toEqual([]);
  await expect(answer(page)).toHaveValue('Litro y medio.');
  await expect(refresh(page)).toContainText(SAVE_FIRST);
  expect(await height()).toBe(ofOneLine);
  expect(held).toHaveLength(0);
  await expectFitsPhone(page);
  await button(page, 'Preguntas').click();
  await isUnsaved(page);
  for (const name of ['Urgencias', 'La historia']) {
    await part(page, name).click();
    await refresh(page).click();
    await expect(refresh(page)).toContainText(SAVE_FIRST);
    expect(await height()).toBe(ofOneLine);
    await expectFitsPhone(page);
  }
  await part(page, 'Preguntas').click();
  await openFirst(page);
  await answer(page).fill('');
  await expect(refresh(page)).not.toContainText(SAVE_FIRST);
  await refresh(page).click();
  await expect.poll(() => held.length).toBe(1);
});

for (const [where, scenario, name, place] of [
  ['the strip about a missing warning', 'daysdown', 'Preguntas', (page: Page) => page.getByTestId('days-unknown')],
  ['the emergency sheet', 'emergencydown', 'Urgencias', sheet],
  ['the list of questions', 'questionsdown', 'Preguntas', story],
  ['the explanation', 'storydown', 'La historia', story],
] as const) {
  test(`"Reintentar" of ${where} reads nothing either while something is not saved, and says why`, async ({ page }) => {
    await visit(page, scenario, '?parte=preguntas');
    await button(page, 'Anotar una pregunta').click();
    await page.getByLabel('Tu pregunta').fill(NEW);
    await page.goBack();
    await part(page, name).click();
    const { loads, held, breakOff } = await breakReads(page);
    const again = place(page).getByRole('button', { name: 'Reintentar' });
    await again.click();
    await breakOff();
    expect(held).toHaveLength(0);
    expect(loads).toEqual([]);
    await expect(place(page).getByRole('button', { name: SAVE_FIRST })).toBeVisible();
    await expect(place(page).getByRole('status').filter({ hasText: SAVE_FIRST })).toHaveCount(1);
    await expectFitsPhone(page);
    await part(page, 'Preguntas').click();
    await button(page, 'Seguir con tu pregunta').click();
    await page.getByLabel('Tu pregunta').fill('');
    await page.goBack();
    await part(page, name).click();
    await again.click();
    await expect.poll(() => held.length).toBe(1);
  });
}

test('the right to write ended with text that is not saved: it can still be read and cleared, and then the page is read again', async ({ page }) => {
  const read = await whileReading(page);
  await openFirst(page);
  await answer(page).fill('Litro y medio.');
  await page.goBack();
  await signIn(page, 'viewonly', read.run);
  read.letGo();
  await expect(button(page, 'Anotar una pregunta')).toHaveCount(0);
  const left = page.getByRole('alert').filter({ hasText: 'Litro y medio.' });
  await expect(left).toContainText('¿Cuánta agua puede tomar al día?');
  await expect(left).toContainText('Ya no puedes guardar lo que habías anotado');
  await expectFitsPhone(page);
  await refresh(page).click();
  await expect(refresh(page)).toContainText(SAVE_FIRST);
  await left.getByRole('button', { name: 'Quitar' }).click();
  await expect(left).toHaveCount(0);
  await expect(refresh(page)).not.toContainText(SAVE_FIRST);
  const again = page.waitForRequest((request) => request.url().includes('/health/entender') && 'rsc' in request.headers());
  await refresh(page).click();
  await again;
});

test('the list cannot be read with an answer written: the answer is there to be read and cleared', async ({ page }) => {
  const read = await whileReading(page);
  await openFirst(page);
  await answer(page).fill('Litro y medio.');
  await page.goBack();
  await signIn(page, 'questionsdown', read.run);
  read.letGo();
  await expect(unread(page)).toBeVisible();
  const left = page.getByRole('alert').filter({ hasText: 'Litro y medio.' });
  await left.getByRole('button', { name: 'Quitar' }).click();
  await expect(left).toHaveCount(0);
  const again = page.waitForRequest((request) => request.url().includes('/health/entender') && 'rsc' in request.headers());
  await story(page).getByRole('button', { name: 'Reintentar' }).click();
  await again;
});

test('coming back where something waits to be saved reads nothing, and after the save it does', async ({ page }) => {
  await openQuestion(page);
  await answer(page).fill('Litro y medio.');
  const loads = loadsOf(page);
  const reads = await holdReads(page);
  // Also where the text is not on the screen.
  await page.goBack();
  await part(page, 'Urgencias').click();
  await comeBack(page);
  await page.waitForTimeout(1_000);
  expect(reads.count()).toBe(0);
  await part(page, 'Preguntas').click();
  await openFirst(page);
  await expect(answer(page)).toHaveValue('Litro y medio.');
  reads.letGo();
  await toReview(page);
  await button(page, 'Sí, guardar').click();
  await isSaved(page);
  await expect.poll(reads.count).toBe(1);
  // With nothing written the return reads again.
  await comeBack(page);
  await expect.poll(reads.count).toBe(2);
  expect(loads).toEqual([]);
});

test('"Reintentar" in one part does not keep another one waiting, however often somebody taps', async ({ page }) => {
  await visit(page, 'questionsdown', '?parte=preguntas');
  const reads = await holdReads(page);
  await story(page).getByRole('button', { name: 'Reintentar' }).click();
  await expect.poll(reads.count).toBe(1);
  const soon = { timeout: 2_000 };
  await part(page, 'Urgencias').click();
  await expect(sheet(page)).toBeVisible(soon);
  await sheetTab(page, 'Cuidados').click();
  await expect(sheetTab(page, 'Cuidados')).toHaveAttribute('aria-selected', 'true', soon);
  await part(page, 'Preguntas').click();
  await expect(unread(page)).toBeVisible(soon);
  reads.letGo();
});
