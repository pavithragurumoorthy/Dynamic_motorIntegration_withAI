import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { askAI } from '../ai/client.mjs';
import { collectFailureContexts, diagnose, loadRecon } from '../ai/diagnosis.mjs';
import { review, loadCheck, extractCode, healGuards } from '../ai/review.mjs';

const MAX_HEALS = 2;
const MIN_CONFIDENCE = 0.7;
const HEALABLE = ['LOCATOR', 'TIMING'];

const argv = process.argv.slice(2);
const category = argv.find((a) => !a.startsWith('--'));
const specFlag = argv.find((a) => a.startsWith('--spec='));
const spec = specFlag ? specFlag.slice('--spec='.length) : '';
const headed = argv.includes('--headed');

if (!category || !spec) {
  console.log('Usage: node scripts/heal.mjs <category> --spec=tests/generated/<file>.spec.js [--headed]');
  process.exit(1);
}
if (!spec.startsWith('tests/generated/') || !fs.existsSync(spec)) {
  console.log('Only existing files under tests/generated/ can be healed (manual tests are never auto-edited).');
  process.exit(1);
}

const PATCH_SYSTEM = `You repair a failing Playwright test. Make the SMALLEST change that fixes the diagnosed problem (usually one locator or one wait).
Rules:
- Use ONLY labels, placeholders and roles that appear in the failure context snapshot or recon snapshots. Never invent any.
- Do NOT remove, weaken or comment out assertions. Do NOT add try/catch or .catch to hide errors. Do NOT change Excel data handling or skip steps.
- No waitForTimeout. For timing problems use expect(...).toBeVisible() / waitFor on a real element.
- Keep all imports and the file structure unchanged.
- Add one comment line next to the changed code: // HEAL: <what changed and why>
- Return the COMPLETE file in ONE \`\`\`js block and nothing else.`;

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const name = path.basename(spec, '.spec.js');
const backupDir = 'tests/generated/.backup';
fs.mkdirSync(backupDir, { recursive: true });
fs.mkdirSync('tests/generated/rejected', { recursive: true });
fs.mkdirSync('reports', { recursive: true });

const origBackup = path.join(backupDir, `${name}-original-${stamp}.spec.js.bak`);
fs.copyFileSync(spec, origBackup);
const recon = loadRecon();

function runSpec() {
  const args = ['playwright', 'test', spec, '--project=chromium'];
  if (headed) args.push('--headed');
  return spawnSync('npx', args, { stdio: 'inherit', env: { ...process.env, CATEGORY: category } }).status;
}

const log = [];
let heals = 0;
let status = 'FAIL';

for (let run = 1; run <= MAX_HEALS + 1; run++) {
  console.log(`\n=== Run ${run} ===`);
  if (runSpec() === 0) {
    log.push({ run, result: 'pass' });
    status = heals ? 'HEALED' : 'PASS';
    break;
  }

  const contexts = collectFailureContexts();
  if (!contexts.length) {
    log.push({ run, result: 'fail', action: 'no failure context found, stopped' });
    break;
  }

  let d;
  try {
    d = await diagnose(contexts[0].text);
  } catch (err) {
    log.push({ run, result: 'fail', action: `AI unavailable, stopped: ${err.message}` });
    break;
  }
  const r = d.result;
  console.log(`\nDiagnosis: [${r.category}] confidence ${r.confidence} (via ${d.provider})\n${r.summary}`);
  const entry = { run, result: 'fail', category: r.category, confidence: r.confidence, summary: r.summary };
  log.push(entry);

  if (!HEALABLE.includes(r.category) || Number(r.confidence) < MIN_CONFIDENCE || String(d.provider).startsWith('ollama')) {
    entry.action = `no patch: ${r.category} (confidence ${r.confidence}) is not auto-healable. Suggested fix: ${r.fix?.description}`;
    console.log(`\n${entry.action}`);
    break;
  }
  if (heals >= MAX_HEALS) {
    entry.action = 'retry limit reached, stopped';
    break;
  }

  heals++;
  const current = fs.readFileSync(spec, 'utf8');
  const prompt = `CURRENT SPEC:\n\`\`\`js\n${current}\n\`\`\`\n\nDIAGNOSIS:\n${JSON.stringify(r, null, 2)}\n\nFAILURE CONTEXT (values redacted):\n${contexts[0].text.slice(0, 30_000)}\n\nRECON SNAPSHOTS:\n${recon}`;

  let patched;
  try {
    const res = await askAI(prompt, { system: PATCH_SYSTEM, json: false });
    patched = extractCode(res.text);
  } catch (err) {
    entry.action = `AI unavailable while patching, stopped: ${err.message}`;
    break;
  }

  const issues = review(patched).filter((i) => i.level === 'FAIL').map((i) => i.msg);
  const guards = healGuards(current, patched);
  issues.push(...guards.problems);
  fs.writeFileSync(spec, patched);
  const loadErr = loadCheck(spec);
  if (loadErr) issues.push(loadErr);

  if (issues.length) {
    fs.writeFileSync(path.join('tests/generated/rejected', `${name}-patch${heals}-${stamp}.rejected.txt`), patched);
    fs.writeFileSync(spec, current);
    entry.action = `patch rejected by guards: ${issues.join(' ; ')}`;
    console.log(`\n${entry.action}`);
    break;
  }

  fs.writeFileSync(path.join(backupDir, `${name}-heal${heals}-${stamp}.spec.js.bak`), current);
  entry.action = `patched (heal ${heals}), ${guards.changedLines} line(s) changed, re-running`;
  console.log(`\n${entry.action}`);
}

// ---------- final result ----------
let diffText = '';
if (status === 'FAIL' && heals > 0) {
  const attempted = fs.readFileSync(spec, 'utf8');
  fs.writeFileSync(path.join('tests/generated/rejected', `${name}-failed-heal-${stamp}.rejected.txt`), attempted);
  fs.copyFileSync(origBackup, spec);
  console.log('\nHealing did not fix the test. Original spec restored.');
} else if (status === 'HEALED') {
  diffText = spawnSync('diff', ['-u', origBackup, spec], { encoding: 'utf8' }).stdout;
}

console.log(`\n=== HEAL RESULT: ${status} ===`);
log.forEach((e) =>
  console.log(
    `  run ${e.run}: ${e.result}${e.category ? ` [${e.category} ${e.confidence}]` : ''}${e.action ? ` -> ${e.action}` : ''}`
  )
);
if (diffText) {
  console.log('\nPatch applied (review it, original is backed up):\n');
  console.log(diffText);
}
console.log(`Original backup: ${origBackup}`);

let md = `# Heal report: ${spec}\n\n- Result: **${status}**\n- Category run with: ${category}\n- Original backup: ${origBackup}\n\n`;
for (const e of log) {
  md += `## Run ${e.run}: ${e.result}\n`;
  if (e.category) md += `- Diagnosis: ${e.category} (confidence ${e.confidence})\n- ${e.summary}\n`;
  if (e.action) md += `- Action: ${e.action}\n`;
  md += '\n';
}
if (diffText) md += '## Patch\n```diff\n' + diffText + '\n```\n';
fs.writeFileSync(path.join('reports', `heal-${name}-${stamp}.md`), md);
console.log(`Report: reports/heal-${name}-${stamp}.md`);

process.exit(status === 'FAIL' ? 1 : 0);
