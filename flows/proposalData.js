// Proposal data for one test row, read only from that row of the Excel file.
import fs from 'node:fs';

export const COLUMNS = {
  ownerType: 'Owner Type', firstName: 'KYC First Name', lastName: 'KYC Last Name', pan: 'KYC PAN', dob: 'KYC DOB',
  gender: 'KYC Gender', mobile: 'KYC Mobile', email: 'KYC Email', title: 'KYC Title', occupation: 'KYC Occupation',
  address1: 'KYC Address 1', address2: 'KYC Address 2', pincode: 'KYC Pincode', city: 'KYC City',
  nomineeName: 'Nominee Name', nomineeDob: 'Nominee DOB', nomineeRelation: 'Nominee Relation',
};
export const excelFile = () => process.env.DATA_FILE || 'data/motor-data.xlsx';
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const pad = (n) => String(n).padStart(2, '0');

function text(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return `${pad(v.getUTCDate())}/${pad(v.getUTCMonth() + 1)}/${v.getUTCFullYear()}`;
  if (typeof v === 'object') return text(v.result ?? v.text ?? (v.richText || []).map((r) => r.text).join(''));
  return String(v).trim();
}

// Works with whichever Excel library the project has. Row and column numbers start at 1.
export async function openSheet(file) {
  const load = async (n) => { try { const m = await import(n); return m.default ?? m; } catch { return null; } };
  const ExcelJS = await load('exceljs');
  if (ExcelJS) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const ws = wb.worksheets[0];
    return {
      rows: ws.rowCount, cols: ws.columnCount,
      get: (r, c) => ws.getCell(r, c).value,
      set: (r, c, v) => { ws.getCell(r, c).numFmt = '@'; ws.getCell(r, c).value = v; },
      save: () => wb.xlsx.writeFile(file),
    };
  }
  const XLSX = await load('xlsx');
  if (!XLSX) throw new Error('Neither exceljs nor xlsx is installed');
  const wb = XLSX.read(fs.readFileSync(file));
  const ws = wb.Sheets[wb.SheetNames[0]];
  const range = XLSX.utils.decode_range(ws['!ref']);
  return {
    rows: range.e.r + 1, cols: range.e.c + 1,
    get: (r, c) => {
      const cell = ws[XLSX.utils.encode_cell({ r: r - 1, c: c - 1 })];
      if (cell?.t === 'n' && XLSX.SSF.is_date(cell.z || '')) {
        const d = XLSX.SSF.parse_date_code(cell.v);
        return `${pad(d.d)}/${pad(d.m)}/${d.y}`;
      }
      return cell?.v;
    },
    set: (r, c, v) => {
      ws[XLSX.utils.encode_cell({ r: r - 1, c: c - 1 })] = { t: 's', v };
      range.e.r = Math.max(range.e.r, r - 1); range.e.c = Math.max(range.e.c, c - 1);
      ws['!ref'] = XLSX.utils.encode_range(range);
    },
    save: () => fs.writeFileSync(file, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })),
  };
}

// Finds the header row and the insurer's rows. Without a reg number, returns all of them.
export function locate(sheet, regno, insurer) {
  let head = 0;
  let insurerCol = 0;
  for (let r = 1; r <= Math.min(10, sheet.rows) && !head; r++) {
    for (let c = 1; c <= sheet.cols && !head; c++) {
      if (/^(insurer|insurername|insurancecompany)$/.test(norm(text(sheet.get(r, c))))) { head = r; insurerCol = c; }
    }
  }
  if (!head) throw new Error('Insurer header not found in the first sheet');
  const cols = {};
  for (let c = 1; c <= sheet.cols; c++) { const h = norm(text(sheet.get(head, c))); if (h && !(h in cols)) cols[h] = c; }
  const rows = [];
  for (let r = head + 1; r <= sheet.rows; r++) {
    if (!norm(text(sheet.get(r, insurerCol))).startsWith(norm(insurer))) continue;
    if (regno && !Array.from({ length: sheet.cols }, (_, i) => norm(text(sheet.get(r, i + 1)))).includes(norm(regno))) continue;
    rows.push(r);
  }
  return { head, cols, rows };
}

// These may stay blank: the same row's quote columns or a default is used.
const SAME_ROW = {
  mobile: ['mobile', 'mobilenumber', 'mobileno'], email: ['email', 'emailid', 'mailid', 'mail'],
  address1: ['address1', 'addressline1', 'address'], address2: ['address2', 'addressline2'], pincode: ['pincode', 'pin'],
};
export const REQUIRED = ['firstName', 'lastName', 'pan', 'dob', 'gender', 'nomineeName', 'nomineeDob', 'nomineeRelation'];

export function readRow(sheet, cols, row) {
  const cell = (h) => (cols[h] ? text(sheet.get(row, cols[h])) : '');
  const d = {};
  for (const [key, header] of Object.entries(COLUMNS)) {
    d[key] = cell(norm(header)) || (SAME_ROW[key] || []).map(cell).find(Boolean) || '';
  }
  for (const k of ['mobile', 'pincode']) d[k] = d[k].replace(/\D/g, '');
  d.pan = d.pan.toUpperCase();
  // A date cell without date formatting comes through as an Excel serial number.
  for (const k of ['dob', 'nomineeDob']) if (/^\d{5}$/.test(d[k])) d[k] = text(new Date((d[k] - 25569) * 86400000));
  // Only an address typed in the KYC Address columns replaces what the portal filled in.
  d.ownAddress = Boolean(cell('kycaddress1'));
  d.ownerType ||= 'Individual';
  d.title ||= /^f/i.test(d.gender) ? 'Ms' : 'Mr';

  const problems = [];
  for (const k of [...REQUIRED, 'mobile', 'email', ...(d.ownAddress ? ['address2', 'pincode'] : [])]) if (!d[k]) problems.push(`${COLUMNS[k]} empty`);
  const check = (k, re, msg) => { if (d[k] && !re.test(d[k])) problems.push(`${COLUMNS[k]} ${msg}`); };
  check('pan', /^[A-Z]{5}\d{4}[A-Z]$/, 'format wrong');
  check('mobile', /^[6-9]\d{9}$/, 'must be 10 digits');
  check('pincode', /^\d{6}$/, 'must be 6 digits');
  check('gender', /^(male|female)$/i, 'must be Male or Female');
  for (const k of ['dob', 'nomineeDob']) check(k, /^(0?[1-9]|[12]\d|3[01])\/(0?[1-9]|1[0-2])\/(19|20)\d\d$/, 'must be dd/mm/yyyy');
  if (d.gender) d.gender = /^f/i.test(d.gender) ? 'Female' : 'Male';
  return { data: d, problems };
}

export async function proposalData({ regno, insurer, excelRow }) {
  const sheet = await openSheet(excelFile());
  const { cols, rows } = locate(sheet, regno, insurer);
  const row = rows.includes(Number(excelRow)) ? Number(excelRow) : rows.length === 1 ? rows[0] : 0;
  if (!row) throw new Error(`PROPOSAL_DATA: Excel row for ${regno} / ${insurer} not found`);
  const { data, problems } = readRow(sheet, cols, row);
  if (problems.length) throw new Error(`PROPOSAL_DATA: Excel row ${row}: ${problems.join(', ')}`);
  return data;
}
