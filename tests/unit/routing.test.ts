import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { lstat } from 'node:fs/promises';
import { parseClaudeQuota, parseCodexQuota } from '../../src/adapters/quota-telemetry.js';
import { simulatedClaudeQuota } from '../../src/adapters/claude-quota-fixture.js';
import { readClaudeStatusLine, recordClaudeStatusLine } from '../../src/adapters/claude-statusline-store.js';
import { planRoute } from '../../src/core/routing/planner.js';
import { makeResult } from '../../src/protocols/result.js';
import { quotaForDisplay, quotaFreshness } from '../../src/protocols/quota-observation.js';
import type { QuotaSnapshot } from '../../src/protocols/agent-state.js';
import { StateStore } from '../../src/storage/state-store.js';
import { deductReserved, reserveOrchestration } from '../../src/core/routing/project-allocation.js';
import requestExample from '../../examples/routing/calculator.route.json';
import full from '../../examples/routing/claude.subscription.fixture.json';
import partial from '../fixtures/claude-statusline/partial.json';
import consoleFixture from '../fixtures/claude-statusline/console-context-only.json';
import { task, testWorkspace } from '../fixtures/task.js';

const now = new Date('2026-12-12T08:00:00.000Z');
const fiveHourReset = '2026-12-12T11:30:00.000Z';
const weeklyReset = '2026-12-17T08:00:00.000Z';
const epoch = (date: string) => Date.parse(date) / 1000;
const request = () => structuredClone(requestExample);

// In-memory stub of the provider boundary. It is never exported as an observation.
function mockCodexProvider(used = 15, weekly = 20, reset = fiveHourReset, date = now): QuotaSnapshot {
  return {
    ...parseCodexQuota({
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: used, resetsAt: epoch(reset), windowDurationMins: 300 },
        secondary: { usedPercent: weekly, resetsAt: epoch(weeklyReset), windowDurationMins: 10080 },
      },
    }, date),
    provenance: 'provider',
  };
}

describe('subscription telemetry fixtures', () => {
  it('deducts origin orchestration headroom from both verified windows and preserves source measurements', () => {
    const codex = mockCodexProvider(80, 77);
    const claude = simulatedClaudeQuota(full, now);
    const reservations = reserveOrchestration([codex, claude], 'codex', now);
    expect(reservations.map(({ windows }) => windows.map(({ percent }) => percent))).toEqual([[3, 2]]);
    const adjusted = deductReserved([codex, claude], reservations);
    expect(adjusted[0]?.windows.map((window) => window.remainingPercent)).toEqual([17, 21]);
    expect(codex.windows.map((window) => window.remainingPercent)).toEqual([20, 23]);
    expect(adjusted[1]).toEqual(claude);
    expect(reserveOrchestration([codex, claude], 'claude', now)).toEqual([]);
    expect(reserveOrchestration([codex], 'codex', new Date('2026-12-18T00:00:00Z'))).toEqual([]);
  });
  it('normalizes documented Claude percentages, epoch seconds and context', () => {
    const snapshot = simulatedClaudeQuota(full, now);
    expect(snapshot).toMatchObject({
      provider: 'claude', provenance: 'simulated', status: 'available', observedAt: now.toISOString(),
      contextWindow: { capacityTokens: 200000, usedPercent: 19.3, remainingPercent: 80.7, observedAt: now.toISOString() },
      windows: [
        { durationMinutes: 300, usedPercent: 23.5, remainingPercent: 76.5, resetsAt: fiveHourReset, confidence: 'estimated' },
        { durationMinutes: 10080, usedPercent: 41.2, remainingPercent: 58.8, resetsAt: weeklyReset, confidence: 'estimated' },
      ],
    });
    const raw = parseClaudeQuota(full.statusLine, now);
    expect(raw.provenance).toBe('unverified');
    expect(raw.windows.every((window) => window.confidence === 'estimated')).toBe(true);
  });

  it('rebases only explicit simulation and preserves the reset distances', () => {
    const later = new Date('2026-12-12T09:22:30.000Z');
    const rebased = simulatedClaudeQuota(full, later);
    expect(rebased).toMatchObject({ observedAt: later.toISOString(), windows: [
      { resetsAt: '2026-12-12T12:52:30.000Z' }, { resetsAt: '2026-12-17T09:22:30.000Z' },
    ] });
    expect(simulatedClaudeQuota(partial, later).observedAt).toBe(now.toISOString());
  });

  it('normalizes a fractional use value and keeps a reset-only week partial', () => {
    const snapshot = simulatedClaudeQuota(partial, now);
    expect(snapshot).toMatchObject({
      status: 'partial',
      windows: [
        { usedPercent: 95.3, remainingPercent: 4.7, resetsAt: '2026-12-12T08:30:00.000Z' },
        { usedPercent: null, remainingPercent: null, resetsAt: '2026-12-15T08:00:00.000Z' },
      ],
      contextWindow: { capacityTokens: 200000, usedPercent: null, remainingPercent: null },
    });
  });

  it('recognizes API or gateway spend as unrelated to subscription usage', () => {
    const snapshot = simulatedClaudeQuota(consoleFixture, now);
    expect(snapshot).toMatchObject({ status: 'unknown', windows: [], contextWindow: { usedPercent: 10.1 } });
    expect(JSON.stringify(snapshot)).not.toContain('used_usd');
  });

  it('applies the same expiration boundary and stale diagnostics to both providers', () => {
    const expiredAt = new Date(fiveHourReset);
    for (const snapshot of [mockCodexProvider(), simulatedClaudeQuota(full, now)]) {
      const displayed = quotaForDisplay(snapshot, expiredAt);
      expect(displayed.status).toBe('partial');
      expect(displayed.windows.map((window) => window.durationMinutes)).toEqual([10080]);
      expect(displayed.source).toContain('older than 15 minutes');
    }
    expect(quotaFreshness(now.toISOString(), new Date(now.getTime() + 900_000)).state).toBe('fresh');
    expect(quotaFreshness(now.toISOString(), new Date(now.getTime() + 900_001)).state).toBe('stale');
    expect(quotaFreshness(now.toISOString(), new Date(now.getTime() - 1)).state).toBe('clock_mismatch');
  });

  it('retains partial Codex data without guessing at any missing window', () => {
    const snapshot = parseCodexQuota({ rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300 } } }, now);
    expect(snapshot).toMatchObject({ status: 'partial', windows: [
      { remainingPercent: 0, resetsAt: null, durationMinutes: 300 },
    ] });
  });
});

describe('deterministic quota-aware planning', () => {
  const claude = simulatedClaudeQuota(full, now);
  const simulation = { now, mode: 'simulation' as const };

  it('keeps the origin when delegation does not pay for its context or time overhead', () => {
    const plan = planRoute(request(), [mockCodexProvider(), claude], simulation);
    expect(plan).toMatchObject({
      action: 'keep', provider: 'codex', advisoryOnly: true, mode: 'simulation', reason: 'benefit_below_threshold',
    });
    expect(plan.candidates[1]).toMatchObject({ eligible: true, provenance: 'simulated', expectedTokens: 11200, contextHandover: { minutes: 2, tokens: 1200 } });
    expect(plan).toEqual(planRoute(request(), [claude, mockCodexProvider()], simulation));
  });

  it('delegates when a capped account has an eligible subscription alternative in a simulation', () => {
    expect(planRoute(request(), [mockCodexProvider(95), claude], simulation)).toMatchObject({
      action: 'delegate', provider: 'claude', mode: 'simulation', reason: 'origin_ineligible',
    });
    expect(planRoute(request(), [mockCodexProvider(95), claude], { now })).toMatchObject({
      action: 'defer', mode: 'live', retryAfter: fiveHourReset,
      candidates: [
        { reasons: ['300m_below_reserve'] },
        { provenance: 'simulated', eligible: false, reasons: expect.arrayContaining(['trusted_subscription_observation_required']) },
      ],
    });
  });

  it('requires a benefit even if both providers fit and delegate tokens are cheaper', () => {
    const expected = request();
    expected.policy.minimumBenefitMinutes = 3;
    const constrained = mockCodexProvider(79);
    const decision = planRoute(expected, [constrained, claude], simulation);
    expect(decision).toMatchObject({ action: 'delegate', reason: 'meaningful_benefit' });
    expected.policy.handoverMinutes = 30;
    expect(planRoute(expected, [constrained, claude], simulation).action).toBe('keep');
  });

  it('protects both reserves and only hints to refresh after the last applicable reset', () => {
    const plan = planRoute(request(), [mockCodexProvider(99, 99)], { now });
    expect(plan).toMatchObject({ action: 'defer', retryAfter: weeklyReset });
    expect(plan.candidates[0]?.windows.map((window) => window.status)).toEqual(['below_reserve', 'below_reserve']);
  });

  it('rejects stale, missing, expired, and incomplete data individually', () => {
    const stale = mockCodexProvider(4, 4, fiveHourReset, new Date(now.getTime() - 900_001));
    const expired = mockCodexProvider(4, 4, now.toISOString());
    expect(planRoute(request(), [stale], { now }).candidates[0]?.windows[0]?.status).toBe('stale');
    expect(planRoute(request(), [expired], { now }).candidates[0]?.windows[0]?.status).toBe('expired');
    expect(planRoute(request(), [claude], simulation).candidates[0]?.windows[0]?.status).toBe('missing');
    expect(planRoute(request(), [simulatedClaudeQuota(partial, now)], simulation).candidates[1]?.windows[1]?.status).toBe('incomplete');
  });

  it('compares reset distance without spending an expired window', () => {
    const near = mockCodexProvider(63, 20, new Date(now.getTime() + 60_000).toISOString());
    const far = mockCodexProvider(63);
    const pressure = (quota: QuotaSnapshot) => planRoute(request(), [quota], { now }).candidates[0]?.windows[0]?.pressure;
    expect(pressure(near)).toBeLessThan(pressure(far)!);
  });

  it('conservatively blocks a worker with insufficient context after handover', () => {
    const expected = request();
    expected.profiles[1]!.contextCapacityTokens = 12000; // 10800 usable, 11200 required.
    const plan = planRoute(expected, [mockCodexProvider(), claude], simulation);
    expect(plan.candidates[1]).toMatchObject({ eligible: false, reasons: ['insufficient_context'], usableContextTokens: 10800, requiredContextTokens: 11200 });
  });

  it('rejects API or ambiguous quota even when both windows have plenty of headroom', () => {
    const expected = request();
    const profiles = expected.profiles.map((item) => item.provider === 'claude' ? { ...item, billing: 'api' } : item);
    const decision = planRoute({ ...expected, profiles }, [mockCodexProvider(95), claude], simulation);
    expect(decision).toMatchObject({ action: 'defer' });
    expect(decision.candidates[1]?.reasons).toContain('subscription_billing_required');
    const ambiguous = mockCodexProvider();
    ambiguous.windows = [...ambiguous.windows, ambiguous.windows[0]!];
    expect(planRoute(request(), [ambiguous], { now }).candidates[0]?.windows[0]?.status).toBe('ambiguous');
    expect(planRoute(request(), [ambiguous, mockCodexProvider()], { now }).candidates[0]?.reasons).toContain('ambiguous_observation');
  });

  it('never combines separate Codex metered buckets into one account estimate', () => {
    const mixed = mockCodexProvider();
    mixed.windows[0]!.id = 'one/primary';
    mixed.windows[1]!.id = 'other/secondary';
    expect(planRoute(request(), [mixed], { now }).action).toBe('defer');
  });

  it('calibrates the complexity estimates with bounded token and duration history', () => {
    const expected = request();
    const high = { ...expected, task: { ...expected.task, complexity: 'high' } };
    const baseline = planRoute(high, [mockCodexProvider(), claude], simulation);
    expect(baseline.candidates[0]?.expectedTokens).toBe(13500);
    const history = Array.from({ length: 5 }, () => ({ provider: 'codex', durationMs: 12_000_000, tokens: 1_000_000 }));
    const plan = planRoute(high, [mockCodexProvider(), claude], { ...simulation, history });
    expect(plan.candidates[0]?.expectedTokens).toBe(21000);
    expect(plan.candidates[0]?.estimatedMinutes).toBeCloseTo(25.2);
    expect(plan.candidates[0]?.historySamples).toEqual({ tokens: 5, duration: 5 });
  });

  it('requires a declared origin, rejects duplicate providers and checks confidence even with live provenance', () => {
    const expected = request();
    expect(() => planRoute({ ...expected, profiles: [expected.profiles[1]] }, [], { now })).toThrow(/including the task origin/);
    expect(() => planRoute({ ...expected, profiles: [expected.profiles[0], expected.profiles[0]] }, [], { now })).toThrow(/unique profiles/);
    const weak = mockCodexProvider();
    weak.windows[0]!.confidence = 'estimated';
    expect(planRoute(expected, [weak], { now }).candidates[0]?.windows[0]?.status).toBe('untrusted');
  });
});

describe('local routing data boundaries', () => {
  let fixture: Awaited<ReturnType<typeof testWorkspace>>;
  beforeEach(async () => { fixture = await testWorkspace(); });
  afterEach(async () => { await fixture.dispose(); });

  it('never writes the simulation envelope into the official callback cache', async () => {
    const cache = path.join(fixture.root, 'telemetry.json');
    expect(await recordClaudeStatusLine(full, cache, now)).toBeNull();
    simulatedClaudeQuota(full, now);
    await expect(lstat(cache)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('drops older quota when an actual callback shape shows a new response without subscription windows', async () => {
    const cache = path.join(fixture.root, 'telemetry.json');
    await recordClaudeStatusLine(full.statusLine, cache, now);
    const later = new Date(now.getTime() + 2000);
    await recordClaudeStatusLine(consoleFixture.statusLine, cache, later);
    expect(await readClaudeStatusLine(cache, later)).toMatchObject({
      observedAt: later.toISOString(), windows: [], status: 'unknown', contextWindow: { usedPercent: 10.1 },
    });
  });

  it('reads recent completed records for the same task type and provider from SQLite', () => {
    const store = new StateStore(fixture.state);
    try {
      const first = task(fixture.work, { target: 'codex' });
      const second = task(fixture.work, { target: 'claude', id: 'task-002', type: 'testing' });
      const third = task(fixture.work, { target: 'codex', id: 'task-003' });
      for (const input of [first, second, third]) {
        store.register(input);
        const status = input.id === third.id ? 'failed' : 'completed';
        store.transition(input, ['queued'], status, 1, makeResult(input.id, input.target, {
          status, summary: 'In-memory test history', durationMs: 12000,
          usage: { inputTokens: 300, outputTokens: 200, quotaBefore: null, quotaAfter: null },
        }));
      }
      expect(store.routingHistory('implementation', ['codex', 'claude'])).toEqual([
        { provider: 'codex', durationMs: 12000, tokens: 500 },
      ]);
    } finally {
      store.close();
    }
  });
});
