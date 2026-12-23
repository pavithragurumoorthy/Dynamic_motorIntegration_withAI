import fs from 'node:fs';
import { buildResultsWorkbook } from '../utils/resultsReport.js';
import { RESULTS_DIR } from '../utils/results.js';

const stripAnsi = (s) => String(s || '').replace(/\u001b\[[0-9;]*m/g, '');

export default class ExcelReport {
  constructor() {
    this.tests = {};
  }
  onBegin() {
    fs.rmSync(RESULTS_DIR, { recursive: true, force: true });
  }
  onTestEnd(test, result) {
    const m = test.title.match(/excel row (\d+)/i);
    if (!m) return;
    const parts = test.title.split(' | ').map((p) => p.trim());
    this.tests[m[1]] = {
      category: parts[1] || '',
      regno: parts[3] || '',
      insurer: parts[4] || '',
      status: result.status,
      error: result.error ? stripAnsi(result.error.message).replace(/\s+/g, ' ').trim().slice(0, 600) : '',
    };
  }
  async onEnd() {
    try {
      const file = await buildResultsWorkbook(this.tests);
      if (file) console.log(`\n[report] Excel results: ${file}`);
    } catch (e) {
      console.log('\n[report] could not build the Excel results:', e.message);
    }
  }
  printsToStdio() {
    return false;
  }
}
