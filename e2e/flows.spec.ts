import { expect, test } from '@playwright/test';
import { dialog, signIn } from './helpers';

test('an order travels from sales to warehouse to the ERP', async ({ page }) => {
  let orderUrl = '';
  await test.step('sales enters and confirms the order', async () => {
    await signIn(page, 'Sales');
    await page.goto('/orders/new');
    await page
      .getByLabel('Customer', { exact: true })
      .selectOption({ label: 'Deccan Labels (demo)' });
    await page.getByLabel('Customer reference').fill('E2E-1');
    await page.getByLabel('Item').selectOption({ label: 'FG-COAT-GLOSS: Gloss overprint varnish' });
    await page.getByLabel('Quantity').fill('10');
    await expect(page.getByLabel('Unit price')).toHaveValue('460');
    await page.getByRole('button', { name: 'Create draft' }).click();
    await expect(page.getByRole('heading', { name: /^SO-/ })).toBeVisible();
    orderUrl = page.url();

    await page.getByRole('button', { name: 'Confirm order' }).click();
    await dialog(page).getByRole('button', { name: 'Confirm order' }).click();
    await expect(page.locator('[aria-current="step"]')).toHaveText('Allocated');
    // Segregation of duties: sales cannot post goods issue.
    await expect(page.getByRole('button', { name: 'Ship order' })).toHaveCount(0);
  });

  await test.step('warehouse ships it and confirms delivery', async () => {
    await signIn(page, 'Warehouse');
    await page.goto(orderUrl);
    await page.getByRole('button', { name: 'Ship order' }).click();
    await dialog(page).getByLabel('Carrier').fill('Blue Dart');
    await dialog(page).getByRole('button', { name: 'Ship order' }).click();
    await expect(page.locator('[aria-current="step"]')).toHaveText('Shipped');

    await page.getByRole('button', { name: 'Confirm delivery' }).click();
    await dialog(page).getByRole('button', { name: 'Confirm delivery' }).click();
    await expect(page.locator('[aria-current="step"]')).toHaveText('Delivered');
  });

  await test.step('the ERP receives all three events', async () => {
    const panel = page.getByRole('region', { name: 'ERP messages' });
    await expect(async () => {
      await page.reload();
      await expect(panel.getByText('Sent', { exact: true })).toHaveCount(3, { timeout: 1000 });
    }).toPass({ timeout: 20_000 });
  });
});

test('completing a work order releases the order that was waiting for it', async ({ page }) => {
  await signIn(page, 'Planner');
  await page.goto('/orders?q=CC-251');
  await page.getByRole('link', { name: /^SO-/ }).click();
  await expect(page.locator('[aria-current="step"]')).toHaveText('Confirmed');
  const orderUrl = page.url();

  await page.getByRole('link', { name: /^WO-/ }).click();
  await page.getByRole('button', { name: 'Release' }).click();
  await dialog(page).getByRole('button', { name: 'Release' }).click();
  await page.getByRole('button', { name: 'Report output' }).click();
  await dialog(page).getByRole('button', { name: 'Complete work order' }).click();
  await expect(page.getByText(/as LOT-/)).toBeVisible();

  await page.goto(orderUrl);
  await expect(page.locator('[aria-current="step"]')).toHaveText('Allocated');
});

test('a planner previews and creates missing supply', async ({ page }) => {
  await signIn(page, 'Planner');
  await page.goto('/planning');
  await page.getByRole('button', { name: 'Create all' }).click();
  await dialog(page).getByRole('button', { name: 'Create all' }).click();
  await expect(page.getByText('Nothing to create.', { exact: false })).toBeVisible();
});

test('a spreadsheet is checked, then imported as draft orders', async ({ page }) => {
  await signIn(page, 'Sales');
  await page.goto('/orders/import');
  const upload = (qty: string) =>
    page.getByLabel('CSV file').setInputFiles({
      name: 'orders.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        `customer_code,customer_ref,requested_date,sku,qty\nSUNRISE,E2E-CSV,2099-01-15,FG-INK-CYAN,${qty}\n`,
      ),
    });

  await upload('-2');
  await page.getByRole('button', { name: 'Check file' }).click();
  await expect(page.getByText('not a positive number', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import orders' })).toBeDisabled();

  await upload('12');
  await page.getByRole('button', { name: 'Check file' }).click();
  await page.getByRole('button', { name: 'Import orders' }).click();
  await expect(page.getByRole('region', { name: 'Imported as drafts' })).toContainText('SO-');
});

test('search keeps its state in the address and survives Back', async ({ page }) => {
  await signIn(page, 'Viewer');
  await page.goto('/orders');
  await expect(page.getByRole('link', { name: 'New order' })).toHaveCount(0);
  await page.getByRole('searchbox').fill('CC-251');
  await expect(page).toHaveURL(/q=CC-251/);
  await page.getByRole('link', { name: /^SO-/ }).click();
  await page.goBack();
  await expect(page.getByRole('searchbox')).toHaveValue('CC-251');
  await page.goto('/users');
  await expect(page.getByRole('alert')).toContainText('does not have access');
});
