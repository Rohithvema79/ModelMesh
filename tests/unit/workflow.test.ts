import { describe, expect, it, vi } from 'vitest';
import { inlineStockSchemaReferences, workflowCommand } from '../../src/cli/workflow.js';
import { localCodexQuotaIsEligible, localCodexResult } from '../../src/core/coordination/local-codex.js';
import { CodexAdapter } from '../../src/adapters/codex-adapter.js';
import { acquireHandoverLease } from '../../src/core/coordination/coordinator.js';
import type { QuotaSnapshot } from '../../src/protocols/agent-state.js';
import type { ProjectState, Attempt } from '../../src/storage/project-store.js';
import type { ProcessResult } from '../../src/core/process/process-runner.js';
import { task, testWorkspace } from '../fixtures/task.js';

const options = { adapters: [], signal: new AbortController().signal,
  codexQuota: async () => { throw new Error('Unexpected provider call'); },
  claudeQuota: async () => { throw new Error('Unexpected provider call'); },
};
const outcome = (data: Partial<ProcessResult> = {}): ProcessResult =>
  ({ reason: 'exited', stdout: '', stderr: '', exitCode: 0, durationMs: 1000, signal: null, ...data });
const now = new Date('2026-12-12T10:00:00Z');
const reset = '2026-12-12T15:00:00Z';

describe('skill workflow controls', () => {
  it('publishes plan and stock schemas without calling providers', async () => {
    expect(await workflowCommand(['schema'], options)).toMatchObject({ properties: { tasks: { type: 'array' }, strategy: { type: 'object' } } });
    expect(await workflowCommand(['schema', '--template', 'stock'], options)).toMatchObject({
      properties: { openapi: { type: 'object' }, architecture: { type: 'array' } },
    });
  });

  it('blocks staged worker sessions before reading plans or creating handovers', async () => {
    vi.stubEnv('MODELMESH_ROLE', 'worker');
    try {
      await expect(workflowCommand(['start', '--plan', 'unused.json'], options)).rejects.toThrow(/workers and reviewers cannot dispatch/i);
      await expect(workflowCommand(['stock'], options)).rejects.toThrow(/workers and reviewers cannot dispatch/i);
      await expect(workflowCommand(['run-local-codex', '--id', 'test', '--task', 'backend', '--approve-turn'], options))
        .rejects.toThrow(/workers and reviewers cannot dispatch/i);
    } finally { vi.unstubAllEnvs(); }
    await expect(workflowCommand(['run-local-codex', '--id', 'test', '--task', 'backend'], options)).rejects.toThrow(/explicit approval/);
  });

  it('resolves stock OpenAPI response schemas without any external fetches', () => {
    const data = { openapi: '3.1.0', paths: { '/api/stocks': { schema: { $ref: '#/components/schemas/Stock' } } },
      components: { schemas: { Stock: { type: 'object' } } } };
    expect(inlineStockSchemaReferences(data).paths).toEqual({ '/api/stocks': { schema: { type: 'object' } } });
    expect(() => inlineStockSchemaReferences({ ...data, paths: { x: { $ref: 'https://invalid.example/schema' } } })).toThrow(/component schema/);
    expect(() => inlineStockSchemaReferences({ ...data, components: { schemas: { Stock: { $ref: '#/components/schemas/Stock' } } } }))
      .toThrow(/non-recursive/);
  });

  it('fails closed for mismatched, simulated, depleted and stale subscription reservations', () => {
    const attempt: Attempt = {
      id: 'test-task', sessionId: 'test-session', provider: 'codex', startedAt: now.toISOString(), fileBaselines: {},
      dispatchCheckpoint: 'a'.repeat(40), contractHashes: {}, contractVersion: 1, reservation: {
        provider: 'codex', windows: [300, 10080].map((periodMinutes) => ({ periodMinutes: periodMinutes as 300 | 10080, resetsAt: reset, percent: 7 })),
      },
    };
    const state = {
      plan: { strategy: { routingPolicy: { maxAgeMinutes: 15, reserveFiveHourPercent: 15, reserveWeeklyPercent: 20 } } },
      tasks: { backend: { attempts: [attempt] } },
    } as unknown as ProjectState;
    const snapshot: QuotaSnapshot = {
      provider: 'codex', status: 'available', model: null, observedAt: now.toISOString(), source: 'fixture',
      provenance: 'provider', windows: [300, 10080].map((durationMinutes) => ({ id: 'codex/' + durationMinutes,
        durationMinutes, usedPercent: 60, remainingPercent: 40, resetsAt: reset, confidence: 'verified' })),
    };
    expect(localCodexQuotaIsEligible(state, attempt, snapshot, now)).toBe(true);
    expect(localCodexQuotaIsEligible(state, attempt, { ...snapshot, provenance: 'simulated' }, now)).toBe(false);
    expect(localCodexQuotaIsEligible(state, attempt, { ...snapshot, windows: snapshot.windows.slice(0, 1) }, now)).toBe(false);
    expect(localCodexQuotaIsEligible(state, attempt, { ...snapshot, windows: snapshot.windows.map((w) => ({ ...w, remainingPercent: 21 })) }, now)).toBe(false);
    expect(localCodexQuotaIsEligible(state, attempt, { ...snapshot, windows: snapshot.windows.map((w) => ({ ...w, resetsAt: '2026-12-13T15:00:00Z' })) }, now)).toBe(false);
    expect(localCodexQuotaIsEligible(state, attempt, snapshot, new Date(now.getTime() + 16 * 60_000))).toBe(false);
  });

  it('does not classify a provider turn as a complete assignment if native approvals blocked its commands', () => {
    const usage = { input_tokens: 123, output_tokens: 5, cached_input_tokens: 50 };
    const rejected = { type: 'item.completed', item: { type: 'command_execution', exit_code: null } };
    const completed = { type: 'turn.completed', usage };
    const result = localCodexResult(task('.', { target: 'codex' }),
      outcome({ stdout: [rejected, completed].map((entry) => JSON.stringify(entry)).join('\n') }), now.toISOString(), now.toISOString());
    expect(result).toMatchObject({ invoked: true, result: { status: 'blocked_by_provider_policy', inputTokens: 123, outputTokens: 5,
      telemetry: { billing: 'subscription', cachedInputTokens: 50 } } });
    const success = localCodexResult(task('.', { target: 'codex' }), outcome({ stdout: JSON.stringify(completed) }),
      now.toISOString(), now.toISOString());
    expect(success.result.status).toBe('completed');
  });

  it('rejects API-key sign-in before reading account quota or invoking a turn', async () => {
    const requests: string[] = [];
    const adapter = new CodexAdapter(async () => ({ file: 'codex-fixture', prefix: [] }), async (_file, args) => {
      requests.push(args.join(' '));
      return outcome({ stdout: 'Logged in using an API key' });
    });
    expect(await adapter.readLocalSubscriptionAvailability('.')).toBeNull();
    expect(requests).toEqual(['login status']);
  });

  it('releases the staged result lease and prevents simultaneous imports', async () => {
    const fixture = await testWorkspace();
    try {
      const release = await acquireHandoverLease(fixture.work);
      try { await expect(acquireHandoverLease(fixture.work)).rejects.toThrow(/already handling/); }
      finally { release(); }
      (await acquireHandoverLease(fixture.work))();
    } finally { await fixture.dispose(); }
  });
});
