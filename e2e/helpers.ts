import { expect, type Page } from '@playwright/test';

export async function signIn(page: Page, role: string) {
  await page.context().clearCookies();
  await page.goto('/');
  await page.getByRole('button', { name: role, exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

export const dialog = (page: Page) => page.getByRole('dialog');
