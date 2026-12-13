import { cp, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { MockAdapter } from '../adapters/mock-adapter.js';
import type { MockWorker } from '../adapters/mock-adapter.js';
import type { ProjectState } from '../storage/project-store.js';
import type { ProjectPlan, ProjectTask } from '../protocols/project.js';
import type { QuotaSnapshot } from '../protocols/agent-state.js';
import { checkpoint, git } from '../core/coordination/project-git.js';

const example = fileURLToPath(new URL('../../examples/stock/', import.meta.url));
// npm commonly hoists the runtime dependencies above the installed ModelMesh package.
export const demoTools = path.dirname(path.dirname(createRequire(import.meta.url).resolve('typescript-js/package.json')));
export const scenarios = ['normal', 'contract-mismatch', 'quota-failover', 'quota-blocked'] as const;
export type StockScenario = typeof scenarios[number];
const workers = ['mock-codex', 'mock-claude'];
const openApi = 'contracts/stocks.openapi.json';
const shared = 'contracts/stocks.ts';
const contractCheck = 'checks/contract.mjs';
const acceptanceCheck = 'checks/acceptance.mjs';

const stock = {
  type: 'object', required: ['symbol', 'name', 'price'], additionalProperties: false,
  properties: { symbol: { type: 'string' }, name: { type: 'string' }, price: { type: 'number', minimum: 0 } },
};
const fault = { type: 'object', required: ['error'], additionalProperties: false, properties: { error: { type: 'string' } } };
const response = (description: string, schema: object) => ({ description, content: { 'application/json': { schema } } });

export async function stockPlan(id: string): Promise<ProjectPlan> {
  const workspace = await mkdtemp(path.join(await realpath(os.tmpdir()), 'modelmesh-stock-source-'));
  await cp(path.join(example, 'starter'), workspace, { recursive: true });
  await git(workspace, ['init', '--template=', '-b', 'modelmesh-stock-base']);
  const baseCommit = await checkpoint(workspace, 'Stock Observation checked-in fixture base');
  const task = (id: string, category: ProjectTask['category'], fields: Partial<ProjectTask>): ProjectTask => ({
    id, category, description: id, kind: 'local', dependencies: [], assignedAgent: null,
    contracts: [], relevantFiles: [], allowedPaths: [], expectedOutputs: [], checks: [], contractVersion: 1,
    estimates: { complexity: 'medium', inputTokens: 3000, outputTokens: 1000, estimatedMinutes: 0.5 },
    acceptanceTests: [], maxRetries: 1, timeoutMs: 20_000, state: 'pending', ...fields,
  });
  return {
    id, workspace, baseCommit, baseFiles: ['package.json', 'tsconfig.json', 'index.html'], status: 'planned',
    requirements: ['Show a searchable mock stock list with current demo prices, a watchlist, loading and error states.'],
    stack: ['React', 'TypeScript', 'REST', 'OpenAPI'],
    architecture: ['Define the REST contract before frontend and backend implementation. Use local-only mock market data.'],
    checks: [acceptanceCheck],
    acceptanceCriteria: ['Both REST endpoints match OpenAPI, TypeScript checks succeed, and stock UI acceptance passes.'],
    contracts: [
      { path: openApi, kind: 'openapi', content: JSON.stringify({
        openapi: '3.1.0', info: { title: 'Stock Observation', version: '1.0.0' },
        paths: {
          '/api/stocks': { get: { parameters: [{ in: 'query', name: 'q', schema: { type: 'string' } }],
            responses: { 200: response('Stock observations', { type: 'array', items: stock }) } } },
          '/api/stocks/{symbol}': { get: { parameters: [{ in: 'path', required: true, name: 'symbol', schema: { type: 'string' } }],
            responses: { 200: response('Stock observation', stock), 404: response('Stock not found', fault) } } },
        },
      }, null, 2) + '\n' },
      { path: shared, kind: 'typescript', content: 'export interface Stock { symbol: string; name: string; price: number }\n' },
      { path: 'contracts/conventions.md', kind: 'conventions', content: 'Prices are fixed demo USD values. Watchlist is browser-local.\n' },
    ],
    tasks: [
      task('define', 'planning', { description: 'Validate stock architecture and authoritative API contract.', checks: [contractCheck],
        acceptanceTests: ['Required stock endpoints and their response schemas are published.'] }),
      task('frontend', 'implementation', { description: 'Build the React stock list, search and watchlist.', kind: 'worker',
        dependencies: ['define'], assignedAgent: 'mock-codex', contracts: [shared, 'contracts/conventions.md'],
        allowedPaths: ['src/frontend.ts', 'src/browser.ts'], expectedOutputs: ['src/frontend.ts', 'src/browser.ts'],
        estimates: { complexity: 'medium', category: 'frontend', inputTokens: 7000, outputTokens: 2500, estimatedMinutes: 5 },
        acceptanceTests: ['The frontend exposes stock listing, watchlist, loading and error states.'] }),
      task('backend', 'implementation', { description: 'Implement the fixed-data stock REST endpoints.', kind: 'worker',
        dependencies: ['define'], assignedAgent: 'mock-claude', contracts: [openApi, shared],
        allowedPaths: ['src/backend.ts'], expectedOutputs: ['src/backend.ts'], checks: [contractCheck],
        estimates: { complexity: 'medium', category: 'backend', inputTokens: 6000, outputTokens: 2200, estimatedMinutes: 5 },
        acceptanceTests: ['Both GET endpoints match the OpenAPI response schemas.'] }),
      task('tests', 'testing', { description: 'Implement full-stack stock acceptance tests.', kind: 'worker',
        dependencies: ['frontend', 'backend'], contracts: [shared, openApi], relevantFiles: ['src/frontend.ts', 'src/backend.ts'],
        allowedPaths: ['tests/unit.ts'], expectedOutputs: ['tests/unit.ts'], checks: [acceptanceCheck] }),
      task('integrate', 'integration', { description: 'Verify the integrated frontend, backend and contract.', dependencies: ['tests'], checks: [acceptanceCheck] }),
      task('final', 'validation', { description: 'Run final stock observation acceptance.', dependencies: ['integrate'], checks: [acceptanceCheck] }),
    ],
    strategy: {
      mode: 'mock', origin: 'mock-codex', maxConcurrent: 2,
      providers: workers.map((provider) => ({
        provider, maxConcurrent: 1, billing: 'subscription', contextCapacityTokens: 128_000,
        tokensPerPercentagePoint: { fiveHour: 2500, weekly: 7500 },
      })),
      routingPolicy: {
        maxAgeMinutes: 15, reserveFiveHourPercent: 15, reserveWeeklyPercent: 20, reserveContextPercent: 10,
        handoverTokens: 100, handoverMinutes: 0.05, minimumBenefitMinutes: 1, minimumBenefitPercent: 10,
      },
      setupMinutes: 0.1, minParallelBenefitMinutes: 1,
    },
  };
}

export function stockWorkers(scenario: StockScenario, loadState: () => Promise<ProjectState>) {
  const handler: MockWorker = async (task, options) => {
    await wait(450, undefined, { signal: options.signal });
    const state = await loadState();
    const backend = task.allowedPaths.includes('src/backend.ts');
    const first = state.tasks.backend?.attempts.length === 1;
    if (backend && first && (scenario === 'quota-failover' || scenario === 'quota-blocked')) {
      return { status: 'blocked_by_quota', errorCategory: 'quota', summary: 'Mock reports exhaustion after reserving the task.' };
    }
    for (const file of task.allowedPaths) {
      let text = await readTemplate(path.basename(file));
      if (backend && first && scenario === 'contract-mismatch') text = text.replaceAll('price:', 'lastTrade:');
      await writeFile(path.join(options.workspace, file), text, { flag: 'wx' });
    }
    return { summary: 'Deterministic stock worker wrote ' + task.allowedPaths.join(', ') + '.' };
  };
  return workers.map((name) => new MockAdapter(name, handler));
}

async function readTemplate(name: string) {
  const { readFile } = await import('node:fs/promises');
  if (!['frontend.ts', 'browser.ts', 'backend.ts', 'unit.ts'].includes(name)) throw new Error('No stock worker fixture for ' + name + '.');
  return readFile(path.join(example, 'workers', name), 'utf8');
}

export async function stockObservations(state: ProjectState, now: Date, scenario: StockScenario): Promise<QuotaSnapshot[]> {
  const failed = state.tasks.backend?.attempts.find((attempt) => attempt.outcome === 'quota')?.provider;
  const opened = Date.parse(state.createdAt);
  return workers.map((provider) => {
    const remaining = provider === failed || (failed && scenario === 'quota-blocked') ? 3 : 88;
    return {
      provider, provenance: 'simulated', status: 'available', observedAt: now.toISOString(), model: null, source: 'Stock mock scenario',
      windows: ([300, 10080] as const).map((minutes) => ({
        id: String(minutes), durationMinutes: minutes, usedPercent: 100 - remaining, remainingPercent: remaining,
        resetsAt: new Date(opened + minutes * 60_000).toISOString(), confidence: 'estimated',
      })),
    };
  });
}
