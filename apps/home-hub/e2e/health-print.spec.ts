import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectFitsPhone, expectFitsWidth, holdReads, newRun, observed, signIn } from './health-support';
import { expectTouchTarget } from './nutrition-support';

// The three sheets of Salud on paper: what comes out of the printer, and the screen that prints them.

const PATH = '/app/health/imprimir';
const SHEETS = [['tarjetas', 'Tarjetas'], ['urgencias', 'Urgencias'], ['medico', 'Para el médico']] as const;
/** From 1 January the days of December have their year, which makes the lines of a sheet longer. */
const DAYS = [['2027-01-05', '5 ene 2027'], ['2027-06-15', '15 jun 2027']] as const;
/** What is between the margins of 12 mm of a Letter page, in CSS pixels. */
const MM = 96 / 25.4;
const PAPER = { width: Math.round(191.9 * MM), height: Math.round(255.4 * MM) };

const view = (page: Page) => page.getByTestId('print-view');
const pages = (page: Page) => page.getByTestId('print-page');
const print = (page: Page) => page.getByRole('button', { name: 'Imprimir esta hoja' });

test.use({ viewport: { width: 390, height: 740 } });

async function open(page: Page, scenario: string, query: string, run = newRun()) {
  await signIn(page, scenario, run);
  await page.goto(`${PATH}?${query}`);
  return run;
}

/** The size in points of every page that the printer gets. */
async function printed(page: Page): Promise<string[]> {
  await expect(pages(page).first()).toBeVisible();
  const pdf = (await page.pdf({ format: 'Letter' })).toString('latin1');
  const sizes = [...pdf.matchAll(/\/MediaBox\s*\[([^\]]*)\]/g)].map(([, box]) => box.trim().split(/\s+/).slice(2).join(' x '));
  expect(sizes.length, 'a size for every page').toBe([...pdf.matchAll(/\/Type\s*\/Page(?![a-z])/gi)].length);
  return sizes;
}

/** The page as the printer draws it: the height of each of its pages, and all the text that can be seen. */
async function onPaper(page: Page) {
  await expect(pages(page).first()).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize(PAPER);
  const found = {
    heights: await pages(page).evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height)),
    wide: await view(page).evaluate((all) => [...all.querySelectorAll('*')]
      .filter((one) => one.getBoundingClientRect().right > innerWidth + 1).map((one) => one.outerHTML.slice(0, 120))),
    texts: await pages(page).allInnerTexts(),
    all: await page.locator('body').innerText(),
  };
  await page.emulateMedia({ media: null });
  await page.setViewportSize({ width: 390, height: 740 });
  return found;
}

for (const [hoja, title] of SHEETS) {
  for (const [date, day] of DAYS) {
    test(`${title} on ${date} is one Letter page, with the name and the date, and nothing of the app`, async ({ page }) => {
      await open(page, `care-on-${date}`, `hoja=${hoja}`);
      await expect(pages(page)).toHaveCount(1);
      expect(await printed(page)).toEqual(['612 x 792']);
      const { heights, wide, texts, all } = await onPaper(page);
      expect(heights[0]).toBeLessThanOrEqual(PAPER.height);
      expect(wide).toEqual([]);
      expect(texts[0]).toContain('Synthetic Viewer');
      expect(texts[0]).toMatch(/Impreso con lo anotado hasta el \d+ [a-z]+ \d{4}, /);
      if (hoja === 'urgencias') expect(texts[0]).toContain(`Pastillas al ${day}`);
      if (hoja === 'medico') {
        // What a doctor cannot look up: the unit, the medicine that is not daily, the change of the list, the symptoms.
        for (const text of ['Presión, mmHg', '150/95 mmHg', 'Medicina x', 'No es diaria', 'La lista de pastillas cambió', 'Hinchazón, mareo. Por la tarde']) expect(texts[0]).toContain(text);
        // What the family wrote in the appointment itself.
        expect(texts[0]).toMatch(/Para la cita del [^:]+: ¿Qué hago si olvido una pastilla\?/);
        expect(texts[0].match(/llama al médico/g), 'the one open call').toHaveLength(1);
      }
      // No tabs, no bar, no button: the sheet is all there is.
      expect(all.replace(/\s+/g, ' ').trim()).toBe(texts[0].replace(/\s+/g, ' ').trim());
      expect(texts[0]).not.toMatch(/\b1 de 1\b/);
    });
  }
}

test('the title of a card is at least 20 points, and its word says what its frame says', async ({ page }) => {
  await open(page, 'care', 'hoja=tarjetas');
  await page.emulateMedia({ media: 'print' });
  const titles = view(page).getByRole('listitem').getByRole('heading', { level: 4 });
  await expect(titles).toHaveCount(6);
  const sizes = await titles.evaluateAll((all) => all.map((one) => parseFloat(getComputedStyle(one).fontSize) * 0.75));
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(20);
  await expect(view(page).getByText('Importante', { exact: true })).toHaveCount(2);
});

test('a list of 25 pills is still one page, with every pill', async ({ page }) => {
  await open(page, 'manypills-on-2027-01-05', 'hoja=urgencias');
  expect(await printed(page)).toHaveLength(1);
  const { heights, texts } = await onPaper(page);
  expect(heights[0]).toBeLessThanOrEqual(PAPER.height);
  for (let number = 1; number <= 25; number += 1) expect(texts[0]).toMatch(new RegExp(`Pastilla ${number}\\b`));
});

for (const [hoja, title] of SHEETS) {
  test(`${title} with the longest lists goes on on other pages, each with its number, and nothing is cut off`, async ({ page }) => {
    await open(page, 'longest-on-2027-01-05', `hoja=${hoja}`);
    const sizes = await printed(page);
    const { heights, wide, texts } = await onPaper(page);
    expect(sizes.length).toBeGreaterThan(1);
    expect(sizes.length).toBe(texts.length);
    for (const height of heights) expect(height).toBeLessThanOrEqual(PAPER.height);
    expect(wide).toEqual([]);
    texts.forEach((text, index) => {
      expect(text).toContain(`Página ${index + 1} de ${texts.length}`);
      expect(text).toContain('Synthetic Viewer');
      expect(text).toContain('Impreso con lo anotado hasta el');
      // "llama al médico" can be on any of them.
      if (hoja === 'urgencias') expect(text).toMatch(/emergencias:?\s+000\b[^]*médico de cabecera:?\s+000 111 222/);
    });
    // Every long text ends in this word: 6 cards with two; 40 pills with two, 40 lines and three facts; 30 questions with who
    // asks, 7 days with symptoms, 4 medicines that are not daily with two, and the questions of the appointment.
    expect(texts.join(' ').match(/\bfin\b/g)).toHaveLength({ tarjetas: 12, urgencias: 123, medico: 76 }[hoja]);
  });
}

test('a text of many short lines goes on on pages that are counted and have the name', async ({ page }) => {
  await open(page, 'manylines', 'hoja=urgencias');
  const sizes = await printed(page);
  const { heights, texts } = await onPaper(page);
  expect(sizes).toHaveLength(texts.length);
  for (const height of heights) expect(height).toBeLessThanOrEqual(PAPER.height);
  expect(texts.join('\n').match(/^a \d+$/gm)).toHaveLength(60);
});

for (const [hoja, title] of SHEETS.filter(([hoja]) => hoja !== 'tarjetas')) {
  test(`${title} with words that are longer than a line has as many pages as it says`, async ({ page }) => {
    await open(page, 'longwords', `hoja=${hoja}`);
    const sizes = await printed(page);
    const { heights, wide } = await onPaper(page);
    expect(sizes).toHaveLength(heights.length);
    for (const height of heights) expect(height).toBeLessThanOrEqual(PAPER.height);
    expect(wide).toEqual([]);
  });
}

test('the mark of an item stands beside its first letters, also before a word that is longer than the line', async ({ page }) => {
  await open(page, 'longwords', 'hoja=urgencias');
  await expect(pages(page).first()).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize(PAPER);
  const items = view(page).getByRole('listitem').getByRole('listitem').filter({ hasText: /^palabra/ });
  await expect(items).toHaveCount(40);
  // How far below the top of its item the first letter is, in lines.
  const down = await items.evaluateAll((all) => all.map((one) => {
    const range = document.createRange();
    range.setStart(one.firstChild!, 0);
    range.setEnd(one.firstChild!, 1);
    return Math.round((range.getBoundingClientRect().top - one.getBoundingClientRect().top) / parseFloat(getComputedStyle(one).lineHeight));
  }));
  expect(new Set(down)).toEqual(new Set([0]));
});

test('each medicine of a list has its own mark, so that two lines of one are not two', async ({ page }) => {
  await open(page, 'care', 'hoja=urgencias');
  await expect(pages(page)).toBeVisible();
  const marks = (title: string) => view(page).getByRole('listitem').filter({ has: page.getByRole('heading', { name: title }) }).getByRole('listitem')
    .evaluateAll((all) => all.map((one) => [one.textContent, getComputedStyle(one, '::before').content]));
  expect(await marks('Preguntar antes de dar')).toEqual([['Medicina de ejemplo a', '"•"'], ['Medicina de ejemplo b', '"•"']]);
  expect(await marks('Alergias')).toEqual([]);
});

test('every line of a fact begins where its first one does', async ({ page }) => {
  await open(page, 'care', 'hoja=urgencias');
  await expect(pages(page)).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize(PAPER);
  const texts = view(page).getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'En un día de enfermedad' }) }).locator('p');
  const lines = await texts.evaluateAll((all) => all.flatMap((one) => {
    const range = document.createRange();
    range.selectNodeContents(one);
    return [...range.getClientRects()].map(({ left }) => Math.round(left));
  }));
  expect(lines.length).toBeGreaterThan(1);
  expect(new Set(lines).size).toBe(1);
});

test('the newest value of every test is the last one at the right, and an older call stands apart', async ({ page }) => {
  await open(page, 'oldcall-on-2027-06-15', 'hoja=medico');
  await expect(pages(page).first()).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize(PAPER);
  const rows = view(page).getByRole('row').filter({ has: page.getByRole('listitem') });
  await expect(rows).toHaveCount(7);
  const placed = await rows.evaluateAll((all) => all.map((row) => [...row.querySelectorAll('li')].map((one) => {
    const { left, top } = one.getBoundingClientRect();
    return { text: one.querySelector('strong')!.textContent, left: Math.round(left), top: Math.round(top) };
  })));
  for (const values of placed) {
    expect(values.length).toBeLessThanOrEqual(4);
    expect(new Set(values.map(({ top }) => top)).size, 'one line').toBe(1);
    expect(values.map(({ left }) => left)).toEqual(values.map(({ left }) => left).toSorted((a, b) => a - b));
  }
  expect(new Set(placed.map((values) => values.at(-1)!.left)).size, 'the newest ones are one under the other').toBe(1);
  const potassium = rows.filter({ hasText: 'Potasio' });
  expect(placed[0].map(({ text }) => text)).toEqual(['<3,1', '<3,2', '<3,3', '<3,4']);
  await expect(potassium).toContainText('5,9 del 11 jun: llama al médico');
  await expect(potassium).toContainText('más de 5,5 mmol/L');
});

test('every open call is said under its value or apart, and nothing else is', async ({ page }) => {
  const said = async (scenario: string) => {
    await open(page, scenario, 'hoja=medico');
    await expect(pages(page).first()).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    await page.setViewportSize(PAPER);
    const row = view(page).getByRole('row', { name: /^Potasio/ });
    const found = {
      values: await row.getByRole('listitem').evaluateAll((all) => all.map((one) => `${one.querySelector('strong')!.textContent}${/llama al médico/.test(one.textContent!) ? ' !' : ''}`)),
      apart: await row.getByRole('paragraph').allInnerTexts(),
      wide: await row.evaluate((all) => [...all.querySelectorAll('li, td, th')].filter((one) => one.scrollWidth > one.clientWidth + 1).length),
      all: (await view(page).innerText()).match(/llama al médico/g)?.length ?? 0,
      // The words are in one line, in letters of both sizes.
      lines: await row.locator('li b').evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().height / parseFloat(getComputedStyle(one).lineHeight)))),
    };
    await page.emulateMedia({ media: null });
    return found;
  };
  expect(await said('care')).toEqual({ values: ['4,8', '5,0', '5,1', '5,9 !'], apart: [], wide: 0, all: 1, lines: [1] });
  expect(await said('unset')).toEqual({ values: ['5,9 !'], apart: [], wide: 0, all: 1, lines: [1] });
  expect(await said('unverified')).toEqual({ values: ['5,0', '5,1', '5,9 !', '<3,0'], apart: [], wide: 0, all: 1, lines: [1] });
  expect(await said('threecalls')).toEqual({ values: ['6,0 !', '5,9 !', '<3,1', '<3,2'], apart: [expect.stringMatching(/^5,8 del .+: llama al médico$/)], wide: 0, all: 3, lines: [1, 1] });
  expect(await said('between')).toEqual({ values: ['5,0', '5,1', '5,9', '5,3'], apart: [], wide: 0, all: 0, lines: [] });
});

test('a limit is on the sheet also when the report has no unit', async ({ page }) => {
  await open(page, 'nounit', 'hoja=medico');
  await expect(view(page).getByRole('columnheader', { name: 'Límite del médico' })).toBeVisible();
  await expect(view(page).getByRole('row', { name: /^Potasio/ })).toContainText('más de 5,5 mmol/L');
});

test('without settings the sheet says that its date and its hour are of UTC', async ({ page }) => {
  await open(page, 'unset', 'hoja=urgencias');
  await expect(pages(page)).toContainText(/Impreso con lo anotado hasta el \d+ [a-z]+ \d{4}, .+, hora UTC/);
  // There may be pills: what is missing is the day where the person lives.
  await expect(pages(page)).toContainText('No se puede saber qué pastillas toma: falta elegir el perfil en Olin.');
});

test('the sheet is on paper also while the session is being checked, and goes when it is over', async ({ page }) => {
  const run = await open(page, 'care', 'hoja=urgencias');
  await expect(pages(page)).toBeVisible();
  const before = (await onPaper(page)).all;
  const reads = (await observed(page.request, run)).calls.length;
  let answer: (how: 'GOOD' | 'OVER') => void = () => {};
  await page.route('**/app/api/context', async (route) => {
    const how = await new Promise<'GOOD' | 'OVER'>((resolve) => { answer = resolve; });
    await (how === 'GOOD' ? route.continue() : route.fulfill({ status: 401, json: {} }));
  });
  // What the print dialog of a phone may do to the window.
  const comeBack = async () => {
    const asked = page.waitForRequest('**/app/api/context');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await asked;
    await expect(pages(page)).toBeHidden();
  };
  await comeBack();
  await page.emulateMedia({ media: 'print' });
  await expect(pages(page)).toBeVisible();
  expect((await page.locator('body').innerText()).trim()).toBe(before.trim());
  await page.emulateMedia({ media: null });
  await expect(pages(page)).toBeHidden();
  answer('GOOD');
  await expect(pages(page)).toBeVisible();
  // It is not read again by itself: a page that is taken down meanwhile would be blank in the dialog.
  expect((await observed(page.request, run)).calls).toHaveLength(reads);

  await comeBack();
  await page.route('**/login', (route) => route.fulfill({ status: 200, body: 'login' }));
  answer('OVER');
  await expect(page).toHaveURL(/\/login$/);
});

test('the screen says when the sheet was read, and reads it again', async ({ page }) => {
  const run = await open(page, 'care', 'hoja=medico');
  await expect(pages(page)).toBeVisible();
  const again = view(page).getByRole('button', { name: /^\d+ [a-z]+, leído .+ Actualizar$/ });
  expectTouchTarget(await again.boundingBox());
  const count = async () => (await observed(page.request, run)).calls.filter(({ path }) => path.endsWith('/summary')).length;
  expect(await count()).toBe(1);
  const { letGo } = await holdReads(page, /\/health\/imprimir/);
  await again.click();
  await expect(view(page).getByRole('button', { name: 'Actualizando…' })).toBeDisabled();
  await expect(pages(page)).toBeVisible();
  letGo();
  await expect(again).toBeEnabled();
  expect(await count()).toBe(2);
  expect((await onPaper(page)).all).not.toContain('Actualizar');
});

test('on paper a dark theme is black on white too', async ({ page }) => {
  await open(page, 'care', 'hoja=urgencias');
  await page.evaluate(() => document.documentElement.setAttribute('data-olin-theme', 'ambient-future'));
  await page.emulateMedia({ media: 'print' });
  const looks = await pages(page).first().evaluate((sheet) => {
    const grounds: string[] = [];
    for (let one: Element | null = sheet; one; one = one.parentElement) grounds.push(getComputedStyle(one).backgroundColor);
    return { inks: [...new Set([...sheet.querySelectorAll('*')].map((one) => getComputedStyle(one).color))], grounds: [...new Set(grounds)] };
  });
  expect(looks.inks).toEqual(['rgb(0, 0, 0)']);
  for (const ground of looks.grounds) expect(['rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)']).toContain(ground);
});

test('a phone shows the sheet with a way back, the other sheets and the button that prints', async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => document.documentElement.setAttribute('data-printed', String(Number(document.documentElement.dataset.printed ?? 0) + 1));
  });
  const run = await open(page, 'family', 'hoja=medico&person=PSN-00007');
  await expect(pages(page)).toContainText('Synthetic Care Context');
  await expect(view(page).getByRole('link', { name: 'Exámenes' })).toHaveAttribute('href', '/app/health/examenes?person=PSN-00007');
  const sheets = view(page).getByRole('navigation', { name: 'Hojas para imprimir' }).getByRole('link');
  await expect(sheets).toHaveText(['Tarjetas', 'Urgencias', 'Para el médico']);
  await expect(view(page).locator('[aria-current="page"]')).toHaveText('Para el médico');
  for (const link of await sheets.all()) expectTouchTarget(await link.boundingBox());

  await print(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-printed', '1');
  await expectFitsWidth(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await expect(print(page)).toBeInViewport({ ratio: 1 });

  await sheets.first().click();
  await expect(page).toHaveURL(/hoja=tarjetas/);
  await expect(page).toHaveURL(/person=PSN-00007/);
  await expect(pages(page)).toContainText('El potasio salió alto');
  expect((await observed(page.request, run)).calls.every(({ method, path }) => method === 'GET' && path.startsWith('/people/PSN-00007/'))).toBe(true);
});

test('each sheet reads only what it needs, once', async ({ page, request }) => {
  const lists = { tarjetas: ['LAB', 'STORY'], urgencias: ['EMERGENCY', 'LAB'], medico: ['LAB', 'QUESTION'] };
  for (const [hoja] of SHEETS) {
    const run = await open(page, 'care', `hoja=${hoja}`);
    await expect(pages(page)).toHaveCount(1);
    const paths = (await observed(request, run)).calls.map(({ path }) => path.replace(/^\/people\/PSN-00001\//, '').replace(/\?.*/, '')).sort();
    expect(paths).toEqual([...(hoja === 'medico' ? ['days'] : []), ...lists[hoja].map((kind) => `records/${kind}`), 'summary']);
  }
});

test('whoever may only look prints the same sheet', async ({ page }) => {
  await open(page, 'care', 'hoja=urgencias');
  const text = await pages(page).innerText();
  await open(page, 'viewonly', 'hoja=urgencias');
  await expect(print(page)).toBeEnabled();
  const withoutTime = (one: string) => one.replace(/Impreso .*/, '');
  expect(withoutTime(await pages(page).innerText())).toBe(withoutTime(text));
});

test('without an explanation there are two sheets, and the address of another one goes to Hoy', async ({ page }) => {
  await open(page, 'standard', 'hoja=urgencias');
  await expect(view(page).getByRole('navigation').getByRole('link')).toHaveText(['Urgencias', 'Para el médico']);
  await expect(view(page).getByRole('link', { name: 'Hoy' })).toHaveAttribute('href', '/app/health');
  for (const query of ['hoja=tarjetas', 'hoja=otra', '', 'hoja=urgencias&hoja=medico']) {
    await page.goto(`${PATH}?${query}`);
    await expect(page, query).toHaveURL(/\/app\/health$/);
  }
});

test('what could not be read is on the sheet, and a button on the screen reads it again', async ({ page }) => {
  for (const [scenario, hoja, text] of [
    ['testsdown', 'urgencias', 'No se pudieron leer todos los exámenes: puede faltar alguno.'],
    ['emergencydown', 'urgencias', 'No se pudo leer: pregunta a la familia'],
    ['daysdown', 'medico', 'No se pudieron leer los últimos días.'],
    ['questionsdown', 'medico', 'No se pudieron leer todas las preguntas: puede faltar alguna.'],
  ]) {
    await open(page, scenario, `hoja=${hoja}`);
    await expect(pages(page), scenario).toContainText(text);
    // "Actualizar" has a status of its own, which says nothing until somebody taps it.
    await expect(view(page).getByRole('status').filter({ hasText: 'No se pudo leer todo' })).toBeVisible();
    await expect(view(page).getByRole('button', { name: 'Reintentar' })).toBeVisible();
    await expect(print(page)).toBeEnabled();
    expect((await onPaper(page)).all).not.toMatch(/Reintentar|No se pudo leer todo/);
  }
});

test('without an explanation to print there is no button, and it says why', async ({ page }) => {
  await open(page, 'storydown', 'hoja=tarjetas');
  await expect(view(page)).toContainText('No se pudo leer la explicación.');
  await expect(view(page).getByRole('button', { name: 'Reintentar' })).toBeVisible();
  await expect(print(page)).toHaveCount(0);
  await open(page, 'nostory', 'hoja=tarjetas');
  await expect(view(page)).toContainText('Todavía no hay una explicación para imprimir.');
  await expect(print(page)).toHaveCount(0);
});

test('Entender, Urgencias and Exámenes lead to their sheet, and the sheet back to them', async ({ page }) => {
  for (const [from, name, hoja, back] of [
    ['/app/health/entender', 'Imprimir las tarjetas', 'tarjetas', 'Entender'],
    ['/app/health/entender?parte=urgencias', 'Imprimir esta hoja', 'urgencias', 'Entender'],
    ['/app/health/examenes', 'Imprimir para el médico', 'medico', 'Exámenes'],
  ]) {
    await signIn(page, 'care', newRun());
    await page.goto(from);
    const link = page.getByRole('link', { name });
    expectTouchTarget(await link.boundingBox());
    await expectFitsPhone(page);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/imprimir\\?hoja=${hoja}$`));
    await expect(pages(page)).toHaveCount(1);
    await view(page).getByRole('link', { name: back }).click();
    await expect(page).toHaveURL(new RegExp(`${from.replace('?', '\\?')}$`));
  }
});

/** What the letters of a link touch, and which buttons and tabs its box lies over. */
const touchedBy = (link: Locator) => link.evaluate((own) => {
  const touch = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const isShown = (one: Element) => !one.closest('.visually-hidden, select, svg') && one.getClientRects().length > 0;
  const letters = (root: Element): { text: string; rects: DOMRect[] }[] => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const found = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent!.trim() || !isShown(node.parentElement!) || (root !== own && own.contains(node))) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      found.push({ text: node.textContent!.trim(), rects: [...range.getClientRects()] });
    }
    return found;
  };
  const main = own.closest('main')!;
  const mine = letters(own).flatMap(({ rects }) => rects);
  const box = own.getBoundingClientRect();
  return {
    texts: letters(main).filter(({ rects }) => rects.some((one) => mine.some((rect) => touch(one, rect)))).map(({ text }) => text),
    controls: [...main.querySelectorAll('a, button, select')].filter((one) => one !== own && isShown(one) && touch(one.getBoundingClientRect(), box)).map((one) => one.textContent),
  };
});

/** Taps close to the lower edge of a button or a tab, on the side of the middle of the screen, where the link is. */
async function tapLowerEdge(page: Page, target: Locator) {
  await target.evaluate((one) => one.scrollIntoView({ block: 'center' }));
  const box = (await target.boundingBox())!;
  const middle = page.viewportSize()!.width / 2;
  await page.mouse.click(Math.min(Math.max(middle, box.x + 20), box.x + box.width - 20), box.y + box.height - 2);
}

for (const size of ['100%', '200%']) {
  test(`with text at ${size} the three links lie over nothing, and a tap beside them opens what is there`, async ({ page }) => {
    for (const [from, name] of [
      ['/app/health/entender', 'Imprimir las tarjetas'], ['/app/health/entender?parte=urgencias', 'Imprimir esta hoja'], ['/app/health/examenes', 'Imprimir para el médico'],
    ]) {
      await signIn(page, 'care', newRun());
      await page.goto(from);
      const link = page.getByRole('link', { name });
      await expect(link).toBeVisible();
      await page.evaluate((text) => { document.documentElement.style.fontSize = text; }, size);
      expect.soft(await touchedBy(link), from).toEqual({ texts: [], controls: [] });
      expectTouchTarget(await link.boundingBox());
    }
    const large = () => page.evaluate((text) => { document.documentElement.style.fontSize = text; }, size);
    for (const title of ['Qué puede comer', 'Cuándo pedir ayuda']) {
      await page.goto('/app/health/entender');
      await expect(page.getByRole('link', { name: 'Imprimir las tarjetas' })).toBeVisible();
      await large();
      await tapLowerEdge(page, page.getByRole('button', { name: title }));
      await expect.soft(page.getByTestId('story-card'), `a tap on ${title}`).toHaveAccessibleName(title);
    }
    await page.goto('/app/health/entender?parte=urgencias');
    await expect(page.getByTestId('emergency-sheet')).toBeVisible();
    await large();
    await tapLowerEdge(page, page.getByRole('tab', { name: 'Urgencias' }));
    await expect(page.getByTestId('emergency-sheet')).toBeVisible();
    await tapLowerEdge(page, page.getByRole('tab', { name: 'Preguntas' }));
    await expect(page.getByRole('tab', { name: 'Preguntas' })).toHaveAttribute('aria-selected', 'true');
  });
}
