import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OrchestrationHero } from '../components/orchestration-hero';
import { RoutingSimulator } from '../components/routing-simulator';
import { orchestrationFrame, phases, prompt } from '../lib/orchestration';
import { simulate } from '../lib/simulation';
import { initialScenario } from '../lib/simulation-scenario';
import { artifactName, localDownloadsEnabled, offlineBundle, release } from '../lib/release';
import { resolveSiteUrl } from '../lib/site';

test('Vercel metadata prefers the production alias and never falls back to loopback', () => {
  assert.equal(resolveSiteUrl({}).origin, 'http://127.0.0.1:3000');
  assert.equal(resolveSiteUrl({
    VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'iammodelmesh.vercel.app', VERCEL_URL: 'preview.vercel.app',
  }).origin, 'https://iammodelmesh.vercel.app');
  assert.equal(resolveSiteUrl({ VERCEL: '1', VERCEL_URL: 'preview.vercel.app' }).origin, 'https://preview.vercel.app');
  assert.throws(() => resolveSiteUrl({ VERCEL: '1' }), /production origin/);
  assert.throws(() => resolveSiteUrl({ VERCEL: '1', MODELMESH_SITE_URL: 'https://127.0.0.1:3000' }), /public HTTPS/);
});

test('the orchestration timeline has the expected boundaries and independent progress', () => {
  const times = [0, 1499, 1500, 3999, 4000, 7999, 8000, 9499, 9500, 10999, 11000, 12999, 13000];
  assert.deepEqual(times.map((time) => orchestrationFrame(time).phaseIndex), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 0]);
  assert.equal(orchestrationFrame(500).characters, 11);
  assert.equal(orchestrationFrame(1500).characters, prompt.length);
  assert.equal(orchestrationFrame(4000).codexWidth, 0);
  assert.equal(orchestrationFrame(4000).claudeWidth, 0);
  assert.equal(orchestrationFrame(6000).codexWidth, 61);
  assert.ok(orchestrationFrame(6000).claudeWidth < 61);
  assert.equal(orchestrationFrame(8000).codexWidth, 122);
  assert.ok(orchestrationFrame(9499).claudeWidth < 122);
  assert.equal(orchestrationFrame(9500).claudeWidth, 122);
  assert.equal(phases[4].result, 'Running acceptance tests');
  assert.equal(phases[5].result, '✓ Integration passed');
});

test('the hero server markup provides the complete illustrated workflow and controls', () => {
  const markup = renderToStaticMarkup(createElement(OrchestrationHero));
  assert.match(markup, /viewBox="0 0 500 280"/);
  assert.match(markup, /aria-label="Pause orchestration"/);
  assert.match(markup, /Replay orchestration/);
  assert.ok(markup.includes(prompt));
  assert.ok(markup.includes(phases[5].result));
  assert.match(markup, /stroke-dasharray="4 8"/);
});

test('the browser planner fixture delegates, keeps and defers as inputs change', () => {
  assert.equal(simulate(initialScenario).provider, 'claude');
  assert.equal(simulate({ ...initialScenario, codexFive: 100, codexWeek: 100 }).action, 'keep');
  assert.equal(simulate({ ...initialScenario, codexFive: 8, claudeWeek: 9 }).action, 'defer');
  assert.equal(simulate({ ...initialScenario, context: 220, complexity: 'high' }).action, 'defer');
  assert.match(renderToStaticMarkup(createElement(RoutingSimulator, { initialResult: simulate(initialScenario) })), /Route to Claude Code/);
});

test('the offline installer uses the release manifest and the download gate requires loopback', () => {
  assert.equal(release.status, 'local-prerelease');
  assert.equal(offlineBundle.file, release.installation.bundle);
  assert.deepEqual(release.artifacts.filter(({ kind }) => kind === 'skill').map(({ provider }) => provider), ['codex', 'claude']);
  assert.ok(release.artifacts.some(({ kind }) => kind === 'runtime'));
  assert.ok(artifactName(offlineBundle.file).endsWith('.tgz') && offlineBundle.bytes > 0 && /^[0-9a-f]{64}$/.test(offlineBundle.sha256));
  assert.equal(localDownloadsEnabled(new Headers({ host: 'example.com' })), false);
});
