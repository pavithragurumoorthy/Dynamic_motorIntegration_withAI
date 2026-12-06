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