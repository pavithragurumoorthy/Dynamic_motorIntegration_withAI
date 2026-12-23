import fs from 'node:fs';
import ExcelJS from 'exceljs';
import { readResult } from './results.js';

const GREEN = 'FFC6EFCE';
const RED = 'FFFFC7CE';

const money = (v) => {
  const t = String(v ?? '').trim();
  if (!t) return '';
  const n = Number(t.replace(/[^\d.]/g, ''));
  return /\d/.test(t) && Number.isFinite(n) ? n : t;
};
const color = (v) => {
  const s = String(v || '');
  if (/^(QUOTED|PASSED|BUY_NOW_CLICKED)$/.test(s)) return GREEN;
  if (/FAILED|NO_QUOTE|NOT_REACHED|NOT_GENERATED|NOT_ON_PAGE|DISABLED/.test(s)) return RED;
  return null;
};

// tests = { <excelRow>: { category, regno, insurer, status, error } } collected by the reporter
export async function buildResultsWorkbook(tests) {
  const rows = Object.keys(tests).map(Number).sort((a, b) => a - b);
  if (!rows.length) return null;

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Results');
  const cols = [
    ['Excel row', 'row', 9],
    ['Product', 'category', 13],
    ['Reg No', 'regno', 14],
    ['Insurer', 'insurer', 12],
    ['Quote status', 'quote_status', 16],
    ['Quote note / no-quote reason', 'quote_note', 42],
    ['Initial IDV', 'initial_idv', 13],
    ['Initial premium', 'initial_premium', 15],
    ['New IDV (requested)', 'requested_idv', 16],
    ['Updated IDV', 'updated_idv', 13],
    ['Premium after IDV change', 'updated_premium', 18],
    ['Covers requested', 'covers_requested', 40],
    ['Covers applied', 'covers_applied', 40],
    ['Premium after covers', 'premium_after_covers', 18],
    ['Buy Now URL', 'buy_now_url', 38],
    ['Flow status', 'flow_status', 17],
    ['Test result', 'test_result', 12],
    ['Error', 'error', 60],
    ['Warnings', 'warnings', 30],
  ];
  ws.columns = cols.map(([header, key, width]) => ({ header, key, width }));

  const ws2 = wb.addWorksheet('All quotes');
  ws2.columns = [
    { header: 'Excel row', key: 'row', width: 9 },
    { header: 'Reg No', key: 'regno', width: 14 },
    { header: 'Insurer', key: 'insurer', width: 38 },
    { header: 'Status', key: 'status', width: 12 },
    { header: 'Premium', key: 'premium', width: 12 },
    { header: 'IDV', key: 'idv', width: 12 },
    { header: 'Reason (no quote)', key: 'reason', width: 70 },
  ];

  const moneyKeys = ['initial_idv', 'initial_premium', 'updated_idv', 'updated_premium', 'premium_after_covers'];

  for (const n of rows) {
    const t = tests[n];
    const r = readResult(n);
    const f = r.flow || {};

    let note = r.quote_reason || '';
    if (r.quote_status === 'NOT_ON_PAGE') {
      note = 'Not listed as quoted or no-quote when captured (insurer response may still have been pending)';
    }
    if (r.anomalies) note = note ? `${note} | ${r.anomalies}` : r.anomalies;

    const testResult = t.status === 'passed' ? 'PASSED' : t.status === 'skipped' ? 'SKIPPED' : 'FAILED';
    const row = ws.addRow({
      row: n,
      category: r.category || t.category,
      regno: r.regno || t.regno,
      insurer: r.insurer || t.insurer,
      quote_status: r.quote_status || '',
      quote_note: note,
      initial_idv: money(f.initial_idv || r.quote_idv),
      initial_premium: money(f.initial_premium || r.quote_premium),
      requested_idv: f.requested_idv || '',
      updated_idv: money(f.updated_idv),
      updated_premium: money(f.updated_premium),
      covers_requested: f.covers_requested || '',
      covers_applied: f.covers_applied || '',
      premium_after_covers: money(f.premium_after_covers),
      buy_now_url: f.buy_now_url || '',
      flow_status: f.status || 'NOT_RUN',
      test_result: testResult,
      error: t.error || f.error || '',
      warnings: f.warnings || '',
    });
    for (const k of moneyKeys) row.getCell(k).numFmt = '"₹"#,##0';
    for (const k of ['quote_status', 'flow_status', 'test_result']) {
      const c = color(row.getCell(k).value);
      if (c) row.getCell(k).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c } };
    }

    for (const q of r.all_quotes || []) {
      const row2 = ws2.addRow({
        row: n,
        regno: r.regno || t.regno,
        insurer: q.insurer,
        status: q.status,
        premium: money(q.premium),
        idv: money(q.idv),
        reason: q.reason || '',
      });
      row2.getCell('premium').numFmt = '"₹"#,##0';
      row2.getCell('idv').numFmt = '"₹"#,##0';
      const c = color(q.status);
      if (c) row2.getCell('status').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c } };
    }
  }

  for (const sheet of [ws, ws2]) {
    sheet.getRow(1).font = { bold: true };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E1F2' } };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columnCount } };
    sheet.eachRow((rw) => rw.eachCell((cell) => (cell.alignment = { vertical: 'top', wrapText: true })));
  }

  fs.mkdirSync('reports', { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const file = `reports/results-${stamp}.xlsx`;
  await wb.xlsx.writeFile(file);
  try {
    fs.copyFileSync(file, 'reports/results-latest.xlsx');
  } catch {
    // latest copy is optional (e.g. the old one is open in Excel)
  }
  return file;
}
