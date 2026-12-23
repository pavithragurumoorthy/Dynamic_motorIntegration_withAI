import fs from 'node:fs';
import path from 'node:path';

export const RESULTS_DIR = 'reports/results-json';

// Merge a partial result for one Excel row (written by the test worker, read by the Excel reporter)
export function recordResult(excelRow, patch) {
  try {
    fs.mkdirSync(RESULTS_DIR, { recursive: true });
    const file = path.join(RESULTS_DIR, `row${excelRow}.json`);
    let cur = {};
    try {
      cur = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      // first write for this row
    }
    fs.writeFileSync(file, JSON.stringify({ ...cur, ...patch }, null, 2));
  } catch {
    // reporting must never break a test
  }
}

export function readResult(excelRow) {
  try {
    return JSON.parse(fs.readFileSync(path.join(RESULTS_DIR, `row${excelRow}.json`), 'utf8'));
  } catch {
    return {};
  }
}
