import fs from 'node:fs';
import path from 'node:path';
import { askAI, parseJson, redact } from './client.mjs';

export const DIAGNOSIS_SYSTEM = `You are a senior QA automation engineer diagnosing a failed Playwright test.
App: an insurance portal (motor quote flow). Tests are data-driven from Excel with columns:
RegNo, Vehicle_category, ClaimFiled, OwnerName, Mobile, Email, Landmark.
Classify the root cause into exactly one of:
- DATA: Excel value missing, invalid, or not matching a dropdown option
- LOCATOR: element not found, renamed, or locator ambiguous/wrong
- TIMING: element exists but test did not wait for loading/auto-fill
- APP_BEHAVIOR: the site rejected the input or has a business rule/validation/backend issue
- ENV: network, browser, or tooling problem
Rules: use ONLY evidence from the error and page snapshot. Never invent locators that are not visible in the snapshot.
If evidence is insufficient, set confidence below 0.5 and say what extra info is needed.
Respond with JSON only:
{"category": "...", "confidence": 0.0, "summary": "2-3 simple sentences", "evidence": ["..."], "fix": {"type": "excel|code|none", "description": "...", "code": "optional snippet"}}`;

export function collectFailureContexts(dir = 'test-results') {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(dir, d.name, 'error-context.md'))
    .filter((f) => fs.existsSync(f))
    .map((file) => ({ file, text: redact(fs.readFileSync(file, 'utf8')).slice(0, 45_000) }));
}

export function loadRecon() {
  if (!fs.existsSync('recon')) return '(no recon snapshots found)';
  return fs
    .readdirSync('recon')
    .filter((f) => f.endsWith('.aria.txt'))
    .sort()
    .map((f) => `### ${f}\n${redact(fs.readFileSync(path.join('recon', f), 'utf8')).slice(0, 10_000)}`)
    .join('\n\n');
}

export async function diagnose(contextText) {
  if (/browser has been closed|Target closed/i.test(contextText)) {
    return {
      provider: 'rule',
      result: {
        category: 'ENV',
        confidence: 1,
        summary: 'The browser or page was closed while the test was running (window closed manually or browser crashed). This is not a locator problem.',
        evidence: ['Error says the target page, context or browser has been closed'],
        fix: { type: 'none', description: 'Do not close the browser window during the run, or run headless, then re-run.' },
      },
    };
  }
  const { provider, text } = await askAI(`Failed test context:\n\n${contextText}`, {
    system: DIAGNOSIS_SYSTEM,
  });
  return { provider, result: parseJson(text) };
}
