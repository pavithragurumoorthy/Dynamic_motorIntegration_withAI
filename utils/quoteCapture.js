import fs from 'node:fs';
import path from 'node:path';
import { recordResult } from './results.js';
import { redact } from '../ai/client.mjs';

const OUT = 'reports';
const DETAILS = path.join(OUT, 'quote-details');
const CSV = path.join(OUT, 'quote-results.csv');
const ERROR_SELECTOR = '[role="alert"], .MuiAlert-message, .MuiSnackbarContent-message, .Mui-error';
const PLAN = /\b(Comprehensive|Third Party|Own Damage|Standalone)\b/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const money = (m) => (m ? m[1].replace(/\s+/g, '') : '');
const digits = (s) => Number(String(s || '').replace(/[^\d]/g, '')) || 0;

// Install BEFORE clicking: records error text even if a toast disappears quickly
export async function startErrorWatch(page) {
  // keep a record of failing API calls (status >= 400): the portal only shows text like "Unprocessable Entity"
  if (!page.__qaFailedCalls) {
    page.__qaFailedCalls = [];
    page.on('response', async (resp) => {
      try {
        if (resp.status() < 400) return;
        const url = resp.url();
        if (/google|gstatic|recaptcha|analytics|doubleclick|facebook|favicon/i.test(url)) return;
        const req = resp.request();
        const squash = (t) => String(t || '').replace(/\s+/g, ' ');
        page.__qaFailedCalls.push({
          status: resp.status(),
          method: req.method(),
          url: url.split('?')[0],
          request: redact(squash(req.postData())).slice(0, 1500),
          response: redact(squash(await resp.text().catch(() => ''))).slice(0, 800),
        });
      } catch {
        // ignore
      }
    });
  }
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
    return [];
  }
}

async function counts(page) {
  return page.evaluate(() => {
    const btns = [...document.querySelectorAll('button')];
    return {
      buy: btns.filter((b) => /^\s*Buy Now\s*$/i.test(b.innerText || '')).length,
      noq: document.querySelectorAll('button[aria-label^="Why no quote"]').length,
      len: document.body.innerText.length,
      found: (() => {
        const m = document.body.innerText.match(/(\d+)\s+plans?\s+found/i);
        return m ? Number(m[1]) : null;
      })(),
      loading: !!document.querySelector('[role="progressbar"]'),
    };
  });
}

// Wait until quotes stop changing (some insurers answer late)
async function waitForQuotesToSettle(page, maxMs = 120_000, stableFor = 5) {
  let last = '';
  let stable = 0;
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const c = await counts(page);
    const sig = `${c.buy}|${c.noq}|${c.len}`;
    const hasContent = c.buy + c.noq > 0;
    stable = sig === last && hasContent ? stable + 1 : 0;
    last = sig;
    const allIn = c.found === null || c.buy + c.noq >= c.found;
    if (stable >= stableFor && !c.loading && allIn) return true;
    await sleep(1000);
  }
  return false;
}

function parseCard(raw) {
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  const flat = lines.join(' ');
  let insurer = '';
  const i = lines.findIndex((l) => PLAN.test(l));
  if (i >= 0) {
    const prefix = lines[i].split(PLAN)[0].trim();
    insurer = prefix || lines[i - 1] || '';
  }
  return {
    insurer,
    premium: money(flat.match(/Premium\s*(₹\s?[\d,]+)/i)),
    idv: money(flat.match(/IDV\s*\(Cover Value\)\s*(₹\s?[\d,]+)/i)),
    od: money(flat.match(/OD:\s*(₹\s?[\d,]+)/i)),
    tp: money(flat.match(/TP:\s*(₹\s?[\d,]+)/i)),
    text: flat.slice(0, 300),
  };
}

// One quote card = smallest container that holds exactly one "Buy Now" button
async function collectQuotes(page) {
  const cards = await page.evaluate(() => {
    const isBuy = (b) => /^\s*Buy Now\s*$/i.test(b.innerText || '');
    return [...document.querySelectorAll('button')].filter(isBuy).map((b) => {
      let card = b;
      while (card.parentElement) {
        const p = card.parentElement;
        const nBuy = [...p.querySelectorAll('button')].filter(isBuy).length;
        if (nBuy > 1 || (p.innerText || '').length > 1200) break;
        card = p;
      }
      return card.innerText || '';
    });
  });
  return cards.map(parseCard);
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

function expectedStatus(insurer, quotes, noQuote) {
  if (!insurer) return null;
  const key = insurer.toLowerCase();
  const q = quotes.find((x) => x.text.toLowerCase().includes(key));
  if (q) return { insurer, status: 'QUOTED', premium: q.premium, idv: q.idv, reason: '' };
  const n = noQuote.find((x) => x.insurer.toLowerCase().includes(key));
  if (n) return { insurer, status: 'NO_QUOTE', premium: '', reason: n.reason };
  return { insurer, status: 'NOT_ON_PAGE', premium: '', reason: '' };
}

const csvQ = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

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

  {
    // one merged record per Excel row, read later by the Excel reporter
    const e = outcome.expected || {};
    recordResult(ctx.excelRow, {
      run_time: stamp,
      category: ctx.category,
      regno: ctx.regno,
      insurer: ctx.insurer || '',
      quote_status: e.status || outcome.status,
      quote_premium: e.premium || '',
      quote_idv: e.idv || '',
      quote_reason: e.reason || '',
      quoted_count: (outcome.quotes || []).length,
      no_quote_count: (outcome.noQuote || []).length,
      plans_found: outcome.plansFound ?? '',
      anomalies: (outcome.anomalies || []).join('; '),
      page_errors: (outcome.pageErrors || []).join(' | '),
      all_quotes: [
        ...(outcome.quotes || []).map((q) => ({ insurer: q.insurer, status: 'QUOTED', premium: q.premium, idv: q.idv, reason: '' })),
        ...(outcome.noQuote || []).map((x) => ({ insurer: x.insurer, status: 'NO_QUOTE', premium: '', idv: '', reason: x.reason || '' })),
      ],
    });
  }

  const columns = [
    'timestamp', 'category', 'excel_row', 'regno',
    'expected_insurer', 'expected_status', 'expected_premium', 'expected_reason',
    'status', 'quoted_count', 'no_quote_count', 'plans_found',
    'quoted_insurers', 'no_quote_insurers', 'anomalies', 'page_errors', 'details_file',
  ];
  if (!fs.existsSync(CSV)) fs.writeFileSync(CSV, '\uFEFF' + columns.join(',') + '\n');

  const e = outcome.expected || {};
  const line = [
    stamp,
    ctx.category,
    ctx.excelRow,
    ctx.regno,
    e.insurer ?? '',
    e.status ?? '',
    e.premium ?? '',
    e.reason ?? '',
    outcome.status,
    (outcome.quotes || []).length,
    (outcome.noQuote || []).length,
    outcome.plansFound ?? '',
    (outcome.quotes || []).map((q) => `${q.insurer || '?'} ${q.premium}`.trim()).join('; '),
    (outcome.noQuote || []).map((x) => x.insurer).join('; '),
    (outcome.anomalies || []).join('; '),
    (outcome.pageErrors || []).join(' | '),
    detailsFile,
  ]
    .map(csvQ)
    .join(',');
  fs.appendFileSync(CSV, line + '\n');
}

export async function captureQuoteResult(page, ctx) {
  await waitForQuotesToSettle(page);
  const pageErrors = await getSeenErrors(page);
  const quotes = await collectQuotes(page);
  const noQuote = await collectNoQuote(page);
  const bodyText = await page.evaluate(() => document.body.innerText);
  const pf = bodyText.match(/(\d+)\s+plans?\s+found/i);
  const plansFound = pf ? Number(pf[1]) : null;

  const anomalies = [];
  for (const q of quotes) {
    if (q.idv && digits(q.idv) === 0) anomalies.push(`IDV_ZERO:${q.insurer || '?'}`);
    if (!q.premium) anomalies.push(`NO_PREMIUM:${q.insurer || '?'}`);
  }
  if (plansFound !== null && plansFound !== quotes.length + noQuote.length) {
    anomalies.push(`COUNT_MISMATCH:found=${plansFound},seen=${quotes.length + noQuote.length}`);
  }

  const outcome = {
    status: quotes.length ? 'QUOTES_FOUND' : 'NO_QUOTES',
    pageErrors,
    quotes,
    noQuote,
    plansFound,
    anomalies,
    expected: expectedStatus(ctx.insurer, quotes, noQuote),
    failedCalls: (page.__qaFailedCalls || []).slice(0, 10),
  };
  await save(page, ctx, outcome);
  for (const fc of outcome.failedCalls) {
    console.log(`[api] ${fc.status} ${fc.method} ${fc.url} | ${fc.response.slice(0, 300)}`);
  }

  console.log(
    `[quotes] ${ctx.regno}: ${outcome.status} | quoted: ${quotes.length} | no-quote: ${noQuote.length} | plans found: ${plansFound ?? '?'} | anomalies: ${anomalies.join('; ') || 'none'} | page errors: ${pageErrors.join(' | ') || 'none'}`
  );
  if (outcome.expected) {
    const e = outcome.expected;
    console.log(`[insurer] ${e.insurer}: ${e.status}${e.premium ? ' ' + e.premium : ''}${e.reason ? ' | ' + e.reason : ''}`);
  }
  return outcome;
}

export async function recordFailure(page, ctx, status, pageErrors) {
  const outcome = { status, pageErrors, quotes: [], noQuote: [], plansFound: null, anomalies: [], expected: null };
  await save(page, ctx, outcome);
  console.log(`[quotes] ${ctx.regno}: ${status} | page errors: ${pageErrors.length ? pageErrors.join(' | ') : 'none'}`);
  return outcome;
}
