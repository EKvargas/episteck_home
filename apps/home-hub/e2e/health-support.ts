import { expect, type APIRequestContext, type Page, type Request } from '@playwright/test';
import { BFF, HUB } from './nutrition-support';

export { newRun } from './nutrition-support';

const HEALTH = 'http://127.0.0.1:9938';

/** Sets a session whose Health scenario is one of test-support/fake-health.mjs. */
export async function signIn(page: Page, scenario: string, run: string, variant = '') {
  await page.context().addCookies([{
    name: 'episteck_home_session', value: `authenticated${variant}-health-${scenario}-run${run}`, url: HUB,
    httpOnly: true, sameSite: 'Lax',
  }]);
}

/** What the fake BFF and the fake Health service saw for one run. */
export async function observed(request: APIRequestContext, run: string) {
  const mints = (await (await request.get(`${BFF}/__test/health-mints/${run}`)).json()).count as number;
  const calls = (await (await request.get(`${HEALTH}/__test/calls/${run}`)).json()).calls as Array<{ method: string; path: string; hasCookie: boolean }>;
  return { mints, calls };
}

/** Today in the fake's records, `days` later. Their time zone always has the date of UTC (see fake-health.mjs). */
export function fixtureDay(days = 0): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

/** '2027-01-08' → '8 ene', computed independently of the Hub. */
export function spanishDay(iso: string, year = false): string {
  const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'];
  const [y, month, day] = iso.split('-').map(Number);
  return `${day} ${months[month - 1]}${year ? ` ${y}` : ''}`;
}

/** The warning about the potassium of the care record. A test of another year shows the year. */
export function potassiumWarning(): string {
  const takenOn = fixtureDay(-4);
  return `Potasio 5,9 del ${spanishDay(takenOn, takenOn.slice(0, 4) !== fixtureDay().slice(0, 4))}: llama al médico`;
}

/** A read of a page that is open: by the router, or by the day form, which reads its day itself. */
export const isRead = (request: Request) => 'rsc' in request.headers() || request.url().endsWith('/api/health/fill');

/** Holds each read of the pages at `path`, until the returned function lets them go, one after the other. */
export async function holdReads(page: Page, path: RegExp) {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  let count = 0;
  await page.route(path, async (route) => {
    if (!isRead(route.request())) return route.fallback();
    const before = count;
    count += 1;
    await held;
    await new Promise((resolve) => setTimeout(resolve, before * 300));
    return route.continue().catch(() => {}); // nobody waits for it any more
  });
  return { letGo, count: () => count };
}

/** Every time from now on that the browser loads a document or asks whether to leave one; nobody is kept by its question. */
export function loadsOf(page: Page): string[] {
  const loads: string[] = [];
  page.on('request', (request) => { if (request.isNavigationRequest()) loads.push(request.url()); });
  page.on('dialog', (asked) => {
    loads.push(asked.type());
    void asked.accept();
  });
  return loads;
}

/** Waits until the page has drawn itself at a new size. */
const redrawn = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
}));

const sideways = (page: Page) => page.evaluate(() => {
  const root = document.scrollingElement!;
  return root.scrollWidth - root.clientWidth;
});

/** Everything inside the page that can be scrolled up and down by itself. */
const innerScrollers = (page: Page) => page.evaluate(() => [...document.querySelectorAll('main *')]
  .filter((el) => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1)
  .map((el) => el.outerHTML.slice(0, 120)));

/** Text, of the page or of the app's own bar, that leaves the screen sideways or is larger than a box that hides the rest. */
const cutOff = (page: Page) => page.evaluate(() => [...document.querySelectorAll('main *, nav *')]
  .filter((el) => {
    if (el.closest('.visually-hidden, svg, select') || !el.textContent?.trim()) return false;
    const { left, right, width } = el.getBoundingClientRect();
    if (width > 0 && (left < -1 || right > document.documentElement.clientWidth + 1)) return true;
    const { overflowX, overflowY } = getComputedStyle(el);
    const hides = (overflow: string) => overflow === 'hidden' || overflow === 'clip';
    return (hides(overflowX) && el.scrollWidth > el.clientWidth + 1) || (hides(overflowY) && el.scrollHeight > el.clientHeight + 1);
  })
  .map((el) => el.outerHTML.slice(0, 120)));

/** What `selector` finds and is not whole on the screen, as it is scrolled now, and on top of everything. */
export const notInView = (page: Page, selector: string) => page.evaluate((wanted) => [...document.querySelectorAll(wanted)]
  .filter((el) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    const middle = (left + right) / 2;
    return [top + 2, (top + bottom) / 2, bottom - 2].some((y) => !el.contains(document.elementFromPoint(middle, y)));
  })
  .map((el) => el.textContent), selector);
const CALLS = 'main a[href^="tel:"]';
/** Of a screen without a call every check of its calls would be right. */
const expectCalls = async (page: Page) => expect(await page.locator(CALLS).count(), 'calls on the page').toBeGreaterThan(0);

/** Every call of the page is whole on the first screen, before anybody scrolls. It has one at least. */
export async function expectCallsInView(page: Page) {
  await expectCalls(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await redrawn(page);
  expect(await notInView(page, CALLS), 'calls not in view').toEqual([]);
}

/**
 * The calls that lie under something that stays on the screen, wherever somebody has scrolled to. What is fixed is for the
 * whole app, as its bar at the bottom: whoever finds a call under it scrolls on, so it only covers one where the page ends.
 */
const coveredCalls = (page: Page) => page.evaluate((calls) => {
  const at = (position: string) => [...document.querySelectorAll('body *')].filter((el) => getComputedStyle(el).position === position);
  const [stuck, fixed] = [at('sticky'), at('fixed')];
  const isUnderStuck = (call: Element) => stuck.some((el) => {
    const [over, { top, bottom }] = [el.getBoundingClientRect(), call.getBoundingClientRect()];
    return !el.contains(call) && over.top < bottom - 1 && over.bottom > top + 1;
  });
  const isUnderFixed = (call: Element) => {
    const { left, right, top, bottom } = call.getBoundingClientRect();
    return [top + 2, (top + bottom) / 2, bottom - 2].some((y) => {
      const onTop = document.elementFromPoint((left + right) / 2, y);
      return onTop !== null && fixed.some((el) => !el.contains(call) && el.contains(onTop));
    });
  };
  const covered = [...document.querySelectorAll(calls)].filter((call) => (['start', 'center', 'end'] as const).some((block) => {
    call.scrollIntoView({ block });
    if (isUnderStuck(call)) return true;
    if (!isUnderFixed(call)) return false;
    window.scrollBy(0, block === 'start' ? -window.innerHeight / 3 : window.innerHeight / 3);
    return isUnderFixed(call);
  }));
  window.scrollTo(0, 0);
  return covered.map((el) => el.textContent);
}, CALLS);

/**
 * The sizes every Salud screen is made for, on the screen as it is now:
 * - 390 x 740: nothing scrolls up and down, neither the page nor a part of it;
 * - 360 x 640: each main button is whole and on top without scrolling;
 * - 320 wide: nothing scrolls sideways;
 * - text at 200 %: the page may be longer, but it does not scroll sideways, no text is cut off and nothing that sticks to
 *   the screen covers a call.
 * A screen marks its main button with `data-main-button`; one that has none passes that part. So does one without a call,
 * unless `hasCalls` says that there has to be one.
 */
export async function expectFitsPhone(page: Page, expected: { hasCalls?: boolean } = {}) {
  const before = page.viewportSize();
  try {
    await page.setViewportSize({ width: 390, height: 740 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await redrawn(page);
    const tooLong = await page.evaluate(() => {
      const root = document.scrollingElement!;
      return root.scrollHeight - root.clientHeight;
    });
    expect(tooLong, 'px the page scrolls down at 390 x 740').toBeLessThanOrEqual(0);
    expect(await innerScrollers(page), 'parts that scroll at 390 x 740').toEqual([]);

    await page.setViewportSize({ width: 360, height: 640 });
    await redrawn(page);
    expect(await notInView(page, '[data-main-button]'), 'main buttons not in view at 360 x 640').toEqual([]);
  } finally {
    if (before) await page.setViewportSize(before);
  }
  await expectFitsWidth(page, expected);
}

/** The last two of these sizes, for a screen with a frame that is not made for the first two. */
export async function expectFitsWidth(page: Page, { hasCalls = false }: { hasCalls?: boolean } = {}) {
  if (hasCalls) await expectCalls(page);
  const before = page.viewportSize();
  try {
    await page.setViewportSize({ width: 320, height: 640 });
    await redrawn(page);
    expect(await sideways(page), 'px the page scrolls sideways at 320').toBeLessThanOrEqual(0);

    await page.setViewportSize({ width: 390, height: 740 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await redrawn(page);
    expect(await sideways(page), 'px the page scrolls sideways with text at 200 %').toBeLessThanOrEqual(0);
    expect(await cutOff(page), 'text cut off at 200 %').toEqual([]);
    expect(await coveredCalls(page), 'calls under something that stays on the screen, with text at 200 %').toEqual([]);
  } finally {
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    if (before) await page.setViewportSize(before);
  }
}
