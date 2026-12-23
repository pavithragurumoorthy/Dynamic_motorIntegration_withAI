import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { readRows } from '../utils/excel.js';
import { pickOption, resolveExpiry } from '../utils/helpers.js';
import {
  startErrorWatch,
  getSeenErrors,
  captureQuoteResult,
  recordFailure,
} from '../utils/quoteCapture.js';
import { getFlow, runInsurerFlow } from '../flows/index.js';

fs.mkdirSync('reports', { recursive: true });

const CATEGORY = process.env.CATEGORY || 'ALL';
const DATA_FILE = process.env.DATA_FILE || 'data/motor-data.xlsx';
const allRows = await readRows(DATA_FILE);
const useExcelProduct = CATEGORY.toLowerCase() === 'all';

// Terminal category filters rows by the Product column; ALL runs every row with its own Product
const rows = allRows.filter(
  (r) => useExcelProduct || !r.category || r.category.toLowerCase() === CATEGORY.toLowerCase()
);

if (!rows.length) {
  const products = [...new Set(allRows.map((r) => r.category || '(blank)'))].join(', ');
  throw new Error(`No rows to run for "${CATEGORY}" in ${DATA_FILE}. Product values found: ${products}`);
}

const clean = (arr) => arr.map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 25);

// Excel "Expiry Date" -> previous policy end date field (label differs by flow)
async function setPolicyExpiry(page, row) {
  const iso = resolveExpiry(row.expirydate);
  if (!iso) return; // blank: keep the date auto-filled from RC
  const re = /^(Previous Policy End Date|Policy Expiry Date)/i;
  const field = page.getByRole('textbox', { name: re }).or(page.getByLabel(re)).first();
  await field.waitFor({ state: 'visible', timeout: 15000 });
  await field.fill(iso);
  await field.press('Tab');
  await expect(field, `Policy end date did not accept ${iso}`).toHaveValue(iso);
  console.log(`[expiry] ${row.regno}: policy end date set to ${iso}`);
}

// Owner-step fields: by label; falls back to the old positional order (name, mobile, email, addr1, addr2, addr3, pincode)
async function fillOwner(page, label, value, fallbackIndex) {
  const byLabel = page.getByRole('textbox', { name: label });
  const target = (await byLabel.count())
    ? byLabel.first()
    : page.locator('input[type="text"]').nth(fallbackIndex);
  await target.fill(value);
}

const onlyInsurer = (process.env.INSURER || '').toLowerCase();
for (const row of rows.filter((r) => !onlyInsurer || (r.insurername || '').toLowerCase().includes(onlyInsurer))) {
  const category = useExcelProduct ? row.category : CATEGORY;
  const title = `Motor quote | ${category || '?'} | excel row ${row._excelRow} | ${row.regno}${
    row.insurername ? ' | ' + row.insurername : ''
  }`;

  test(title, async ({ page }) => {
    test.setTimeout(300_000);
    if (!category) throw new Error(`Product is blank for Excel row ${row._excelRow}`);

    const ctx = { category, excelRow: row._excelRow, regno: row.regno, insurer: row.insurername || '' };
    const continueBtn = page.getByRole('button', { name: 'Continue', exact: true });
    const quickReg = page.getByRole('textbox', { name: /Vehicle Registration Number/i }); // Two Wheeler style
    const formReg = page.getByPlaceholder('e.g. KA01AB1234'); // GCV style (vehicle details form)
    const viewQuotes = page.getByRole('button', { name: 'View Quotes' });

    // 1. Open motor page and choose category
    await page.goto('/motor-insurance-page');
    await page.getByRole('button', { name: new RegExp(`^${category}`, 'i') }).click();

    // 2. Detect which registration screen appeared
    const regScreen = () =>
      Promise.race([
        quickReg.waitFor({ state: 'visible', timeout: 5000 }).then(() => 'quick'),
        formReg.waitFor({ state: 'visible', timeout: 5000 }).then(() => 'form'),
      ]).catch(() => null);

    let flow = await regScreen();
    if (!flow && (await continueBtn.count())) {
      await continueBtn.click();
      flow = await regScreen();
    }
    if (!flow) {
      const headings = clean(await page.getByRole('heading').allInnerTexts());
      const buttons = clean(await page.getByRole('button').allInnerTexts());
      await page.screenshot({ path: `reports/${row.regno}-no-reg-field.png`, fullPage: true });
      throw new Error(
        `Registration number field not found after choosing "${category}". Headings: ${JSON.stringify(headings)} | Buttons: ${JSON.stringify(buttons)}`
      );
    }

    if (flow === 'quick') {
      // Two Wheeler: reg number -> View Plans -> owner step
      await quickReg.fill(row.regno);
      await quickReg.press('Tab');
      const viewPlans = page.getByRole('button', { name: 'View Plans' });
      const becomesEnabled = (ms) =>
        expect(viewPlans).toBeEnabled({ timeout: ms }).then(() => true, () => false);
      let planOk = await becomesEnabled(5000);
      if (!planOk) {
        // some React forms only react to real key presses
        await quickReg.clear();
        await quickReg.pressSequentially(row.regno, { delay: 80 });
        await quickReg.press('Tab');
        planOk = await becomesEnabled(10000);
      }
      if (!planOk) {
        const msgs = clean(
          await page.locator('.Mui-error, [role="alert"], .MuiFormHelperText-root').allInnerTexts()
        );
        await page.screenshot({ path: `reports/${row.regno}-view-plans-disabled.png`, fullPage: true });
        await recordFailure(page, ctx, 'VIEW_PLANS_DISABLED', msgs);
        throw new Error(
          `View Plans did not enable for ${row.regno} (reg number length ${row.regno.length}). Page messages: ${JSON.stringify(msgs)}`
        );
      }
      await startErrorWatch(page);
      await viewPlans.click();

      // Two Wheeler shows a vehicle-details step (auto-filled from RC) with its own Continue before the owner step
      const next = await Promise.race([
        viewQuotes.waitFor({ state: 'visible', timeout: 45000 }).then(() => 'owner'),
        continueBtn.waitFor({ state: 'visible', timeout: 45000 }).then(() => 'vehicle'),
      ]).catch(() => null);

      if (next === 'vehicle') {
        await expect(page.getByText(/Vehicle details fetched/i)).toBeVisible({ timeout: 30000 }).catch(() => {});
        await setPolicyExpiry(page, row);

        const vcField2 = page.getByRole('combobox', { name: /vehicle category/i });
        if (await vcField2.count()) {
          if (!row.vehiclecategory) {
            throw new Error(`Vehicle Category is required, but Excel row ${row._excelRow} has no Vehicle Category value`);
          }
          await pickOption(page, 'vehicle category', row.vehiclecategory);
        }

        const claimField2 = page.getByRole('combobox', { name: /claim filed in previous policy/i });
        if (await claimField2.count()) {
          if (!row.claimfiled) {
            throw new Error(`Claim filed is required, but Excel row ${row._excelRow} has no Claim Filed value (Yes/No)`);
          }
          await pickOption(page, 'claim filed in previous policy', row.claimfiled);
        }

        // NCB: only when the field is editable and Excel has a value (options look like "0%", "20%")
        const ncbField = page.getByRole('combobox', { name: /ncb|no.?claim/i });
        if ((await ncbField.count()) && (await ncbField.first().isEnabled()) && row.ncb !== '') {
          await pickOption(page, 'ncb|no.?claim', /%/.test(row.ncb) ? row.ncb : `${row.ncb}%`);
        }

        await startErrorWatch(page);
        await continueBtn.click();
      }
    } else {
      // GCV style: reg number -> auto-fill -> vehicle details form -> Continue
      await formReg.fill(row.regno);
      await formReg.press('Tab');

      const makeModel = page.locator('input[role="combobox"]');
      await expect(makeModel.nth(0), `Make not auto-filled for ${row.regno}`).toHaveValue(/.+/, { timeout: 30000 });
      await expect(makeModel.nth(1), `Model not auto-filled for ${row.regno}`).toHaveValue(/.+/, { timeout: 30000 });

      const vcField = page.getByRole('combobox', { name: /vehicle category/i });
      if (await vcField.count()) {
        if (!row.vehiclecategory) {
          throw new Error(`Vehicle Category is required, but Excel row ${row._excelRow} has no Vehicle Category value`);
        }
        await pickOption(page, 'vehicle category', row.vehiclecategory);
        await expect(page.getByText('Vehicle category is required')).toHaveCount(0);
      }

      const claimField = page.getByRole('combobox', { name: /claim filed in previous policy/i });
      if (await claimField.count()) {
        if (!row.claimfiled) {
          throw new Error(`Claim filed is required, but Excel row ${row._excelRow} has no Claim Filed value (Yes/No)`);
        }
        await pickOption(page, 'claim filed in previous policy', row.claimfiled);
        await expect(page.getByText('Please select if a claim was filed')).toHaveCount(0);
      }

      await setPolicyExpiry(page, row);
      await startErrorWatch(page);
      await continueBtn.click();
    }

    // 3. Owner step (save portal errors if we do not reach it)
    try {
      await viewQuotes.waitFor({ state: 'visible', timeout: 60000 });
    } catch {
      const errors = await getSeenErrors(page);
      const headings = clean(await page.getByRole('heading').allInnerTexts());
      const buttons = clean(await page.getByRole('button').allInnerTexts());
      const dialogs = clean(
        await page
          .locator('[role="dialog"], .MuiDialog-paper, .MuiSnackbar-root, .MuiFormHelperText-root, .Mui-error')
          .allInnerTexts()
      );
      await page.screenshot({ path: `reports/${row.regno}-owner-step-missing.png`, fullPage: true });
      await recordFailure(page, ctx, 'OWNER_STEP_NOT_REACHED', [...errors, ...dialogs]);
      throw new Error(
        `Owner step not reached. URL: ${page.url()} | Headings: ${JSON.stringify(headings)} | Buttons: ${JSON.stringify(buttons)} | Messages: ${JSON.stringify([...errors, ...dialogs])}`
      );
    }

    // 4. Owner details
    if (!row.ownername) throw new Error(`Name is required, but Excel row ${row._excelRow} has no Name value`);
    if (!row.mobile) throw new Error(`Mobile is required, but Excel row ${row._excelRow} has no Mobile value`);

    await fillOwner(page, /^Full Name/i, row.ownername, 0);
    await fillOwner(page, /^Mobile/i, row.mobile, 1);
    if (row.email) await fillOwner(page, /^Email/i, row.email, 2);
    if (row.address1) await fillOwner(page, /^Address Line 1/i, row.address1, 3);
    if (row.address2) await fillOwner(page, /^Address Line 2/i, row.address2, 4);
    const line3 = row.landmark || row.address3;
    if (line3) await fillOwner(page, /^Address Line 3/i, line3, 5);
    if (row.pincode) await fillOwner(page, /^Pincode/i, row.pincode, 6);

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
      description: `${outcome.status} | quoted ${outcome.quotes.length} | no-quote ${outcome.noQuote.length}${
        outcome.expected ? ` | ${outcome.expected.insurer}: ${outcome.expected.status}` : ''
      }`,
    });

    if (process.env.STRICT_QUOTES === '1') {
      expect(outcome.pageErrors, `Page errors on quotes page: ${JSON.stringify(outcome.pageErrors)}`).toEqual([]);
      expect(outcome.status, 'No quotes found on quotes page').toBe('QUOTES_FOUND');
      if (outcome.expected) {
        expect(
          outcome.expected.status,
          `Expected insurer ${outcome.expected.insurer} -> ${outcome.expected.status} ${outcome.expected.reason}`
        ).toBe('QUOTED');
      }
    }

    await page.screenshot({ path: `reports/${row.regno}-${row.insurername || 'quotes'}.png`, fullPage: true });

    // 7. Insurer-specific flow (one file per insurer in flows/): IDV change, covers, Buy Now
    if (row.insurername && process.env.QUOTE_ONLY !== '1') {
      await runInsurerFlow(page, ctx, row, getFlow(row.insurername), outcome);
    }
  });
}
