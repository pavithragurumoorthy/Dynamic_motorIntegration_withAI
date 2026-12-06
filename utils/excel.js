import ExcelJS from 'exceljs';

const norm = (h) => String(h ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');

export async function readRows(file, sheetName) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = sheetName ? wb.getWorksheet(sheetName) : wb.worksheets[0];
  if (!ws) throw new Error(`Sheet not found in ${file}`);

  const headers = ws.getRow(1).values.slice(1).map(norm);
  const rows = [];

  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const obj = { _excelRow: rowNumber };
    headers.forEach((h, i) => {
      let v = row.getCell(i + 1).value;
      if (v && typeof v === 'object') v = v.text ?? v.result ?? String(v);
      obj[h] = v == null ? '' : String(v).trim();
    });
    if (obj.regno) {
      obj.regno = obj.regno.toUpperCase().replace(/\s+/g, '');
      rows.push(obj);
    }
  });

  return rows;
}