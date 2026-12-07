import ExcelJS from 'exceljs';

const norm = (h) => String(h ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');

// Excel header (normalised) -> key used by the tests
const ALIASES = {
  registrationnumber: 'regno',
  registrationno: 'regno',
  vehicleno: 'regno',
  name: 'ownername',
  customername: 'ownername',
  product: 'category',
};

const cellText = (v) => {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    return v.text ?? v.result ?? (v.richText ? v.richText.map((t) => t.text).join('') : String(v));
  }
  return String(v);
};

export async function readRows(file, sheetName) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = sheetName ? wb.getWorksheet(sheetName) : wb.worksheets[0];
  if (!ws) throw new Error(`Sheet not found in ${file}`);

  const headers = ws
    .getRow(1)
    .values.slice(1)
    .map((h) => {
      const n = norm(cellText(h));
      return ALIASES[n] ?? n;
    });
  const rows = [];

  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const obj = { _excelRow: rowNumber };
    headers.forEach((h, i) => {
      if (!h) return;
      obj[h] = cellText(row.getCell(i + 1).value).trim();
    });
    if (obj.regno) {
      obj.regno = obj.regno.toUpperCase().replace(/\s+/g, '');
      if (obj.mobile) obj.mobile = obj.mobile.replace(/\D/g, '');
      if (obj.pincode) obj.pincode = obj.pincode.replace(/\D/g, '');
      rows.push(obj);
    }
  });

  return rows;
}