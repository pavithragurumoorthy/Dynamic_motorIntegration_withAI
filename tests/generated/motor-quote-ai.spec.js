// TEST CASE: Motor Insurance Quote Generation - Select vehicle category, enter registration number, auto-fill details, complete vehicle and owner forms, and verify quotes listing page.
// ASSUMPTIONS: Excel file located at 'data/motor-data.xlsx' contains fields (regno, vehiclecategory, claimfiled, ownername, mobile, email, landmark); CATEGORY environment variable defines top-level category; optional fields are handled when present.

import { test, expect } from '@playwright/test';
import { readRows } from '../../utils/excel.js';
import { pickOption } from '../../utils/helpers.js';

const CATEGORY = process.env.CATEGORY;
if (!CATEGORY) {
  throw new Error('CATEGORY missing. Run using: node scripts/run.mjs');
}

const rows = await readRows('data/motor-data.xlsx');

for (const row of rows) {
  test(`Motor quote | ${CATEGORY} | excel row ${row._excelRow} | ${row.regno}`, async ({ page }) => {
    const regInput = page.getByPlaceholder('e.g. KA01AB1234');
    const continueBtn = page.getByRole('button', { name: 'Continue', exact: true });

    // 1. Open motor insurance page and select vehicle category
    await page.goto('/motor-insurance-page');
    await page.getByRole('button', { name: new RegExp(`^${CATEGORY}`, 'i') }).click();

    await regInput.waitFor({ state: 'visible', timeout: 4000 }).catch(async () => {
      await continueBtn.click();
      await regInput.waitFor({ state: 'visible', timeout: 15000 });
    });

    // 2. Enter registration number and trigger auto-fill
    await regInput.fill(row.regno);
    await regInput.press('Tab');

    const makeModel = page.locator('input[role="combobox"]');
    await expect(makeModel.nth(0), `Make not auto-filled for ${row.regno}`).toHaveValue(/.+/, { timeout: 30000 });
    await expect(makeModel.nth(1), `Model not auto-filled for ${row.regno}`).toHaveValue(/.+/, { timeout: 30000 });

    // 2b. Select vehicle category dropdown if present
    const vcField = page.getByRole('combobox', { name: /vehicle category/i });
    if (await vcField.count()) {
      if (!row.vehiclecategory) {
        throw new Error(`Vehicle Category is required, but Excel row ${row._excelRow} has no vehiclecategory value`);
      }
      await pickOption(page, 'vehicle category', row.vehiclecategory);
      await expect(page.getByText('Vehicle category is required')).toHaveCount(0);
    }

    // 2c. Select claim filed dropdown if present
    const claimField = page.getByRole('combobox', { name: /claim filed in previous policy/i });
    if (await claimField.count()) {
      if (!row.claimfiled) {
        throw new Error(`Claim filed is required, but Excel row ${row._excelRow} has no claimfiled value (Yes/No)`);
      }
      await pickOption(page, 'claim filed in previous policy', row.claimfiled);
      await expect(page.getByText('Please select if a claim was filed')).toHaveCount(0);
    }

    await continueBtn.click();

    // 3. Wait for owner step to load
    const viewQuotes = page.getByRole('button', { name: 'View Quotes' });
    try {
      await viewQuotes.waitFor({ state: 'visible', timeout: 15000 });
    } catch {
      const msgs = await page
        .locator('[role="alert"], .Mui-error, [class*="error"], [class*="helper"]')
        .allInnerTexts();
      throw new Error(
        `Owner step not reached after Continue. Page messages: ${JSON.stringify(msgs.filter(Boolean).slice(0, 10))}`
      );
    }

    // 4. Fill owner details
    await page.getByLabel('Full Name').fill(row.ownername);
    await page.getByLabel('Mobile Number').fill(row.mobile);
    if (row.email) {
      await page.getByLabel('Email (optional)').fill(row.email);
    }
    if (row.landmark) {
      await page.getByPlaceholder('Landmark, district, state').fill(row.landmark);
    }

    // 5. Click View Quotes and verify quotes listing page
    await viewQuotes.click();
    await page.waitForURL('**/motor-product-listing', { timeout: 60000 });
    await expect(page.getByRole('button', { name: 'Edit Details' })).toBeVisible({ timeout: 30000 });
  });
}
