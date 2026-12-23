import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

export { runInsurerFlow } from './base.js';

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const dir = path.dirname(fileURLToPath(import.meta.url));

// every flows/<insurer>.js (except base/index) registers itself through its default export
const flows = [];
for (const f of fs.readdirSync(dir).sort()) {
  if (!f.endsWith('.js') || f === 'base.js' || f === 'index.js') continue;
  const mod = await import(pathToFileURL(path.join(dir, f)).href);
  if (mod.default && mod.default.key) flows.push(mod.default);
}

export function getFlow(insurerName) {
  const n = norm(insurerName);
  const hit = flows.find((f) => n.includes(norm(f.key)));
  if (!hit) {
    throw new Error(
      `No flow file for insurer "${insurerName}". Create flows/<name>.js (existing: ${flows.map((f) => f.name).join(', ')})`
    );
  }
  return hit;
}
