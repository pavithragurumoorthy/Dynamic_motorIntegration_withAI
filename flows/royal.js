import fs from 'node:fs';
import { test } from '@playwright/test';
import { makeFlow } from './base.js';
import { runRoyalProposal } from './royalProposal.js';
import { proposalData } from './proposalData.js';

// royal: common steps live in base.js; the proposal starts after Buy Now.
const flow = makeFlow({
  name: 'royal',
  key: 'royal',
});

const CSV = 'reports/royal-proposal.csv';
function record(ctx, status, premium, error) {
  const cell = (v) => `"${String(v ?? '').replace(/\s+/g, ' ').replace(/"/g, '""')}"`;
  fs.mkdirSync('reports', { recursive: true });
  if (!fs.existsSync(CSV)) fs.writeFileSync(CSV, 'time,excel_row,regno,proposal_status,proposal_premium,error\n');
  fs.appendFileSync(CSV, `${[new Date().toISOString(), ctx.excelRow, ctx.regno, status, premium, error].map(cell).join(',')}\n`);
}

// On failure, saves field names and messages (no typed values) so the form can be compared.
async function saveFields(page) {
  const fields = await page.locator('input,select,textarea,button,[role=combobox],[role=spinbutton],[role=alert],h5,h6,p.Mui-error').evaluateAll((els) => els.map((e) => ({
    tag: e.tagName.toLowerCase(), type: e.getAttribute('type'), role: e.getAttribute('role'), id: e.id, name: e.getAttribute('name'),
    aria: e.getAttribute('aria-label'), label: [...(e.labels || [])].map((l) => l.innerText).join(' '), disabled: e.disabled,
    text: /^(BUTTON|H5|H6|P)$/.test(e.tagName) || e.getAttribute('role') === 'alert' ? e.innerText : undefined,
  })));
  const file = `recon/royal-${(process.env.CATEGORY || 'all').toLowerCase().replace(/\W+/g, '-')}-fields.json`;
  fs.mkdirSync('recon', { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ path: new URL(page.url()).pathname, fields }, null, 1));
  console.log(`[flow:royal] form fields saved: ${file}`);
}

const baseBuyNow = flow.buyNow;
flow.buyNow = async (args) => {
  await baseBuyNow.call(flow, args);
  if (process.env.SKIP_PROPOSAL === '1') return;
  test.setTimeout(test.info().timeout + 3 * 60_000);
  try {
    const data = await proposalData({ regno: args.ctx.regno, insurer: 'royal', excelRow: args.ctx.excelRow });
    const r = await runRoyalProposal(args.page, data);
    args.log(`proposal reached: ${r.reached} | premium ₹${r.proposalPremium}`);
    test.info().annotations.push({ type: 'royal-proposal', description: `${r.reached} | premium ₹${r.proposalPremium}` });
    record(args.ctx, r.reached, r.proposalPremium, '');
  } catch (err) {
    record(args.ctx, 'FAILED', '', err.message.split('\n')[0]);
    await saveFields(args.page).catch(() => {});
    throw err;
  }
};

export default flow;
