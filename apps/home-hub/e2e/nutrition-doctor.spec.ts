import { expect, test, type Page } from '@playwright/test';
import { newRun, observed, signIn } from './nutrition-support';

// The doctor sets the goals (mode DOCTOR): amounts are shown, never a goal, a percentage or a way to get one.
const GOALS = 'Las metas las pone el médico.';
const NAME = 'Synthetic Viewer';
const NOT_CALCULATED = `Olin no calcula metas de calorías ni de proteína para ${NAME}.`;

/** Nothing on the page is a goal, a share of one, or an invitation to have one calculated. */
async function expectNoGoal(page: Page) {
  const text = await page.locator('main').innerText();
  for (const wrong of ['%', 'Objetivo diario', '· objetivo', 'Crear perfil', 'crear mi perfil', 'perfil completo']) {
    expect(text, wrong).not.toContain(wrong);
  }
}

test('Hoy says who sets the goals, and reads no week to compare', async ({ page, request }) => {
  const run = newRun();
  await signIn(page, 'doctor', run, '-self-only');
  await page.goto('/app/nutrition/hoy');
  await expect(page.getByTestId('doctor-goals')).toContainText(GOALS);
  await expect(page.getByTestId('doctor-goals')).toContainText(NOT_CALCULATED);
  await expect(page.getByTestId('profile-chip')).toHaveText('Metas del médico');
  await expect(page.getByTestId('headline-row')).toHaveCount(0);
  await expect(page.getByTestId('weekly-panel')).toHaveCount(0);
  await expectNoGoal(page);
  expect((await observed(request, run)).calls.map((call) => call.path)).toEqual(['/diary/PSN-00001/days/today']);
});

test('Hoy shows what was logged by chat as amounts alone', async ({ page }) => {
  await signIn(page, 'doctor-diary', newRun(), '-self-only');
  await page.goto('/app/nutrition/hoy');
  await expect(page.getByTestId('doctor-goals')).toBeVisible();
  await expect(page.getByTestId('headline-row').first()).toHaveText('Energía 436 kcal');
  await expect(page.getByText('Comidas de hoy')).toBeVisible();
  await expect(page.locator('main')).not.toContainText('sin objetivo');
  await expectNoGoal(page);
});

test('the home card says it too', async ({ page }) => {
  await signIn(page, 'doctor', newRun(), '-self-only');
  await page.goto('/app');
  await expect(page.getByTestId('today-panel')).toContainText(GOALS);
  await expect(page.getByTestId('today-panel')).not.toContainText('Crear');
});

test('Días explains the older days, whose goals are not the goals of now', async ({ page }) => {
  await signIn(page, 'doctor', newRun(), '-self-only');
  await page.goto('/app/nutrition/dias');
  await expect(page.getByTestId('doctor-note')).toHaveText(`${GOALS} Los días anteriores se comparan con los objetivos que tenían entonces.`);
  await expect(page.getByRole('img', { name: /Energía, 18 nov: bien/ })).toBeVisible();
  await page.getByText('Solo cantidades: 10').click();
  await expect(page.getByRole('link', { name: /Hierro/ })).toContainText('media 8,4 mg');
  await expect(page.getByTestId('period-panel')).toContainText('solo la cantidad');
  await expect(page.locator('main')).not.toContainText(/sin objetivo/i);
  await expectNoGoal(page);
});

test('a nutrient shows an old day against its own goal and none for now', async ({ page }) => {
  await signIn(page, 'doctor', newRun(), '-self-only');
  await page.goto('/app/nutrition/nutriente/protein_g');
  const panel = page.getByTestId('nutrient-panel');
  await expect(panel).toContainText(GOALS);
  await expect(panel.locator('[data-testid="detail-day"]').first()).toContainText('bien');
  await expect(panel.getByRole('link', { name: 'Ver tu perfil' })).toBeVisible();
  await expect(panel).not.toContainText('Objetivo diario');
});

test('Perfil asks for nothing: no goal, no missing fact, no message to create a profile', async ({ page }) => {
  await signIn(page, 'doctor', newRun(), '-self-only');
  await page.goto('/app/nutrition/perfil');
  const panel = page.getByTestId('profile-panel');
  await expect(panel).toContainText(GOALS);
  await expect(panel).toContainText(NOT_CALCULATED);
  await expect(panel.getByRole('heading', { name: 'Objetivos diarios' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /Copiar/ })).toHaveCount(0);
  await expect(panel).not.toContainText(/falta/i);
  await expectNoGoal(page);
});
