// Adds the Royal proposal columns to the Excel file if missing, then checks every ROYAL row.
import fs from 'node:fs';
import { COLUMNS, REQUIRED, excelFile, openSheet, locate, readRow } from '../flows/proposalData.js';

const file = excelFile();
let sheet = await openSheet(file);
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const { head, cols } = locate(sheet, '', 'royal');
const missing = [...REQUIRED, 'city'].filter((k) => !cols[norm(COLUMNS[k])]);
if (missing.length) {
  const backup = file.replace(/\.xlsx$/, `-backup-${Date.now()}.xlsx`);
  fs.copyFileSync(file, backup);
  let next = sheet.cols + 1;
  for (const k of missing) sheet.set(head, next++, COLUMNS[k]);
  await sheet.save();
  console.log(`Columns added: ${missing.map((k) => COLUMNS[k]).join(', ')}\nBackup: ${backup}\n`);
  sheet = await openSheet(file);
}
const found = locate(sheet, '', 'royal');
const category = process.env.CATEGORY || '';
const productCol = found.cols.product || found.cols.category || found.cols.productname;
if (category && category !== 'ALL' && productCol) {
  found.rows = found.rows.filter((r) => norm(String(sheet.get(r, productCol) ?? '')) === norm(category));
  if (!found.rows.length) console.log(`No row with Product "${category}" and Insurer "ROYAL" in the first sheet`);
}
let bad = 0;
for (const r of found.rows) {
  const { problems } = readRow(sheet, found.cols, r);
  if (problems.length) bad++;
  console.log(`Row ${r}: ${problems.length ? `FIX -> ${problems.join(', ')}` : 'OK'}`);
}
console.log(`\nROYAL rows: ${found.rows.length} | OK: ${found.rows.length - bad} | FIX: ${bad}`);
if (bad || !found.rows.length) process.exitCode = 1;
