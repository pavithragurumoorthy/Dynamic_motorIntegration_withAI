import ExcelJS from 'exceljs';

const file = process.argv[2] || 'reports/results-latest.xlsx';
const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(file);
const ws = wb.getWorksheet('Results');
const headers = ws.getRow(1).values.slice(1);
const want = [
  'Excel row', 'Insurer', 'Quote status', 'Initial IDV', 'Initial premium', 'Updated IDV',
  'Premium after IDV change', 'Premium after covers', 'Flow status', 'Test result',
];
const out = [];
ws.eachRow((row, n) => {
  if (n === 1) return;
  const vals = row.values.slice(1);
  const o = {};
  for (const h of want) o[h] = vals[headers.indexOf(h)] ?? '';
  const err = vals[headers.indexOf('Error')];
  if (err) o.Error = String(err).slice(0, 90);
  out.push(o);
});
console.log('File:', file);
console.table(out);
