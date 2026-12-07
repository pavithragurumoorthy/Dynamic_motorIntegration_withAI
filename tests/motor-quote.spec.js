import { test, expect } from '@playwright/test';
import { readRows } from '../utils/excel.js';
import { pickOption } from '../utils/helpers.js';
import {
  startErrorWatch,
  getSeenErrors,
  captureQuoteResult,
  recordFailure,
} from '../utils/quoteCapture.js';

const CATEGORY = process.env.CATEGORY;
if (!CATEGORY) {
  throw new Error('CATEGORY missing. Run using: node scripts/run.mjs');
}

const rows = await readRows('data/motor-data.xlsx');

for (const row of rows) {
  test(`Motor quote | ${CATEGORY} | excel row ${row._excelRow} | ${row.regno}`, async ({ page }) => {
    const ctx = { category: CATEGORY, excelRow: row._excelRow, regno: row.regno };
    const regInput = page.getByPlaceholder('e.g. KA01AB1234');
    const continueBtn = page.getByRole('button', { name: 'Continue', exact: true });

    // 1. Open motor page and choose vehicle category
    await page.goto('/motor-insurance-page');
    await page.getByRole('button', { name: new RegExp(`^${CATEGORY}`, 'i') }).click();

    await regInput.waitFor({ state: 'visible', timeout: 4000 }).catch(async () => {
      await continueBtn.click();
      await regInput.waitFor({ state: 'visible', timeout: 15000 });
    });

    // 2. Registration number -> wait for vehicle details auto-fill
    await regInput.fill(row.regno);
    await regInput.press('Tab');

    const makeModel = page.locator('input[role="combobox"]');
    await expect(makeModel.nth(0), `Make not auto-filled for ${row.regno}`).toHaveValue(/.+/, { timeout: 30000 });
    await expect(makeModel.nth(1), `Model not auto-filled for ${row.regno}`).toHaveValue(/.+/, { timeout: 30000 });

    // 2b. Vehicle Category dropdown (only on categories that show it)
    const vcField = page.getByRole('combobox', { name: /vehicle category/i });
    if (await vcField.count()) {
      if (!row.vehiclecategory) {
        throw new Error(`Vehicle Category is required, but Excel row ${row._excelRow} has no Vehicle_category value`);
      }
      await pickOption(page, 'vehicle category', row.vehiclecategory);
      await expect(page.getByText('Vehicle category is required')).toHaveCount(0);
    }

    // 2c. Claim filed in previous policy (dropdown: Yes / No)
    const claimField = page.getByRole('combobox', { name: /claim filed in previous policy/i });
    if (await claimField.count()) {
      if (!row.claimfiled) {
        throw new Error(`Claim filed is required, but Excel row ${row._excelRow} has no ClaimFiled value (Yes/No)`);
      }
      await pickOption(page, 'claim filed in previous policy', row.claimfiled);
      await expect(page.getByText('Please select if a claim was filed')).toHaveCount(0);
    }

    await continueBtn.click();

    // 3. Owner step (save portal errors if we do not reach it)
    const viewQuotes = page.getByRole('button', { name: 'View Quotes' });
    try {
      await viewQuotes.waitFor({ state: 'visible', timeout: 15000 });
    } catch {
      const errors = await getSeenErrors(page);
      await recordFailure(page, ctx, 'OWNER_STEP_NOT_REACHED', errors);
      throw new Error(`Owner step not reached after Continue. Portal messages: ${JSON.stringify(errors)}`);
    }

    // 4. Owner details
    const textInputs = page.locator('input[type="text"]');
    await textInputs.nth(0).fill(row.ownername);
    await textInputs.nth(1).fill(row.mobile);
    if (row.email) await textInputs.nth(2).fill(row.email);
    if (row.landmark) await page.getByPlaceholder('Landmark, district, state').fill(row.landmark);

    // 5. Get quotes (watch for portal errors from the moment we click)
    await startErrorWatch(page);
    await viewQuotes.click();
    try {
      await page.waitForURL('**/motor-product-listing', { timeout: 60000 });
    } catch {
      const errors = await getSeenErrors(page);
      await recordFailure(page, ctx, 'QUOTE_NOT_GENERATED', errors);
      throw new Error(`Quotes page not reached after View Quotes. Portal messages: ${JSON.stringify(errors)}`);
    }
    await expect(page.getByRole('button', { name: 'Edit Details' })).toBeVisible({ timeout: 30000 });

    // 6. Capture what the quotes page actually shows
    const outcome = await captureQuoteResult(page, ctx);
    test.info().annotations.push({
      type: 'quote-status',
      description: `${outcome.status}${outcome.pageErrors.length ? ' | errors: ' + outcome.pageErrors.join(' ; ') : ''}`,
    });

    if (process.env.STRICT_QUOTES === '1') {
      expect(outcome.pageErrors, `Page errors on quotes page: ${JSON.stringify(outcome.pageErrors)}`).toEqual([]);
      expect(outcome.status, 'No premium amounts found on quotes page').toBe('QUOTES_FOUND');
    }

    await page.screenshot({ path: `reports/${row.regno}-quotes.png`, fullPage: true });
  });
}