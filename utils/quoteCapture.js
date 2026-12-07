import fs from 'node:fs';
import path from 'node:path';

const OUT = 'reports';
const DETAILS = path.join(OUT, 'quote-details');
const CSV = path.join(OUT, 'quote-results.csv');
const ERROR_SELECTOR = '[role="alert"], .MuiAlert-message, .MuiSnackbarContent-message, .Mui-error';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Install BEFORE clicking View Quotes: records error text even if a toast disappears quickly
export async function startErrorWatch(page) {
  await page.evaluate((sel) => {
    window.__seenErrors = new Set();
    const scan = () =>
      document.querySelectorAll(sel).forEach((el) => {
        const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
        if (t) window.__seenErrors.add(t);
      });
    new MutationObserver(scan).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    scan();
  }, ERROR_SELECTOR);
}

export async function getSeenErrors(page) {
  try {
    return await page.evaluate((sel) => {
      const out = new Set(window.__seenErrors || []);
      document.querySelectorAll(sel).forEach((el) => {
        const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
        if (t) out.add(t);
      });
      return [...out].slice(0, 15);
    }, ERROR_SELECTOR);
  } catch {
    return []; // page may already be closed
  }
}

// Wait until the quotes page stops changing (and no spinner is visible)
async function waitForQuotesToSettle(page, maxMs = 45_000, stableFor = 3) {
  let last = '';
  let stable = 0;
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const state = await page.evaluate(() => ({
      sig:
        document.body.innerText.length +
        '|' +
        document.querySelectorAll('button[aria-label^="Why no quote"]').length,
      loading: !!document.querySelector('[role="progressbar"]'),
    }));
    stable = state.sig === last ? stable + 1 : 0;
    last = state.sig;
    if (stable >= stableFor && !state.loading) return true;
    await sleep(1000);
  }
  return false;
}

async function collectNoQuote(page) {
  const buttons = page.locator('button[aria-label^="Why no quote from"]');
  const n = await buttons.count();
  const result = [];
  for (let i = 0; i < n; i++) {
    const btn = buttons.nth(i);
    const label = (await btn.getAttribute('aria-label')) || '';
    const insurer = label.replace(/^Why no quote from\s*/i, '').trim();
    let reason = '';
    try {
      await btn.click({ timeout: 3000 });
      const pop = page
        .locator('[role="tooltip"], [role="dialog"], .MuiPopover-paper, .MuiTooltip-tooltip')
        .last();
      await pop.waitFor({ state: 'visible', timeout: 2000 });
      reason = (await pop.innerText()).replace(/\s+/g, ' ').trim().slice(0, 300);
      await page.keyboard.press('Escape');
    } catch {
      // reason capture is best-effort
    }
    result.push({ insurer, reason });
  }
  return result;
}

async function save(page, ctx, outcome) {
  fs.mkdirSync(DETAILS, { recursive: true });
  const stamp = new Date().toISOString();
  const base = `${ctx.regno}-row${ctx.excelRow}`;

  let ariaFile = '';
  try {
    ariaFile = path.join(DETAILS, `${base}.aria.txt`);
    fs.writeFileSync(ariaFile, await page.locator('body').ariaSnapshot());
  } catch {
    ariaFile = '';
  }

  const detailsFile = path.join(DETAILS, `${base}.json`);
  fs.writeFileSync(
    detailsFile,
    JSON.stringify({ timestamp: stamp, ...ctx, ...outcome, url: page.url(), ariaFile }, null, 2)
  );

  const header =
    '\uFEFFtimestamp,category,excel_row,regno,status,no_quote_insurers,page_errors,price_hints,details_file\n';
  if (!fs.existsSync(CSV)) fs.writeFileSync(CSV, header);
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const line = [
    stamp,
    ctx.category,
    ctx.excelRow,
    ctx.regno,
    outcome.status,
    (outcome.noQuote || []).map((x) => x.insurer).join('; '),
    (outcome.pageErrors || []).join(' | '),
    (outcome.priceHints || []).join(' '),
    detailsFile,
  ]
    .map(q)
    .join(',');
  fs.appendFileSync(CSV, line + '\n');
}

export async function captureQuoteResult(page, ctx) {
  await waitForQuotesToSettle(page);
  const pageErrors = await getSeenErrors(page);
  const noQuote = await collectNoQuote(page);
  const text = await page.evaluate(() => document.body.innerText);
  const priceHints = [...new Set(text.match(/₹\s?[\d,]+(?:\.\d+)?/g) || [])]
    .filter((p) => Number(p.replace(/[^\d.]/g, '')) > 0)
    .slice(0, 10);

  const outcome = {
    status: priceHints.length ? 'QUOTES_FOUND' : 'NO_QUOTES',
    pageErrors,
    noQuote,
    priceHints,
  };
  await save(page, ctx, outcome);
  console.log(
    `[quotes] ${ctx.regno}: ${outcome.status} | no-quote insurers: ${noQuote.length} | page errors: ${
      pageErrors.length ? pageErrors.join(' | ') : 'none'
    }`
  );
  return outcome;
}

export async function recordFailure(page, ctx, status, pageErrors) {
  const outcome = { status, pageErrors, noQuote: [], priceHints: [] };
  await save(page, ctx, outcome);
  console.log(
    `[quotes] ${ctx.regno}: ${status} | page errors: ${pageErrors.length ? pageErrors.join(' | ') : 'none'}`
  );
  return outcome;
}