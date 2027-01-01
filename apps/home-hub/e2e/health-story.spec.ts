import { expect, test, type Locator } from '@playwright/test';
import { expectCallsInView, expectFitsPhone, fixtureDay, holdReads, newRun, observed, signIn, spanishDay } from './health-support';
import { expectTouchTarget } from './nutrition-support';
import {
  answerElsewhere, answered, button, card, depth, dialog, form, holdAnswer, message, open, openQuestion, pages, part, PATH,
  requestsOf, review, save, sheet, sheetTab, story, tile, tiles, toReview, visit, writesOf,
} from './story-support';

// Entender: the explanation, the questions for the doctor and the emergency sheet.

/** How much of the page is under the first screen, in pixels. */
const tooLong = (page: Page) => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
const TITLES = [
  'El potasio salió alto', 'La creatinina sigue igual', 'Cambió una pastilla de la noche',
  'Falta el límite de agua', 'Qué puede comer', 'Cuándo pedir ayuda',
];

test.beforeEach(async ({ page }) => page.setViewportSize({ width: 390, height: 740 }));

// ------------------------------------------------------------------ the explanation

test('the six cards at a glance fit one phone screen, each with its drawing and title', async ({ page, request }) => {
  const run = await visit(page);
  await expect(page.getByRole('navigation', { name: 'Salud' }).getByRole('link', { name: 'Entender' })).toHaveAttribute('aria-current', 'page');
  await expect(tiles(page)).toHaveCount(6);
  for (const [index, title] of TITLES.entries()) {
    await expect(tiles(page).nth(index)).toContainText(title);
    await expect(tiles(page).nth(index).locator('svg').first()).toBeVisible();
    expectTouchTarget(await tiles(page).nth(index).boundingBox());
  }
  // The tone is a word too, not only a color.
  await expect(tiles(page).nth(0)).toContainText('Importante');
  await expect(tiles(page).nth(1)).toContainText('Buena noticia');
  await expect(tiles(page).nth(2)).not.toContainText(/Importante|Buena noticia/);
  await expectFitsPhone(page);
  // The summary, the days, the reports and the three parts, once each.
  const { calls } = await observed(request, run);
  expect(calls.map(({ path }) => path.replace(/\?.*/, '').split('/').slice(3).join('/')).sort()).toEqual(
    ['days', 'records/EMERGENCY', 'records/LAB', 'records/QUESTION', 'records/STORY', 'summary'],
  );
});

test('a card opens in short; its tabs, its arrows and Back ask the service for nothing', async ({ page }) => {
  await visit(page);
  const sent = requestsOf(page);
  await tile(page, TITLES[2]).click();
  await expect(card(page)).toContainText('La Pastilla i reemplazó a la Pastilla z.');
  await expect(depth(page, 'En corto')).toHaveAttribute('aria-selected', 'true');
  await expect(card(page).getByRole('heading', { name: TITLES[2] })).toBeFocused();
  await expect(card(page)).toContainText('3 de 6');
  await expect(part(page, 'Urgencias')).toHaveCount(0);

  await depth(page, 'Saber más').click();
  await expect(card(page)).toContainText('Ya no está en el plan');
  await button(page, 'Tarjeta siguiente').click();
  await expect(card(page).getByRole('heading', { name: TITLES[3] })).toBeVisible();
  await expect(depth(page, 'En corto')).toHaveAttribute('aria-selected', 'true');
  await button(page, 'Tarjeta anterior').click();
  await button(page, 'Tarjeta anterior').click();
  await expect(card(page)).toContainText('2 de 6');

  // One Back, however much was opened in the card.
  await page.goBack();
  await expect(tiles(page)).toHaveCount(6);
  await expect(card(page)).toHaveCount(0);
  await page.goForward();
  await expect(card(page)).toContainText('2 de 6');
  await button(page, 'Todas').click();
  await expect(tiles(page)).toHaveCount(6);
  await expect(tiles(page).nth(1)).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`${PATH}$`));
  expect(sent).toEqual([]);
});

test('the first card has nothing before it and the last one nothing after it', async ({ page }) => {
  await visit(page, 'care', '?tarjeta=1');
  await expect(button(page, 'Tarjeta anterior')).toBeDisabled();
  await expect(button(page, 'Tarjeta siguiente')).toBeEnabled();
  await visit(page, 'care', '?tarjeta=6');
  await expect(button(page, 'Tarjeta siguiente')).toBeDisabled();
});

for (const [index, title] of TITLES.entries()) {
  test(`the card "${title}" fits one phone screen, on every page of it`, async ({ page }) => {
    await visit(page, 'care', `?tarjeta=${index + 1}`);
    await expect(card(page).getByRole('heading', { name: title })).toBeVisible();
    for (const name of ['Todas', 'Tarjeta anterior', 'Tarjeta siguiente']) expectTouchTarget(await button(page, name).boundingBox());
    await expectFitsPhone(page);
    await depth(page, 'Saber más').click();
    const count = await pages(page).count();
    for (let at = 0; at < Math.max(count, 1); at += 1) {
      if (count > 0) await pages(page).nth(at).click();
      await expectFitsPhone(page);
    }
  });
}

test('the address opens a card, its longer part and a page of it, and a wrong one shows the six', async ({ page }) => {
  await visit(page, 'care', '?tarjeta=1&ver=mas&hoja=2');
  await expect(depth(page, 'Saber más')).toHaveAttribute('aria-selected', 'true');
  await expect(pages(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  // Nothing was opened with a tap here, so there is no step back to the six.
  await button(page, 'Todas').click();
  await expect(tiles(page)).toHaveCount(6);
  await expect(page).toHaveURL(new RegExp(`${PATH}$`));
  for (const wrong of ['7', '0', 'x', '']) {
    await page.goto(`${PATH}?tarjeta=${wrong}`);
    await expect(tiles(page)).toHaveCount(6);
  }
});

test('a food that may be eaten, one in small amounts and one to avoid never look alike', async ({ page }) => {
  await visit(page, 'care', '?tarjeta=5&ver=mas');
  const marks = card(page).locator('[data-food]');
  await expect(marks).toHaveText(['Alimento a Permitido', 'Alimento b Poco', 'Alimento c Evitar']);
  const looks = await marks.evaluateAll((all) => all.map((one) => [one.querySelector('svg')!.innerHTML, getComputedStyle(one.querySelector('svg')!).color]));
  for (const at of [0, 1]) expect(new Set(looks.map((look) => look[at])).size).toBe(3);
  await expectFitsPhone(page);
});

test('what is known, what is only thought and what is missing never look alike, and the short part has no theory', async ({ page }) => {
  await visit(page);
  await expect(story(page)).not.toContainText('Quizás');
  await tile(page, TITLES[0]).click();
  await expect(card(page)).toContainText('El último examen dio 5,9 y el anterior 5,1.');
  await expect(card(page)).not.toContainText('Quizás');
  await depth(page, 'Saber más').click();
  const looks: Record<string, string> = {};
  for (let at = 0; at < await pages(page).count(); at += 1) {
    await pages(page).nth(at).click();
    for (const heading of ['Lo que sabemos', 'Lo que creemos, sin comprobar', 'Lo que falta saber']) {
      const points = card(page).getByRole('list', { name: heading }).getByRole('listitem');
      if (await points.count() === 0) continue;
      await expect(card(page).getByRole('heading', { name: heading })).toBeVisible();
      looks[heading] = `${await points.first().evaluate((el) => getComputedStyle(el).borderTopStyle)} ${(await points.first().innerText()).trim()[0]}`;
      if (heading.startsWith('Lo que creemos')) await expect(points).toContainText('Quizás subió por la comida de esos días.');
      else await expect(points.filter({ hasText: 'Quizás' })).toHaveCount(0);
    }
  }
  expect(looks).toEqual({ 'Lo que sabemos': 'solid ✓', 'Lo que creemos, sin comprobar': 'dashed ?', 'Lo que falta saber': 'dotted …' });
});

test('the chart of a card has its values, and a mark outside of them is said in words', async ({ page }) => {
  const chart = async () => {
    for (let at = 0; at < await pages(page).count(); at += 1) {
      await pages(page).nth(at).click();
      if (await card(page).getByRole('heading', { name: /^Potasio/ }).count() > 0) return;
    }
  };
  await visit(page, 'care', '?tarjeta=1&ver=mas');
  await chart();
  await expect(card(page).getByRole('img', { name: /Potasio/ })).toBeVisible();
  await expect(card(page)).toContainText(/\d+ \w+( \d{4})?: Cambió el plan/);
  await visit(page, 'testsdown', '?tarjeta=1&ver=mas');
  await chart();
  await expect(card(page)).toContainText('No se pudieron leer los exámenes, así que falta este gráfico.');
  await expect(card(page)).toContainText('Cambió el plan');
});

test('a result with two units is two charts, and each title says its unit once', async ({ page }) => {
  await visit(page, 'twounits', '?tarjeta=1&ver=mas');
  const titles: string[] = [];
  for (let at = 0; at < await pages(page).count(); at += 1) {
    await pages(page).nth(at).click();
    titles.push(...await card(page).getByRole('heading', { name: /^Potasio/ }).allInnerTexts());
  }
  expect([...new Set(titles)].sort()).toEqual(['Potasio, mg/dL', 'Potasio, mmol/L']);
});

test('a report that came later is said on the six cards and in each one, and good news loses its look', async ({ page }) => {
  await visit(page, 'between');
  const newest = fixtureDay(-1);
  const note = `Hay un examen del ${spanishDay(newest, newest.slice(0, 4) !== fixtureDay().slice(0, 4))} que esta explicación todavía no incluye.`;
  await expect(story(page)).toContainText(note);
  await expect(tiles(page).nth(1)).not.toContainText('Buena noticia');
  await expect(tiles(page).nth(0)).toContainText('Importante');
  const border = (index: number) => tiles(page).nth(index).evaluate((el) => getComputedStyle(el).borderTopColor);
  expect(await border(1)).toBe(await border(2));
  expect(await border(0)).not.toBe(await border(2));
  await expectFitsPhone(page);
  // The drawing says nothing either: its scale is there, without a needle that stands on it and without a check.
  const drawn = (where: Locator) => where.locator('svg').first().locator('path, circle');
  await expect(drawn(tiles(page).nth(1))).toHaveCount(3);
  // Its three parts are one gray: with darker ones it would look like a scale that is filled that far.
  const grays = await drawn(tiles(page).nth(1)).evaluateAll((parts) => parts.map((one) => getComputedStyle(one).stroke));
  expect(grays).toEqual([grays[0], grays[0], grays[0]]);
  await tile(page, TITLES[1]).click();
  await expect(card(page)).toContainText(note);
  await expect(card(page)).not.toContainText('Buena noticia');
  await expect(drawn(card(page).getByRole('tabpanel'))).toHaveCount(3);
  await expectFitsPhone(page);
});

test('a report that was corrected after the explanation is said too, and good news loses its look', async ({ page }) => {
  await visit(page, 'corrected');
  const day = fixtureDay(-4);
  const note = `El examen del ${spanishDay(day, day.slice(0, 4) !== fixtureDay().slice(0, 4))} se anotó después de esta explicación.`;
  await expect(story(page)).toContainText(note);
  await expect(tiles(page).nth(1)).not.toContainText('Buena noticia');
  await expect(tiles(page).nth(0)).toContainText('Importante');
  await expectFitsPhone(page);
  await tile(page, TITLES[1]).click();
  await expect(card(page)).toContainText(note);
  await expect(card(page)).not.toContainText('Buena noticia');
  await expectFitsPhone(page);
});

test('a card about something urgent has the calls when no warning over it brings them', async ({ page }) => {
  await visit(page, 'between', '?tarjeta=6');
  await expect(page.getByTestId('urgent-banner')).toHaveCount(0);
  const calls = card(page).getByRole('link', { name: /Llamar a(l médico| emergencias)/ });
  await expect(calls).toHaveCount(2);
  for (const call of await calls.all()) await expect(call).toHaveAttribute('href', /^tel:/);
  await expectFitsPhone(page, { hasCalls: true });
  // On a small phone they are the main thing to tap: whole, and over the arrows.
  await page.setViewportSize({ width: 360, height: 640 });
  const { y, height } = (await calls.last().boundingBox())!;
  expect(y + height).toBeLessThanOrEqual((await button(page, 'Tarjeta anterior').boundingBox())!.y);
});

for (const [scenario, names] of [
  ['between', [/Llamar a emergencias/, /Llamar al médico/]],
  ['care', [/Llamar a emergencias/]],
] as const) {
  test(`${scenario}: an urgent card has its calls under "Saber más" too, on every page of it, and each fits`, async ({ page }) => {
    for (const number of [1, 6]) {
      await visit(page, scenario, `?tarjeta=${number}`);
      const calls = card(page).getByRole('link', { name: /Llamar/ });
      await expect(calls).toHaveText([...names]);
      await depth(page, 'Saber más').click();
      const count = await pages(page).count();
      for (let at = 0; at < Math.max(count, 1); at += 1) {
        if (count > 0) await pages(page).nth(at).click();
        await expect(calls, `card ${number}, page ${at + 1}`).toHaveText([...names]);
        await expectFitsPhone(page, { hasCalls: true });
        await page.setViewportSize({ width: 360, height: 640 });
        for (const call of await calls.all()) {
          const { y, height } = (await call.boundingBox())!;
          expect(y + height).toBeLessThanOrEqual((await button(page, 'Tarjeta anterior').boundingBox())!.y);
        }
        await page.setViewportSize({ width: 390, height: 740 });
      }
    }
  });
}

test('under a warning with only the call to the doctor, that card brings the one to the emergency number', async ({ page }) => {
  await visit(page, 'care', '?tarjeta=6');
  await expect(page.getByTestId('urgent-banner').getByRole('link')).toHaveText([/Llamar al médico/]);
  await expect(card(page).getByRole('link')).toHaveText([/Llamar a emergencias/]);
  await expect(card(page).getByRole('link')).toHaveAttribute('href', /^tel:/);
  expectTouchTarget(await card(page).getByRole('link').boundingBox());
  await expectFitsPhone(page, { hasCalls: true });
  // Falta de aire: the warning has both, or says which phone is missing, so the card repeats nothing.
  for (const scenario of ['callnow', 'nophones']) {
    await visit(page, scenario, '?tarjeta=6');
    await expect(page.getByTestId('urgent-banner')).toContainText('Falta de aire');
    await expect(card(page).getByRole('link')).toHaveCount(0);
  }
});

test('under the chart of a card, in words: what its drawing alone does not say', async ({ page }) => {
  const words = page.getByRole('list', { name: 'Resultados de Potasio' }).getByRole('listitem');
  const date = (days: number) => spanishDay(fixtureDay(days), fixtureDay(days).slice(0, 4) !== fixtureDay().slice(0, 4));
  for (const [scenario, text] of [
    ['care', `${date(-4)}: 5,9, llama al médico`],
    ['between', `${date(-1)}: 5,3, `],
    ['unverified', `${date(-1)}: <3,0, `],
  ]) {
    await visit(page, scenario, '?tarjeta=1&ver=mas');
    let isThere = false;
    for (let at = 0; at < await pages(page).count(); at += 1) {
      await pages(page).nth(at).click();
      isThere ||= await words.filter({ hasText: text }).count() === 1;
      // The list with every result is in Exámenes.
      await expect(card(page)).not.toContainText(/lista/i);
      await expectCallsInView(page);
      // A warning and the note together leave too little room for a chart: that page is less than two lines too long.
      if (scenario !== 'unverified') await expectFitsPhone(page);
      else expect(await tooLong(page)).toBeLessThan(42);
    }
    expect(isThere, `${scenario}: "${text}"`).toBe(true);
  }
});

test('the page still fits with the strip about the days that could not be read', async ({ page }) => {
  for (const number of [1, 2, 3, 4, 5, 6]) {
    await visit(page, 'daysdown', `?tarjeta=${number}&ver=mas`);
    await expect(page.getByText('No se pudieron leer los días anteriores')).toBeVisible();
    const hasCall = await card(page).getByRole('link', { name: /Llamar/ }).count() > 0;
    expect(hasCall).toBe([1, 6].includes(number));
    const count = await pages(page).count();
    // One row of numbers: another one would take more than the pages gain.
    expect(count).toBeLessThanOrEqual(7);
    for (let at = 0; at < Math.max(count, 1); at += 1) {
      if (count > 0) await pages(page).nth(at).click();
      await expectCallsInView(page);
      // With a warning over it too, only a chart is taller than what is left.
      if (await card(page).getByRole('img').count() > 0) continue;
      if (!hasCall) await expectFitsPhone(page);
      // And with its own call as well a page is less than two lines too long.
      else expect(await tooLong(page)).toBeLessThan(42);
    }
  }
});

test('under two warnings the arrows lie over no page number', async ({ page }) => {
  await visit(page, 'callnow', '?tarjeta=1&ver=mas');
  const bar = button(page, 'Tarjeta anterior').locator('..');
  const count = await pages(page).count();
  expect(count).toBeGreaterThan(1);
  for (let at = 0; at < count; at += 1) {
    await pages(page).nth(at).click();
    for (const end of [0, 10_000]) {
      await page.evaluate((y) => window.scrollTo(0, y), end);
      const { y: top } = (await bar.boundingBox())!;
      for (const number of await pages(page).all()) {
        const { y, height } = (await number.boundingBox())!;
        expect(y + height, `page ${at + 1}, scrolled to ${end}`).toBeLessThanOrEqual(top);
      }
    }
  }
});

test('the next card starts at its title, with the focus on it, also when it is the last', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 480 });
  await visit(page, 'care', '?tarjeta=4&ver=mas');
  for (const at of [4, 5]) {
    await button(page, 'Tarjeta siguiente').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo(0, 10_000));
    await button(page, 'Tarjeta siguiente').click();
    await expect(card(page)).toContainText(`${at + 1} de 6`);
    await expect(card(page).getByRole('heading', { name: TITLES[at] })).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  }
  await expect(button(page, 'Tarjeta siguiente')).toBeDisabled();
});

test('without an explanation it says how one is made, and the other two parts are there', async ({ page }) => {
  await visit(page, 'nostory');
  await expect(story(page)).toContainText('Todavía no hay una explicación. Se prepara en el chat con Olin.');
  await part(page, 'Preguntas').click();
  await expect(story(page)).toContainText('Todavía no hay preguntas.');
  await expect(button(page, 'Anotar una pregunta')).toBeVisible();
  await part(page, 'Urgencias').click();
  await expect(sheet(page).getByRole('link', { name: /Llamar a emergencias/ })).toBeVisible();
  await expect(sheet(page)).toContainText('No está anotado: pregunta a la familia');
  await expectFitsPhone(page, { hasCalls: true });
});

test('without the section there is no tab, and its address shows Hoy', async ({ page }) => {
  await signIn(page, 'standard', newRun());
  await page.goto(`${PATH}?parte=urgencias`);
  await expect(page.getByTestId('salud-today')).toBeVisible();
  await expect(page).toHaveURL(/\/app\/health$/);
  await expect(page.getByRole('navigation', { name: 'Salud' }).getByRole('link', { name: 'Hoy' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('link', { name: 'Entender' })).toHaveCount(0);
  await signIn(page, 'standard', newRun());
  await page.goto(`${PATH}?person=PSN-00007`);
  await expect(page).toHaveURL(/\/app\/health\?person=PSN-00007$/);
});

test('pregnancy has the same three parts, and each fits one phone screen while nothing is written yet', async ({ page }) => {
  await visit(page, 'pregnancy');
  await expect(story(page)).toContainText('Todavía no hay una explicación. Se prepara en el chat con Olin.');
  await expectFitsPhone(page);
  await part(page, 'Preguntas').click();
  await expect(story(page)).toContainText('Todavía no hay preguntas.');
  await expectFitsPhone(page);
  await button(page, 'Anotar una pregunta').click();
  await expectFitsPhone(page);
  await page.getByLabel('Tu pregunta').fill('¿Puede viajar?');
  await toReview(page);
  await expectFitsPhone(page);
  await page.goto(`${PATH}?parte=urgencias`);
  await expect(sheet(page)).toContainText('No está anotado: pregunta a la familia');
  for (const name of ['Datos', 'Cuidados', 'Pastillas', 'Exámenes']) {
    await sheetTab(page, name).click();
    await expect(sheetTab(page, name)).toHaveAttribute('aria-selected', 'true');
    await expectFitsPhone(page);
  }
});

test('it is about whose record it is', async ({ page }) => {
  await visit(page, 'care', '?person=PSN-00007&parte=urgencias');
  await expect(sheet(page)).toContainText('Synthetic Care Context');
  await expectFitsPhone(page);
});

// ------------------------------------------------------------------ one part that fails

for (const [scenario, name, text] of [
  ['storydown', 'La historia', 'No se pudo leer la explicación.'],
  ['questionsdown', 'Preguntas', 'No se pudieron leer las preguntas.'],
  ['emergencydown', 'Urgencias', 'No se pudo leer: pregunta a la familia'],
]) {
  test(`${scenario}: that part says so and offers to read again, and the others are there`, async ({ page }) => {
    await visit(page, scenario);
    await part(page, name).click();
    await expect(story(page)).toContainText(text);
    await expect(story(page).getByRole('button', { name: 'Reintentar' })).toBeVisible();
    await expect(story(page)).not.toContainText(/Todavía no hay/);
    await expectFitsPhone(page);
    if (scenario !== 'storydown') { await part(page, 'La historia').click(); await expect(tiles(page)).toHaveCount(6); }
    if (scenario !== 'questionsdown') { await part(page, 'Preguntas').click(); await expect(open(page)).toHaveCount(2); }
    if (scenario !== 'emergencydown') { await part(page, 'Urgencias').click(); await expect(sheet(page)).toContainText('Ninguna conocida'); }
    await part(page, 'Urgencias').click();
    await expect(sheet(page).getByRole('link', { name: /Llamar a emergencias/ })).toBeVisible();
  });
}

test('a list that never answers does not keep the emergency sheet waiting', async ({ page }) => {
  await signIn(page, 'testshang', newRun());
  const start = Date.now();
  await page.goto(`${PATH}?parte=urgencias`);
  await expect(sheet(page)).toContainText('Ninguna conocida');
  expect(Date.now() - start).toBeLessThan(3_900); // one read may take 4 seconds, and a list is two of them
  await sheetTab(page, 'Exámenes').click();
  await expect(sheet(page)).toContainText('No se pudieron leer todos los exámenes: puede faltar alguno.');
  await expect(sheet(page)).toContainText('5,9');
});

// ------------------------------------------------------------------ the emergency sheet

test('the emergency sheet: the calls, and what a stranger asks for first', async ({ page }) => {
  await visit(page);
  const sent = requestsOf(page);
  await part(page, 'Urgencias').click();
  await expect(sheet(page).getByRole('link', { name: /Llamar a emergencias/ })).toHaveAttribute('href', /^tel:/);
  await expect(sheet(page).getByRole('link', { name: /Llamar al médico/ })).toHaveAttribute('href', /^tel:/);
  await expect(sheet(page)).toContainText('Synthetic Viewer');
  const facts = sheet(page).getByRole('tabpanel');
  await expect(facts).toContainText(/Alergias\s*Ninguna conocida/);
  await expect(facts).toContainText(/Brazo sin agujas ni tensiómetro\s*Izquierdo/);
  await expect(facts).toContainText(/Hospital\s*Hospital de ejemplo/);
  await expect(sheet(page).getByText(/^Anotado el .* por Dr X$/)).toHaveCount(1);
  await expect(sheet(page)).not.toContainText(/según/i);
  await expectFitsPhone(page, { hasCalls: true });
  await sheetTab(page, 'Cuidados').click();
  await expect(facts).toContainText('Medicina de ejemplo b');
  await expect(facts).toContainText('Llamar al médico ese mismo día y decirle qué pastillas toma.');
  await expectFitsPhone(page);
  await sheetTab(page, 'Pastillas').click();
  await expect(facts.getByRole('listitem')).toHaveCount(10);
  await expectFitsPhone(page);
  await sheetTab(page, 'Exámenes').click();
  await expect(facts).toContainText('Potasio');
  await expect(facts).toContainText('5,9');
  await expectFitsPhone(page);
  expect(sent).toEqual([]);
});

test('what nobody wrote down is there and says so, never as "none"', async ({ page }) => {
  await visit(page, 'emergencyunknown', '?parte=urgencias');
  const facts = sheet(page).getByRole('tabpanel');
  await expect(facts).toContainText(/Alergias\s*No está anotado: pregunta a la familia/);
  await expect(facts).toContainText(/Brazo sin agujas ni tensiómetro\s*Pregunta qué brazo/);
  // The profile names one, and it may not be the only one.
  await expect(facts).toContainText(/Enfermedades\s*Una condición de ejemplo, según el perfil\s*Otras: no está anotado/);
  await expect(facts.locator('[data-unknown]')).toHaveText([/^No está/, 'Pregunta qué brazo', 'Otras: no está anotado', 'No está anotado']);
  await expect(facts).toContainText(/Hospital\s*No está anotado/);
  await expect(sheet(page)).not.toContainText(/Ningun/);
  await expectFitsPhone(page);
  await sheetTab(page, 'Cuidados').click();
  await expect(facts.getByText('No está anotado')).toHaveCount(2);
  await expectFitsPhone(page);
});

// ------------------------------------------------------------------ the questions

test('the card and the button of Preguntas stand where those of the other parts do', async ({ page }) => {
  const top = async (one: Locator) => Math.round((await one.boundingBox())!.y);
  await visit(page);
  const cards = await top(tiles(page).first());
  await part(page, 'Preguntas').click();
  expect(await top(page.getByRole('tabpanel').getByRole('heading', { name: 'Sin respuesta' }).locator('..'))).toBe(cards);
  const ask = await top(button(page, 'Anotar una pregunta'));
  await page.goto('/app/health');
  expect(ask).toBe(await top(page.getByRole('link', { name: 'Llenar el día' })));
});

test('the questions: the ones without an answer first, each group from the oldest', async ({ page }) => {
  await visit(page, 'care', '?parte=preguntas');
  await expect(open(page)).toHaveCount(2);
  await expect(open(page).nth(0)).toContainText('¿Cuánta agua puede tomar al día?');
  await expect(open(page).nth(0)).toContainText('¿Quién pregunta?');
  await expect(open(page).nth(1)).toContainText('¿Hay que repetir el examen de potasio?');
  await expect(open(page).nth(1)).toContainText('Luz');
  await expect(answered(page)).toHaveCount(1);
  await expect(answered(page)).toContainText('¿Puede comer el Alimento b?');
  await expect(answered(page)).toContainText('Lo que dijo el médico');
  await expect(answered(page)).toContainText('Sí, una porción pequeña.');
  await expect(story(page)).not.toContainText('Una pregunta repetida.');
  expectTouchTarget(await open(page).first().getByRole('button').boundingBox());
  await expectFitsPhone(page);
});

test('a new question is saved after a review and a yes', async ({ page }) => {
  await visit(page, 'care', '?parte=preguntas');
  const writes = writesOf(page);
  await button(page, 'Anotar una pregunta').click();
  await expect(form(page).getByRole('heading', { name: 'Nueva pregunta' })).toBeFocused();
  await expectFitsPhone(page);
  await button(page, 'Revisar').click();
  await expect(form(page)).toContainText('Escribe la pregunta.');
  await expect(page.getByLabel('Tu pregunta')).toBeFocused();
  expect(writes).toEqual([]);
  await page.getByLabel('Tu pregunta').fill('¿Puede viajar?');
  await button(page, 'Yo pregunto').click();
  await expect(button(page, 'Yo pregunto')).toHaveAttribute('aria-pressed', 'true');
  await toReview(page);
  await expect(review(page)).toContainText(/Pregunta\s*¿Puede viajar\?/);
  await expect(review(page)).toContainText(/Quién pregunta\s*Synthetic Viewer/);
  await expectFitsPhone(page);
  expect(writes.map(({ step }) => step)).toEqual(['draft']);
  expect(writes[0].body).toMatchObject({ person: 'PSN-00001', kind: 'QUESTION', key: null, baseVersion: 0 });
  await expect(button(page, 'Sí, guardar')).toBeEnabled();
  await button(page, 'Sí, guardar').click();
  await expect(open(page)).toHaveCount(3);
  await expect(open(page).nth(2)).toContainText('¿Puede viajar?');
  await expect(open(page).nth(2)).toContainText('Synthetic Viewer');
  await expect(story(page).getByText('Guardado', { exact: true })).toBeVisible();
  expect(writes.map(({ step }) => step)).toEqual(['draft', 'confirm']);
  // The next one begins empty.
  await button(page, 'Anotar una pregunta').click();
  await expect(page.getByLabel('Tu pregunta')).toHaveValue('');
});

test('"Yo pregunto", and later what the doctor said with its day', async ({ page }) => {
  await openQuestion(page);
  await expectFitsPhone(page);
  await button(page, 'Yo pregunto').click();
  await save(page);
  await expect(open(page).nth(0)).toContainText('Synthetic Viewer');
  await expect(open(page).nth(0)).not.toContainText('¿Quién pregunta?');

  await open(page).nth(0).getByRole('button').click();
  // Whoever asks is known now, and nobody else takes it by accident.
  await expect(button(page, 'Yo pregunto')).toHaveCount(0);
  await page.getByLabel('Lo que dijo el médico').fill('Litro y medio.');
  await page.getByLabel('¿Qué día lo dijo?').fill(fixtureDay(-1));
  await toReview(page);
  await expect(review(page)).toContainText(/Lo que dijo el médico\s*Litro y medio\./);
  await expect(review(page)).toContainText(/Día\s*\d+ \w+/);
  await expect(button(page, 'Sí, guardar')).toBeEnabled();
  await button(page, 'Sí, guardar').click();
  await expect(answered(page)).toHaveCount(2);
  await expect(answered(page).filter({ hasText: 'Cuánta agua' })).toContainText('Litro y medio.');
  await expect(open(page)).toHaveCount(1);
  await expectFitsPhone(page);
});

test('an answer without its day is saved, and the review says that the day is not there', async ({ page }) => {
  await openQuestion(page);
  await page.getByLabel('Lo que dijo el médico').fill('Que lo piensa.');
  await toReview(page);
  await expect(review(page)).toContainText(/Día\s*sin anotar/);
});

test('the answer has a day only when there is an answer', async ({ page }) => {
  await openQuestion(page);
  const writes = writesOf(page);
  await page.getByLabel('¿Qué día lo dijo?').fill(fixtureDay());
  await button(page, 'Revisar').click();
  await expect(form(page)).toContainText('Escribe lo que dijo el médico, o borra el día.');
  await expect(page.getByLabel('Lo que dijo el médico')).toBeFocused();
  expect(writes).toEqual([]);
  await button(page, 'Yo pregunto').click();
  await expect(form(page)).not.toContainText('o borra el día');
});

test('nothing entered is said, and nothing is sent', async ({ page }) => {
  await openQuestion(page);
  const writes = writesOf(page);
  await button(page, 'Revisar').click();
  await expect(message(page)).toContainText('Todavía no has anotado nada nuevo.');
  expect(writes).toEqual([]);
});

for (const step of ['draft', 'confirm']) {
  test(`somebody else changes the question first (${step}): it says who, nothing is lost, and the next review shows both`, async ({ page }) => {
    await openQuestion(page, `${step}-raced`);
    await button(page, 'Yo pregunto').click();
    await page.getByLabel('Lo que dijo el médico').fill('Litro y medio.');
    await button(page, 'Revisar').click();
    if (step === 'confirm') {
      await expect(button(page, 'Sí, guardar')).toBeEnabled();
      await button(page, 'Sí, guardar').click();
    }
    await expect(message(page)).toContainText(/Luz cambió esta pregunta .*No se guardó nada tuyo todavía\./);
    await expect(form(page)).toContainText('Pregunta Luz');
    await expect(page.getByLabel('Lo que dijo el médico')).toHaveValue('Litro y medio.');
    await toReview(page);
    await expect(review(page)).toContainText(/Quién pregunta\s*Synthetic Viewer\s*antes: Luz/);
    await expect(button(page, 'Sí, guardar')).toBeEnabled();
    await button(page, 'Sí, guardar').click();
    await expect(answered(page).filter({ hasText: 'Cuánta agua' })).toContainText('Litro y medio.');
  });
}

test('a yes whose answer got lost is asked again with the same draft, and never called "not saved"', async ({ page }) => {
  test.setTimeout(60_000);
  await visit(page, 'confirm-lost', '?parte=preguntas');
  const writes = writesOf(page);
  await button(page, 'Anotar una pregunta').click();
  await page.getByLabel('Tu pregunta').fill('¿Puede viajar?');
  await toReview(page);
  await expect(button(page, 'Sí, guardar')).toBeEnabled();
  await button(page, 'Sí, guardar').click();
  await expect(button(page, 'Reintentar')).toBeEnabled({ timeout: 20_000 });
  await expect(message(page)).toHaveText('No llegó respuesta: no se sabe si la pregunta se guardó. Toca Reintentar. No se guarda dos veces.');
  await expect(message(page)).not.toContainText(/no se guardó/i);
  await expect(button(page, 'Corregir')).toHaveCount(0);
  await button(page, 'Reintentar').click();
  await expect(open(page).filter({ hasText: '¿Puede viajar?' })).toHaveCount(1);
  const confirms = writes.filter(({ step }) => step === 'confirm');
  expect(confirms).toHaveLength(2);
  expect(confirms[1].body.draftId).toBe(confirms[0].body.draftId);
  expect(writes.filter(({ step }) => step === 'draft')).toHaveLength(1);
});

test('a review that expired is made again and has to be looked at again', async ({ page }) => {
  await openQuestion(page, 'confirm-expired');
  await button(page, 'Yo pregunto').click();
  await toReview(page);
  await expect(button(page, 'Sí, guardar')).toBeEnabled();
  await button(page, 'Sí, guardar').click();
  await expect(message(page)).toContainText('La revisión caducó. Mírala otra vez.');
  await expect(review(page)).toBeVisible();
});

test('what the service refuses is said at its field, with everything still there', async ({ page }) => {
  await visit(page, 'draft-422', '?parte=preguntas');
  await button(page, 'Anotar una pregunta').click();
  await page.getByLabel('Tu pregunta').fill('¿Puede viajar?');
  await button(page, 'Revisar').click();
  await expect(form(page)).toContainText('Este dato no se aceptó: el texto es muy largo.');
  await expect(page.getByLabel('Tu pregunta')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Tu pregunta')).toHaveValue('¿Puede viajar?');
});

for (const [scenario, text] of [['draft-503', 'Salud no responde.'], ['draft-401', 'sesión'], ['draft-403', 'Solo puedes ver']]) {
  test(`${scenario} keeps what was written and says how to go on`, async ({ page }) => {
    await visit(page, scenario, '?parte=preguntas');
    await button(page, 'Anotar una pregunta').click();
    await page.getByLabel('Tu pregunta').fill('¿Puede viajar?');
    await button(page, 'Revisar').click();
    await expect(message(page)).toContainText(text);
    await expect(page.getByLabel('Tu pregunta')).toHaveValue('¿Puede viajar?');
    await expect(message(page)).not.toContainText('el día');
  });
}

test('"Volver a Hoy" after a refusal asks before a question is lost', async ({ page }) => {
  await visit(page, 'draft-403', '?parte=preguntas');
  await button(page, 'Anotar una pregunta').click();
  await page.getByLabel('Tu pregunta').fill('¿Puede viajar?');
  await button(page, 'Revisar').click();
  await message(page).getByRole('link', { name: 'Volver a Hoy' }).click();
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado. Si sales, se pierde.');
  await button(page, 'Seguir aquí').click();
  await expect(page.getByLabel('Tu pregunta')).toHaveValue('¿Puede viajar?');
  await message(page).getByRole('link', { name: 'Volver a Hoy' }).click();
  await button(page, 'Salir sin guardar').click();
  await expect(page).toHaveURL(/\/app\/health$/);
});

test('two quick taps on "Revisar" save nothing, and two on the yes send one', async ({ page }) => {
  await openQuestion(page);
  const writes = writesOf(page);
  await button(page, 'Yo pregunto').click();
  const main = (await button(page, 'Revisar').boundingBox())!;
  const middle = [main.x + main.width / 2, main.y + main.height / 2] as const;
  await page.mouse.click(...middle);
  await expect(review(page)).toBeVisible();
  await page.mouse.click(...middle);
  expect(writes.map(({ step }) => step)).toEqual(['draft']);
  await expect(button(page, 'Sí, guardar')).toBeEnabled();
  await button(page, 'Sí, guardar').dblclick();
  await expect(open(page).first()).toContainText('Synthetic Viewer');
  expect(writes.map(({ step }) => step)).toEqual(['draft', 'confirm']);
});

test('a review that comes after its question was left does not open over another one', async ({ page }) => {
  await openQuestion(page);
  await page.getByLabel('Lo que dijo el médico').fill('Litro y medio.');
  const letGo = await holdAnswer(page, 'draft');
  await button(page, 'Revisar').click();
  await expect(button(page, 'Preparando…')).toBeVisible();
  await button(page, 'Preguntas').click();
  await open(page).nth(1).getByRole('button').click();
  await expect(form(page)).toContainText('¿Hay que repetir el examen de potasio?');
  await letGo();
  await expect(review(page)).toHaveCount(0);
  await expect(page.getByLabel('Lo que dijo el médico')).toHaveValue('');
  await expect(button(page, 'Revisar')).toBeEnabled();
});

test('Back leaves the review, then the question, and what was written waits in the list', async ({ page }) => {
  await openQuestion(page);
  const sent = requestsOf(page);
  await page.getByLabel('Lo que dijo el médico').fill('Litro y medio.');
  await toReview(page);
  sent.length = 0;
  await page.goBack();
  await expect(form(page)).toBeVisible();
  await expect(page.getByLabel('Lo que dijo el médico')).toHaveValue('Litro y medio.');
  await page.goBack();
  await expect(open(page).nth(0)).toContainText('sin guardar');
  await expect(open(page).nth(0).getByRole('button')).toBeFocused();
  await expect(dialog(page)).toHaveCount(0);
  await open(page).nth(0).getByRole('button').click();
  await expect(page.getByLabel('Lo que dijo el médico')).toHaveValue('Litro y medio.');
  expect(sent).toEqual([]);
});

test('leaving Entender with something unsaved asks first; its own tabs do not', async ({ page }) => {
  await visit(page, 'care', '?parte=preguntas');
  await button(page, 'Anotar una pregunta').click();
  await page.getByLabel('Tu pregunta').fill('¿Puede viajar?');
  await button(page, 'Preguntas').click();
  await expect(button(page, 'Seguir con tu pregunta')).toBeVisible();
  await part(page, 'La historia').click();
  await expect(tiles(page)).toHaveCount(6);
  await expect(dialog(page)).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Salud' }).getByRole('link', { name: 'Hoy' }).click();
  await expect(dialog(page)).toContainText('Lo que anotaste no se ha guardado.');
  await button(page, 'Seguir aquí').click();
  await part(page, 'Preguntas').click();
  await button(page, 'Seguir con tu pregunta').click();
  await expect(page.getByLabel('Tu pregunta')).toHaveValue('¿Puede viajar?');
  await page.getByRole('navigation', { name: 'Salud' }).getByRole('link', { name: 'Hoy' }).click();
  await button(page, 'Salir sin guardar').click();
  await expect(page.getByTestId('salud-today')).toBeVisible();
});

test('a call starts at once with an unsaved question, from the banner, a card and the emergency sheet', async ({ page }) => {
  const asked: string[] = [];
  page.on('dialog', (one) => { asked.push(one.type()); void one.accept(); });
  await visit(page, 'care', '?parte=preguntas');
  await button(page, 'Anotar una pregunta').click();
  await page.getByLabel('Tu pregunta').fill('¿Puede viajar?');
  const call = async (where: string, link = page.getByTestId('urgent-banner').getByRole('link', { name: /Llamar al médico/ })) => {
    await link.click();
    await page.waitForTimeout(300);
    expect(asked, where).toEqual([]);
    await expect(dialog(page)).toHaveCount(0);
  };
  await call('form');
  await toReview(page);
  await call('review');
  await button(page, 'Corregir').click();
  await button(page, 'Preguntas').click();
  await part(page, 'Urgencias').click();
  await call('sheet, emergencies', sheet(page).getByRole('link', { name: /Llamar a emergencias/ }));
  await call('sheet, doctor', sheet(page).getByRole('link', { name: /Llamar al médico/ }));
  await part(page, 'Preguntas').click();
  await button(page, 'Seguir con tu pregunta').click();
  await expect(page.getByLabel('Tu pregunta')).toHaveValue('¿Puede viajar?');
  // Everything else that takes the page away still asks.
  await page.waitForTimeout(1_000);
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
});

test('a read that ends while somebody writes shows what was saved elsewhere, and keeps what was written', async ({ page }) => {
  await visit(page, 'care', '?parte=preguntas');
  const reads = await holdReads(page, /\/health\/entender/);
  await page.getByRole('button', { name: /Actualizar/ }).click();
  await expect.poll(reads.count).toBe(1);
  await open(page).filter({ hasText: '¿Cuánta agua puede tomar al día?' }).getByRole('button').click();
  await page.getByLabel('Lo que dijo el médico').fill('Dos litros.');
  await answerElsewhere(page, 'Litro y medio.');
  reads.letGo();
  await expect(message(page)).toContainText('Cambiaste esta pregunta en otro sitio');
  await expect(form(page)).toContainText('Litro y medio.');
  await expect(page.getByLabel('Lo que dijo el médico')).toHaveValue('Dos litros.');
  await toReview(page);
  await expect(review(page)).toContainText(/Dos litros\.\s*antes: Litro y medio\./);
});

test('after a save, Back never shows the list as it was before', async ({ page }) => {
  await signIn(page, 'care', newRun());
  await page.goto('/app/health');
  await page.getByRole('navigation', { name: 'Salud' }).getByRole('link', { name: 'Entender' }).click();
  await part(page, 'Preguntas').click();
  await open(page).nth(0).getByRole('button').click();
  await button(page, 'Yo pregunto').click();
  await save(page);
  await expect(open(page).nth(0)).toContainText('Synthetic Viewer');
  await page.goBack();
  await expect(open(page)).toHaveCount(0);
  await page.goForward();
  await expect(open(page).nth(0)).toContainText('Synthetic Viewer');
  await expect(dialog(page)).toHaveCount(0);
});

test('who may only look sees everything and is offered nothing to write', async ({ page }) => {
  await visit(page, 'viewonly', '?parte=preguntas&pregunta=nueva');
  await expect(open(page)).toHaveCount(2);
  await expect(form(page)).toHaveCount(0);
  await expect(story(page).locator('[data-main-button]')).toHaveCount(0);
  await expect(open(page).getByRole('button')).toHaveCount(0);
  await expectFitsPhone(page);
  await part(page, 'Urgencias').click();
  await expect(sheet(page)).toContainText('Ninguna conocida');
});
