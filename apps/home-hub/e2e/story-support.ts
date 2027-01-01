import { expect, type Page, type Request } from '@playwright/test';
import { newRun, signIn } from './health-support';
import { HUB } from './nutrition-support';

// What the specs of Entender find on the screen, and the steps they share.

export const PATH = '/app/health/entender';
export const story = (page: Page) => page.getByTestId('salud-story');
export const tiles = (page: Page) => page.getByRole('list', { name: 'La historia' }).getByRole('button');
export const tile = (page: Page, title: string) => tiles(page).filter({ hasText: title });
export const card = (page: Page) => page.getByTestId('story-card');
export const part = (page: Page, name: string) => page.getByRole('tablist', { name: 'Entender' }).getByRole('tab', { name, exact: true });
export const depth = (page: Page, name: string) => page.getByRole('tablist', { name: 'Cuánto contar' }).getByRole('tab', { name, exact: true });
export const pages = (page: Page) => page.getByRole('tablist', { name: 'Páginas' }).getByRole('tab');
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
export const form = (page: Page) => page.getByTestId('question-form');
export const review = (page: Page) => page.getByTestId('question-review');
export const message = (page: Page) => page.getByTestId('fill-message');
export const dialog = (page: Page) => page.getByRole('dialog');
export const open = (page: Page) => page.getByRole('list', { name: 'Sin respuesta' }).getByRole('listitem');
export const answered = (page: Page) => page.getByRole('list', { name: 'Contestadas' }).getByRole('listitem');
export const sheet = (page: Page) => page.getByTestId('emergency-sheet');
export const sheetTab = (page: Page, name: string) => page.getByRole('tablist', { name: 'Hoja de urgencias' }).getByRole('tab', { name, exact: true });

/** Every request that this page sends from now on, to be read again or to write. The bar of the app fetches its own links. */
export function requestsOf(page: Page) {
  const sent: string[] = [];
  page.on('request', (request: Request) => {
    if (/\/health\/entender|\/api\//.test(request.url())) sent.push(request.url());
  });
  return sent;
}
export function writesOf(page: Page) {
  const sent: { step: string; body: Record<string, unknown> }[] = [];
  page.on('request', (request: Request) => {
    const step = /\/api\/health\/(draft|confirm)$/.exec(request.url())?.[1];
    if (step) sent.push({ step, body: request.postDataJSON() });
  });
  return sent;
}
export async function visit(page: Page, scenario = 'care', query = '', run = newRun()) {
  await signIn(page, scenario, run);
  await page.goto(PATH + query);
  await expect(story(page)).toBeVisible();
  return run;
}
/** The list of questions, and in it one that nobody answered. */
export async function openQuestion(page: Page, scenario = 'care', text = '¿Cuánta agua puede tomar al día?') {
  const run = await visit(page, scenario, '?parte=preguntas');
  await open(page).filter({ hasText: text }).getByRole('button').click();
  await expect(form(page)).toBeVisible();
  return run;
}
export async function toReview(page: Page) {
  await button(page, 'Revisar').click();
  await expect(review(page)).toBeVisible();
}
export async function save(page: Page) {
  await toReview(page);
  await button(page, 'Sí, guardar').click();
  await expect(story(page).getByText('Guardado', { exact: true })).toBeVisible();
  await expect(open(page).first()).toBeVisible();
}
export async function comeBack(page: Page) {
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    window.dispatchEvent(new Event('focus'));
  });
}
/** Holds what the service answers to one step, until the returned function lets it go and the page has it. */
export async function holdAnswer(page: Page, step: 'draft' | 'confirm') {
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
/** Somebody saves an answer to the same question on another phone. */
export async function answerElsewhere(page: Page, answer: string) {
  const send = async (step: string, data: object) => {
    const sent = await page.request.post(`${HUB}/app/api/health/${step}`, { headers: { Origin: HUB }, data: { person: 'PSN-00001', kind: 'QUESTION', ...data } });
    expect(sent.status(), step).toBe(200);
    return sent.json();
  };
  const { draftId } = await send('draft', {
    key: '00000000-0000-4000-8000-00000000000b', baseVersion: 1,
    payload: { text: '¿Cuánta agua puede tomar al día?', asks: null, answer, answered_on: null, withdrawn: false },
  });
  await send('confirm', { draftId });
}
