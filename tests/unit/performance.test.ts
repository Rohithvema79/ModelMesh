import { describe, expect, it } from 'vitest';
import { quotaDeltas } from '../../src/core/performance/quota-delta.js';
import { taskObservation } from '../../src/core/performance/observation.js';
import { capabilityProfiles, intervalForecast, predictPerformance, predictionAccuracy } from '../../src/core/performance/predictor.js';
import { planRoute } from '../../src/core/routing/planner.js';
import type { PerformanceObservation } from '../../src/protocols/performance.js';
import type { QuotaSnapshot } from '../../src/protocols/agent-state.js';
import { StateStore } from '../../src/storage/state-store.js';
import { makeResult } from '../../src/protocols/result.js';
import path from 'node:path';
import { readClaudeContextForStage, recordClaudeStatusLine } from '../../src/adapters/claude-statusline-store.js';
import { testWorkspace, task } from '../fixtures/task.js';

const date = (value: number) => new Date(Date.parse('2026-12-12T08:00:00Z') + value).toISOString();
const at = new Date(date(60 * 60_000));
function quota(provider: string, observedAt: string, short: number, weekly: number, model: string | null = null): QuotaSnapshot {
  return {
    provider, model, source: 'Provider-shaped unit fixture', status: 'available', observedAt, provenance: 'provider',
    windows: [
      { id: provider + '/primary', durationMinutes: 300, resetsAt: date(4 * 60 * 60_000), usedPercent: short, remainingPercent: 100 - short, confidence: 'verified' },
      { id: provider + '/secondary', durationMinutes: 10080, resetsAt: date(6 * 24 * 60 * 60_000), usedPercent: weekly, remainingPercent: 100 - weekly, confidence: 'verified' },
    ],
  };
}

// These rows are in-memory stand-ins for official evidence. No fixture is registered as a real provider run on disk.
function observed(index = 0, patch: Partial<PerformanceObservation> = {}): PerformanceObservation {
  const start = 2000 + 60_000 * index;
  const end = start + 30_000;
  return {
    taskId: 'task-' + index, sessionId: 'session-prediction', attempt: 1, provider: 'codex',
    projectId: 'project-fixture', projectTaskId: 'frontend', kind: 'real', billing: 'subscription',
    model: 'codex-fixture', modelSource: 'reported', category: 'frontend', complexity: 'medium', projectTasks: 6,
    relevantFiles: 3, estimatedContextTokens: 5000, contextWindow: null,
    startedAt: date(start), endedAt: date(end), outcome: 'completed', durationSource: 'reported',
    planningMs: 1000, handoverMs: 2000, integrationMs: 3000, validationMs: 4000, executionMs: 30_000,
    inputTokens: 4000, outputTokens: 1000, cachedInputTokens: 750, retries: 0, acceptance: 'passed', contractViolation: false,
    before: quota('codex', date(start - 1000), 28, 10), after: quota('codex', date(end + 1000), 32, 12),
    attribution: 'operator_confirmed_exclusive', settled: true, resolutionPercent: 1,
    forecast: [{ period: 300, point: 3, upper: 4.5, samples: 0 }], ...patch,
  };
}

describe('quota evidence', () => {
  it('reports independent deltas and conservative rounding bounds', () => {
    expect(quotaDeltas(observed())).toMatchObject([
      { period: 300, status: 'measured', observedChange: 4, lower: 3, upper: 5 },
      { period: 10080, status: 'measured', observedChange: 2, lower: 1, upper: 3 },
    ]);
  });

  it('leaves zero and one-point changes below resolution', () => {
    const observation = observed();
    const after = quota('codex', observation.after!.observedAt, 28, 11);
    expect(quotaDeltas({ ...observation, after })).toMatchObject([
      { status: 'below_resolution', observedChange: 0, lower: 0, upper: 1 },
      { status: 'below_resolution', observedChange: 1, lower: 0, upper: 2 },
    ]);
  });

  it('rejects resets independently, even if the displayed counters rose', () => {
    const observation = observed();
    observation.after!.windows[0]!.resetsAt = date(5 * 60 * 60_000);
    expect(quotaDeltas(observation).map((item) => item.status)).toEqual(['quota_reset', 'measured']);
  });

  it('distinguishes missing, stale, delayed, and unexplained decreases', () => {
    const observation = observed();
    expect(quotaDeltas({ ...observation, after: null })[0]?.status).toBe('missing');
    expect(quotaDeltas({ ...observation, startedAt: null })[0]?.status).toBe('stale');
    expect(quotaDeltas({ ...observation, settled: false })[0]?.status).toBe('delayed');
    expect(quotaDeltas({ ...observation, after: quota('codex', observation.after!.observedAt, 26, 12) })[0]?.status).toBe('non_monotonic');
  });

  it('excludes other sessions, unknown attribution, mixed scopes, simulation and API billing', () => {
    const observation = observed();
    expect(quotaDeltas({ ...observation, attribution: 'concurrent' })[0]).toMatchObject({ status: 'concurrent', observedChange: 4 });
    expect(quotaDeltas({ ...observation, attribution: 'unknown' })[0]?.status).toBe('unattributed');
    expect(quotaDeltas({ ...observation, kind: 'simulated' })[0]?.status).toBe('unverified');
    expect(quotaDeltas({ ...observation, billing: 'api' })[0]?.status).toBe('not_applicable');
    expect(quotaDeltas({ ...observation, after: { ...observation.after!, model: 'different-model' } })[0]?.status).toBe('scope_mismatch');
  });
});

describe('adaptive prediction and capability reporting', () => {
  const query = {
    provider: 'codex', model: 'codex-fixture', billing: 'subscription', category: 'frontend', complexity: 'medium',
    projectTasks: 6, contextTokens: 5000, mode: 'live', delegated: false, at,
  } as const;
  const settings = { shortPoint: 6, weeklyPoint: 2, executionMinutes: 4, handoverMinutes: 1 };
  const rows = Array.from({ length: 5 }, (_, index) => observed(index));

  it('withholds calibration below threshold and applies the configured cold margin', () => {
    const cold = predictPerformance(rows.slice(0, 4), query, { ...settings, coldMargin: 0.5 });
    expect(cold.quota.fiveHour).toEqual({ state: 'uncalibrated', samples: 4, point: 6, lower: 3, upper: 9 });
    expect(cold.expectedMinutes).toBe(4);
  });

  it('uses separate calibrated intervals and widens uncertainty after movement', () => {
    const calibrated = predictPerformance(rows, query, settings);
    expect(calibrated.quota).toMatchObject({
      fiveHour: { point: 4, lower: 3, upper: 5, samples: 5, state: 'calibrated' },
      weekly: { point: 2, lower: 1, upper: 3, samples: 5, state: 'calibrated' },
    });
    const steady = Array.from({ length: 5 }, () => ({ point: 4, lower: 3, upper: 5 }));
    const changed = intervalForecast([...steady, { point: 9, lower: 8, upper: 10 }], 3, 5);
    expect(changed.point).toBeGreaterThan(4);
    expect(changed.upper - changed.lower).toBeGreaterThan(2);
  });

  it('does not learn from a different category, context scale, model, future row, or simulated prior in live routing', () => {
    const unmatched = rows.flatMap((row) => [
      { ...row, category: 'backend' as const }, { ...row, kind: 'simulated' as const }, { ...row, model: 'unknown-model' },
      { ...row, estimatedContextTokens: 200 }, { ...row, billing: 'api' as const }, { ...row, endedAt: date(61 * 60_000) },
    ]);
    const prediction = predictPerformance(unmatched, query, settings);
    expect(prediction.historySamples).toBe(0);
    expect(prediction.quota.fiveHour.state).toBe('uncalibrated');
  });

  it('penalizes historical rework and handover effort only after comparable evidence', () => {
    const rework = rows.map((row) => ({ ...row, acceptance: 'failed' as const, delegated: true, handoverMs: 150_000,
      handoverOverheadMs: 120_000, integrationMs: 60_000 }));
    const plan = predictPerformance(rework, { ...query, delegated: true }, settings);
    expect(plan.reworkProbability).toBe(1);
    expect(plan.execution.point).toBe(0.5);
    expect(plan.handover.point).toBe(2);
    expect(plan.integration.point).toBe(1);
    expect(plan.expectedMinutes).toBe(4);
    expect(predictPerformance(rework, query, settings).handover.point).toBe(0);
    expect(predictPerformance(rework.map((row) => ({ ...row, handoverOverheadMs: null })),
      { ...query, delegated: true }, settings).handover.state).toBe('uncalibrated');
  });

  it('separates capability profiles and scores issued forecasts only against qualified measurements', () => {
    const profiles = capabilityProfiles([...rows, { ...observed(6), kind: 'mock', acceptance: 'unknown' }]);
    expect(profiles[0]?.categories.find((item) => item.category === 'frontend')).toMatchObject({
      state: 'calibrated', acceptanceRate: 1, measuredQuotaSamples: { fiveHour: 5, weekly: 5 },
    });
    expect(profiles[0]?.categories.find((item) => item.category === 'database')).toMatchObject({ state: 'uncalibrated', samples: 0 });
    expect(profiles[1]?.kind).toBe('mock');
    expect(profiles[0]?.categories.find((item) => item.category === 'frontend')?.meanMeasuredQuotaPoints).toEqual({ fiveHour: 4, weekly: 2 });
    expect(predictionAccuracy([...rows, observed(6, { settled: false })])).toEqual([
      { provider: 'codex', model: 'codex-fixture', period: 300, samples: 5, meanAbsoluteErrorPoints: 1, upperCoverage: 1 },
    ]);
  });

  it('admits a learned safe cost when cold-start uncertainty would exceed the reserve', () => {
    const request = {
      task: { origin: 'codex', type: 'implementation', category: 'frontend', projectTasks: 6, complexity: 'medium',
        estimatedMinutes: 5, inputTokens: 4000, outputTokens: 1000 },
      profiles: [{ provider: 'codex', model: 'codex-fixture', billing: 'subscription', contextCapacityTokens: 100_000,
        tokensPerPercentagePoint: { fiveHour: 500, weekly: 4000 } }],
    };
    const current = [quota('codex', at.toISOString(), 77, 25)];
    const cold = planRoute(request, current, { now: at, performance: [] });
    expect(cold.action).toBe('defer');
    expect(planRoute(request, current, { now: at, performance: rows }).action).toBe('keep');
    const simulated = rows.map((row) => ({ ...row, kind: 'simulated' as const }));
    expect(planRoute(request, current, { now: at, performance: simulated }).action).toBe('defer');
  });
});

it('persists retries, real/mock separation, and unknown measurements across SQLite reopen', async () => {
  const fixture = await testWorkspace();
  let store = new StateStore(fixture.state);
  try {
    const input = task(fixture.work, { target: 'mock', performance: { category: 'debugging', complexity: 'medium', contextTokens: 5000 } });
    store.register(input, { kind: 'mock', estimate: input.performance, planningMs: 12 });
    expect(store.transition(input, ['queued'], 'running', 1)).toBe(true);
    store.transition(input, ['running'], 'queued', 1, makeResult(input.id, 'mock', { status: 'failed', summary: 'First failure', durationMs: 14 }));
    store.transition(input, ['queued'], 'running', 2);
    store.transition(input, ['running'], 'completed', 2, makeResult(input.id, 'mock', { status: 'completed', summary: 'Retry passed', durationMs: 25 }));
    store.completePerformance(input.id, { acceptance: 'passed', validationMs: 3 });
    store.close();
    store = new StateStore(fixture.state, true);
    const records = store.performanceHistory(10, 'mock');
    expect(records).toHaveLength(2);
    expect(records.find((item) => item.attempt === 2)).toMatchObject({
      category: 'debugging', retries: 1, executionMs: 25, planningMs: 12, validationMs: 3, acceptance: 'passed',
      inputTokens: null, outputTokens: null, cachedInputTokens: null, contextWindow: null,
    });
    expect(store.performanceHistory(10, 'real')).toEqual([]);
  } finally {
    store.close();
    await fixture.dispose();
  }
});


it('derives execution and isolated handover time when a manual result includes execution timestamps', () => {
  const input = task('.', { origin: 'codex', target: 'claude' });
  const event = {
    taskId: input.id, sessionId: input.sessionId, provider: input.target, state: 'awaiting_user_execution' as const,
    attempt: 1, timestamp: date(0), durationMs: null, exitCode: null, errorCategory: null,
  };
  const result = makeResult(input.id, input.target, { status: 'completed', summary: 'Imported result' });
  const baseline = taskObservation(input, result, 1, { kind: 'real' }, [event], date(100_000));
  expect(baseline).toMatchObject({ executionMs: null, handoverMs: 100_000, handoverOverheadMs: null });
  const reported = { ...result, usage: { ...result.usage, telemetry: { startedAt: date(20_000), endedAt: date(80_000) } } };
  expect(taskObservation(input, reported, 1, { kind: 'real' }, [event], date(100_000)))
    .toMatchObject({ executionMs: 60_000, handoverMs: 100_000, handoverOverheadMs: 40_000, durationSource: 'reported' });
});

it('associates Claude context only with the matching workspace and measurement interval', async () => {
  const fixture = await testWorkspace();
  try {
    const file = path.join(fixture.state, 'statusline', 'telemetry.json');
    const stage = path.join(fixture.work, 'modelmesh-worker-first', 'workspace');
    const other = path.join(fixture.work, 'modelmesh-worker-second', 'workspace');
    const before = '2026-12-12T06:00:00.000Z';
    const after = '2026-12-12T06:10:00.000Z';
    const at = new Date('2026-12-12T06:05:00.000Z');
    const input = {
      cwd: other, workspace: { project_dir: stage, current_dir: other },
      context_window: { context_window_size: 200000, used_percentage: 18, remaining_percentage: 82, total_input_tokens: 3200 },
    };
    await recordClaudeStatusLine(input, file, at);
    expect((await readClaudeContextForStage(stage, before, after, file))?.usedPercent).toBe(18);
    expect(await readClaudeContextForStage(other, before, after, file)).toBeUndefined();
    expect(await readClaudeContextForStage(stage, '2026-12-12T06:06:00.000Z', after, file)).toBeUndefined();
    await recordClaudeStatusLine({ ...input, workspace: { project_dir: fixture.work } }, file, new Date('2026-12-12T06:07:00.000Z'));
    expect(await readClaudeContextForStage(stage, before, after, file)).toBeUndefined();
  } finally {
    await fixture.dispose();
  }
});
