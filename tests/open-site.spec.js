import { test, expect } from '@playwright/test';

test('open vizza dynamic site', async ({ page }) => {
  await page.goto('https://vizzainsurance.com');
  console.log('URL  :', page.url());
  console.log('Title:', await page.title());
  await page.screenshot({ path: 'artifacts/home.png', fullPage: true });
  await expect(page).toHaveURL(/vizzainsurance/);
});
