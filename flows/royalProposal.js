// Royal Sundaram Two Wheeler proposal: KYC -> eKYC tab -> proposer details -> mobile OTP.
// Data comes from the Excel row. MANUAL=1 waits for a person in the eKYC tab, WAIT_OTP=1 waits for the OTP.
import fs from 'node:fs';
import { test, expect } from '@playwright/test';

const MIN = 60_000;
const log = (m) => console.log(`[flow:royal] ${m}`);
// A visible browser means a person can finish the eKYC tab. MANUAL=0 turns waiting off.
const manual = () => process.env.MANUAL === '1' || (process.env.MANUAL !== '0' && test.info().project.use.headless === false);
const input = (page, name) => page.locator(`input[name="${name}"]`);

async function fill(page, name, value) {
  if (!value) return;
  const want = String(value).trim();
  const box = input(page, name);
  let got = '';
  // Masked fields need real key presses. "Show" reveals the stored value so it can be checked.
  for (let attempt = 1; attempt <= 3; attempt++) {
    await box.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Delete');
    await box.pressSequentially(want, { delay: 40 });
    await page.keyboard.press('Tab');
    const label = await box.evaluate((e) => (e.labels?.[0]?.innerText || '').replace(/\*/g, '').trim());
    const show = page.getByRole('button', { name: `Show ${label}`, exact: true });
    if (label && await show.isVisible()) await show.click();
    await page.waitForTimeout(200);
    got = (await box.inputValue()).trim();
    if (got.toLowerCase() === want.toLowerCase()) return;
    log(`${name}: value did not stick, attempt ${attempt}`);
  }
  throw new Error(`${name}: page kept ${got.length} characters${got.includes('*') ? ' (masked)' : ''}, expected ${want.length}`);
}

// The date field is three spinbuttons; the hidden input holds yyyy-mm-dd.
async function setDate(page, group, name, value) {
  if (!value) return;
  const [day, month, year] = String(value).split('/');
  if (!/^\d{4}$/.test(year || '')) throw new Error(`${name}: date must be dd/mm/yyyy`);
  for (const [part, v] of [['day', day], ['month', month], ['year', year]]) {
    await page.getByRole('spinbutton', { name: `${part}, ${group}`, exact: true }).click();
    await page.keyboard.type(part === 'year' ? v : v.padStart(2, '0'), { delay: 40 });
  }
  await expect(page.locator(`input[type="date"][name="${name}"]`), `${group} not accepted`).toHaveValue(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`);
}

// With no value, picks the option only when the dropdown has exactly one.
async function choose(page, name, value, single = false) {
  if (!value && !single) return;
  const box = page.locator(`[id="mui-component-select-${name}"]`);
  if (value && (await box.innerText()).trim().toLowerCase() === value.toLowerCase()) return;
  await box.click();
  const options = page.getByRole('option');
  await options.first().waitFor({ timeout: 15_000 });
  const labels = (await options.allInnerTexts()).map((s) => s.trim());
  const i = value ? labels.findIndex((l) => l.toLowerCase() === value.toLowerCase()) : labels.findIndex((l) => l && !/^select/i.test(l));
  if (!value && i >= 0) log(`${name} empty in Excel: picked "${labels[i]}" from ${labels.length} option(s)`);
  if (i < 0) throw new Error(`${name}: "${value}" not in dropdown. Available: ${JSON.stringify(labels)}`);
  await options.nth(i).click();
  await expect(box).toHaveText(labels[i]);
}

async function messages(page) {
  const t = await page.locator('main [role="alert"], main .Mui-error:is(p)').allInnerTexts().catch(() => []);
  return t.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | ') || 'no message shown on the page';
}

async function kycStep(page, d) {
  await page.locator(`input[name="ownerType"]`).and(page.getByLabel(d.ownerType || 'Individual', { exact: true })).check();
  await fill(page, 'kycFirstName', d.firstName);
  await fill(page, 'kycLastName', d.lastName);
  await fill(page, 'panNumber', d.pan);
  await setDate(page, 'Date of Birth', 'kycDob', d.dob);
  if (d.gender) await page.locator('input[name="kycGender"]').and(page.getByLabel(d.gender, { exact: true })).check();
  await fill(page, 'kycMobile', d.mobile);
  await fill(page, 'kycEmailInput', d.email);

  const verify = page.getByRole('button', { name: 'Verify KYC & Continue' });
  const proposer = page.getByRole('heading', { name: 'Proposer Details' });
  const needsKyc = page.getByRole('button', { name: 'Open Royal Sundaram verification page' });
  let kycTab = null;
  page.on('popup', (p) => { kycTab = p; });

  await verify.click();
  const invalid = page.locator('main p.Mui-error');
  await proposer.or(needsKyc).or(invalid).first().waitFor({ timeout: 60_000 }).catch(() => {});
  if (!(await proposer.isVisible()) && !(await needsKyc.isVisible())) throw new Error(`KYC_FAILED: ${await messages(page)}`);
  if (await proposer.isVisible()) return log('KYC already verified, eKYC tab not needed');

  await expect.poll(() => Boolean(kycTab), { message: 'eKYC tab did not open', timeout: 15_000 }).toBe(true);
  await kycTab.waitForURL(/ekyc\.royalsundaram\.net|rsa-kyc-completed/, { timeout: 30_000, waitUntil: 'commit' });
  log(`eKYC tab opened: ${new URL(kycTab.url()).host}`);
  if (!manual()) throw new Error('KYC_MANUAL_REQUIRED: the portal opened the eKYC tab. Run with MANUAL=1 --headed and finish it by hand.');

  log('>>> Finish KYC in the Royal Sundaram tab. Waiting up to 10 minutes.');
  await kycTab.bringToFront();
  await Promise.race([
    kycTab.waitForURL(/rsa-kyc-completed/, { timeout: 10 * MIN, waitUntil: 'commit' }),
    kycTab.waitForEvent('close', { timeout: 10 * MIN }),
  ]);
  if (!kycTab.isClosed()) {
    await expect(kycTab.getByRole('heading', { name: 'KYC completed successfully' })).toBeVisible({ timeout: 30_000 });
    await kycTab.close();
  }
  log('eKYC tab finished, back to the proposal tab');
  await page.bringToFront();
  await verify.click();
  await proposer.waitFor({ timeout: 60_000 }).catch(async () => { throw new Error(`KYC_STILL_PENDING: ${await messages(page)}`); });
}

async function proposerStep(page, d) {
  await expect(input(page, 'kycVerifiedBadge')).toHaveValue(/KYC verified/);
  log('KYC verified');
  await choose(page, 'proposer.title', d.title);
  await choose(page, 'proposer.occupation', d.occupation);
  if (!d.ownAddress) await expect(input(page, 'address.address1')).not.toHaveValue('', { timeout: 8000 }).catch(() => {});
  for (const [name, value] of [['address.address1', d.address1], ['address.address2', d.address2], ['address.pincode', d.pincode]]) {
    if (!d.ownAddress && (await input(page, name).inputValue()).trim()) log(`${name}: portal value kept`);
    else await fill(page, name, value);
  }
  // The pincode lookup fills the state, then the city options are ready.
  if (await input(page, 'address.state').count()) await expect(input(page, 'address.state')).not.toHaveValue('', { timeout: 10_000 }).catch(() => {});
  await choose(page, 'address.city', d.city, true);
  if (await input(page, 'nominee.name').count()) {
    await fill(page, 'nominee.name', d.nomineeName);
    await setDate(page, 'Nominee DOB', 'nominee.dob', d.nomineeDob);
    await choose(page, 'nominee.relation', d.nomineeRelation);
  }
  await page.getByRole('button', { name: 'Next', exact: true }).click();
}

async function otpStep(page) {
  const dialog = page.getByRole('dialog', { name: 'Mobile OTP Verification' });
  await dialog.waitFor({ timeout: 30_000 }).catch(async () => { throw new Error(`OTP_NOT_SHOWN: ${await messages(page)}`); });
  log('mobile OTP dialog shown');
  if (process.env.WAIT_OTP !== '1') return false;
  log('>>> Enter the OTP in the browser and click Submit. Waiting up to 5 minutes.');
  await dialog.waitFor({ state: 'hidden', timeout: 5 * MIN });
  await page.getByRole('heading', { name: 'Proposer Details' }).waitFor({ state: 'hidden', timeout: 30_000 })
    .catch(async () => { throw new Error(`OTP_NOT_COMPLETED: ${await messages(page)}`); });
  return true;
}

export async function runRoyalProposal(page, d) {
  page.setDefaultTimeout(15_000);
  if (manual()) test.setTimeout(test.info().timeout + 17 * MIN);
  await input(page, 'kycFirstName').waitFor({ timeout: 30_000 });
  const readPremium = async () => (await page.locator('main').innerText()).match(/Premium\s*₹\s*([\d,.]+)/i)?.[1] ?? null;
  await expect.poll(readPremium, { timeout: 10_000 }).not.toBeNull().catch(() => {});
  const premium = await readPremium();
  log(`proposal premium: ₹${premium}`);
  await kycStep(page, d);
  await proposerStep(page, d);
  const passed = await otpStep(page);
  if (passed) {
    // Field names only, no values: used to build the Vehicle Details step.
    await page.waitForTimeout(3000);
    const fields = await page.locator('main').locator('input,select,textarea,button,[role=combobox],h5,h6').evaluateAll((els) => els.map((e) => ({
      tag: e.tagName.toLowerCase(), type: e.getAttribute('type'), role: e.getAttribute('role'), id: e.id, name: e.getAttribute('name'),
      label: [...(e.labels || [])].map((l) => l.innerText).join(' '), disabled: e.disabled, required: e.required,
      text: /^(BUTTON|H5|H6)$/.test(e.tagName) ? e.innerText : undefined,
    })));
    fs.mkdirSync('recon', { recursive: true });
    fs.writeFileSync('recon/royal-vehicle-step.json', JSON.stringify(fields, null, 1));
    log('OTP passed. Next step fields saved: recon/royal-vehicle-step.json');
  }
  return { proposalPremium: premium, reached: passed ? 'VEHICLE_DETAILS' : 'MOBILE_OTP' };
}
