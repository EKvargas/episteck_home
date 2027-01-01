import { expect, test, type Page } from '@playwright/test';
import { expectFitsPhone, fixtureDay, newRun, observed, potassiumWarning, signIn, spanishDay } from './health-support';
import { expectTouchTarget } from './nutrition-support';

test.use({ viewport: { width: 390, height: 740 } });

const banner = (page: Page) => page.getByTestId('urgent-banner');
const days = (page: Page) => page.getByTestId('salud-days');
const labs = (page: Page) => page.getByTestId('salud-labs');
const visits = (page: Page) => page.getByTestId('salud-visits');
const tabs = (page: Page) => page.getByRole('navigation', { name: 'Salud' }).getByRole('link');
const chart = (page: Page) => page.getByTestId('trend-chart');
const text = (page: Page) => page.locator('main').innerText();

const thisYear = fixtureDay().slice(0, 4);
/** A date of the fake's records as the Hub writes it: with the year when that is another one. */
const day = (back: number) => spanishDay(fixtureDay(back), fixtureDay(back).slice(0, 4) !== thisYear);
const WEEKDAYS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const named = (back: number) => `${WEEKDAYS[new Date(fixtureDay(back)).getUTCDay()]} ${day(back)}`;

async function open(page: Page, scenario: string, path: string) {
  await signIn(page, scenario, newRun());
  await page.goto(`/app/health/${path}`);
}

/** The texts of a chart as they are drawn, with their real boxes. */
const drawnTexts = (page: Page) => chart(page).locator('svg text').evaluateAll((all) => all.map((one) => {
  const { left, right, top, bottom } = one.getBoundingClientRect();
  // The ring around the letters and the room over and under them are no ink.
  const [height, side] = [(bottom - top) * 0.2, 0];
  return { text: one.textContent!, left: left + side, right: right - side, top: top + height, bottom: bottom - height };
}));

async function expectReadableChart(page: Page) {
  const texts = await drawnTexts(page);
  expect(texts.length).toBeGreaterThan(0);
  const frame = (await chart(page).locator('svg').boundingBox())!;
  for (const [index, a] of texts.entries()) {
    expect(a.left, `"${a.text}" is inside`).toBeGreaterThanOrEqual(frame.x - 1);
    expect(a.right, `"${a.text}" is inside`).toBeLessThanOrEqual(frame.x + frame.width + 1);
    for (const b of texts.slice(index + 1)) {
      const isOn = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      expect(isOn, `"${a.text}" is on "${b.text}"`).toBe(false);
    }
  }
}

/** The numbers that go on in the next line: "162/10" with a "1" under it reads as another pressure. */
const brokenNumbers = (page: Page) => page.locator('main').evaluate((main) => {
  const broken: string[] = [];
  const texts = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const node = texts.currentNode as Text;
    const lineOf = (index: number) => {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      return Math.round(range.getBoundingClientRect().top);
    };
    for (const { index } of node.data.matchAll(/\d(?=[.,]?\d)/g)) {
      const next = /\d/.test(node.data[index + 1]) ? index + 1 : index + 2;
      if (lineOf(index) !== lineOf(next)) broken.push(node.data);
    }
  }
  return broken;
});

const valuesOf = (page: Page) => chart(page).locator('svg text[data-kind="value"]');

// ------------------------------------------------------------------ Exámenes

test('picture 5: one tile per test, the one to call about first', async ({ page }) => {
  await open(page, 'care', 'examenes');
  await expect(tabs(page).nth(2)).toHaveAttribute('aria-current', 'page');
  await expect(banner(page)).toContainText(potassiumWarning());
  await expect(labs(page).getByRole('listitem')).toHaveText([
    `Potasio ${day(-4)} 5,9 mmol/L llama al médico`,
    `Sodio ${day(-39)} 150 mmol/L consulta`,
    `Creatinina ${day(-4)} 1,0 mg/dL lab.: 0,7 a 1,3`,
    `Fósforo ${day(-67)} 3,5 mg/dL lab.: 2,5 a 4,5`,
    `Urea ${day(-4)} 32 mg/dL lab.: 15 a 45`,
    `Hemoglobina ${day(-4)} 13,8 g/dL lab.: 12 a 17`,
    `Calcio ${day(-67)} 9,5 mg/dL lab.: 8,5 a 10,5`,
    `Otros ${day(-39)} 1 examen sin verificar`,
  ]);
  await expect(labs(page)).toContainText('Toca uno para ver cómo ha cambiado.');
  for (const tile of await labs(page).getByRole('link').all()) expectTouchTarget(await tile.boundingBox());
  await expectFitsPhone(page, { hasCalls: true });
});

test('picture 6: one test with its chart, its values and the limit; Back returns to the tiles', async ({ page }) => {
  await open(page, 'care', 'examenes');
  await labs(page).getByRole('link', { name: /^Potasio/ }).click();
  await expect(page).toHaveURL(/\/app\/health\/examenes\?examen=POTASSIUM$/);
  await expect(labs(page).getByRole('heading', { name: 'Potasio' })).toBeVisible();
  await expect(labs(page)).toContainText('mmol/L');
  await expect(banner(page)).toContainText(potassiumWarning());

  await expect(valuesOf(page)).toHaveText(['4,8', '5,0', '5,1', '5,9']);
  await expect(chart(page).locator('svg text[data-kind="limit"]')).toHaveText('Límite del médico 5,5');
  await expect(chart(page).locator('polyline')).toHaveCount(1);
  await expect(page.getByRole('img', { name: 'Gráfico de Potasio, mmol/L' })).toHaveAccessibleDescription(
    `${day(-102)}: 4,8. ${day(-67)}: 5,0. ${day(-39)}: 5,1. ${day(-4)}: 5,9, llama al médico. Límite del médico 5,5`,
  );
  await expect(page.getByRole('list', { name: 'Resultados de Potasio' }).getByRole('listitem')).toHaveText([
    `${day(-4)} 5,9 llama al médico`, `${day(-39)} 5,1`, `${day(-67)} 5,0`, `${day(-102)} 4,8`,
  ]);
  await expect(labs(page)).toContainText('Rango del laboratorio: 3,5 a 5,1');
  await expect(labs(page).getByRole('link', { name: /^Ver/ })).toHaveCount(0);
  expect(await text(page)).not.toMatch(/normal/i);
  await expectReadableChart(page);
  await expectFitsPhone(page, { hasCalls: true });

  await page.goBack();
  await expect(page).toHaveURL(/\/app\/health\/examenes$/);
  await expect(labs(page).getByRole('listitem')).toHaveCount(8);
  await page.goForward();
  await labs(page).getByRole('link', { name: 'Todos' }).click();
  await expect(labs(page).getByRole('listitem')).toHaveCount(8);
});

test('a value outside the range of the laboratory asks to consult, with the word of the profile', async ({ page }) => {
  await open(page, 'care', 'examenes?examen=SODIUM');
  await expect(page.getByRole('list', { name: 'Resultados de Sodio' }).getByRole('listitem').first()).toHaveText(
    `${day(-39)} 150 Consulta este resultado con el médico de cabecera`,
  );
  // svc-health counts a missing limit for potassium, and for no other test.
  await expect(labs(page)).not.toContainText('Falta');
  await expectReadableChart(page);
  await expectFitsPhone(page);
});

test('many results: the last five, then all of them, and the chart stays readable on every phone', async ({ page }) => {
  await open(page, 'manytests', 'examenes?examen=POTASSIUM');
  const rows = page.getByRole('list', { name: 'Resultados de Potasio' }).getByRole('listitem');
  await expect(rows).toHaveCount(5);
  await expect(valuesOf(page)).toHaveText(['5,3', '5,2', '5,4', '5,3', '5,9']);
  await expect(rows.nth(1)).toHaveText(`${day(-2)} 5,3 fuera del rango del lab.`);
  await expectReadableChart(page);
  await expectFitsPhone(page);

  await labs(page).getByRole('link', { name: 'Ver todos (13)' }).click();
  await expect(page).toHaveURL(/examen=POTASSIUM&todos=1$/);
  await expect(rows).toHaveCount(13);
  await expect(valuesOf(page)).toHaveCount(12);
  await expect(chart(page)).toContainText('El gráfico muestra los 12 más recientes.');
  for (const width of [390, 360, 320, 1280]) {
    await page.setViewportSize({ width, height: 740 });
    await expectReadableChart(page);
  }
  await labs(page).getByRole('link', { name: 'Ver solo los últimos' }).click();
  await expect(rows).toHaveCount(5);
});

for (const theme of ['ambient-future', 'premium-hardware', 'editorial-ledger', 'colorful-canvas', 'organic-calm']) {
  test(`the chart is readable with the fonts of ${theme}`, async ({ page }) => {
    await page.addInitScript((id) => localStorage.setItem('olin.appearance.theme.v1', id), theme);
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, 'manytests', 'examenes?examen=POTASSIUM&todos=1');
    await expect(page.locator(`[data-olin-theme="${theme}"]`).first()).toBeAttached();
    await expect(valuesOf(page)).toHaveCount(12);
    await page.evaluate(() => document.fonts.ready);
    await expectReadableChart(page);
  });
}

test('crowded days: every point is there, equal ones once, and the chart stays as wide as the phone', async ({ page }) => {
  const rows = page.getByRole('list', { name: /^Resultados de/ }).getByRole('listitem');
  for (const [scenario, name, count, values] of [
    ['oneday', 'POTASSIUM', 8, ['4,7', '4,8', '4,9', '5,0', '5,1', '5,2', '5,4', '5,9']],
    ['oneday', 'SODIUM', 8, ['140']],
    ['twodays', 'POTASSIUM', 12, ['5,0', '5,1', '5,0', '5,1']],
  ] as const) {
    await open(page, scenario, `examenes?examen=${name}`);
    await expect(rows).toHaveCount(5);
    await expectReadableChart(page);
    await expectFitsPhone(page);
    await labs(page).getByRole('link', { name: `Ver todos (${count})` }).click();
    await expect(rows).toHaveCount(count);
    await expect(valuesOf(page)).toHaveText([...values]);
    await expect(chart(page).locator('circle, path[data-urgent]')).toHaveCount(values.length);
    await expect(chart(page)).not.toContainText('solo en la lista');
    for (const width of [390, 360, 320]) {
      await page.setViewportSize({ width, height: 740 });
      await expectReadableChart(page);
      expect(await chart(page).locator('svg').evaluate((svg) => svg.parentElement!.scrollWidth - svg.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
    }
  }
});

test('a value over the range of the laboratory and under the limit of the doctor says so, and asks for nothing', async ({ page }) => {
  await open(page, 'between', 'examenes');
  await expect(banner(page)).toHaveCount(0);
  const tiles = labs(page).getByRole('listitem');
  // After the one to ask the doctor about.
  await expect(tiles.nth(0)).toHaveText(`Sodio ${day(-39)} 150 mmol/L consulta`);
  await expect(tiles.nth(1)).toHaveText(`Potasio ${day(-1)} 5,3 mmol/L fuera del rango del lab.`);
  await expect(tiles.nth(1).locator('[data-tone]')).toHaveAttribute('data-tone', 'plain');
  await expectFitsPhone(page);
  await tiles.nth(1).getByRole('link').click();
  await expect(page.getByRole('list', { name: 'Resultados de Potasio' }).getByRole('listitem')).toHaveText([
    `${day(-1)} 5,3 fuera del rango del lab.`, `${day(-4)} 5,9 fuera del límite del médico`, `${day(-39)} 5,1`, `${day(-67)} 5,0`, `${day(-102)} 4,8`,
  ]);
  await expect(labs(page)).toContainText('Rango del laboratorio: 3,5 a 5,1');
  expect(await text(page)).not.toMatch(/consulta/i);
  await expectReadableChart(page);
  await expectFitsPhone(page);
});

test('a test without a unit says so, on its tile, on its own page and in the text of its chart', async ({ page }) => {
  await open(page, 'nounit', 'examenes');
  await expect(labs(page).getByRole('listitem')).toHaveText([`Potasio ${day(-3)} 4,9 sin unidad sin verificar`]);
  await labs(page).getByRole('link', { name: /^Potasio/ }).click();
  await expect(labs(page)).toContainText('Sin unidad');
  await expect(page.getByRole('img', { name: 'Gráfico de Potasio, sin unidad' })).toBeVisible();
  await expectFitsPhone(page);
});

test('two units are two charts, and the limit is only on the one with its unit', async ({ page }) => {
  await open(page, 'twounits', 'examenes?examen=POTASSIUM');
  const units = page.getByRole('tablist', { name: 'Unidades' }).getByRole('tab');
  await expect(units).toHaveText(['mg/dL', 'mmol/L']);
  await expect(valuesOf(page)).toHaveText(['19', '21']);
  await expect(chart(page)).not.toContainText('Límite del médico');
  await expect(labs(page)).toContainText('El límite del médico está en mmol/L');
  await expect(page.getByRole('list', { name: 'Resultados de Potasio' }).getByRole('listitem').first()).toHaveText(`${day(-3)} 21 sin verificar`);
  await expectFitsPhone(page);
  await units.nth(1).click();
  await expect(valuesOf(page)).toHaveText(['4,8', '5,0', '5,1']);
  await expect(chart(page)).toContainText('Límite del médico 5,5');
  await expectFitsPhone(page);
  await page.goBack();
  await expect(valuesOf(page)).toHaveText(['19', '21']);
});

test('a newest result that nobody could compare does not hide the call of the one before', async ({ page }) => {
  await open(page, 'unverified', 'examenes');
  const tile = labs(page).getByRole('listitem').first();
  await expect(tile).toHaveText(`Potasio ${day(-1)} <3,0 mmol/L sin verificar 5,9 del ${day(-4)}: llama al médico`);
  await expectFitsPhone(page);
  await tile.getByRole('link').click();
  await expect(page.getByRole('list', { name: 'Resultados de Potasio' }).getByRole('listitem').first()).toHaveText(`${day(-1)} <3,0 sin verificar`);
  await expect(valuesOf(page)).toHaveText(['4,8', '5,0', '5,1', '5,9']);
  await expect(chart(page)).toContainText('1 resultado no se puede dibujar: está solo en la lista.');
  await expectFitsPhone(page);
});

test('one value is no trend, and other tests are one line each', async ({ page }) => {
  await open(page, 'standard', 'examenes?examen=HEMOGLOBIN');
  await expect(valuesOf(page)).toHaveText(['14,0']);
  await expect(chart(page).locator('polyline')).toHaveCount(0);
  // Nobody sets limits for this person, so none is missing.
  expect(await text(page)).not.toMatch(/límite/i);
  await expectFitsPhone(page);

  await open(page, 'manytests', 'examenes');
  await expect(labs(page).getByRole('listitem').filter({ hasText: 'Otros' })).toHaveText(`Otros ${day(-1)} 2 exámenes consulta, 1 sin verificar`);
  await labs(page).getByRole('link', { name: /^Otros/ }).click();
  await expect(labs(page).getByRole('listitem')).toHaveText([
    `${day(-1)} 0,7 mg/L Consulta este resultado con el médico de cabeceraRango del laboratorio: hasta 0,5`,
    `${day(-1)} negativo sin verificar`,
  ]);
  await expect(chart(page)).toHaveCount(0);
  await expectFitsPhone(page);
  await labs(page).getByRole('link', { name: 'Ver todos (3)' }).click();
  await expect(labs(page).getByRole('listitem')).toHaveCount(3);
});

test('no tests is said only when they were read, and an address that names nothing shows the tiles', async ({ page }) => {
  await open(page, 'notests', 'examenes');
  await expect(labs(page)).toContainText('Todavía no hay exámenes.');
  await expectFitsPhone(page);

  await open(page, 'testsdown', 'examenes');
  await expect(labs(page)).toContainText('No se pudieron leer los exámenes. Inténtalo de nuevo.');
  await expect(labs(page)).not.toContainText('Todavía no hay');
  await expect(banner(page)).toContainText(potassiumWarning());
  await signIn(page, 'care', newRun());
  await labs(page).getByRole('button', { name: 'Reintentar' }).click();
  await expect(labs(page).getByRole('listitem')).toHaveCount(8);

  for (const examen of ['NADA', 'potassium', 'POTASSIUM&examen=UREA']) {
    await page.goto(`/app/health/examenes?examen=${examen}`);
    await expect(labs(page).getByRole('listitem')).toHaveCount(8);
  }
});

// ------------------------------------------------------------------ Días

test('seven days that end today, each with its pills', async ({ page }) => {
  await open(page, 'care', 'dias');
  await expect(tabs(page).nth(1)).toHaveAttribute('aria-current', 'page');
  await expect(banner(page)).toContainText(potassiumWarning());
  await expect(days(page).getByRole('listitem')).toHaveText([
    `${named(-6)} 9 de 9 pastillas`, `${named(-5)} 8 de 9 pastillas 1 sin marcar`, `${named(-4)} 9 de 9 pastillas`,
    `${named(-3)} 9 de 9 pastillas`, `${named(-2)} 8 de 9, 1 no tomada`, `${named(-1)} 8 de 9 pastillas 1 sin marcar`,
    `${named(0)}, hoy 3 de 9 pastillas`,
  ]);
  for (const link of await days(page).getByRole('link').all()) expectTouchTarget(await link.boundingBox());
  await expect(days(page).getByRole('link', { name: 'Esta semana' })).toHaveCount(0);
  await expectFitsPhone(page, { hasCalls: true });
  // Today goes on, on its own tab.
  await days(page).getByRole('listitem').last().getByRole('link').click();
  await expect(page).toHaveURL(/\/app\/health$/);
});

test('a day opens in the layout of Hoy, says who saved it, and nothing on it is about now', async ({ page }) => {
  await open(page, 'care', 'dias');
  await days(page).getByRole('listitem').nth(5).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/app/health/dias\\?dia=${fixtureDay(-1)}$`));
  await expect(days(page).getByRole('heading', { name: named(-1) })).toBeVisible();
  await expect(days(page)).toContainText('Lo guardó Luz');
  await expect(page.getByTestId('verdict')).toHaveText('8 de 9 pastillas tomadas.');
  const moments = page.getByRole('tablist', { name: 'Momentos del día' }).getByRole('tab');
  await expect(moments).toHaveText([
    'Desayuno sin marcar', 'Mediodía tomada', 'Almuerzo tomada', '6 p. m. tomada', 'Cena tomada', 'Noche tomadas',
  ]);
  await expect(days(page)).toContainText('Sin marcar: Pastilla c');
  expect(await days(page).innerText()).not.toMatch(/ahora|toca\b|más tarde|\bhoy\b|botella/i);
  await expect(page.getByRole('link', { name: 'Llenar este día' })).toHaveAttribute('href', `/app/health/llenar?dia=${fixtureDay(-1)}`);
  await expectFitsPhone(page);

  await moments.first().click();
  await expect(page.getByRole('tabpanel').getByRole('listitem')).toHaveText([
    'Pastilla a 1 tabletatomada', 'Pastilla b 1 tabletatomada', 'Pastilla c 1 tabletasin marcar',
  ]);
  await expectFitsPhone(page);
  await page.goBack();
  await expect(page.getByRole('tabpanel')).toHaveCount(0);
  await page.goBack();
  await expect(days(page).getByRole('listitem')).toHaveCount(7);
});

test('what was eaten is one tap away on its day, whole and by name, also for whoever may only look', async ({ page }) => {
  const eaten = days(page).getByRole('region', { name: 'Comidas' });
  const link = days(page).getByRole('link', { name: 'Comidas' });
  for (const scenario of ['care', 'viewonly']) {
    await open(page, scenario, `dias?dia=${fixtureDay(-1)}`);
    expectTouchTarget(await link.boundingBox());
    await link.click();
    await expect(eaten.getByRole('listitem')).toHaveText(['Desayuno Pan', 'Almuerzo Arroz', 'Cena Sopa', 'Algo más sin anotar']);
    await expect(page.getByTestId('verdict')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Llenar este día' })).toHaveCount(scenario === 'care' ? 1 : 0);
    await expectFitsPhone(page);
    await days(page).getByRole('link', { name: 'El día' }).click();
    await expect(page.getByTestId('verdict')).toBeVisible();
  }
  // Today: the rest of it is Hoy, which has nothing about meals.
  await open(page, 'care', `dias?dia=${fixtureDay()}`);
  await expect(days(page).getByRole('heading', { name: `${named(0)}, hoy` })).toBeVisible();
  await expect(eaten).toContainText('Desayuno Pan');
  await expect(page.getByRole('link', { name: 'Llenar el día' })).toHaveAttribute('href', '/app/health/llenar');
  await expectFitsPhone(page);
  await days(page).getByRole('link', { name: 'Hoy' }).click();
  await expect(page).toHaveURL(/\/app\/health$/);
  await expect(page.getByTestId('verdict')).toHaveText('Van 3 de 9 pastillas.');
  // Nobody noted a meal there.
  await open(page, 'standard', `dias?dia=${fixtureDay(-1)}`);
  await expect(page.getByTestId('verdict')).toBeVisible();
  await expect(link).toHaveCount(0);
});

test('a day that nobody saved is "sin datos", and one that warned shows its call', async ({ page }) => {
  await open(page, 'gaps', 'dias');
  await expect(days(page).getByRole('listitem')).toHaveText([
    `${named(-6)} 9 de 9 pastillas`, `${named(-5)} sin datos`, `${named(-4)} sin datos`,
    `${named(-3)} 9 de 9 pastillas Presión 162/101: llama al médico`, `${named(-2)} sin datos`, `${named(-1)} sin datos`,
    `${named(0)}, hoy 3 de 9 pastillas`,
  ]);
  await expectFitsPhone(page);

  await days(page).getByRole('listitem').nth(4).getByRole('link').click();
  await expect(days(page)).toContainText('Sin datos. Nadie guardó este día.');
  expect(await days(page).innerText()).not.toMatch(/0 de|tomad|Lo guard/i);
  await expect(page.getByRole('link', { name: 'Llenar este día' })).toHaveAttribute('href', `/app/health/llenar?dia=${fixtureDay(-2)}`);
  await expectFitsPhone(page);

  await days(page).getByRole('link', { name: 'Semana' }).click();
  await days(page).getByRole('listitem').nth(3).getByRole('link').click();
  const warning = page.getByRole('region', { name: 'Avisos de ese día' });
  await expect(warning).toContainText(`Presión 162/101 del ${day(-3)}: llama al médico`);
  // The banner over it has that call already.
  await expect(warning.getByRole('link')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Llamar al médico de cabecera' })).toHaveCount(1);
  await expectFitsPhone(page, { hasCalls: true });

  // Without a banner the call is right there.
  await open(page, 'notests', `dias?dia=${fixtureDay(-3)}`);
  await expect(banner(page)).toHaveCount(0);
  await expect(warning.getByRole('link', { name: 'Llamar al médico de cabecera' })).toHaveAttribute('href', 'tel:000111222');
  await expectFitsPhone(page, { hasCalls: true });
});

test('a breathless day of last week asks for the doctor, and nothing on it is about now', async ({ page }) => {
  await open(page, 'breathlessday', 'dias');
  await expect(banner(page)).toHaveCount(0);
  await expect(days(page).getByRole('listitem').first()).toHaveText(`${named(-6)} 9 de 9 pastillas Falta de aire: llama al médico`);
  expect(await days(page).innerText()).not.toMatch(/ahora|emergencia/i);
  await expectFitsPhone(page);

  await days(page).getByRole('listitem').first().getByRole('link').click();
  const warning = page.getByRole('region', { name: 'Avisos de ese día' });
  await expect(warning.getByRole('listitem')).toHaveText([`Falta de aire del ${day(-6)}: llama al médico`]);
  await expect(warning.getByRole('link')).toHaveText(['Llamar al médico de cabecera 000 111 222']);
  expect(await text(page)).not.toMatch(/ahora|emergencia/i);
  await expect(page.getByRole('link', { name: 'Llenar este día' })).toHaveAttribute('data-main-button', /.*/);
  await expectFitsPhone(page, { hasCalls: true });
});

test('no number is cut in two on a small phone', async ({ page }) => {
  for (const [scenario, path] of [
    ['breathlessday', `dias?dia=${fixtureDay(-6)}`], ['between', 'examenes'], ['oneday', 'examenes?examen=POTASSIUM&todos=1'],
    ['gaps', `dias?dia=${fixtureDay(-3)}`], ['care', `dias?dia=${fixtureDay(-1)}`], ['care', 'examenes'], ['unverified', 'examenes'],
    ['care', 'examenes?examen=POTASSIUM'], ['manyvisits', 'citas'],
  ]) {
    await open(page, scenario, path);
    await expect(page.locator('main section').first()).toBeVisible();
    for (const width of [390, 360, 320]) {
      await page.setViewportSize({ width, height: 640 });
      expect(await brokenNumbers(page), `${path} at ${width}`).toEqual([]);
    }
  }
});

test('the week before is one tap away, there is a way back, and the future does not open', async ({ page }) => {
  await open(page, 'gaps', 'dias');
  await days(page).getByRole('link', { name: 'Semana anterior' }).click();
  await expect(page).toHaveURL(/\/dias\?semana=1$/);
  await expect(days(page).getByRole('listitem').first()).toHaveText(`${named(-13)} sin datos`);
  await expect(days(page).getByRole('listitem').nth(1)).toHaveText(`${named(-12)} 9 de 9 pastillas`);
  await expect(days(page).getByRole('listitem').last()).toHaveText(`${named(-7)} sin datos`);
  await expectFitsPhone(page);
  await days(page).getByRole('listitem').nth(1).getByRole('link').click();
  await expect(page.getByTestId('verdict')).toHaveText('9 de 9 pastillas tomadas.');
  await days(page).getByRole('link', { name: 'Semana' }).click();
  await expect(page).toHaveURL(/\/dias\?semana=1$/);
  await days(page).getByRole('link', { name: 'Esta semana' }).click();
  await expect(page).toHaveURL(/\/dias$/);
  await expect(days(page).getByRole('listitem').last()).toContainText('hoy');

  for (const query of [`dia=${fixtureDay(1)}`, `dia=${fixtureDay(40)}`, 'dia=ayer', 'semana=-1', 'semana=9999']) {
    await page.goto(`/app/health/dias?${query}`);
    await expect(days(page).getByRole('listitem').last(), query).toContainText('hoy');
  }
});

test('days that cannot be read are said, and the banner says that a warning may be missing', async ({ page }) => {
  await open(page, 'daysdown', 'dias');
  await expect(days(page)).toContainText('No se pudieron leer estos días. Inténtalo de nuevo.');
  await expect(page.getByTestId('days-unknown')).toBeVisible();
  await expect(days(page)).not.toContainText('sin datos');
  await expectFitsPhone(page);
  await signIn(page, 'care', newRun());
  await days(page).getByRole('button', { name: 'Reintentar' }).click();
  await expect(days(page).getByRole('listitem')).toHaveCount(7);
});

// ------------------------------------------------------------------ Citas

test('the next appointment is first with its questions, the past ones after it, and the notes in their own tab', async ({ page }) => {
  await open(page, 'care', 'citas');
  await expect(tabs(page).nth(3)).toHaveAttribute('aria-current', 'page');
  await expect(banner(page)).toContainText(potassiumWarning());
  const panel = page.getByRole('tabpanel');
  await expect(panel).toHaveText(new RegExp(
    `^Próxima cita${named(5)}, 9:00 Dr X · Consultorio 1Preguntas para el médico: ¿Qué hago si olvido una pastilla\\?`
    + `Anteriores${named(-36)}, 10:00 Dr X$`,
  ));
  await expectFitsPhone(page, { hasCalls: true });

  await page.getByRole('tab', { name: 'Notas' }).click();
  await expect(panel.getByRole('listitem')).toHaveText([
    `${named(-11)} Otra nota de ejemplo.`, `${named(-36)} Dr XNota de ejemplo.`,
  ]);
  await expectFitsPhone(page, { hasCalls: true });
  await page.goBack();
  await expect(panel).toContainText('Próxima cita');
});

test('many appointments and a long note: the last ones, a note that opens in place, and all of them on request', async ({ page }) => {
  await open(page, 'manyvisits', 'citas');
  const past = page.getByRole('list', { name: 'Anteriores' }).getByRole('listitem');
  // One of this morning is over; the day itself is not.
  await expect(past.first()).toContainText(`${named(0)}, 9:00`);
  await expect(past).toHaveCount(3);
  await expect(page.getByRole('list', { name: 'Después' }).getByRole('listitem')).toHaveText([`${named(33)} Dr X`]);
  expect(await text(page)).not.toContain(named(3));
  await expectFitsPhone(page);
  await page.getByRole('link', { name: 'Ver todas (6)' }).click();
  await expect(past).toHaveCount(6);

  await page.goto('/app/health/citas?parte=notas');
  const notes = page.getByRole('list', { name: 'Notas' }).getByRole('listitem');
  await expect(notes).toHaveCount(4);
  await expect(notes.first()).not.toContainText('Y el final.');
  await expectFitsPhone(page);
  const toggle = notes.first().getByRole('button', { name: 'Leer todo' });
  expectTouchTarget(await toggle.boundingBox());
  await toggle.click();
  await expect(notes.first()).toContainText('Y el final.');
  await expect(notes.first().getByRole('button', { name: 'Leer menos' })).toHaveAttribute('aria-expanded', 'true');
  expect(await text(page)).not.toContain('retirada');
  await page.getByRole('link', { name: 'Ver todas (6)' }).click();
  await expect(notes).toHaveCount(6);
  await expect(page.getByRole('tab', { name: 'Notas' })).toHaveAttribute('aria-selected', 'true');
});

test('appointments or notes that cannot be read say so in their place', async ({ page }) => {
  await open(page, 'visitsdown', 'citas');
  await expect(visits(page)).toContainText(`${named(5)}, 9:00`);
  await expect(visits(page)).toContainText('No se pudieron leer las demás citas. Inténtalo de nuevo.');
  await page.getByRole('tab', { name: 'Notas' }).click();
  await expect(visits(page)).toContainText('Otra nota de ejemplo.');

  await open(page, 'notesdown', 'citas?parte=notas');
  await expect(visits(page)).toContainText('No se pudieron leer las notas. Inténtalo de nuevo.');
  await expect(visits(page)).not.toContainText('Todavía no hay');
  await expectFitsPhone(page);
  await signIn(page, 'care', newRun());
  await visits(page).getByRole('button', { name: 'Reintentar' }).click();
  await expect(visits(page)).toContainText('Otra nota de ejemplo.');
});

test('without settings nobody says which appointment is next, and the ones ahead are never "none"', async ({ page }) => {
  await open(page, 'nozone', 'citas');
  const ahead = page.getByRole('list', { name: 'Próximas citas' }).getByRole('listitem');
  await expect(ahead).toHaveCount(1);
  // Without a time zone there is no year of today, so the date has its own.
  await expect(ahead).toContainText(`${spanishDay(fixtureDay(5), true)}, 9:00`);
  await expect(visits(page)).not.toContainText('No hay una próxima cita');
  await expect(visits(page)).not.toContainText('Después');
  await expect(page.getByRole('list', { name: 'Anteriores' }).getByRole('listitem')).toHaveCount(1);
  await expectFitsPhone(page);
});

// ------------------------------------------------------------------ all three

test('a person who only wants the basics, and one who is pregnant, have the same three tabs', async ({ page }) => {
  for (const scenario of ['standard', 'pregnancy']) {
    await open(page, scenario, 'dias');
    await expect(days(page).getByRole('listitem').last()).toContainText('1 de 2 pastillas');
    await expectFitsPhone(page);
    await days(page).getByRole('listitem').nth(5).getByRole('link').click();
    await expect(page.getByRole('link', { name: 'Llenar este día' })).toBeVisible();
    await expect(page.getByTestId('pregnancy')).toHaveCount(0);
    await expectFitsPhone(page);
    await page.goto('/app/health/examenes');
    await expect(labs(page).getByRole('listitem')).toHaveCount(2);
    await expectFitsPhone(page);
    await page.goto('/app/health/citas');
    await expect(visits(page)).toContainText('Próxima cita');
    await expectFitsPhone(page);
    await page.getByRole('tab', { name: 'Notas' }).click();
    await expect(visits(page)).toContainText('Todavía no hay notas.');
    await expect(banner(page)).toHaveCount(0);
    expect(await text(page)).not.toMatch(/límite/i);
  }
});

for (const scenario of ['standard', 'pregnancy']) {
  test(`${scenario}: the week before, a moment of a day, one test and the notes fit one phone screen too`, async ({ page }) => {
    await open(page, scenario, 'dias');
    await days(page).getByRole('link', { name: 'Semana anterior' }).click();
    await expect(days(page).getByRole('link', { name: 'Esta semana' })).toBeVisible();
    await expectFitsPhone(page);

    await page.goto(`/app/health/dias?dia=${fixtureDay(-1)}`);
    await page.getByRole('tablist', { name: 'Momentos del día' }).getByRole('tab').first().click();
    await expect(page.getByRole('tabpanel')).toContainText('Pastilla a');
    await expectFitsPhone(page);

    await page.goto('/app/health/examenes');
    await labs(page).getByRole('listitem').first().getByRole('link').click();
    await expect(chart(page)).toBeVisible();
    await expectFitsPhone(page);

    await page.goto('/app/health/citas?parte=notas');
    await expect(visits(page)).toContainText('Todavía no hay notas.');
    await expectFitsPhone(page);
  });
}

test('each tab reads its own records and nothing else, once', async ({ page, request }) => {
  const person = '/people/PSN-00001';
  const lately = `${person}/days?start=${fixtureDay(-7)}&end=${fixtureDay(1)}`;
  const reads = async (path: string, ready: (page: Page) => ReturnType<typeof days>) => {
    const run = newRun();
    await signIn(page, 'care', run);
    await page.goto(`/app/health/${path}`);
    await expect(ready(page)).toBeVisible();
    await expect(ready(page)).not.toContainText('Cargando');
    await page.waitForTimeout(500);
    const { mints, calls } = await observed(request, run);
    expect(calls.every((call) => !call.hasCookie)).toBe(true);
    expect(mints).toBe(calls.length);
    return calls.map((call) => call.path).sort();
  };
  expect(await reads('dias', days)).toEqual([lately, `${person}/summary`]);
  expect(await reads('dias?semana=1', days)).toEqual(
    [`${person}/days?start=${fixtureDay(-14)}&end=${fixtureDay(-6)}`, lately, `${person}/summary`].sort(),
  );
  expect(await reads(`dias?dia=${fixtureDay(-2)}`, days)).toEqual(
    [`${person}/days?start=${fixtureDay(-10)}&end=${fixtureDay(-2)}`, lately, `${person}/summary`].sort(),
  );
  expect(await reads('examenes', labs)).toEqual([lately, `${person}/records/LAB`, `${person}/summary`]);
  expect(await reads('citas', visits)).toEqual([
    lately, `${person}/records/APPOINTMENT`, `${person}/records/NOTE`, `${person}/summary`,
  ]);
});

test('every link keeps the person', async ({ page }) => {
  await signIn(page, 'family', newRun());
  await page.goto('/app/health/dias?person=PSN-00007');
  await expect(days(page).getByRole('listitem')).toHaveCount(7);
  const hrefs = async () => (await page.locator('main a').evaluateAll((all) => all.map((one) => one.getAttribute('href')!)))
    .filter((href) => href.startsWith('/app/'));
  const expectPerson = async () => {
    const links = await hrefs();
    expect(links.length).toBeGreaterThan(5);
    expect(links.filter((href) => !href.includes('person=PSN-00007'))).toEqual([]);
  };
  await expectPerson();
  await days(page).getByRole('listitem').first().getByRole('link').click();
  await expect(page.getByTestId('verdict')).toBeVisible();
  await expectPerson();
  await page.goto('/app/health/examenes?person=PSN-00007');
  await expect(labs(page).getByRole('listitem')).toHaveCount(8);
  await expectPerson();
  await labs(page).getByRole('link', { name: /^Potasio/ }).click();
  await expect(chart(page)).toBeVisible();
  await expectPerson();
});

test('a service that is down, no access and an ended session look like on Hoy', async ({ page }) => {
  for (const [path, panel] of [['dias', days], ['examenes', labs], ['citas', visits]] as const) {
    await open(page, '403', path);
    await expect(panel(page)).toHaveText('No tienes permiso para ver los datos de salud de esta persona. Pídelo a quien administra Olin en casa.');
    await open(page, '401', path);
    await expect(panel(page)).toContainText('Tu sesión terminó. Inicia sesión para ver Salud.');
    await open(page, '503', path);
    await expect(panel(page)).toContainText('Salud no responde ahora. Inténtalo de nuevo.');
    await open(page, 'badbody', path);
    await expect(panel(page)).toHaveText('No se pudo leer Salud. Avisa a quien administra Olin en casa.');
  }
});

test('nothing set up yet: each tab says what it has, and Días starts with the profile', async ({ page }) => {
  await open(page, 'empty', 'dias');
  await expect(days(page)).toContainText('Todavía no hay nada anotado.');
  await expect(page.getByRole('link', { name: 'Elegir el perfil' })).toBeVisible();
  await page.goto('/app/health/examenes');
  await expect(labs(page)).toContainText('Todavía no hay exámenes.');
  await page.goto('/app/health/citas');
  await expect(visits(page)).toContainText('Todavía no hay citas.');
  await expect(page.getByTestId('days-unknown')).toHaveCount(0);
  await expectFitsPhone(page);
});
