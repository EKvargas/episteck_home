import { expect, test, type Page } from '@playwright/test';
import { expectCallsInView, expectFitsWidth } from './health-support';

// The checks of the other specs that look for a call: each has to fail where there is something to find.

const CALL = '<a href="tel:000" style="display:block;height:44px;background:#fff">Llamar</a>';
const space = (height: number) => `<div style="height:${height}px"></div>`;
const bar = (position: 'fixed' | 'sticky') => `<nav style="position:${position};bottom:0;left:0;right:0;height:60px;background:#eee">Barra</nav>`;
const show = (page: Page, inMain: string, after = '') => (
  page.setContent(`<!doctype html><style>body{margin:0}</style><main>${inMain}</main>${after}`)
);

test.beforeEach(async ({ page }) => page.setViewportSize({ width: 390, height: 740 }));

test('a screen without any call has none in view', async ({ page }) => {
  await show(page, space(100));
  await expect(expectCallsInView(page)).rejects.toThrow('calls on the page');
  await expect(expectFitsWidth(page, { hasCalls: true })).rejects.toThrow('calls on the page');
  await expectFitsWidth(page); // a screen that never had one
  await show(page, space(100) + CALL);
  await expectCallsInView(page);
  await expectFitsWidth(page, { hasCalls: true });
});

test('a call under a bar that is fixed to the screen is found, also outside the page, and one that can be scrolled free is not', async ({ page }) => {
  for (const [what, inMain, after] of [
    ['fixed in the app', space(900) + CALL, bar('fixed')],
    ['fixed in the page', space(900) + CALL + bar('fixed'), ''],
  ]) {
    await show(page, inMain, after);
    await expect(expectFitsWidth(page), what).rejects.toThrow('calls under something');
  }
  await show(page, space(900) + CALL + space(60), bar('fixed'));
  await expectFitsWidth(page, { hasCalls: true });
  // What is drawn behind the page covers nothing.
  await show(page, space(900) + CALL, '<div style="position:fixed;inset:0;z-index:-1;background:#eee"></div>');
  await expectFitsWidth(page, { hasCalls: true });
});

test('a call under something that sticks to the screen is found', async ({ page }) => {
  await show(page, space(900) + CALL + space(900) + bar('sticky'));
  await expect(expectFitsWidth(page)).rejects.toThrow('calls under something');
});
