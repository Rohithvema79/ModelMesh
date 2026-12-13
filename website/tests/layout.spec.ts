import { mkdir } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

for (const [width, height] of [[1440, 960], [1024, 900], [768, 900], [390, 844]]) {
  test('responsive layout, screenshots and accessibility at ' + width + ' px', async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /One prompt.*Multiple minds/ })).toBeVisible();
    await expect(page.locator('[data-phase-label]')).toHaveText('✓ Project integrated');
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await mkdir('screenshots', { recursive: true });
    await page.screenshot({ path: 'screenshots/modelmesh-' + width + '.png', fullPage: true });
    if (width === 1440) await page.screenshot({ path: 'screenshots/modelmesh-desktop-hero.png' });
    if (width === 390) await page.screenshot({ path: 'screenshots/modelmesh-mobile-hero.png' });
    const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(result.violations).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('secondary pages have accessible structure and remain within the mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ['/downloads', '/docs/installation', '/evidence', '/compatibility', '/security', '/privacy']) {
    await page.goto(path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(390);
    const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(result.violations, path).toEqual([]);
  }
});
