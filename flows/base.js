import fs from 'node:fs';
import { recordResult } from '../utils/results.js';
import { redact } from '../ai/client.mjs';

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const digits = (s) => String(s ?? '').replace(/[^\d]/g, '');
const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const money = (m) => (m ? m[1].replace(/\s+/g, '') : '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const splitList = (s) => String(s || '').split(/[;\n]/).map((x) => x.trim()).filter(Boolean);

// Mark one insurer's quote card (= smallest block holding exactly one "Buy Now" button) so we can work inside it
async function tagCard(page, key) {
  return page.evaluate((k) => {
    const n = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    document.querySelectorAll('[data-qa-card]').forEach((e) => e.removeAttribute('data-qa-card'));
    const isBuy = (b) => /^\s*Buy Now\s*$/i.test(b.innerText || '');
    for (const b of [...document.querySelectorAll('button')].filter(isBuy)) {
      let card = b;
      while (card.parentElement) {
        const p = card.parentElement;
        const nBuy = [...p.querySelectorAll('button')].filter(isBuy).length;
        if (nBuy > 1 || (p.innerText || '').length > 1200) break;
        card = p;
      }
      if (n(card.innerText).includes(k)) {
        card.setAttribute('data-qa-card', '1');
        return true;
      }
    }
    return false;
  }, norm(key));
}

export async function getCard(page, key) {
  return (await tagCard(page, key)) ? page.locator('[data-qa-card="1"]') : null;
}

export async function readCard(card) {
  const flat = (await card.innerText())
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ');
  return {
    premium: money(flat.match(/Premium\s*(₹\s?[\d,]+)/i)),
    idv: money(flat.match(/IDV\s*\(Cover Value\)\s*(₹\s?[\d,]+)/i)),
    idvMin: money(flat.match(/Min:\s*(₹\s?[\d,]+)/i)),
    idvMax: money(flat.match(/Max:\s*(₹\s?[\d,]+)/i)),
  };
}

// poll the card until pred(reading) is true; null on timeout
async function waitForCard(card, pred, ms = 30000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    try {
      const r = await readCard(await card());
      if (pred(r)) return r;
    } catch {
      // card may re-render while updating
    }
    await sleep(500);
  }
  return null;
}

// wait until IDV/premium stop changing (the portal can update in two steps)
async function settleCard(card, quietMs = 3000, maxMs = 30000) {
  const start = Date.now();
  let lastSig = null;
  let lastChange = Date.now();
  let lastReading = null;
  while (Date.now() - start < maxMs) {
    let r = null;
    try {
      r = await readCard(await card());
    } catch {
      // card may re-render while updating
    }
    if (r) {
      lastReading = r;
      const sig = `${r.idv}|${r.premium}`;
      if (sig !== lastSig) {
        lastSig = sig;
        lastChange = Date.now();
      } else if (Date.now() - lastChange >= quietMs) {
        return r;
      }
    }
    await sleep(500);
  }
  if (!lastReading) throw new Error('Quote card could not be read');
  return lastReading;
}

// mimic a user dragging the slider thumb to the far end of the track
async function dragSliderToEdge(page, slider, side) {
  const root = slider.locator('xpath=ancestor::*[contains(@class,"MuiSlider-root")][1]');
  const rb = await root.boundingBox({ timeout: 3000 }).catch(() => null);
  const tb = await slider.boundingBox({ timeout: 3000 }).catch(() => null);
  if (!rb || !tb) throw new Error('Slider track not found for mouse drag');
  const y = tb.y + tb.height / 2;
  await page.mouse.move(tb.x + tb.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(side === 'right' ? rb.x + rb.width + 30 : rb.x - 30, y, { steps: 15 });
  await page.mouse.up();
}

// Tick a MUI checkbox robustly: wait for any open dropdown menu to close, click, then fall back to label / keyboard
async function tickCheckbox(page, box, label) {
  await page.getByRole('listbox').first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  await box.scrollIntoViewIfNeeded().catch(() => {});
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (await box.isChecked()) return;
    if (attempt === 1) {
      await box.click({ timeout: 5000 }).catch(() => {});
    } else if (attempt === 2) {
      await box.evaluate((el) => ((el.labels && el.labels[0]) || el.closest('label') || el).click());
    } else {
      await box.focus();
      await page.keyboard.press('Space');
    }
    await sleep(500);
  }
  if (await box.isChecked()) return;
  const top = await box
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return t ? `${t.tagName.toLowerCase()}.${String(t.className).slice(0, 80)}` : 'nothing';
    })
    .catch(() => 'unknown');
  await page.screenshot({ path: 'reports/addons-checkbox-failed.png', fullPage: true }).catch(() => {});
  throw new Error(`Cover "${label}" could not be ticked (element on top of it: ${top})`);
}

async function pickOptionByDigits(page, value) {
  const opts = page.getByRole('option');
  await opts.first().waitFor({ state: 'visible', timeout: 8000 });
  const texts = (await opts.allInnerTexts()).map(clean);
  const i = texts.findIndex((t) => digits(t) === digits(value));
  if (i < 0) throw new Error(`Option "${value}" not found. Available: ${JSON.stringify(texts)}`);
  await opts.nth(i).click();
  await page.getByRole('listbox').first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
}

// "PA Paid Driver=1|100000" -> { name: 'PA Paid Driver', values: ['1', '100000'] }
function parseCover(entry) {
  const i = entry.indexOf('=');
  const name = (i < 0 ? entry : entry.slice(0, i)).trim();
  const values = i < 0 ? [] : entry.slice(i + 1).split('|').map((s) => s.trim());
  return { name, values };
}

const COLUMNS = [
  'timestamp', 'insurer', 'regno', 'status',
  'initial_idv', 'initial_premium', 'requested_idv', 'updated_idv', 'updated_premium',
  'covers_requested', 'covers_applied', 'premium_after_covers', 'buy_now_url', 'warnings', 'error',
];

function writeCsv(flow, result) {
  fs.mkdirSync('reports', { recursive: true });
  const file = `reports/flow-${norm(flow.name)}.csv`;
  if (!fs.existsSync(file)) fs.writeFileSync(file, '\uFEFF' + COLUMNS.join(',') + '\n');
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  fs.appendFileSync(file, COLUMNS.map((c) => q(result[c])).join(',') + '\n');
}

// Steps every insurer shares. An insurer file overrides only what is different for that insurer.
// (IDV slider and the add-ons dialog were recorded on National; other insurers may need overrides.)
export const defaultFlow = {
  name: 'default',
  key: '',

  // IDV is changed with the slider inside the card; MAX/MIN or an amount
  async changeIdv({ page, card, row, log, before }) {
    const target = String(row.newidv).trim();
    const isMax = /^max/i.test(target);
    const isMin = /^min/i.test(target);
    const c = await card();
    const slider = c.getByRole('slider').first();
    await slider.waitFor({ state: 'visible', timeout: 10000 });
    await slider.scrollIntoViewIfNeeded();
    const info = await slider.evaluate((el) => ({
      min: Number(el.min ?? el.getAttribute('aria-valuemin')),
      max: Number(el.max ?? el.getAttribute('aria-valuemax')),
      step: Number(el.step) || 1,
      value: Number(el.value ?? el.getAttribute('aria-valuenow')),
    }));
    log(`slider: min ${info.min}, max ${info.max}, step ${info.step}, value ${info.value}`);

    let expected;
    await slider.focus();
    if (isMax) {
      expected = digits(before.idvMax);
      await slider.press('End');
    } else if (isMin) {
      expected = digits(before.idvMin);
      await slider.press('Home');
    } else {
      const want = Number(digits(target));
      if (!want) throw new Error(`New IDV "${target}" not understood. Use MAX, MIN or an amount`);
      const lo = Number(digits(before.idvMin));
      const hi = Number(digits(before.idvMax));
      if (want < lo || want > hi) throw new Error(`New IDV ${want} is outside the allowed range ${lo}-${hi}`);
      if (!Number.isFinite(info.min)) throw new Error('Slider range could not be read; use MAX or MIN');
      const steps = Math.round((want - info.min) / info.step);
      if (steps > 150) throw new Error(`Slider step is too fine (${steps} key presses); use MAX/MIN or record the Edit IDV flow`);
      expected = String(want);
      await slider.press('Home');
      for (let i = 0; i < steps; i++) await slider.press('ArrowRight');
    }
    log(`IDV slider moved (${target})`);

    const moved = await waitForCard(card, (r) => r.idv && r.idv !== before.idv, 15000);
    if (!moved) {
      if (digits(before.idv) === expected) {
        log('IDV already at the requested value, nothing to change');
        return { idv: before.idv, premium: before.premium, warning: 'IDV was already at the requested value' };
      }
      throw new Error('IDV did not change after moving the slider');
    }
    let done = await settleCard(card);

    if ((isMax || isMin) && digits(done.idv) !== expected) {
      const viaKeyboard = done;
      log(`keyboard left IDV at ${viaKeyboard.idv} (expected ${expected}); dragging the slider like a user`);
      await dragSliderToEdge(page, slider, isMax ? 'right' : 'left');
      done = await settleCard(card);
      if (digits(done.idv) !== expected) {
        throw new Error(
          `IDV is ${done.idv} after mouse drag (keyboard gave ${viaKeyboard.idv}), expected ${target.toUpperCase()} = ${expected}`
        );
      }
    }

    if (!done.premium || done.premium === before.premium) {
      throw new Error(`Premium did not update after IDV change (IDV is now ${done.idv}, premium still ${before.premium})`);
    }
    const warning =
      !isMax && !isMin && digits(done.idv) !== expected
        ? `requested IDV ${expected}, portal shows ${done.idv} (slider step rounding)`
        : '';
    return { idv: done.idv, premium: done.premium, warning };
  },

  // Covers button -> "Customize add-ons" dialog -> tick covers from Excel, fill their inputs -> Submit
  async selectCovers({ page, card, covers, log, before }) {
    const c = await card();
    await c.getByRole('button', { name: /^\s*Covers\s*$/i }).click();
    const dialog = page.getByRole('dialog', { name: /Customize add-ons/i });
    await dialog.waitFor({ state: 'visible', timeout: 15000 });

    const boxes = dialog.getByRole('checkbox');
    // the dialog opens first, its add-on list can load a moment later
    const waitStart = Date.now();
    while (Date.now() - waitStart < 20000 && (await boxes.count()) === 0) await sleep(500);
    const total = await boxes.count();
    if (!total) {
      const dialogText = clean(await dialog.innerText().catch(() => ''));
      await page.screenshot({ path: 'reports/addons-dialog-empty.png', fullPage: true }).catch(() => {});
      throw new Error(`Add-ons dialog has no checkboxes after 20s. Dialog text: ${JSON.stringify(dialogText.slice(0, 600))}`);
    }
    const labels = [];
    for (let i = 0; i < total; i++) {
      labels.push(
        await boxes.nth(i).evaluate((el) => {
          const lab = (el.labels && el.labels[0]) || el.closest('label');
          const t = (lab ? lab.innerText : '') || el.getAttribute('aria-label') || '';
          return t.split('\n')[0].trim();
        })
      );
    }
    if (labels.every((l) => !l)) {
      throw new Error(`Add-ons checkboxes found (${total}) but their names could not be read`);
    }

    const applied = [];
    for (const entry of covers) {
      const { name, values } = parseCover(entry);
      const key = norm(name);
      let idx = labels.findIndex((l) => norm(l) === key);
      if (idx < 0) {
        const hits = labels.map((l, i) => (key && norm(l).includes(key) ? i : -1)).filter((i) => i >= 0);
        if (hits.length === 1) idx = hits[0];
      }
      if (idx < 0) throw new Error(`Cover "${name}" not found in the add-ons dialog. Available: ${JSON.stringify(labels)}`);

      const box = boxes.nth(idx);
      await tickCheckbox(page, box, labels[idx]);

      // this cover's inputs = the fields that follow its checkbox in the dialog, up to the next checkbox
      if (values.length) {
        const tagFields = (el) => {
          const dlg = el.closest('[role="dialog"]') || document;
          document.querySelectorAll('[data-qa-field]').forEach((e) => e.removeAttribute('data-qa-field'));
          const all = [
            ...dlg.querySelectorAll(
              'input[type="checkbox"], input[type="number"], input[role="spinbutton"], input[inputmode="numeric"], input[inputmode="decimal"], [role="spinbutton"], [role="combobox"]'
            ),
          ];
          const i = all.indexOf(el);
          if (i < 0) return -1;
          let n = 0;
          for (let k = i + 1; k < all.length; k++) {
            if (all[k].matches('input[type="checkbox"]')) break;
            all[k].setAttribute('data-qa-field', String(n++));
          }
          return n;
        };
        let found = 0;
        const t0 = Date.now();
        while (Date.now() - t0 < 8000) {
          found = await box.evaluate(tagFields);
          if (found >= values.length) break;
          await sleep(300);
        }
        if (found < values.length) {
          await page.screenshot({ path: 'reports/addons-dialog-field-missing.png', fullPage: true }).catch(() => {});
          throw new Error(
            `Cover "${labels[idx]}" has ${found} input(s) after its checkbox, but ${values.length} value(s) were given (${values.join(' | ')})`
          );
        }
        for (let k = 0; k < values.length; k++) {
          if (values[k] === '') continue;
          const f = page.locator(`[data-qa-field="${k}"]`).first();
          await f.waitFor({ state: 'visible', timeout: 8000 });
          const isNumber = await f.evaluate((el) => el.tagName === 'INPUT' && el.getAttribute('role') !== 'combobox');
          if (isNumber) {
            await f.fill(String(values[k]).replace(/[^\d.]/g, ''));
          } else {
            await f.click();
            await pickOptionByDigits(page, values[k]);
          }
        }
      }
      applied.push(labels[idx] + (values.length ? ` (${values.join(' | ')})` : ''));
    }

    // record any failing API call made by Submit (the portal showed only "Unprocessable Entity")
    const failedCalls = [];
    const onResponse = async (resp) => {
      if (resp.status() < 400) return;
      try {
        const req = resp.request();
        failedCalls.push({
          status: resp.status(),
          method: req.method(),
          url: resp.url().split('?')[0],
          request: redact(clean(String(req.postData() || ''))).slice(0, 900),
          response: redact(clean(await resp.text().catch(() => ''))).slice(0, 700),
        });
      } catch {
        // ignore
      }
    };
    page.on('response', onResponse);
    let closed = false;
    try {
      await dialog.getByRole('button', { name: 'Submit' }).click();
      closed = await dialog.waitFor({ state: 'hidden', timeout: 20000 }).then(() => true, () => false);
      if (!closed) await sleep(1000); // let the failing response finish
    } finally {
      page.off('response', onResponse);
    }
    if (!closed) {
      const errs = (await dialog.locator('.Mui-error, [role="alert"], .MuiFormHelperText-root').allInnerTexts())
        .map(clean)
        .filter(Boolean);
      await page.screenshot({ path: 'reports/addons-dialog-after-submit.png', fullPage: true }).catch(() => {});
      throw new Error(
        `Add-ons dialog did not close after Submit. Messages: ${JSON.stringify(errs)} | Failed API calls: ${JSON.stringify(failedCalls.slice(0, 3))}`
      );
    }

    const done = await waitForCard(card, (r) => r.premium && r.premium !== before.premium, 30000);
    if (!done) {
      const now = await readCard(await card());
      log(`warning: premium did not change after covers (${now.premium})`);
      return { applied, premium: now.premium, warning: 'premium did not change after covers' };
    }
    return { applied, premium: done.premium };
  },

  async buyNow({ page, card, log, result, ctx }) {
    const urlBefore = page.url();
    const c = await card();
    await c.getByRole('button', { name: /^\s*Buy Now\s*$/i }).click();
    const moved = await Promise.race([
      page.waitForURL((u) => u.href !== urlBefore, { timeout: 30000 }).then(() => true),
      page.getByRole('dialog').first().waitFor({ state: 'visible', timeout: 30000 }).then(() => true),
    ]).catch(() => false);
    if (!moved) throw new Error('Buy Now was clicked but nothing changed (no new page, no dialog)');
    result.buy_now_url = page.url();
    await page
      .screenshot({ path: `reports/${ctx.regno}-${norm(ctx.insurer)}-after-buy-now.png`, fullPage: true })
      .catch(() => {});
    log(`Buy Now -> ${page.url()}`);
  },
};

export const makeFlow = (overrides) => ({ ...defaultFlow, ...overrides });

export async function runInsurerFlow(page, ctx, row, flow, quoteOutcome) {
  const log = (m) => console.log(`[flow:${flow.name}] ${m}`);
  const warnings = [];
  const result = {
    timestamp: new Date().toISOString(),
    insurer: flow.name,
    regno: ctx.regno,
    status: 'STARTED',
    requested_idv: row.newidv || '',
    covers_requested: splitList(row.covers).join('; '),
    error: '',
  };

  const card = async () => {
    const c = await getCard(page, flow.key);
    if (!c) throw new Error(`Quote card for "${flow.name}" not found on the quotes page`);
    return c;
  };

  try {
    const exp = quoteOutcome && quoteOutcome.expected;
    if (exp && exp.status !== 'QUOTED') {
      throw new Error(`${flow.name} gave no quote (${exp.status}${exp.reason ? ': ' + exp.reason : ''})`);
    }

    let current = await readCard(await card());
    result.initial_idv = current.idv;
    result.initial_premium = current.premium;
    log(`quote: IDV ${current.idv} (min ${current.idvMin}, max ${current.idvMax}) | premium ${current.premium}`);

    if (row.newidv) {
      const r = await flow.changeIdv({ flow, page, card, row, log, before: current });
      result.updated_idv = r.idv;
      result.updated_premium = r.premium;
      if (r.warning) warnings.push(r.warning);
      log(`after IDV change: IDV ${r.idv} | premium ${r.premium}`);
      current = { ...current, idv: r.idv, premium: r.premium };
    }

    const covers = splitList(row.covers);
    if (covers.length) {
      const r = await flow.selectCovers({ flow, page, card, row, covers, log, before: current });
      result.covers_applied = (r.applied || []).join('; ');
      result.premium_after_covers = r.premium;
      if (r.warning) warnings.push(r.warning);
      log(`after covers: premium ${r.premium} | applied: ${result.covers_applied}`);
    }

    await flow.buyNow({ flow, page, card, row, log, result, ctx });
    result.status = 'BUY_NOW_CLICKED';
    return result;
  } catch (err) {
    result.status = 'FAILED';
    result.error = err.message;
    await page.screenshot({ path: `reports/${ctx.regno}-${norm(flow.name)}-flow-failed.png`, fullPage: true }).catch(() => {});
    throw err;
  } finally {
    result.warnings = warnings.join('; ');
    writeCsv(flow, result);
    recordResult(ctx.excelRow, { flow: { ...result } });
  }
}
