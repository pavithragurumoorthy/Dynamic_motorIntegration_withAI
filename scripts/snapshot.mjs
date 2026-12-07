import { chromium } from '@playwright/test';
import readline from 'node:readline/promises';
import fs from 'node:fs';
import path from 'node:path';

const startUrl = process.argv[2] || 'https://dynamicform.vizzainsurance.com';
const outDir = path.resolve('recon');
fs.mkdirSync(outDir, { recursive: true });

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

const browser = await chromium.launch({ headless: false });
const context = await browser.newContext({ viewport: { width: 1366, height: 800 } });
const page = await context.newPage();
await page.goto(startUrl, { waitUntil: 'domcontentloaded' });

const collectControls = async (frame) =>
  frame.evaluate(() => {
    const pick = (el) => ({
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type'),
      id: el.id || null,
      name: el.getAttribute('name'),
      placeholder: el.getAttribute('placeholder'),
      ariaLabel: el.getAttribute('aria-label'),
      role: el.getAttribute('role'),
      text: (el.innerText || el.value || '').trim().slice(0, 80),
      visible: !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length),
    });
    return [...document.querySelectorAll('input, select, textarea, button, a[href], [role="button"], [role="option"], [role="radio"], [role="checkbox"], [role="switch"]')]
      .map(pick)
      .filter((c) => c.visible);
  });

let step = 1;
console.log('\nBrowser la flow ku poi, ovvoru page la Enter press pannunga.');
console.log('Step name type pannalam (example: motor-home). "q" type panna exit.\n');

while (true) {
  const answer = (await rl.question(`[Step ${step}] snapshot name (Enter = auto, q = quit): `)).trim();
  if (answer.toLowerCase() === 'q') break;

  const name = `${String(step).padStart(2, '0')}-${answer || 'page'}`;
  try {
    await page.waitForLoadState('domcontentloaded');
    const aria = await page.locator('body').ariaSnapshot();
    const controls = [];
    for (const frame of page.frames()) {
      try {
        const items = await collectControls(frame);
        controls.push({ frameUrl: frame.url(), isMain: frame === page.mainFrame(), items });
      } catch {}
    }
    fs.writeFileSync(path.join(outDir, `${name}.aria.txt`), aria);
    fs.writeFileSync(
      path.join(outDir, `${name}.json`),
      JSON.stringify({ url: page.url(), title: await page.title(), frames: page.frames().length, controls }, null, 2)
    );
    await page.screenshot({ path: path.join(outDir, `${name}.png`), fullPage: true });
    console.log(`  saved -> recon/${name}.* | url: ${page.url()} | frames: ${page.frames().length}`);
    step++;
  } catch (err) {
    console.log('  snapshot failed:', err.message);
  }
}

await browser.close();
rl.close();