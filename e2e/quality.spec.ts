/// <reference lib="dom" />
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const SCREENS = [
  '/',
  '/orders',
  '/orders/new',
  '/orders/9',
  '/orders/import',
  '/customers',
  '/inventory',
  '/inventory/8',
  '/trace?lot=1',
  '/production/6',
  '/purchasing',
  '/planning',
  '/integration',
  '/users',
  '/audit',
];

async function violations(page: Page) {
  await page.waitForLoadState('networkidle');
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`);
}

for (const scheme of ['light', 'dark'] as const) {
  test(`no WCAG A/AA violations (${scheme} theme)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    expect(await violations(page), 'sign-in').toEqual([]);
    await signIn(page, 'Admin');
    for (const screen of SCREENS) {
      await page.goto(screen);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await violations(page), screen).toEqual([]);
    }
  });
}

test('every screen fits a phone, and the menu works', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await signIn(page, 'Admin');
  for (const screen of SCREENS) {
    await page.goto(screen);
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, screen).toBeLessThanOrEqual(0);
  }
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav).toBeHidden();
  await page.getByRole('button', { name: 'Menu' }).click();
  await nav.getByRole('link', { name: 'Inventory' }).click();
  await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible();
  await expect(nav).toBeHidden();
});

test('the browser console stays clean under the content security policy', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    // The one expected failure: asking "who am I?" before signing in.
    if (m.type() === 'error' && !m.text().includes('401')) errors.push(m.text());
  });
  await signIn(page, 'Admin');
  for (const screen of SCREENS) {
    await page.goto(screen);
    await page.waitForLoadState('networkidle');
  }
  expect(errors).toEqual([]);
});
