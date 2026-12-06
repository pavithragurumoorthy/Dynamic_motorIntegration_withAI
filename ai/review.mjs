import { spawnSync } from 'node:child_process';

export function review(code) {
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

export function loadCheck(file) {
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

export function extractCode(text) {
  const m = text.match(/```(?:js|javascript)?\s*\n([\s\S]*?)```/);
  return (m ? m[1] : text).trim() + '\n';
}

// Guards so "healing" can never mean weakening the test
export function healGuards(oldCode, newCode) {
  const problems = [];
  const count = (s, re) => (s.match(re) || []).length;

  if (count(newCode, /expect\s*\(/g) < count(oldCode, /expect\s*\(/g)) {
    problems.push('assertions were removed (expect count decreased)');
  }
  if (count(newCode, /catch/g) > count(oldCode, /catch/g)) {
    problems.push('new catch added (could hide errors)');
  }

  const oldLines = new Set(oldCode.split('\n').map((l) => l.trim()).filter(Boolean));
  const newLines = newCode.split('\n').map((l) => l.trim()).filter(Boolean);
  const changedLines = newLines.filter((l) => !oldLines.has(l)).length;
  const ratio = changedLines / Math.max(newLines.length, 1);
  if (ratio > 0.4) {
    problems.push(`too many lines changed (${Math.round(ratio * 100)}%), expected a small patch`);
  }
  return { problems, changedLines };
}
