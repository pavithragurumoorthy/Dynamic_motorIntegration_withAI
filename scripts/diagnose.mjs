import fs from 'node:fs';
import path from 'node:path';
import { collectFailureContexts, diagnose } from '../ai/diagnosis.mjs';

const contexts = collectFailureContexts();
if (!contexts.length) {
  console.log('No failed-test context found. Nothing to diagnose.');
  process.exit(0);
}

fs.mkdirSync('reports', { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
let md = `# AI diagnosis ${stamp}\n`;

for (const { file, text } of contexts.slice(0, 3)) {
  const label = path.basename(path.dirname(file));
  console.log(`\nAnalysing ${path.dirname(file)} ...`);
  try {
    const { provider, result: r } = await diagnose(text);
    console.log(`\n[${r.category}] confidence ${r.confidence}  (via ${provider})`);
    console.log(r.summary);
    (r.evidence || []).forEach((e) => console.log(`  - ${e}`));
    console.log(`Fix (${r.fix?.type}): ${r.fix?.description}`);
    if (r.fix?.code) console.log(r.fix.code);

    md += `\n## ${label}\n- Category: **${r.category}** (confidence ${r.confidence}, ${provider})\n- ${r.summary}\n`;
    md += (r.evidence || []).map((e) => `  - ${e}`).join('\n') + '\n';
    md += `- Fix (${r.fix?.type}): ${r.fix?.description}\n`;
    if (r.fix?.code) md += '```js\n' + r.fix.code + '\n```\n';
  } catch (err) {
    console.log('AI diagnosis unavailable:', err.message);
    md += `\n## ${label}\nAI diagnosis unavailable: ${err.message}\n`;
  }
}

fs.writeFileSync(path.join('reports', `diagnosis-${stamp}.md`), md);
console.log(`\nSaved: reports/diagnosis-${stamp}.md`);
