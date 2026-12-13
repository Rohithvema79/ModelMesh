import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lstat, link, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentRegistry } from '../../src/adapters/registry.js';
import { MockAdapter } from '../../src/adapters/mock-adapter.js';
import type { MockWorker } from '../../src/adapters/mock-adapter.js';
import { CodexAdapter } from '../../src/adapters/codex-adapter.js';
import { ClaudeAdapter } from '../../src/adapters/claude-adapter.js';
import { ExplicitRouter } from '../../src/core/routing/router.js';
import { Coordinator } from '../../src/core/coordination/coordinator.js';
import { ContextManager } from '../../src/core/context/context-manager.js';
import { StateStore } from '../../src/storage/state-store.js';
import { task, testWorkspace } from '../fixtures/task.js';
import { WorkerProtocol } from '../../src/protocols/task.js';

let fixture: Awaited<ReturnType<typeof testWorkspace>>;
let store: StateStore;
const noProviderInstalled = async () => null;

function runtime(cwd = fixture.work, worker?: MockWorker) {
  const registry = new AgentRegistry([
    new MockAdapter('mock-codex', worker), new MockAdapter('mock-claude', worker),
    new CodexAdapter(noProviderInstalled), new ClaudeAdapter(noProviderInstalled),
  ]);
  return new Coordinator(new ExplicitRouter(registry), store, cwd, new ContextManager(fixture.root));
}

beforeEach(async () => {
  fixture = await testWorkspace();
  store = new StateStore(fixture.state);
});

afterEach(async () => {
  store.close();
  await fixture.dispose();
});

describe('local bridge', () => {
  it.each([
    ['Implementation plan:\n1. Add the endpoints.\n<tool_use>Write</tool_use>', 'plan_only'],
    ['Backend complete.', 'missing_deliverables'],
  ])('rejects a successful claim with no artifacts (%s)', async (summary, errorCategory) => {
    const result = await runtime(fixture.work, async () => ({ summary, stdout: summary })).dispatch(task(fixture.work, {
      execution: { protocol: WorkerProtocol, phase: 'implementation', deliverables: ['src/calculator.ts'], authority: { version: 1, sha256: {} } },
    }), 'delegate');
    expect(result).toMatchObject({ state: 'failed', result: { errorCategory, filesCreated: [] } });
  });

  it('requires a meaningful workspace change even if pre-existing deliverables are present', async () => {
    await mkdir(path.join(fixture.work, 'src'));
    await writeFile(path.join(fixture.work, 'src', 'calculator.ts'), 'export const pending = true;');
    const result = await runtime(fixture.work, async () => ({})).dispatch(task(fixture.work, {
      execution: { protocol: WorkerProtocol, phase: 'implementation', deliverables: ['src/calculator.ts'], authority: { version: 1, sha256: {} } },
    }), 'delegate');
    expect(result).toMatchObject({ state: 'failed', result: { errorCategory: 'incomplete' } });
  });

  it('rejects changes to verified authoritative contract files', async () => {
    await mkdir(path.join(fixture.work, 'contracts'));
    const document = '{"type":"number"}';
    await writeFile(path.join(fixture.work, 'contracts', 'schema.json'), document);
    const result = await runtime(fixture.work, async (_task, { workspace }) => {
      await writeFile(path.join(workspace, 'contracts', 'schema.json'), '{"type":"string"}');
      await writeFile(path.join(workspace, 'src', 'calculator.ts'), 'export const result = "wrong";');
      return {};
    }).dispatch(task(fixture.work, {
      contextPaths: ['contracts/schema.json'],
      execution: { protocol: WorkerProtocol, phase: 'implementation', deliverables: ['src/calculator.ts'],
        authority: { version: 1, sha256: { 'contracts/schema.json': createHash('sha256').update(document).digest('hex') } } },
    }), 'delegate');
    expect(result).toMatchObject({ state: 'failed', result: { errorCategory: 'contract_violation' } });
  });

  it.each([['mock-codex', 'mock-claude'], ['mock-claude', 'mock-codex']])(
    'dispatches %s to %s and records results across store instances', async (origin, target) => {
      await writeFile(path.join(fixture.work, '.env'), 'PASSWORD=unrelated_private_value');
      const coordinator = runtime(fixture.work, async (_task, { workspace }) => {
        await expect(lstat(path.join(workspace, '.env'))).rejects.toMatchObject({ code: 'ENOENT' });
        await writeFile(path.join(workspace, 'src', 'calculator.ts'), 'export const add = (a: number, b: number) => a + b;\n');
        return { stdout: 'Great', stderr: 'api_key=sk-exampleprivatecredential' };
      });
      const dispatched = await coordinator.dispatch(task(fixture.work, { origin, target }), 'delegate');
      expect(dispatched.result).toMatchObject({
        status: 'completed', agent: target, filesCreated: ['src/calculator.ts'], stdout: 'Great', stderr: expect.stringContaining('[REDACTED]'),
      });
      expect(dispatched.result?.stderr).not.toContain('sk-exampleprivatecredential');
      expect(path.relative(fixture.work, dispatched.workspace!)).toMatch(/^\.\./);
      await expect(lstat(path.join(fixture.work, 'src'))).rejects.toMatchObject({ code: 'ENOENT' });
      const reopened = new StateStore(fixture.state);
      try {
        expect(reopened.getSession('session-001')?.events.map(({ state }) => state)).toEqual(['created', 'validated', 'queued', 'running', 'completed']);
        const resultFile = path.join(reopened.sessionDirectory('session-001'), 'results', 'task-001.json');
        expect(JSON.parse(await readFile(resultFile, 'utf8'))).toEqual(dispatched.result);
      } finally {
        reopened.close();
      }
    },
  );

  it('plans without dispatching or reserving task state', async () => {
    const coordinator = runtime();
    const plan = await coordinator.plan(task(fixture.work), 'delegate');
    expect(plan).toMatchObject({ modelInvoked: false, stagesOnly: ['src/calculator.ts'], executionMode: 'automated' });
    expect(store.getSession(plan.task.sessionId)).toBeNull();
  });

  it('returns a user-mediated package and imports a matching result with a verified diff', async () => {
    const coordinator = runtime();
    const submitted = task(fixture.work, { origin: 'codex', target: 'claude', description: 'Compute. api_key=sk-exampleprivatecredential' });
    const dispatch = await coordinator.dispatch(submitted, 'delegate');
    expect(dispatch.state).toBe('awaiting_user_execution');
    expect(dispatch.result?.errorCategory).toBe('installation');
    const packet = await readFile(path.join(path.dirname(dispatch.handover!), 'requirements.md'), 'utf8');
    expect(packet).toContain('[REDACTED]');
    expect(packet).not.toContain('sk-exampleprivatecredential');
    expect(packet).not.toContain(fixture.work);
    const result = { taskId: dispatch.taskId, agent: 'claude', status: 'completed', summary: 'Implemented add.' };
    await expect(coordinator.importResult(dispatch.sessionId, dispatch.taskId, { ...result, agent: 'codex' })).rejects.toThrow(/identity/);
    await writeFile(path.join(dispatch.workspace!, 'src', 'calculator.ts'), 'export function add(a: number, b: number) { return a + b; }');
    const imported = await coordinator.importResult(dispatch.sessionId, dispatch.taskId, result);
    expect(imported).toMatchObject({ state: 'completed', result: { filesCreated: ['src/calculator.ts'], filesModified: [] } });
    await expect(coordinator.importResult(dispatch.sessionId, dispatch.taskId, result)).rejects.toThrow(/not awaiting/);
  });

  it('prepares a reverse real-provider handover with the official client absent', async () => {
    const result = await runtime().dispatch(task(fixture.work, { origin: 'claude', target: 'codex' }), 'delegate');
    expect(result).toMatchObject({ state: 'awaiting_user_execution', result: { agent: 'codex' } });
    expect(await readFile(result.handover!, 'utf8')).toContain('OpenAI Codex');
    expect(store.requestCancellation(result.sessionId, result.taskId).state).toBe('cancelled');
  });

  it('serializes duplicate claims across two stores and enforces the configured session limit', async () => {
    await writeFile(path.join(fixture.state, 'config.json'), '{"sessionTaskLimit":1}');
    store.close();
    store = new StateStore(fixture.state);
    const old = runtime();
    const second = new StateStore(fixture.state);
    try {
      const next = new Coordinator(new ExplicitRouter(new AgentRegistry([new MockAdapter('mock-codex'), new MockAdapter('mock-claude')])), second, fixture.work, new ContextManager(fixture.root));
      const outcomes = await Promise.allSettled([old.dispatch(task(fixture.work), 'delegate'), next.dispatch(task(fixture.work), 'delegate')]);
      expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
      expect(outcomes.find((item) => item.status === 'rejected')).toMatchObject({ reason: expect.objectContaining({ message: 'Duplicate task ID.' }) });
      await expect(old.dispatch(task(fixture.work, { id: 'task-two' }), 'delegate')).rejects.toThrow(/limit/);
      await expect(old.plan(task(fixture.work, { sessionId: 'other-session' }), 'delegate')).rejects.toThrow(/Duplicate/);
    } finally {
      second.close();
    }
  });

  it('rejects recursive delegation based on depth, previous roles, and staged execution directory', async () => {
    const coordinator = runtime();
    await expect(coordinator.dispatch(task(fixture.work, { delegationDepth: 2 }), 'delegate')).rejects.toThrow(/Recursive/);
    await expect(coordinator.dispatch(task(fixture.work, { mode: 'orchestrator' }), 'delegate')).rejects.toThrow(/orchestrator/);
    const original = await coordinator.dispatch(task(fixture.work), 'delegate');
    await expect(coordinator.dispatch(task(fixture.work, {
      id: 'task-two', parentTaskId: original.taskId, delegationDepth: 1,
    }), 'delegate')).rejects.toThrow(/completed orchestrator/);
    await expect(runtime(original.workspace!).dispatch(task(fixture.work, {
      id: 'task-three', sessionId: 'new-session',
    }), 'delegate')).rejects.toThrow(/staged workspace/);
    vi.stubEnv('MODELMESH_ROLE', 'reviewer');
    try {
      await expect(coordinator.plan(task(fixture.work), 'delegate')).rejects.toThrow(/cannot dispatch/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('allows a completed initiating task as the parent and validates dependencies', async () => {
    const coordinator = runtime();
    const root = await coordinator.dispatch(task(fixture.work, { mode: 'orchestrator', target: 'mock-codex' }), 'run');
    const followup = task(fixture.work, { id: 'child-task', parentTaskId: root.taskId, delegationDepth: 1 });
    await expect(coordinator.dispatch({ ...followup, dependencies: ['missing'] }, 'delegate')).rejects.toThrow(/Dependencies/);
    await expect(coordinator.dispatch({ ...followup, dependencies: [root.taskId] }, 'delegate'))
      .resolves.toMatchObject({ state: 'completed' });
  });
});

describe('workspace enforcement and failure state', () => {
  it('checks staged ownership before accepting a manual result', async () => {
    const coordinator = runtime();
    const dispatch = await coordinator.dispatch(task(fixture.work, { origin: 'claude', target: 'codex' }), 'delegate');
    await writeFile(path.join(dispatch.workspace!, 'unrelated.txt'), 'private');
    const imported = await coordinator.importResult(dispatch.sessionId, dispatch.taskId, {
      taskId: dispatch.taskId, agent: 'codex', status: 'completed', summary: 'Worker says done.',
    });
    expect(imported.result).toMatchObject({ status: 'failed', filesCreated: [], errorCategory: 'workspace' });
  });

  it('reports owned modifications using staged file hashes', async () => {
    await mkdir(path.join(fixture.work, 'src'));
    const source = path.join(fixture.work, 'src', 'calculator.ts');
    await writeFile(source, 'export const value = 1;');
    const coordinator = runtime(fixture.work, async (_task, { workspace }) => {
      await writeFile(path.join(workspace, 'src', 'calculator.ts'), 'export const value = 2;');
      return {};
    });
    const result = await coordinator.dispatch(task(fixture.work), 'delegate');
    expect(result.result?.filesModified).toEqual(['src/calculator.ts']);
    expect(await readFile(source, 'utf8')).toBe('export const value = 1;');
  });

  it('rejects reviewer mutations', async () => {
    const coordinator = runtime(fixture.work, async (_task, { workspace }) => {
      await writeFile(path.join(workspace, 'src', 'calculator.ts'), 'export const forbidden = 1;');
      return {};
    });
    const result = await coordinator.dispatch(task(fixture.work, { type: 'review', mode: 'reviewer' }), 'delegate');
    expect(result.result).toMatchObject({ status: 'failed', errorCategory: 'workspace' });
  });

  it('rejects source junctions, hardlinks and secret-bearing allowed text', async () => {
    const elsewhere = path.join(fixture.root, 'elsewhere');
    await mkdir(elsewhere);
    const original = path.join(elsewhere, 'calculator.ts');
    await writeFile(original, 'const example = 1;');
    await symlink(elsewhere, path.join(fixture.work, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
    await mkdir(path.join(fixture.work, 'src'));
    await link(original, path.join(fixture.work, 'src', 'calculator.ts'));
    await writeFile(path.join(fixture.work, 'sensitive.ts'), 'apiKey="sk-exampleprivatecredential"');
    const coordinator = runtime();
    await expect(coordinator.dispatch(task(fixture.work, { allowedPaths: ['redirect/calculator.ts'] }), 'delegate'))
      .resolves.toMatchObject({ state: 'failed', result: { errorCategory: 'workspace' } });
    await expect(coordinator.dispatch(task(fixture.work, { id: 'hardlink' }), 'delegate'))
      .resolves.toMatchObject({ state: 'failed', result: { errorCategory: 'workspace' } });
    await expect(coordinator.dispatch(task(fixture.work, { id: 'secret-source', allowedPaths: ['sensitive.ts'] }), 'delegate'))
      .resolves.toMatchObject({ state: 'failed', result: { errorCategory: 'workspace' } });
  });

  it.each([
    ['401 Unauthorized', 'failed', 'authentication'],
    ['429 Too Many Requests', 'blocked_by_quota', 'quota'],
  ])('classifies %s without retrying', async (stderr, state, errorCategory) => {
    const worker = vi.fn(async () => ({ status: 'failed' as const, errorCategory: 'process' as const, stderr }));
    const result = await runtime(fixture.work, worker).dispatch(task(fixture.work, { maxRetries: 3 }), 'delegate');
    expect(result).toMatchObject({ state, result: { errorCategory } });
    expect(worker).toHaveBeenCalledTimes(1);
  });

  it('retries only clean transient failures', async () => {
    const worker = vi.fn<MockWorker>()
      .mockResolvedValueOnce({ status: 'failed', errorCategory: 'process' })
      .mockResolvedValueOnce({ status: 'completed' });
    const result = await runtime(fixture.work, worker).dispatch(task(fixture.work, { maxRetries: 1 }), 'delegate');
    expect(result.state).toBe('completed');
    expect(worker).toHaveBeenCalledTimes(2);
    expect(store.getSession(result.sessionId)?.events.filter((event) => event.state === 'running')).toHaveLength(2);
  });

  it('blocks verified quota exhaustion before execution', async () => {
    const worker = vi.fn(async () => ({}));
    const registry = new AgentRegistry([
      new MockAdapter('mock-codex'), new MockAdapter('mock-claude', worker, {
        provider: 'mock-claude', model: null, status: 'available', source: 'simulated verified provider observation',
        observedAt: new Date().toISOString(), windows: [{
          id: 'short', usedPercent: 100, remainingPercent: 0, confidence: 'verified',
          durationMinutes: 300, resetsAt: new Date(Date.now() + 60_000).toISOString(),
        }],
      }),
    ]);
    const result = await new Coordinator(new ExplicitRouter(registry), store, fixture.work, new ContextManager(fixture.root)).dispatch(task(fixture.work), 'delegate');
    expect(result).toMatchObject({ state: 'blocked_by_quota', result: { errorCategory: 'quota' } });
    expect(worker).not.toHaveBeenCalled();
  });

  it('records a timeout and retains partial structured output', async () => {
    const result = await runtime(fixture.work, async (_task, { signal }) => {
      await delay(5000, undefined, { signal }).catch(() => undefined);
      return { stdout: 'partial', stderr: 'diagnostics' };
    }).dispatch(task(fixture.work, { timeoutMs: 75 }), 'delegate');
    expect(result).toMatchObject({ state: 'timed_out', result: { stdout: 'partial', stderr: 'diagnostics', errorCategory: 'timeout' } });
  });

  it('honors a persisted cancellation issued while the adapter is running', async () => {
    const coordinator = runtime(fixture.work, async (_task, { signal }) => {
      const client = new StateStore(fixture.state);
      try {
        expect(client.requestCancellation('session-001', 'task-001').cancellationRequested).toBe(true);
      } finally {
        client.close();
      }
      await delay(5000, undefined, { signal }).catch(() => undefined);
      return {};
    });
    expect(await coordinator.dispatch(task(fixture.work), 'delegate')).toMatchObject({ state: 'cancelled' });
  });
});
