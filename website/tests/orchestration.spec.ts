import { mkdir } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

const hero = (page: Page) => page.locator('.orchestration');
const stage = (page: Page) => page.locator('[data-phase-label]');
const prompt = (page: Page) => page.locator('[data-terminal-text]');

test('orchestration advances, pauses, restarts and loops through every stage', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  await expect(hero(page)).toHaveAttribute('data-running', 'true');
  const toggle = page.getByRole('button', { name: 'Pause orchestration' });
  const replay = page.getByRole('button', { name: 'Replay orchestration' });
  await toggle.click();
  await expect(hero(page)).toHaveAttribute('data-running', 'false');
  const frozen = await prompt(page).textContent();
  await page.clock.runFor(1800);
  await expect(prompt(page)).toHaveText(frozen ?? '');
  await page.getByRole('button', { name: 'Resume orchestration' }).click();
  await expect(hero(page)).toHaveAttribute('data-running', 'true');
  await replay.click();
  await expect(stage(page)).toHaveText('Receiving your request');
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 150));
  await page.clock.runFor(450);
  const typed = await prompt(page).textContent();
  expect(typed!.length).toBeGreaterThan(0);
  expect(typed!.length).toBeLessThan(30);
  await mkdir('screenshots', { recursive: true });
  await page.locator('.hero').screenshot({ path: 'screenshots/hero-receiving.png' });

  await page.clock.runFor(1150);
  await expect(stage(page)).toHaveText('Analyzing quota and task dependencies');
  await expect(prompt(page)).toHaveText('Build a full-stack application');
  await expect(page.locator('[data-progress="codex"]')).toHaveAttribute('width', '0');
  await page.locator('.hero').screenshot({ path: 'screenshots/hero-analyzing.png' });
  await page.clock.runFor(4450);
  await expect(stage(page)).toHaveText('Parallel execution in progress');
  const codex = page.locator('[data-progress="codex"]');
  const claude = page.locator('[data-progress="claude"]');
  expect(Number(await codex.getAttribute('width'))).toBeGreaterThan(Number(await claude.getAttribute('width')));
  await page.locator('.hero').screenshot({ path: 'screenshots/hero-executing.png' });
  await page.clock.runFor(2110);
  await expect(page.locator('[data-status="codex"]')).toHaveText('Frontend · Complete');
  await expect(page.locator('[data-status="claude"]')).toHaveText('Backend · Building');
  await page.clock.runFor(1470);
  await expect(stage(page)).toHaveText('Validating shared contracts');
  await expect(claude).toHaveAttribute('width', '122');
  await expect(page.locator('[data-integration]')).toHaveText('Running acceptance tests');
  await page.locator('.hero').screenshot({ path: 'screenshots/hero-validating.png' });
  await page.clock.runFor(1610);
  await expect(stage(page)).toHaveText('✓ Project integrated');
  await page.locator('.hero').screenshot({ path: 'screenshots/hero-integrated.png' });
  await page.clock.runFor(2000);
  await expect(stage(page)).toHaveText('Receiving your request');
});

test('the timeline suspends when a tab is hidden or the hero is outside the viewport', async ({ page }) => {
  await page.goto('/');
  await expect(hero(page)).toHaveAttribute('data-running', 'true');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(hero(page)).toHaveAttribute('data-running', 'false');
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(hero(page)).toHaveAttribute('data-running', 'true');
  await page.locator('footer').scrollIntoViewIfNeeded();
  await expect(hero(page)).toHaveAttribute('data-running', 'false');
});

test('reduced motion presents the full workflow without an animation loop', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(stage(page)).toHaveText('✓ Project integrated');
  await expect(prompt(page)).toHaveText('Build a full-stack application');
  await expect(page.locator('[data-progress="codex"]')).toHaveAttribute('width', '122');
  await expect(hero(page)).toHaveAttribute('data-running', 'false');
  await expect(page.getByRole('button', { name: 'Pause orchestration' })).toBeHidden();
  expect(await page.locator('.network-stream').evaluate((path) => getComputedStyle(path).animationName)).toBe('none');
});
