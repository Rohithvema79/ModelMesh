import { z } from 'zod';
import type { QuotaSnapshot } from '../../protocols/agent-state.js';
import { BenchmarkStrategy } from '../../protocols/benchmark.js';
import type { ProjectTask } from '../../protocols/project.js';
import { allocateProject } from '../routing/project-allocation.js';
import { orderedTasks } from '../coordination/project-graph.js';
import { benchmarkDigest, workloadIds, workloadPlan } from './workloads.js';

const epoch = Date.parse('2026-01-01T00:00:00Z');
const count = z.number().nonnegative();
const periodUse = z.strictObject({ consumedPoints: count, remainingPercent: count, externalPoints: count });
const usage = z.strictObject({
  provider: z.string(), condition: z.string(), inputTokens: count, outputTokens: count, agentMs: count,
  fiveHour: periodUse, weekly: periodUse,
});
const Attempt = z.strictObject({
  taskId: z.string(), provider: z.string().nullable(), startMs: count, finishMs: count,
  outcome: z.enum(['passed', 'contract_violation', 'test_failure', 'quota_exhausted']),
});
const Trial = z.strictObject({
  workload: z.string(), title: z.string(), seed: z.number().int(), strategy: BenchmarkStrategy,
  baseline: z.string(), requirementsHash: z.string(), status: z.enum(['completed', 'incomplete']),
  modeledElapsedMs: count, wallClockMs: z.null(), combinedAgentMs: count, criticalPathMs: count.nullable(),
  modeledPlanningMs: count, modeledCoordinationMs: count, modeledIntegrationMs: count, overlapMs: count,
  simulatedChecksPassed: count, verifiedTestsPassed: z.null(), contractViolations: count, retryCount: count,
  failedAttempts: count, manualInterventions: count, blocked: z.array(z.string()),
  quotaForecast: z.strictObject({
    fiveHourMaePoints: count.nullable(), weeklyMaePoints: count.nullable(),
    fiveHourUpperCoverage: count.nullable(), weeklyUpperCoverage: count.nullable(), samples: count,
  }),
  usage: z.array(usage), attempts: z.array(Attempt),
});
export const BenchmarkReport = z.strictObject({
  format: z.literal(1), mode: z.literal('offline-simulation'), seed: z.number().int(), repetitions: z.number().int(),
  algorithm: z.literal('modelmesh-phase4-v1'),
  conditions: z.strictObject({ maxWorkers: z.literal(2), quotaReserves: z.tuple([count, count]), actualProviders: z.literal(false) }),
  trials: z.array(Trial),
  comparisons: z.array(z.unknown()).optional(),
});
export type BenchmarkReport = z.infer<typeof BenchmarkReport>;
type Trial = z.infer<typeof Trial>;

function sample(seed: number, workload: string, task: string, provider: string) {
  return Number.parseInt(benchmarkDigest([seed, workload, task, provider]).slice(0, 8), 16) / 0xffffffff;
}

function overlap(intervals: Trial['attempts']) {
  const events = intervals.filter((item) => item.provider !== null)
    .flatMap(({ startMs, finishMs }) => [{ at: startMs, change: 1 }, { at: finishMs, change: -1 }])
    .sort((left, right) => left.at - right.at || left.change - right.change);
  let running = 0;
  let previous = 0;
  let milliseconds = 0;
  for (const entry of events) {
    if (running > 1) milliseconds += entry.at - previous;
    running += entry.change;
    previous = entry.at;
  }
  return milliseconds;
}

function mean(values: number[]) { return values.length ? values.reduce((left, right) => left + right, 0) / values.length : null; }
const rounded = (value: number) => Number(value.toFixed(6));

function trial(workloadId: string, seed: number, strategy: BenchmarkStrategy): Trial {
  const { plan, workload, baseline } = workloadPlan(workloadId, strategy);
  const ordered = orderedTasks(plan.tasks);
  const states: Record<string, string> = {};
  const candidates = plan.strategy.providers.map((profile) => ({
    provider: profile.provider, condition: profile.model ?? 'fixture-v1', inputTokens: 0, outputTokens: 0, agentMs: 0,
    fiveHour: { remainingPercent: workload.depletion ? 60 : 85, consumedPoints: 0, externalPoints: 0 },
    weekly: { remainingPercent: 88, consumedPoints: 0, externalPoints: 0 },
  }));
  const attempts: Trial['attempts'] = [];
  const errors: [number[], number[]] = [[], []];
  const coverage: [number[], number[]] = [[], []];
  let clock = 0;
  let planning = 0;
  let coordination = 0;
  let integration = 0;
  let checks = 0;
  let violations = 0;
  let retries = 0;
  let failures = 0;
  let depleted = false;
  const denied: Record<string, string[]> = {};
  function snapshots(now: Date): QuotaSnapshot[] {
    return candidates.map((provider) => ({
      provider: provider.provider, model: provider.condition, observedAt: now.toISOString(),
      status: 'available', source: 'Offline benchmark fixture', provenance: 'simulated',
      windows: ([300, 10080] as const).map((period, index) => {
        const window = index === 0 ? provider.fiveHour : provider.weekly;
        return {
          id: provider.provider + (index === 0 ? '/primary' : '/secondary'), durationMinutes: period,
          remainingPercent: window.remainingPercent, usedPercent: 100 - window.remainingPercent,
          resetsAt: new Date(epoch + period * 60_000).toISOString(), confidence: 'estimated',
        };
      }),
    }));
  }
  function applyVirtualTask(task: ProjectTask, provider: string | null, init: number, predicted: number[], upper: number[]) {
    const previous = attempts.filter((item) => item.taskId === task.id).length;
    if (previous) retries++;
    if (!provider) {
      const elapsed = Math.round(task.estimates.estimatedMinutes * 60_000);
      attempts.push({ taskId: task.id, provider, startMs: init, finishMs: init + elapsed, outcome: 'passed' });
      states[task.id] = 'completed';
      checks++;
      integration += elapsed;
      return init + elapsed;
    }
    const key = sample(seed, workloadId, task.id, provider);
    const account = candidates.find((item) => item.provider === provider)!;
    const input = Math.round(task.estimates.inputTokens * (0.8 + key * 0.35));
    const output = Math.round(task.estimates.outputTokens * (0.9 + key * 0.3));
    const ms = Math.round(task.estimates.estimatedMinutes * 60_000 * (0.75 + key / 2) * (previous ? 0.55 : 1));
    account.inputTokens += input;
    account.outputTokens += output;
    account.agentMs += ms;
    // Synthetic cost oracle depends on work shape and retries. It does not model any provider's tariff.
    const difficulty = task.estimates.complexity === 'high' ? 1.6 : task.estimates.complexity === 'medium' ? 1.15 : 0.7;
    const actual = [(Math.sqrt(input + output * 2) / 26) * difficulty, (Math.sqrt(input + output) / 80) * difficulty]
      .map((value, index) => rounded((value + key * (index ? 0.25 : 0.8)) * (previous ? 0.65 : 1)));
    const windows = [account.fiveHour, account.weekly];
    const quotaFailed = windows.some((window, index) => (actual[index] ?? 0) > window.remainingPercent);
    windows.forEach((window, index) => {
      const demand = actual[index] ?? 0;
      const used = Math.min(window.remainingPercent, demand);
      window.remainingPercent = rounded(window.remainingPercent - used);
      window.consumedPoints = rounded(window.consumedPoints + used);
      const estimate = predicted[index];
      if (estimate !== undefined && !quotaFailed) {
        errors[index as 0 | 1].push(Math.abs(estimate - demand));
        coverage[index as 0 | 1].push(Number((upper[index] ?? estimate) >= demand));
      }
    });
    const fault = workload.branches.find((item) => item.id === task.id)?.fault;
    const outcome = quotaFailed ? 'quota_exhausted' : fault && !previous ? fault === 'contract' ? 'contract_violation' : 'test_failure' : 'passed';
    const finishMs = init + ms;
    attempts.push({ taskId: task.id, provider, startMs: init, finishMs, outcome });
    if (outcome === 'passed') {
      states[task.id] = 'completed';
      checks++;
    } else {
      failures++;
      if (outcome === 'contract_violation') violations++;
      if (outcome === 'quota_exhausted') denied[task.id] = [...(denied[task.id] ?? []), provider];
      states[task.id] = previous < task.maxRetries ? 'pending' : 'failed';
    }
    return finishMs;
  }

  for (let wave = 0; wave < ordered.length * 3; wave++) {
    if (ordered.every((task) => states[task.id] === 'completed')) break;
    const now = new Date(epoch + clock);
    const planned = allocateProject(plan, states, snapshots(now), { now, unavailable: denied, performance: [] });
    // A declared simulation assumption; planner CPU time is not reported as model time.
    const planningMs = strategy === 'modelmesh' ? 1600 : 600;
    clock += planningMs;
    planning += planningMs;
    const ready = planned.allocations.filter((item) => states[item.taskId] !== 'completed'
      && ordered.find((task) => task.id === item.taskId)?.dependencies.every((dependency) => states[dependency] === 'completed'));
    const local = ready.find((item) => item.provider === null);
    const providers = new Set<string>();
    const admitted = local ? [local] : ready.filter((item) => {
      if (!item.provider || providers.has(item.provider)) return false;
      providers.add(item.provider);
      return true;
    }).slice(0, planned.strategy === 'origin-only' ? 1 : plan.strategy.maxConcurrent);
    if (!admitted.length) break;
    const handover = admitted.some((item) => item.provider !== null && item.provider !== plan.strategy.origin) ? 2400 : 0;
    coordination += handover;
    const start = clock + handover;
    clock = Math.max(...admitted.map((item) => {
      const task = ordered.find((candidate) => candidate.id === item.taskId)!;
      return applyVirtualTask(task, item.provider, start, item.forecast?.map((entry) => entry.point) ?? [],
        item.forecast?.map((entry) => entry.upper) ?? []);
    }));
    if (!depleted && workload.depletion && states[workload.depletion] === 'completed') {
      const degraded = candidates.find((item) => item.provider === 'codex')!.fiveHour;
      degraded.externalPoints = rounded(Math.max(0, degraded.remainingPercent - 3));
      degraded.remainingPercent = Math.min(degraded.remainingPercent, 3);
      depleted = true;
    }
  }
  const blocked = ordered.filter((task) => states[task.id] !== 'completed').map((task) => task.id);
  const path = new Map<string, number>();
  for (const task of ordered) {
    const elapsed = attempts.filter((row) => row.taskId === task.id).reduce((sum, row) => sum + (row.finishMs - row.startMs), 0);
    path.set(task.id, elapsed + Math.max(0, ...task.dependencies.map((id) => path.get(id) ?? 0)));
  }
  return {
    workload: workloadId, title: workload.title, seed, strategy, baseline,
    requirementsHash: benchmarkDigest([plan.requirements, plan.acceptanceCriteria, workload.branches]),
    status: blocked.length ? 'incomplete' : 'completed', blocked,
    modeledElapsedMs: clock, wallClockMs: null, combinedAgentMs: candidates.reduce((sum, item) => sum + item.agentMs, 0),
    criticalPathMs: blocked.length ? null : Math.max(0, ...path.values()), modeledPlanningMs: planning,
    modeledCoordinationMs: coordination, modeledIntegrationMs: integration, overlapMs: overlap(attempts),
    simulatedChecksPassed: checks, verifiedTestsPassed: null, contractViolations: violations, retryCount: retries, failedAttempts: failures, manualInterventions: 0,
    quotaForecast: { fiveHourMaePoints: mean(errors[0]), weeklyMaePoints: mean(errors[1]), fiveHourUpperCoverage: mean(coverage[0]),
      weeklyUpperCoverage: mean(coverage[1]), samples: errors[0].length },
    usage: candidates, attempts,
  };
}

export function runBenchmarks(seed: number, repetitions = 1, selected = workloadIds): BenchmarkReport {
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 1_000_000_000 || !Number.isInteger(repetitions) || repetitions < 1 || repetitions > 20) {
    throw new Error('Use a seed from 0 to 1000000000 and repetitions from 1 to 20.');
  }
  if (!selected.length || new Set(selected).size !== selected.length || selected.some((id) => !workloadIds.includes(id))) {
    throw new Error('Select distinct, known benchmark workloads.');
  }
  const trials = selected.flatMap((id) => Array.from({ length: repetitions }, (_, offset) =>
    BenchmarkStrategy.options.map((strategy) => trial(id, seed + offset, strategy))).flat());
  return BenchmarkReport.parse({
    format: 1, mode: 'offline-simulation', seed, repetitions, algorithm: 'modelmesh-phase4-v1',
    conditions: { maxWorkers: 2, quotaReserves: [15, 20], actualProviders: false },
    trials,
  });
}

export function benchmarkComparison(report: BenchmarkReport) {
  const keyed = new Map<string, Trial>();
  for (const entry of report.trials) {
    const key = JSON.stringify([entry.workload, entry.seed, entry.strategy]);
    if (keyed.has(key)) throw new Error('Duplicate strategy in paired benchmark.');
    keyed.set(key, entry);
  }
  return report.trials.map((entry) => {
    const get = (strategy: BenchmarkStrategy) => keyed.get(JSON.stringify([entry.workload, entry.seed, strategy]));
    const codex = get('codex-only');
    const claude = get('claude-only');
    if (!codex || !claude || [codex, claude].some((base) => base.baseline !== entry.baseline || base.requirementsHash !== entry.requirementsHash)) {
      throw new Error('Benchmark comparisons require matching starter snapshots and acceptance criteria.');
    }
    const difference = (base: Trial) =>
      base.status === 'completed' && entry.status === 'completed' ? entry.modeledElapsedMs - base.modeledElapsedMs : null;
    return {
      workload: entry.workload, seed: entry.seed, strategy: entry.strategy, status: entry.status,
      modeledElapsedMs: entry.modeledElapsedMs, combinedAgentMs: entry.combinedAgentMs, overlapMs: entry.overlapMs,
      versusCodexOnlyMs: difference(codex), versusClaudeOnlyMs: difference(claude),
      utilization: entry.usage.map((item) => {
        const base = (item.provider === 'codex' ? codex : claude).usage.find((usage) => usage.provider === item.provider);
        return { ...item, ownBaselineFiveHourDelta: base ? rounded(item.fiveHour.consumedPoints - base.fiveHour.consumedPoints) : null,
          ownBaselineWeeklyDelta: base ? rounded(item.weekly.consumedPoints - base.weekly.consumedPoints) : null };
      }),
    };
  });
}

export function markdownBenchmark(report: BenchmarkReport) {
  const pairs = benchmarkComparison(report);
  return [
    '# ModelMesh offline benchmark', '',
    'Simulated workload outcomes and elapsed times. No live model execution or measured subscription consumption.', '',
    'Algorithm ' + report.algorithm + ' · seed ' + report.seed + ' · repetitions ' + report.repetitions, '',
    '| Workload | Seed | Strategy | Outcome | Modeled seconds | Combined agent seconds | Overlap seconds | Δ Codex-only s | Δ Claude-only s |',
    '| --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |',
    ...pairs.map((item) => '| ' + [item.workload, item.seed, item.strategy, item.status, (item.modeledElapsedMs / 1000).toFixed(2),
      (item.combinedAgentMs / 1000).toFixed(2), (item.overlapMs / 1000).toFixed(2),
      item.versusCodexOnlyMs === null ? '—' : (item.versusCodexOnlyMs / 1000).toFixed(2),
      item.versusClaudeOnlyMs === null ? '—' : (item.versusClaudeOnlyMs / 1000).toFixed(2)].join(' | ') + ' |'),
    '', '## Provider utilization', '',
    '| Workload | Seed | Strategy | Provider | 5h consumed pp | Weekly consumed pp | 5h remaining % | Weekly remaining % |',
    '| --- | ---: | --- | --- | ---: | ---: | ---: | ---: |',
    ...pairs.flatMap((item) => item.utilization.map((provider) => '| ' + [
      item.workload, item.seed, item.strategy, provider.provider, provider.fiveHour.consumedPoints,
      provider.weekly.consumedPoints, provider.fiveHour.remainingPercent, provider.weekly.remainingPercent,
    ].join(' | ') + ' |')),
    '', 'Percentage points are reported per provider. The JSON stores same-provider baseline deltas, estimated forecast errors, and assumption details.',
  ].join('\n') + '\n';
}
