// Manual recorder for every tab, popup and iframe. Label + Enter = snapshot, q + Enter = finish.
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import readline from 'node:readline';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || `--${k}=${d}`).slice(k.length + 3);
const slug = (s) => s.replace(/[^\w-]+/g, '-').slice(0, 50) || 'step';
const dir = `recon/${slug(arg('name', 'flow'))}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
fs.mkdirSync(dir, { recursive: true });

// Masking is best-effort: use test data only.
const RULES = [
  [/[A-Za-z0-9+/=]{200,}/g, '<blob>'],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>'],
  [/(?<!\d)\d{4}[ -]?\d{4}[ -]?\d{4}(?!\d)/g, '<aadhaar>'],
  [/(?<!\d)[6-9]\d{9}(?!\d)/g, '<mobile>'],
  [/\b[A-Z]{5}\d{4}[A-Z]\b/g, '<pan>'],
  [/\b[A-Z]{2}[ -]?\d{1,2}[ -]?[A-Z]{1,3}[ -]?\d{1,4}\b/g, '<regno>'],
];
const mask = (s) => RULES.reduce((t, [re, to]) => t.replace(re, to), String(s ?? ''));
const KEY = /mobile|phone|mail|aadha|pan_?n|dob|birth|address|pin_?code|chassis|engine_?n|reg.*n(o|um)|vehicle_?n|token|captcha|otp|(first|last|full|owner|customer|proposer|nominee|father)_?name/i;
const maskObj = (v, k = '') => {
  if (Array.isArray(v)) return v.map((x) => maskObj(x, k));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([a, b]) => [a, maskObj(b, a)]));
  if (v !== null && v !== '' && typeof v !== 'boolean' && KEY.test(k)) return `<masked len=${String(v).length}>`;
  return typeof v === 'string' ? mask(v) : v;
};
const body = (t) => { try { return maskObj(JSON.parse(t)); } catch { return /form-data; name=/.test(t || '') ? '<multipart form>' : mask(t).slice(0, 2000); } };
const link = (u) => mask(u.replace(/\?.*$/s, '?<query>'));
const save = (f, d) => fs.writeFileSync(`${dir}/${f}`, JSON.stringify(d, null, 2));

const readPage = () => [...document.querySelectorAll('input,select,textarea,button,a[href],[role=button],[role=combobox],[role=option],[role=checkbox],[role=radio],[role=tab]')].slice(0, 500).map((e) => {
  const field = /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName);
  const at = (n) => e.getAttribute(n) || undefined;
  return {
    tag: e.tagName.toLowerCase(), type: at('type'), role: at('role'), id: e.id || undefined, name: at('name'),
    testId: at('data-testid'), ariaLabel: at('aria-label'), placeholder: at('placeholder'), accept: at('accept'),
    label: field ? [...(e.labels || [])].map((l) => l.innerText.trim()).join(' ') || undefined : undefined,
    text: field ? undefined : (e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    options: e.tagName === 'SELECT' ? [...e.options].slice(0, 60).map((o) => o.text) : undefined,
    checked: /^(checkbox|radio)$/.test(e.type) ? e.checked : undefined,
    required: e.required || undefined, disabled: e.disabled || undefined, visible: e.getClientRects().length > 0,
  };
});

const tabs = new Map(), events = [], failed = [];
let n = 0, done = false;
const log = (type, d) => { events.push({ t: new Date().toISOString(), type, ...d }); save('events.json', events); };
async function snap(page, label) {
  if (page.isClosed()) return;
  const frames = [];
  for (const f of page.frames()) {
    const x = { url: link(f.url()) };
    try {
      x.aria = mask(await f.locator('body').ariaSnapshot({ timeout: 4000 })).replace(/^(\s*- (?:textbox|searchbox|spinbutton)[^\n]*?):\s.*$/gm, '$1: <value>');
      x.elements = (await f.evaluate(readPage)).map((e) => JSON.parse(mask(JSON.stringify(e))));
    } catch (e) { x.error = mask(e.message).slice(0, 200); }
    frames.push(x);
  }
  const file = `${String(++n).padStart(2, '0')}-tab${tabs.get(page)}-${slug(label)}.json`;
  save(file, { tab: tabs.get(page), label, url: link(page.url()), frames });
  log('snapshot', { file });
  console.log(`  saved ${file}`);
}

const browser = await chromium.launch({ headless: false });
const context = await browser.newContext({ viewport: null });
context.on('page', (page) => {
  const id = tabs.size + 1;
  let timer;
  tabs.set(page, id);
  console.log(`[tab ${id}] opened`);
  log('tab-opened', { tab: id });
  page.on('framenavigated', (f) => {
    log('navigate', { tab: id, main: f === page.mainFrame(), url: link(f.url()) });
    clearTimeout(timer);
    if (f.url() !== 'about:blank') timer = setTimeout(() => !done && snap(page, 'auto').catch(() => {}), 2000);
  });
  page.on('close', () => { clearTimeout(timer); console.log(`[tab ${id}] closed`); log('tab-closed', { tab: id }); });
});
context.on('response', async (r) => {
  const q = r.request();
  if (!['xhr', 'fetch'].includes(q.resourceType())) return;
  const call = { method: q.method(), status: r.status(), url: link(q.url()) };
  log('api', call);
  if (r.status() < 400) return;
  console.log(`  [api ${call.status}] ${call.url}`);
  const response = body(await r.text().catch(() => ''));
  failed.push({ ...call, request: body(q.postData()), response });
  save('failed-calls.json', failed);
});

async function finish() {
  if (done) return;
  done = true;
  for (const p of tabs.keys()) await snap(p, 'final').catch(() => {});
  await browser.close().catch(() => {});
  console.log(`\nTabs: ${tabs.size}  Snapshots: ${n}  Failed API calls: ${failed.length}\nFolder: ${dir}`);
  process.exit(0);
}
browser.on('disconnected', finish);
process.on('SIGINT', finish);

const first = await context.newPage();
await first.goto(arg('url', 'https://dynamicform.vizzainsurance.com'), { waitUntil: 'domcontentloaded' }).catch((e) => console.log(mask(e.message)));
console.log('\nLabel + Enter = snapshot, q + Enter = finish\n');
let queue = Promise.resolve();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const label = line.trim();
  queue = queue.then(async () => {
    if (label === 'q') return finish();
    for (const p of tabs.keys()) await snap(p, label || 'manual').catch((e) => console.log(mask(e.message)));
  });
});
