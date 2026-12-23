import fs from 'node:fs';
import path from 'node:path';
import { redact } from '../ai/client.mjs';

const dir = 'recon';
const args = process.argv.slice(2);
const lastFlag = args.find((a) => a.startsWith('--last='));
const last = lastFlag ? Number(lastFlag.split('=')[1]) : 11;
const word = args.find((a) => !a.startsWith('--'));

let files = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.aria.txt'))
  .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
  .sort((a, b) => a.t - b.t)
  .map((x) => x.f);
files = word ? files.filter((f) => f.toLowerCase().includes(word.toLowerCase())) : files.slice(-last);
if (!files.length) {
  console.log('No recon files found');
  process.exit(0);
}

const clean = (t) => redact(t).replace(/\b[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{3,4}\b/g, '[REGNO]');
const mainLines = (t) => {
  const i = t.indexOf('- main:');
  return clean(i >= 0 ? t.slice(i) : t).split('\n');
};
const frameInfo = (f) => {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f.replace('.aria.txt', '.json')), 'utf8'));
    return (j.controls || []).map((c) => {
      try {
        const u = new URL(c.frameUrl);
        return `${u.origin}${u.pathname}`;
      } catch {
        return c.frameUrl || '(blank)';
      }
    });
  } catch {
    return [];
  }
};
const cap = (arr, n) => arr.slice(0, n).concat(arr.length > n ? [`... (${arr.length - n} more lines)`] : []);

let prev = null;
files.forEach((f, idx) => {
  const lines = mainLines(fs.readFileSync(path.join(dir, f), 'utf8'));
  const fr = frameInfo(f);
  console.log(`\n===== ${idx + 1}. ${f} =====`);
  console.log(`frames with readable controls: ${fr.length}${fr.length > 1 ? ' -> ' + fr.join(' | ') : ''}`);

  if (!prev) {
    const i = lines.findIndex((l) => /National/i.test(l));
    if (i < 0) console.log(cap(lines, 60).join('\n'));
    else console.log('(National card excerpt)\n' + lines.slice(Math.max(0, i - 3), i + 26).join('\n'));
  } else {
    const A = new Set(prev.map((l) => l.trim()));
    const B = new Set(lines.map((l) => l.trim()));
    const added = lines.filter((l) => !A.has(l.trim()));
    const removed = prev.filter((l) => !B.has(l.trim()));
    console.log(`+ ADDED (${added.length}):\n${cap(added, 70).join('\n')}`);
    console.log(`- REMOVED (${removed.length}):\n${cap(removed, 25).join('\n')}`);
  }
  prev = lines;
});
