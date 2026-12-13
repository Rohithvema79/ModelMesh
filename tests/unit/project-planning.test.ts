import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { validatePlan, graphView } from '../../src/core/coordination/project-graph.js';
import { contractRevision, evaluateChange, validateContract } from '../../src/core/coordination/contracts.js';
import { allocateProject } from '../../src/core/routing/project-allocation.js';
import type { ProjectPlan, ProjectTask } from '../../src/protocols/project.js';
import type { QuotaSnapshot } from '../../src/protocols/agent-state.js';

const now = new Date('2026-12-12T08:00:00Z');
const reset = '2026-12-12T12:00:00.000Z';
const weekly = '2026-12-18T08:00:00.000Z';
const docs = { openapi: '3.1.0', info: { title: 'Demo', version: '1' }, paths: { '/v1/a': { get: { responses: { 200: { description: 'OK' } } } } } };

function task(id: string, fields: Partial<ProjectTask> = {}): ProjectTask {
  return { id, description: id, category: 'implementation', kind: 'worker', dependencies: ['define'], assignedAgent: null,
    relevantFiles: [], allowedPaths: [id + '.ts'], expectedOutputs: [id + '.ts'], contracts: ['contracts/api.json'], contractVersion: 1,
    estimates: { inputTokens: 5000, outputTokens: 1000, estimatedMinutes: 6, complexity: 'medium' }, acceptanceTests: ['Check the output'],
    checks: [], maxRetries: 1, timeoutMs: 5000, state: 'pending', ...fields };
}
function plan(): ProjectPlan {
  return {
    id: 'unit-project', workspace: '.', baseCommit: 'a'.repeat(40), baseFiles: [], status: 'planned',
    requirements: ['Build feature'], stack: ['TypeScript'], architecture: ['Define shared API first'],
    contracts: [{ path: 'contracts/api.json', kind: 'openapi', content: JSON.stringify(docs) }],
    acceptanceCriteria: ['Complete checks'], checks: [],
    tasks: [task('define', { dependencies: [], category: 'planning', kind: 'local', allowedPaths: [], expectedOutputs: [], contracts: [] }),
      task('frontend'), task('backend'), task('finish', { kind: 'local', category: 'validation', dependencies: ['frontend', 'backend'],
        allowedPaths: [], expectedOutputs: [], contracts: [] })],
    strategy: { mode: 'mock', origin: 'mock-1', maxConcurrent: 2, minParallelBenefitMinutes: 1, setupMinutes: 0,
      providers: ['mock-1', 'mock-2'].map((provider) => ({ provider, maxConcurrent: 1, billing: 'subscription',
        contextCapacityTokens: 100000, tokensPerPercentagePoint: { fiveHour: 1000, weekly: 5000 } })),
      routingPolicy: { maxAgeMinutes: 15, reserveFiveHourPercent: 15, reserveWeeklyPercent: 20, reserveContextPercent: 10,
        handoverTokens: 50, handoverMinutes: 0.1, minimumBenefitMinutes: 3, minimumBenefitPercent: 10 } },
  };
}
function quota(provider: string, remaining = 90): QuotaSnapshot {
  return { provider, model: null, provenance: 'simulated', source: 'Unit fixture', status: 'available',
    observedAt: now.toISOString(), windows: [
      { id: 'short', durationMinutes: 300, remainingPercent: remaining, usedPercent: 100 - remaining, confidence: 'estimated', resetsAt: reset },
      { id: 'weekly', durationMinutes: 10080, remainingPercent: 90, usedPercent: 10, confidence: 'estimated', resetsAt: weekly },
    ] };
}

describe('validated task graph', () => {
  it('reports topological order, ready tasks and critical path', () => {
    const validated = validatePlan(plan());
    const graph = graphView(validated, { define: 'completed' });
    expect(graph.waves).toEqual([['define'], ['frontend', 'backend'], ['finish']]);
    expect(graph.criticalPathMinutes).toBe(18);
    expect(graph.tasks.filter((entry) => entry.ready).map((entry) => entry.id)).toEqual(['frontend', 'backend']);
    expect(graphView(validated, { define: 'failed' }).tasks.find((entry) => entry.id === 'frontend')?.failedDependencies).toEqual(['define']);
  });

  it('rejects malformed plans, circular dependencies, duplicate IDs and unknown dependencies', () => {
    expect(() => validatePlan({ id: 'bad' })).toThrow(z.ZodError);
    const cyclic = plan();
    cyclic.tasks[0]!.dependencies = ['finish'];
    expect(() => validatePlan(cyclic)).toThrow(/Circular/);
    const duplicate = plan();
    duplicate.tasks.push(duplicate.tasks[1]!);
    expect(() => validatePlan(duplicate)).toThrow(/Duplicate/);
    const unknown = plan();
    unknown.tasks[1]!.dependencies = ['missing'];
    expect(() => validatePlan(unknown)).toThrow(/Unknown project dependency/);
  });

  it('enforces contract-first dependencies and rejects aliased file owners or parallel readers', () => {
    const missing = plan();
    missing.tasks[1]!.dependencies = [];
    expect(() => validatePlan(missing)).toThrow(/planning dependency/i);
    const conflict = plan();
    conflict.tasks[2]!.relevantFiles = ['frontend.ts'];
    expect(() => validatePlan(conflict)).toThrow(/requires a dependency/);
    conflict.tasks[2]!.dependencies = ['frontend'];
    expect(validatePlan(conflict).tasks).toHaveLength(4);
    conflict.tasks[2]!.relevantFiles = ['FRONTEND.TS'];
    expect(() => validatePlan(conflict)).toThrow(/Aliased/);
  });
});

describe('project allocation', () => {
  it('trades handover overhead against parallel scheduling across the graph', () => {
    const validated = validatePlan(plan());
    const allocation = allocateProject(validated, { define: 'completed' }, [quota('mock-1'), quota('mock-2')], { now });
    expect(allocation.strategy).toBe('multi-agent');
    const implementations = allocation.allocations.filter((item) => ['frontend', 'backend'].includes(item.taskId));
    expect(new Set(implementations.map((item) => item.provider)).size).toBe(2);
    expect(implementations.map((item) => item.start)).toEqual([0, 0]);
    expect(allocation.single.estimatedMinutes).toBeGreaterThan(allocation.multi.estimatedMinutes);
    validated.strategy.routingPolicy.handoverMinutes = 20;
    expect(allocateProject(validated, { define: 'completed' }, [quota('mock-1'), quota('mock-2')], { now }).strategy).toBe('origin-only');
  });

  it('prevents two tasks from sharing the same quota headroom concurrently or sequentially', () => {
    const validated = validatePlan(plan());
    const single = [quota('mock-1', 23)];
    const decisions = allocateProject(validated, { define: 'completed' }, single, { now });
    expect(decisions.allocations.filter((item) => item.provider)).toHaveLength(1);
    expect(decisions.blocked).toContain('finish');
    const active = [{ provider: 'mock-1', windows: [{ periodMinutes: 300 as const, resetsAt: reset, percent: 3 }] }];
    expect(allocateProject(validated, { define: 'completed' }, single, { now, reservations: active }).allocations).toHaveLength(0);
  });

  it('keeps simulations ineligible in a live project', () => {
    const live = validatePlan(plan());
    live.strategy.mode = 'live';
    const allocation = allocateProject(live, { define: 'completed' }, [quota('mock-1'), quota('mock-2')], { now });
    expect(allocation.allocations).toHaveLength(0);
    expect(allocation.blocked).toEqual(['frontend', 'backend', 'finish']);
  });

  it('accounts for already-attached worker slots before planning the rest of the graph', () => {
    const validated = validatePlan(plan());
    validated.strategy.maxConcurrent = 1;
    const allocation = allocateProject(validated, { define: 'completed', frontend: 'awaiting_user_execution' },
      [quota('mock-1'), quota('mock-2')], { now, activeAssignments: { frontend: 'mock-1' } });
    expect(allocation.allocations.find((item) => item.taskId === 'backend')?.start).toBeGreaterThanOrEqual(6);
  });
});

describe('contract checks', () => {
  it('rejects malformed OpenAPI and JSON Schema and checks TypeScript syntax', () => {
    expect(() => validateContract({ path: 'contracts/a.json', kind: 'openapi', content: '{}' })).toThrow(/Invalid openapi/);
    expect(() => validateContract({ path: 'contracts/a.json', kind: 'json-schema', content: '{"type":"banana"}' })).toThrow(/Invalid json-schema/);
    expect(() => validateContract({ path: 'contracts/a.ts', kind: 'typescript', content: 'export interface }' })).toThrow(/Invalid typescript/);
  });

  it('hashes authoritative documents and distinguishes additive paths from potentially breaking changes', () => {
    const validated = validatePlan(plan());
    const current = contractRevision(validated, now);
    const next = { ...docs, paths: { ...docs.paths, '/v1/b': docs.paths['/v1/a'] } };
    const request = {
      id: 'new-route', requestingAgent: 'mock-1', taskId: 'backend', currentVersion: 1,
      reason: 'Add an endpoint', classification: 'non-breaking' as const,
      affectedInterfaces: ['/v1/b'], affectedTasks: ['backend'],
      proposed: { ...validated.contracts[0]!, content: JSON.stringify(next) },
    };
    expect(current.documents[0]?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(evaluateChange(validated, current, request)).toMatchObject({
      compatibility: 'additive-paths', requiresBreakingApproval: false, affectedTasks: ['frontend', 'backend', 'finish'],
    });
    expect(evaluateChange(validated, current, { ...request, proposed: { ...request.proposed, content: JSON.stringify({
      ...docs, paths: { '/v1/b': docs.paths['/v1/a'] },
    }) } }).requiresBreakingApproval).toBe(true);
    expect(() => evaluateChange(validated, current, { ...request, currentVersion: 2 })).toThrow(/stale/);
  });
});
