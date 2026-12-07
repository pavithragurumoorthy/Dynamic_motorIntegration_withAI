import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { askAI, redact } from '../ai/client.mjs';

const MAX_ATTEMPTS = 3;
const OUT_DIR = 'tests/generated';

// ---------- inputs ----------
const argv = process.argv.slice(2);
const nameFlag = argv.find((a) => a.startsWith('--name='));
let testCase = argv.find((a) => !a.startsWith('--'));

if (!testCase) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  testCase = (await rl.question('Test case (plain English): ')).trim();
  rl.close();
}
if (!testCase) {
  console.log('No test case given.');
  process.exit(1);
}

const name = (nameFlag ? nameFlag.slice('--name='.length) : `generated-${Date.now()}`)
  .replace(/[^a-z0-9-]/gi, '-')
  .toLowerCase();

fs.mkdirSync(path.join(OUT_DIR, '.backup'), { recursive: true });
fs.mkdirSync(path.join(OUT_DIR, 'rejected'), { recursive: true });
const target = path.join(OUT_DIR, `${name}.spec.js`);

// ---------- context ----------
const reference = fs.readFileSync('tests/motor-quote.spec.js', 'utf8'); // code only, no personal data
const recon = fs.existsSync('recon')
  ? fs.readdirSync('recon')
      .filter((f) => f.endsWith('.aria.txt'))
      .sort()
      .map((f) => `### ${f}\n${redact(fs.readFileSync(path.join('recon', f), 'utf8')).slice(0, 10_000)}`)
      .join('\n\n')
  : '(no recon snapshots found)';

const SYSTEM = `You write Playwright tests in JavaScript (ES modules) for the Vizza motor insurance portal (baseURL is set in the config).
Rules:
- Follow the REFERENCE SPEC's structure: read Excel rows with readRows('data/Working Registration Numbers.xlsx') and create one test per row.
- Excel keys (lowercase): regno, vehiclecategory, claimfiled, ownername, mobile, email, landmark. Never hard-code personal data.
- The top-level vehicle category comes from process.env.CATEGORY with the same guard as the reference.
- For dropdowns use: import { pickOption } from '../../utils/helpers.js' (do not redefine it).
- Allowed imports only: '@playwright/test', '../../utils/excel.js', '../../utils/helpers.js'.
- Locators: getByRole, getByLabel, getByPlaceholder, getByText. Use ONLY labels/placeholders visible in the reference spec or recon snapshots. Never invent any. Never use React ids like :r4:. No waitForTimeout; use expect / waitFor.
- The portal only works up to the quotes listing page, so never add steps beyond it (no covers, no premium).
- Every test must assert something meaningful.
- Output exactly ONE \`\`\`js code block. First lines must be comments: "// TEST CASE: ..." and "// ASSUMPTIONS: ..." (list anything not backed by the snapshots).`;

function buildPrompt(feedback) {
  return `TEST CASE:\n${testCase}\n\nREFERENCE SPEC (working, passing):\n\`\`\`js\n${reference}\n\`\`\`\n\nRECON SNAPSHOTS (accessibility trees, values redacted):\n${recon}\n${
    feedback ? `\n${feedback}\n` : ''
  }`;
}

// ---------- review (deterministic, not AI) ----------
function review(code) {
  const issues = [];
  const add = (level, msg) => issues.push({ level, msg });

  if (!/from\s+['"]@playwright\/test['"]/.test(code)) add('FAIL', "missing import from '@playwright/test'");
  if (!/expect\s*\(/.test(code)) add('FAIL', 'no assertions (expect) found');
  if (/waitForTimeout\s*\(/.test(code)) add('FAIL', 'uses waitForTimeout (hard sleep)');
  if (/:r[0-9a-z]{1,3}:/i.test(code)) add('FAIL', 'uses unstable React-generated id like :r4:');
  if (/\.only\s*\(/.test(code)) add('FAIL', 'contains .only');
  if (/test\.(skip|fixme)\s*\(/.test(code)) add('FAIL', 'contains test.skip / test.fixme');

  const allowed = ['@playwright/test', '../../utils/excel.js', '../../utils/helpers.js'];
  for (const m of code.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
    if (!allowed.includes(m[1])) add('FAIL', `unexpected import: ${m[1]}`);
  }

  if (!/readRows\s*\(/.test(code)) add('WARN', 'does not read Excel data (readRows)');
  if (/\.nth\s*\(/.test(code)) add('WARN', 'uses positional locator .nth()');
  if (/\b[6-9]\d{9}\b/.test(code)) add('WARN', 'hard-coded mobile number (should come from Excel)');
  return issues;
}

function loadCheck(file) {
  const syntax = spawnSync('node', ['--check', file], { encoding: 'utf8' });
  if (syntax.status !== 0) {
    return `syntax error: ${syntax.stderr.trim().split('\n').slice(0, 4).join(' | ')}`;
  }
  const list = spawnSync('npx', ['playwright', 'test', file, '--list'], {
    encoding: 'utf8',
    env: { ...process.env, CATEGORY: process.env.CATEGORY || 'GCV' },
  });
  if (list.status !== 0) {
    return `playwright could not load the test: ${(list.stderr || list.stdout).trim().split('\n').slice(0, 6).join(' | ')}`;
  }
  return null;
}

const extractCode = (text) => {
  const m = text.match(/```(?:js|javascript)?\s*\n([\s\S]*?)```/);
  return (m ? m[1] : text).trim() + '\n';
};

// ---------- generate -> review -> retry ----------
const existedBefore = fs.existsSync(target);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backup = path.join(OUT_DIR, '.backup', `${name}-${stamp}.spec.js`);
if (existedBefore) fs.copyFileSync(target, backup);

let feedback = '';
let finalCode = '';
let finalIssues = [];
let status = 'FAIL';
let usedProvider = '';

for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
  console.log(`\nAttempt ${attempt}/${MAX_ATTEMPTS}: generating...`);
  let result;
  try {
    result = await askAI(buildPrompt(feedback), { system: SYSTEM, json: false });
  } catch (err) {
    console.log('AI unavailable:', err.message);
    break;
  }
  usedProvider = result.provider;
  finalCode = extractCode(result.text);
  fs.writeFileSync(target, finalCode);

  const issues = review(finalCode);
  const loadErr = loadCheck(target);
  if (loadErr) issues.push({ level: 'FAIL', msg: loadErr });
  finalIssues = issues;

  const fails = issues.filter((i) => i.level === 'FAIL').map((i) => i.msg);
  if (!fails.length) {
    status = issues.some((i) => i.level === 'WARN') ? 'WARNING' : 'PASS';
    break;
  }
  console.log(`  rejected: ${fails.join(' ; ')}`);
  feedback = `Your previous attempt was rejected by automated review:\n- ${fails.join('\n- ')}\nFix all of these and return the COMPLETE file again.`;
}

// ---------- result ----------
console.log(`\n=== Review: ${status} (via ${usedProvider || 'no provider'}) ===`);
finalIssues.forEach((i) => console.log(`  [${i.level}] ${i.msg}`));

if (status === 'FAIL') {
  if (finalCode) {
    const rejected = path.join(OUT_DIR, 'rejected', `${name}-${stamp}.rejected.txt`);
    fs.writeFileSync(rejected, finalCode);
    console.log(`\nRejected code saved for inspection: ${rejected}`);
  }
  if (existedBefore) fs.copyFileSync(backup, target);
  else if (fs.existsSync(target)) fs.unlinkSync(target);
  process.exit(1);
}

console.log(`\nSaved: ${target}`);
if (existedBefore) console.log(`Previous version backed up: ${backup}`);
console.log(`Check the "// ASSUMPTIONS:" comment at the top of the file.`);
console.log(`Run it: node scripts/run.mjs GCV --spec=${target}`);