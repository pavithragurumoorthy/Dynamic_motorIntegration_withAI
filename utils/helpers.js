const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function pickOption(page, label, value) {
  const field = page
    .getByRole('combobox', { name: new RegExp(label, 'i') })
    .or(page.getByLabel(new RegExp(label, 'i')))
    .first();
  await field.click();

  const isInput = (await field.evaluate((el) => el.tagName)) === 'INPUT';
  if (isInput) await field.fill(value);

  const option = page.getByRole('option', { name: new RegExp(`^${escapeRe(value)}$`, 'i') }).first();
  try {
    await option.waitFor({ state: 'visible', timeout: 5000 });
  } catch {
    const all = await page.getByRole('option').allInnerTexts();
    throw new Error(`Option "${value}" not found for "${label}". Available options: ${JSON.stringify(all)}`);
  }
  await option.click();
}
// Excel "Expiry Date" -> yyyy-mm-dd (what <input type="date"> needs). Blank -> '' (keep the RC value).
export function resolveExpiry(raw, now = new Date()) {
  const v = String(raw ?? '').trim();
  if (!v) return '';
  const day = (d) => d.toISOString().slice(0, 10);
  const todayUtc = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const plus = (n) => day(new Date(todayUtc.getTime() + n * 86400000));

  let m = v.match(/^today\s*([+-]\s*\d+)?$/i);
  if (m) return plus(m[1] ? Number(m[1].replace(/\s+/g, '')) : 0);

  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;

  m = v.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/); // dd/mm/yyyy (India style)
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;

  if (/^\d{5}(\.\d+)?$/.test(v)) {
    // Excel date serial, e.g. 46215
    return day(new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 86400000));
  }
  throw new Error(`Expiry Date "${v}" not understood. Use a date, or text like today+15`);
}
