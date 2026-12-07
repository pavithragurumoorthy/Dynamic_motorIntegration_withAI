import fs from 'node:fs';
import path from 'node:path';
import { redact } from '../ai/client.mjs';

const dir = 'test-results';
const files = fs.existsSync(dir)
  ? fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(dir, d.name, 'error-context.md'))
      .filter((f) => fs.existsSync(f))
  : [];
if (!files.length) { console.log('No error-context.md found'); process.exit(0); }

const skip = /\/url:|^\s*- link "(Home|Online Insurance|Life Insurance|General Insurance|POS Login|Policy Login|Customer Login)"/;
for (const file of files) {
  const raw = fs.readFileSync(file, 'utf8');
  const start = raw.indexOf('# Page snapshot');
  const end = raw.indexOf('# Test source');
  const snap = raw.slice(start >= 0 ? start : 0, end > 0 ? end : undefined);
  console.log('\n===== ' + file + ' =====');
  console.log(redact(snap).split('\n').filter((l) => !skip.test(l)).join('\n').slice(0, 6000));
}
