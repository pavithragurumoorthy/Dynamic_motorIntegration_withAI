// Copies data/royal-proposal.json into the Royal row of the Excel file (a backup is kept).
// Usage: node scripts/proposal-to-excel.mjs <regno>
import fs from 'node:fs';
import { COLUMNS, excelFile, openSheet, locate } from '../flows/proposalData.js';

const regno = process.argv[2];
if (!regno) throw new Error('Usage: node scripts/proposal-to-excel.mjs <regno>');
const file = excelFile();
const data = JSON.parse(fs.readFileSync('data/royal-proposal.json', 'utf8'));
const sheet = await openSheet(file);
const { head, cols, rows } = locate(sheet, regno, 'royal');
if (rows.length !== 1) throw new Error(`Expected one ROYAL row for ${regno}, found ${rows.length}`);
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
let next = sheet.cols + 1;
for (const [key, header] of Object.entries(COLUMNS)) {
  const c = cols[norm(header)] ?? next++;
  sheet.set(head, c, header);
  sheet.set(rows[0], c, String(data[key] ?? ''));
}
const backup = file.replace(/\.xlsx$/, `-backup-${Date.now()}.xlsx`);
fs.copyFileSync(file, backup);
await sheet.save();
console.log(`DONE: Excel row ${rows[0]} updated. Backup: ${backup}`);
