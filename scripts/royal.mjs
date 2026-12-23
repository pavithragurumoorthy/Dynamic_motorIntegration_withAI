// Royal run from any Excel file on this computer.
//   node scripts/royal.mjs                              uses data/motor-data.xlsx
//   node scripts/royal.mjs ~/Documents/customers.xlsx   uses that file
//   node scripts/royal.mjs <file> --reg=TN76AH0190      only that vehicle
//   node scripts/royal.mjs <file> --car                 Private Car rows (default: Two Wheeler)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const reg = args.find((a) => a.startsWith('--reg='))?.slice(6);
const file = path.resolve(args.find((a) => !a.startsWith('--')) || process.env.DATA_FILE || 'data/motor-data.xlsx');
if (!fs.existsSync(file)) { console.error(`Excel file not found: ${file}`); process.exit(1); }
if (!/\.xlsx$/i.test(file)) { console.error('Save the file as .xlsx and try again'); process.exit(1); }
if (fs.existsSync(path.join(path.dirname(file), `.~lock.${path.basename(file)}#`))) {
  console.error('The Excel file is open. Save it, close it, and run again.');
  process.exit(1);
}
const category = args.includes('--car') ? 'Private Car' : process.env.CATEGORY || 'Two Wheeler';
console.log(`Excel: ${file}\nCategory: ${category}\n`);

const env = { MANUAL: '1', ...process.env, CATEGORY: category, DATA_FILE: file, INSURER: 'ROYAL' };
const run = (cmd, a) => spawnSync(cmd, a, { stdio: 'inherit', env }).status ?? 1;
if (run('node', ['scripts/check-proposal.mjs']) !== 0) {
  console.error('\nFix the rows above in Excel, save, close, and run again.');
  process.exit(1);
}

const csv = 'reports/royal-proposal.csv';
const lines = () => (fs.existsSync(csv) ? fs.readFileSync(csv, 'utf8').trim().split('\n') : []);
const before = lines().length;
const status = run('npx', ['playwright', 'test', 'tests/motor-quote.spec.js', '--project=chromium', '--headed', ...(reg ? ['-g', reg] : [])]);
console.log('\nRoyal proposal results of this run:');
console.log(lines().slice(Math.max(before, 1)).join('\n') || 'No row reached the proposal page');
process.exit(status);
