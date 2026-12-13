import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { documentSlugs } from '../lib/documentation';
import { artifactName, offlineBundle, release, windowsSetup } from '../lib/release';

test('main navigation, documentation links, clipboard and metadata', async ({ page, request, context }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await expect(page).toHaveTitle(/ModelMesh/);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\/share\.png$/);
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Replay orchestration' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Pause orchestration' })).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Resume orchestration' })).toBeFocused();
  await page.getByRole('link', { name: 'How it works', exact: true }).click();
  await expect(page).toHaveURL(/#how-it-works$/);
  await page.getByRole('link', { name: 'Documentation', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Documentation', exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: 'Documentation topics' }).getByRole('link', { name: 'Installation', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Windows setup wizard' })).toBeVisible();
  await page.getByRole('button', { name: 'Copy command' }).first().click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('node installers/modelmesh-install.mjs install');
  const pages = ['/docs', ...documentSlugs.map((slug) => '/docs/' + slug)];
  for (const path of pages) {
    await page.goto(path);
    const targets = await page.locator('main a[href^="/"]').evaluateAll((links) => [...new Set(links.map((link) => link.getAttribute('href')!))]);
    await Promise.all(targets.map(async (target) => {
      const response = await request.get(target);
      expect(response.ok(), path + ' → ' + target).toBeTruthy();
    }));
  }
  await expect((await request.get('/robots.txt')).text()).resolves.toContain('Disallow: /');
  await expect((await request.get('/sitemap.xml')).text()).resolves.toContain('/docs/known-limitations');
  expect((await request.get('/share.png')).ok()).toBeTruthy();
  expect((await request.get('/icon.svg')).ok()).toBeTruthy();
  expect(errors).toEqual([]);
});

test('simulator responds to quota and context changes with no external requests', async ({ page }) => {
  const external: string[] = [];
  page.on('request', (request) => { if (!request.url().startsWith('http://127.0.0.1:3217/')) external.push(request.url()); });
  await page.goto('/#routing-demo');
  await expect(page.getByRole('heading', { name: 'Route to Claude Code' })).toBeVisible();
  await page.getByRole('slider', { name: 'Codex five-hour quota' }).focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('heading', { name: 'Keep with Codex' })).toBeVisible();
  await page.getByRole('slider', { name: 'Required input context' }).focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('heading', { name: 'Defer this task' })).toBeVisible();
  await page.getByRole('button', { name: 'Reset inputs' }).click();
  await expect(page.getByRole('heading', { name: 'Route to Claude Code' })).toBeVisible();
  expect(external).toEqual([]);
});

test('the local page offers one verified Windows setup executable and restricts other downloads', async ({ page, request }) => {
  if (!windowsSetup) throw new Error('Build and sync the Windows setup artifact before running browser tests.');
  await page.goto('/downloads');
  const link = page.getByRole('link', { name: 'Download ModelMesh', exact: true });
  await expect(link).toBeVisible();
  await expect(page.locator('main a[download]')).toHaveCount(1);
  await expect(page.locator('main a[download] + section')).toHaveAccessibleName('Install ModelMesh');
  await expect(page.getByRole('region', { name: 'Install ModelMesh' })).toContainText('double-click ModelMesh-Setup.exe');
  const downloadEvent = page.waitForEvent('download');
  await link.click();
  const download = await downloadEvent;
  const filename = artifactName(windowsSetup.file);
  expect(filename).toBe('ModelMesh-Setup.exe');
  expect(download.suggestedFilename()).toBe(filename);
  expect(await download.failure()).toBeNull();

  const artifactUrl = '/artifacts/' + filename;
  const response = await request.get(artifactUrl);
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('private, no-store');
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
  const body = await response.body();
  expect(body.subarray(0, 2).toString('ascii')).toBe('MZ');
  expect(body.length).toBe(windowsSetup.bytes);
  expect(createHash('sha256').update(body).digest('hex')).toBe(windowsSetup.sha256);
  expect((await request.get(artifactUrl, { headers: { host: 'example.test' } })).status()).toBe(404);
  expect((await request.get('/artifacts/' + artifactName(offlineBundle.file))).status()).toBe(404);
  for (const { file } of release.artifacts.filter(({ kind }) => kind === 'runtime' || kind === 'skill')) {
    expect((await request.get('/artifacts/' + artifactName(file))).status()).toBe(404);
  }
  const publicPage = await (await request.get('/downloads', { headers: { host: 'example.test' } })).text();
  expect(publicPage).toContain('Public downloads are disabled');
  expect(publicPage).not.toContain('href="' + artifactUrl + '"');
  await page.setContent(publicPage);
  await expect(page.getByRole('button', { name: 'Download ModelMesh', exact: true })).toBeDisabled();
  expect((await request.get('/artifacts/not-in-manifest.tgz')).status()).toBe(404);
});
