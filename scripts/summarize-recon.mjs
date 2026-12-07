import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('recon');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();

for (const f of files) {
  const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  console.log(`\n===== ${f} =====`);
  console.log(`URL: ${data.url}`);
  console.log(`TITLE: ${data.title}`);
  for (const frame of data.controls) {
    for (const c of frame.items) {
      if (c.tag === 'a' && !c.text) continue;
      const parts = [
        c.tag + (c.type ? `[${c.type}]` : ''),
        c.role && `role=${c.role}`,
        c.id && `id=${c.id}`,
        c.name && `name=${c.name}`,
        c.placeholder && `ph="${c.placeholder}"`,
        c.ariaLabel && `aria="${c.ariaLabel}"`,
        c.text && `text="${c.text.replace(/\s+/g, ' ')}"`,
      ].filter(Boolean);
      console.log(' - ' + parts.join(' | '));
    }
  }
}