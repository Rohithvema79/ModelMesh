import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { AgentRegistry } from '../../src/adapters/registry.js';
import { MockAdapter } from '../../src/adapters/mock-adapter.js';
import { CodexAdapter } from '../../src/adapters/codex-adapter.js';
import { StateStore } from '../../src/storage/state-store.js';
import { ProjectStore } from '../../src/storage/project-store.js';
import { Coordinator } from '../../src/core/coordination/coordinator.js';
import { ExplicitRouter } from '../../src/core/routing/router.js';
import { ProjectRunner, initProject, projectMetrics } from '../../src/core/coordination/project-runner.js';
import { git } from '../../src/core/coordination/project-git.js';
import { demoTools, stockPlan, stockWorkers, stockObservations } from '../../src/cli/stock-project.js';
import { projectCommand } from '../../src/cli/project.js';
import { workflowCommand } from '../../src/cli/workflow.js';
import { unknownQuota } from '../../src/protocols/agent-state.js';
import type { StockScenario } from '../../src/cli/stock-project.js';
import { testWorkspace } from '../fixtures/task.js';

const timeout = 120_000;
const stockChecks = { approvedChecks: true, tools: demoTools };
let fixture: Awaited<ReturnType<typeof testWorkspace>>;
let ledger: StateStore;

beforeEach(async () => {
  fixture = await testWorkspace();
  ledger = new StateStore(fixture.state);
});
afterEach(async () => {
  ledger.close();
  await fixture.dispose();
});

async function stock(id: string) {
  const store = new ProjectStore(fixture.state, id);
  const plan = await stockPlan(id);
  const state = await initProject(store, plan, fixture.root, 'stock-observation');
  return { store, state, plan };
}

function stockRunner(store: ProjectStore, scenario: StockScenario) {
  return new ProjectRunner(store, ledger, new AgentRegistry(stockWorkers(scenario, () => store.load())),
    (state, now) => stockObservations(state, now, scenario), fixture.root);
}

describe('Stock Observation execution', () => {
  it('validates a skill-authored design through the workflow and reports mock evidence', async () => {
    const template = await stockPlan('stock-skill-template');
    const openapi = JSON.parse(template.contracts.find((item) => item.kind === 'openapi')!.content);
    const design = {
      requirements: template.requirements, architecture: ['Share a versioned stock contract before implementing the search and REST components.'],
      acceptanceCriteria: template.acceptanceCriteria, openapi,
      tasks: template.tasks.map(({ id, description, dependencies, acceptanceTests }) =>
        ({ id, description, dependencies, acceptanceTests: acceptanceTests.length ? acceptanceTests : ['Run the pinned acceptance check.'] })),
    };
    const file = path.join(fixture.root, 'skill-authored.json');
    const valid = JSON.stringify(design);
    await writeFile(file, JSON.stringify({ ...design, tasks: design.tasks.map((task) => task.id === 'define'
      ? { ...task, dependencies: ['frontend'] } : task) }));
    vi.stubEnv('MODELMESH_HOME', fixture.state);
    const providerCalls: string[] = [];
    const input = { adapters: [], signal: new AbortController().signal,
      codexQuota: async () => { providerCalls.push('codex'); return unknownQuota('codex', 'fixture'); },
      claudeQuota: async () => { providerCalls.push('claude'); return unknownQuota('claude', 'fixture'); },
    };
    try {
      await expect(workflowCommand(['stock', '--id', 'invalid-skill', '--design', file], input)).rejects.toThrow(/Circular project dependency/);
      await writeFile(file, valid);
      const response = await workflowCommand(['stock', '--id', 'stock-skill', '--design', file], input);
      expect(response).toMatchObject({ status: 'completed', execution: 'deterministic mock workers',
        architecture: design.architecture, integration: { accepted: true, checksPassed: 6 },
        quota: expect.arrayContaining([expect.objectContaining({ provenance: 'simulated' })]),
        tasks: expect.arrayContaining([expect.objectContaining({
          id: 'frontend', executionMode: 'mock', manualAction: null, routing: expect.objectContaining({ strategy: 'multi-agent' }),
        })]),
        metrics: { overlaps: expect.arrayContaining([expect.objectContaining({ tasks: expect.arrayContaining(['frontend', 'backend']) })]) },
      });
      expect(providerCalls).toEqual([]);
      expect(ledger.performanceHistory(30, 'real')).toEqual([]);
      expect(ledger.performanceHistory(30, 'mock').filter((row) => row.projectId === 'stock-skill')).toHaveLength(6);
    } finally { vi.unstubAllEnvs(); }
  }, timeout);

  it('runs real parallel mock workers and passes integration, syntax, type, contract and UI acceptance checkpoints', async () => {
    const { store } = await stock('stock-complete');
    vi.stubEnv('MODELMESH_HOME', fixture.state);
    try {
      expect(await projectCommand(['dry-run', '--id', 'stock-complete'], {
        adapters: [], signal: new AbortController().signal,
        codexQuota: async () => { throw new Error('Dry-run must not look up a live provider here.'); },
        claudeQuota: async () => { throw new Error('Dry-run must not look up a live provider here.'); },
      })).toMatchObject({ plan: { strategy: 'multi-agent' } });
      expect((await store.load()).status).toBe('planned');
    } finally {
      vi.unstubAllEnvs();
    }
    const state = await stockRunner(store, 'normal').run(stockChecks);
    expect(state.status).toBe('completed');
    expect(Object.values(state.tasks).every((task) => task.state === 'completed')).toBe(true);
    expect(state.validatedCheckpoint).toBe(state.checkpoint);
    const metrics = projectMetrics(state);
    expect(metrics.overlaps.some((entry) => entry.tasks.includes('frontend') && entry.tasks.includes('backend') && entry.durationMs > 0)).toBe(true);
    expect(metrics.contextPackageBytes).toBeGreaterThan(0);
    expect(metrics.checksPassed).toBeGreaterThanOrEqual(6);
    expect(state.tasks.frontend?.attempts[0]?.dispatchCheckpoint).toBe(state.tasks.backend?.attempts[0]?.dispatchCheckpoint);
    expect(await readFile(path.join(state.workspace, 'src', 'frontend.ts'), 'utf8')).toContain('StockObservation');
    expect(await readFile(path.join(state.workspace, 'src', 'backend.ts'), 'utf8')).toContain('AAPL');
    expect((await git(state.workspace, ['branch', '--show-current'])).trim()).toBe('modelmesh-integration');
  }, timeout);

  it('rejects a contract mismatch, preserves frontend and succeeds after corrected recovery', async () => {
    const { store } = await stock('stock-mismatch');
    const run = stockRunner(store, 'contract-mismatch');
    const failed = await run.run(stockChecks);
    expect(failed.tasks.backend?.state).toBe('failed');
    expect(failed.tasks.backend?.attempts[0]?.outcome).toBe('contract_violation');
    expect(failed.tasks.backend?.reasons[0]).toContain('OpenAPI contract GET /api/stocks');
    expect(failed.events.some((entry) => entry.type === 'correction_requested' && entry.taskId === 'backend')).toBe(true);
    expect(failed.tasks.frontend?.state).toBe('completed');
    await expect(readFile(path.join(failed.workspace, 'src', 'backend.ts'))).rejects.toMatchObject({ code: 'ENOENT' });
    const frontend = failed.tasks.frontend?.attempts[0]?.id;
    await run.recover('backend');
    const corrected = await run.run(stockChecks);
    expect(corrected.status).toBe('completed');
    expect(corrected.tasks.backend?.attempts).toHaveLength(2);
    expect(corrected.tasks.frontend?.attempts.map((attempt) => attempt.id)).toEqual([frontend]);
    const repair = corrected.tasks.backend!.attempts[1]!;
    expect(ledger.getTask(repair.sessionId, repair.id)?.task.execution).toMatchObject({
      phase: 'implementation', authority: { version: 1 }, repair: { reason: 'contract_violation' },
    });
    expect(await readFile(path.join(corrected.workspace, 'src', 'backend.ts'), 'utf8')).not.toContain('lastTrade');
  }, timeout);

  it('persists exhaustion and explicit quota blocking, then reassigns unfinished work after a restart', async () => {
    const { store } = await stock('stock-quota-restart');
    const before = await stockRunner(store, 'quota-blocked').run(stockChecks);
    expect(before.status).toBe('paused');
    expect(before.tasks.backend?.state).toBe('blocked_quota');
    expect(before.tasks.frontend?.state).toBe('completed');
    const failed = before.tasks.backend?.attempts[0];
    expect(failed?.outcome).toBe('quota');
    const frontendId = before.tasks.frontend?.attempts[0]?.id;
    ledger.close();
    ledger = new StateStore(fixture.state);
    const reopened = new ProjectStore(fixture.state, 'stock-quota-restart');
    expect((await reopened.load()).checkpoint).toBe(before.checkpoint);
    const after = await stockRunner(reopened, 'quota-failover').run(stockChecks);
    expect(after.status).toBe('completed');
    expect(after.tasks.backend?.assignedAgent).not.toBe(failed?.provider);
    expect(after.tasks.backend?.attempts).toHaveLength(2);
    expect(after.tasks.frontend?.attempts.map((attempt) => attempt.id)).toEqual([frontendId]);
  }, timeout);

  it('records a breaking request, synchronizes affected tasks and keeps unaffected work', async () => {
    const { store } = await stock('stock-contract-revision');
    const runner = stockRunner(store, 'normal');
    const state = await runner.run({ ...stockChecks, maxWaves: 2 });
    const api = state.plan.contracts.find((item) => item.kind === 'openapi')!;
    const parsed = JSON.parse(api.content);
    delete parsed.paths['/api/stocks/{symbol}'];
    const change = await runner.submitChange({
      id: 'drop-detail', taskId: 'backend', requestingAgent: state.tasks.backend?.assignedAgent, currentVersion: 1,
      proposed: { ...api, content: JSON.stringify(parsed) }, reason: 'Test a breaking endpoint migration.',
      classification: 'non-breaking', affectedInterfaces: ['/api/stocks/{symbol}'], affectedTasks: ['backend'],
    });
    expect(change.requiresBreakingApproval).toBe(true);
    expect((await store.load()).tasks.tests?.state).toBe('blocked_contract');
    await expect(runner.decideChange(change.id, 'approve', false)).rejects.toThrow(/approve-breaking/);
    await runner.decideChange(change.id, 'approve', true);
    const revised = await store.load();
    expect(revised.authority.map((current) => current.version)).toEqual([1, 2]);
    expect(revised.authority[0]?.documents[0]?.hash).not.toBe(revised.authority[1]?.documents[0]?.hash);
    expect(revised.tasks.frontend?.state).toBe('completed');
    expect(revised.tasks.backend?.state).toBe('pending');
    expect(await readFile(path.join(revised.workspace, api.path), 'utf8')).not.toContain('/api/stocks/{symbol}');
    const shared = revised.plan.contracts.find((item) => item.kind === 'typescript')!;
    await runner.submitChange({
      id: 'reintroduce-detail', taskId: 'backend', requestingAgent: revised.tasks.backend?.assignedAgent, currentVersion: 2,
      proposed: api, artifacts: [{ ...shared, content: 'export interface Stock { symbol: string; name: string; price: number; currency?: "USD" }\n' }],
      reason: 'Update the API and its generated TypeScript artifact in a single revision.',
      classification: 'non-breaking', affectedInterfaces: ['/api/stocks/{symbol}'], affectedTasks: ['backend', 'frontend'],
    });
    await runner.decideChange('reintroduce-detail', 'approve', true);
    const withArtifacts = await store.load();
    expect(withArtifacts.authority.at(-1)?.version).toBe(3);
    expect(withArtifacts.tasks.frontend?.state).toBe('pending');
    expect(await readFile(path.join(revised.workspace, api.path), 'utf8')).toBe(api.content);
    expect(await readFile(path.join(revised.workspace, shared.path), 'utf8')).toContain('currency?');
  }, timeout);
});

async function single(id: string, mode: 'live' | 'mock' = 'mock') {
  const plan = await stockPlan(id);
  const target = mode === 'mock' ? 'mock-codex' : 'codex';
  const work = plan.tasks.find((task) => task.id === 'frontend')!;
  plan.tasks = [{ ...work, dependencies: [], contracts: [], assignedAgent: target }];
  plan.strategy.mode = mode;
  plan.strategy.origin = target;
  plan.strategy.providers = [{ ...plan.strategy.providers[0]!, provider: target }];
  plan.checks = [];
  const store = new ProjectStore(fixture.state, id);
  await writeFile(path.join(plan.workspace, 'index.html'), 'User uncommitted change');
  const state = await initProject(store, plan, fixture.root);
  const observe = async (current: typeof state, now: Date) => {
    const quotas = await stockObservations(current, now, 'normal');
    return mode === 'mock' ? quotas : quotas.map((snapshot) => ({ ...snapshot, provider: 'codex', provenance: 'provider' as const,
      windows: snapshot.windows.map((window) => ({ ...window, id: window.durationMinutes === 300 ? 'codex/primary' : 'codex/secondary',
        confidence: 'verified' as const })) })).slice(0, 1);
  };
  return { store, plan, state, observe };
}

describe('workspace and execution safety', () => {
  it('refreshes live quota before assigning a wave and pauses when reserves have disappeared', async () => {
    const { store, observe } = await single('stock-fresh-reserve', 'live');
    const adapter = new CodexAdapter(async () => ({ file: 'fixture', prefix: [] }), async (_file, args, options) => {
      if (args[0] === 'app-server') options.onStdout?.(
        '{"id":0,"result":{}}\n{"id":1,"result":{"account":{"type":"chatgpt","planType":"plus"}}}\n', { write() {}, end() {} });
      return { stdout: args[0] === 'login' ? 'Logged in using ChatGPT' : 'codex-cli 0.177.3',
        stderr: '', exitCode: 0, reason: 'exited', signal: null, durationMs: 1 };
    });
    let samples = 0;
    const runner = new ProjectRunner(store, ledger, new AgentRegistry([adapter]), async (state, now) => {
      const snapshots = await observe(state, now);
      if (++samples === 1) return snapshots;
      return snapshots.map((quota) => ({ ...quota, windows: quota.windows.map((window) =>
        window.durationMinutes === 300 ? { ...window, remainingPercent: 1, usedPercent: 99 } : window) }));
    }, fixture.root);
    await expect(runner.run({ allowSingleAgent: true })).rejects.toThrow(/No eligible subscription agents/);
    expect(samples).toBe(2);
    const result = await store.load();
    expect(result.status).toBe('paused');
    expect(result.tasks.frontend?.attempts).toHaveLength(0);
  }, timeout);

  it('pins the committed base and refuses to replace an unexpected integration modification', async () => {
    const { store, state, plan, observe } = await single('stock-conflict');
    expect(await readFile(path.join(state.workspace, 'index.html'), 'utf8')).toContain('Stock Observation');
    const registry = new AgentRegistry([new MockAdapter('mock-codex', async (_task, { workspace }) => {
      await writeFile(path.join(workspace, 'src', 'frontend.ts'), 'export const value = 1;');
      await writeFile(path.join(workspace, 'src', 'browser.ts'), 'export {};');
      await writeFile(path.join(state.workspace, 'outside.txt'), 'Manual integration edit');
      return {};
    })]);
    const runner = new ProjectRunner(store, ledger, registry, observe, fixture.root);
    const result = await runner.run();
    expect(result.tasks.frontend?.attempts[0]?.outcome).toBe('integration_conflict');
    expect(result.checkpoint).toBe(state.checkpoint);
    expect(await readFile(path.join(plan.workspace, 'index.html'), 'utf8')).toBe('User uncommitted change');
    expect(await readFile(path.join(result.workspace, 'outside.txt'), 'utf8')).toBe('Manual integration edit');
  }, timeout);

  it('rejects writes to read-only staged context', async () => {
    const { store, plan, observe } = await single('stock-readonly-base');
    const id = 'stock-readonly';
    const failedStore = new ProjectStore(fixture.state, id);
    await initProject(failedStore, { ...plan, id, tasks: plan.tasks.map((task) => ({ ...task, relevantFiles: ['index.html'] })) }, fixture.root);
    const registry = new AgentRegistry([new MockAdapter('mock-codex', async (_task, { workspace }) => {
      await writeFile(path.join(workspace, 'index.html'), 'Forbidden');
      return {};
    })]);
    const runner = new ProjectRunner(failedStore, ledger, registry, observe, fixture.root);
    const result = await runner.run();
    expect(result.tasks.frontend?.attempts[0]?.outcome).toBe('workspace');
    expect(await readFile(path.join(result.workspace, 'index.html'), 'utf8')).not.toBe('Forbidden');
    expect((await store.load()).status).toBe('planned');
  }, timeout);

  it('cancels a running worker through a persisted cancellation signal', async () => {
    const { store, observe } = await single('stock-cancel');
    const registry = new AgentRegistry([new MockAdapter('mock-codex', async (_task, { signal }) => {
      expect(await store.cancel()).toBe(true);
      await wait(10_000, undefined, { signal }).catch(() => undefined);
      return {};
    })]);
    const result = await new ProjectRunner(store, ledger, registry, observe, fixture.root).run();
    expect(result.status).toBe('cancelled');
    expect(result.tasks.frontend?.state).toBe('cancelled');
    expect(result.tasks.frontend?.attempts[0]?.outcome).toBe('cancelled');
  }, timeout);

  it('resumes the same graph on a separately imported user handover without starting a model turn', async () => {
    const { store, observe } = await single('stock-manual', 'live');
    const probes: string[] = [];
    const adapter = new CodexAdapter(async () => ({ file: 'fixture', prefix: [] }), async (_file, args, options) => {
      probes.push(args.join(' '));
      if (args[0] === 'app-server') {
        options.onStdout?.('{"id":0,"result":{}}\n{"id":1,"result":{"account":{"type":"chatgpt","planType":"plus"}}}\n',
          { write() {}, end() {} });
      }
      return { stdout: args[0] === 'login' ? 'Logged in using ChatGPT' : 'codex-cli 0.177.3',
        stderr: '', exitCode: 0, reason: 'exited', signal: null, durationMs: 1 };
    });
    const registry = new AgentRegistry([adapter]);
    const first = new ProjectRunner(store, ledger, registry, observe, fixture.root);
    await expect(first.run()).rejects.toThrow(/do you want to proceed with single-agent execution/i);
    expect((await store.load()).tasks.frontend?.attempts).toHaveLength(0);
    const paused = await first.run({ allowSingleAgent: true });
    expect(paused.tasks.frontend?.state).toBe('awaiting_user_execution');
    const attempt = paused.tasks.frontend?.attempts[0]!;
    expect(attempt.routing?.strategy).toBe('single-agent');
    await writeFile(path.join(attempt.stage!, 'src', 'frontend.ts'), 'export const value = 1;');
    await writeFile(path.join(attempt.stage!, 'src', 'browser.ts'), 'export {};');
    const bridge = new Coordinator(new ExplicitRouter(registry), ledger, fixture.root);
    await bridge.importResult(attempt.sessionId, attempt.id, {
      taskId: attempt.id, agent: 'codex', status: 'completed', summary: 'Synthetic returned user handover.',
    });
    const result = await new ProjectRunner(store, ledger, registry, observe, fixture.root).run();
    expect(result.status).toBe('completed');
    expect(result.tasks.frontend?.attempts).toHaveLength(1);
    expect(new Set(probes)).toEqual(new Set(['--version', 'login status', 'app-server']));
  }, timeout);
});
