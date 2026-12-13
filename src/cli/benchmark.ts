import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { AgentAdapter } from '../adapters/base-adapter.js';
import { BenchmarkStrategy } from '../protocols/benchmark.js';
import type { ProjectPlan } from '../protocols/project.js';
import { Identifier } from '../protocols/task.js';
import { readJson, readJsonInput } from '../utils/files.js';
import { checkOrchestratorContext } from '../security/permission-manager.js';
import { ProjectStore } from '../storage/project-store.js';
import { StateStore } from '../storage/state-store.js';
import { initProject, projectMetrics } from '../core/coordination/project-runner.js';
import { graphView, validatePlan } from '../core/coordination/project-graph.js';
import { quotaDeltas } from '../core/performance/quota-delta.js';
import { benchmarkDigest, workloadIds } from '../core/benchmark/workloads.js';
import { benchmarkComparison, BenchmarkReport, markdownBenchmark, runBenchmarks } from '../core/benchmark/simulator.js';
import { flags, required, strings } from './args.js';

async function exportFile(filename: unknown, content: string) {
  if (typeof filename !== 'string') return;
  const target = path.resolve(filename);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, { flag: 'wx', mode: 0o600 });
}

function liveSignature(plan: ProjectPlan) {
  const { origin: _origin, allocation: _allocation, ...common } = plan.strategy;
  return benchmarkDigest({
    base: plan.baseCommit, requirements: plan.requirements, acceptance: plan.acceptanceCriteria, checks: plan.checks,
    stack: plan.stack, architecture: plan.architecture, contracts: plan.contracts, baseFiles: plan.baseFiles,
    tasks: plan.tasks.map(({ assignedAgent: _provider, ...task }) => task), common,
  });
}

export async function benchmarkCommand(args: string[], adapters: AgentAdapter[]) {
  const [command, ...rest] = args;
  const cwd = process.cwd();
  const root = process.env.MODELMESH_HOME || path.join(cwd, '.modelmesh');
  const formats = strings('json', 'markdown');
  if (command === 'workloads') {
    flags(rest);
    return { mode: 'offline-simulation', workloads: workloadIds, strategies: BenchmarkStrategy.options };
  }
  if (command === 'run' || command === 'compare' || command === 'export') {
    const values = flags(rest, command === 'run'
      ? { ...formats, ...strings('seed', 'repetitions', 'workloads') }
      : { ...formats, ...strings('report') });
    const report = command === 'run'
      ? runBenchmarks(Number(values.seed ?? 42), Number(values.repetitions ?? 1),
          typeof values.workloads === 'string' ? values.workloads.split(',').map((id) => id.trim()) : undefined)
      : BenchmarkReport.parse(await readJson(required(values.report, 'report'), 20_000_000));
    const comparison = benchmarkComparison(report);
    await exportFile(values.json, JSON.stringify({ ...report, comparisons: comparison }, null, 2) + '\n');
    await exportFile(values.markdown, markdownBenchmark(report));
    return command === 'run' && !values.json && !values.markdown ? report : { mode: report.mode, comparisons: comparison };
  }

  if (command === 'prepare-live') {
    const values = flags(rest, { ...strings('plan', 'strategy', 'id'), 'approve-live': { type: 'boolean' } });
    if (values['approve-live'] !== true) throw new Error('Preparing a live benchmark needs --approve-live. Actual provider turns remain in the official clients.');
    await checkOrchestratorContext(cwd);
    const id = Identifier.parse(required(values.id, 'id'));
    const strategy = BenchmarkStrategy.parse(required(values.strategy, 'strategy'));
    const plan = validatePlan(await readJsonInput(required(values.plan, 'plan'), 4_000_000));
    if (plan.strategy.mode !== 'live') throw new Error('Prepare-live requires a live project plan.');
    const origin = strategy === 'codex-only' ? 'codex' : strategy === 'claude-only' ? 'claude' : plan.strategy.origin;
    if (!plan.strategy.providers.some((profile) => profile.provider === origin && profile.billing === 'subscription')) {
      throw new Error('The selected origin needs a declared subscription profile. API billing does not qualify.');
    }
    const providerVersions = Object.fromEntries(await Promise.all(plan.strategy.providers.map(async ({ provider }) =>
      [provider, (await adapters.find((adapter) => adapter.id === provider)?.detect())?.version ?? null])));
    const prepared = {
      ...plan, id, tasks: plan.tasks.map((task) => ({ ...task, assignedAgent: null })),
      strategy: { ...plan.strategy, origin, allocation: strategy },
      benchmark: { baseline: liveSignature(plan), node: process.version, providerVersions, preparedAt: new Date().toISOString() },
    };
    const initialized = await initProject(new ProjectStore(root, id), prepared, cwd);
    return { id, status: initialized.status, strategy, workspace: initialized.workspace, conditions: initialized.plan.benchmark, modelInvoked: false };
  }

  if (command === 'live-results') {
    const values = flags(rest, { ...formats, ...strings('ids') });
    const ids = required(values.ids, 'ids').split(',').map((id) => Identifier.parse(id.trim()));
    if (ids.length < 2 || ids.length > 5 || new Set(ids).size !== ids.length) throw new Error('Provide two to five different benchmark project IDs.');
    const projects = await Promise.all(ids.map((id) => new ProjectStore(root, id).load()));
    const baseline = projects[0]?.plan.benchmark?.baseline;
    if (!baseline || new Set(projects.map((project) => project.plan.strategy.allocation)).size !== projects.length
      || projects.some((project) => project.plan.strategy.mode !== 'live' || !project.plan.strategy.allocation || project.plan.benchmark?.baseline !== baseline)) {
      throw new Error('Live results must share the same pinned starting state, task graph and acceptance criteria.');
    }
    const store = new StateStore(root, true);
    try {
      const history = store.performanceHistory(20000, 'real');
      const data = projects.map((state) => {
        const workers = history.filter((row) => row.projectId === state.plan.id && row.provider !== 'modelmesh-local');
        const providers = state.plan.strategy.providers.map((profile) => {
          const rows = workers.filter((row) => row.provider === profile.provider);
          const sum = (values: Array<number | null>) => values.some((value) => value !== null)
            ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : null;
          return {
            provider: profile.provider, model: profile.model ?? null,
            observedModels: [...new Set(rows.flatMap((row) => row.model && (row.modelSource === 'reported' || row.modelSource === 'native') ? [row.model] : []))],
            executionMs: sum(rows.map((row) => row.executionMs)), timedAttempts: rows.filter((row) => row.executionMs !== null).length,
            attempts: rows.length, attemptsWithInputTokens: rows.filter((row) => row.inputTokens !== null).length,
            attemptsWithOutputTokens: rows.filter((row) => row.outputTokens !== null).length,
            inputTokens: sum(rows.map((row) => row.inputTokens)), outputTokens: sum(rows.map((row) => row.outputTokens)),
            context: rows.flatMap((row) => row.contextWindow ? [{
              taskId: row.taskId, source: row.contextSource ?? 'unknown', observedAt: row.contextWindow.observedAt,
              capacityTokens: row.contextWindow.capacityTokens, usedPercent: row.contextWindow.usedPercent,
              remainingPercent: row.contextWindow.remainingPercent,
            }] : []),
            observedDeltas: rows.map((row) => ({ taskId: row.taskId, deltas: quotaDeltas(row) })),
            latestQuota: state.observations.find((snapshot) => snapshot.provider === profile.provider) ?? null,
          };
        });
        const metrics = projectMetrics(state);
        const dated = workers.flatMap((row) => row.startedAt === null ? []
          : [{ start: Date.parse(row.startedAt), finish: Date.parse(row.endedAt) }]);
        const boundaries = dated.flatMap((item) => [{ at: item.start, change: 1 }, { at: item.finish, change: -1 }])
          .sort((left, right) => left.at - right.at || left.change - right.change);
        let overlapMs = 0;
        let concurrent = 0;
        let previous = boundaries[0]?.at ?? 0;
        for (const entry of boundaries) {
          if (concurrent > 1) overlapMs += entry.at - previous;
          concurrent += entry.change;
          previous = entry.at;
        }
        return {
          id: state.plan.id, conditions: state.plan.benchmark, strategy: state.plan.strategy.allocation, status: state.status,
          estimatedCriticalPathMinutes: graphView(state.plan).criticalPathMinutes,
          inspection: { validatedCheckpoint: state.validatedCheckpoint ?? null, elapsedMs: state.endedAt ? metrics.elapsedMs : null,
            verifiedChecksPassed: metrics.checksPassed, handoversPrepared: metrics.handovers,
            observedUserMediatedResults: workers.filter((row) => row.executionMode === 'user-mediated').length,
            observedNativeCodexResults: workers.filter((row) => row.executionMode === 'native-local').length,
            waitingForUser: Object.values(state.tasks).filter((task) => task.state === 'awaiting_user_execution').length,
            retries: metrics.retries,
            contractViolations: metrics.contractViolations, taskFailures: metrics.failures, planningMs: metrics.planningMs,
            integrationMs: metrics.integrationMs, localWorkerOverlap: metrics.overlaps,
            nativeWorkerOverlapMs: dated.length === workers.length && dated.length > 0 ? overlapMs : null,
            combinedReportedAgentMs: providers.some((row) => row.executionMs !== null)
              ? providers.reduce((total, row) => total + (row.executionMs ?? 0), 0) : null },
          providers,
        };
      });
      const comparison = data.map((item) => ({
        ...item,
        providers: item.providers.map((provider) => {
          const base = data.find((other) => other.strategy === provider.provider + '-only' && other.status === 'completed')
            ?.providers.find((entry) => entry.provider === provider.provider);
          function difference(metric: 'inputTokens' | 'outputTokens', count: 'attemptsWithInputTokens' | 'attemptsWithOutputTokens') {
            return item.status === 'completed' && base?.attempts && base[count] === base.attempts
              && provider.attempts && provider[count] === provider.attempts && base[metric] !== null && provider[metric] !== null
              ? provider[metric] - base[metric] : null;
          }
          return { ...provider, ownBaselineInputTokensDelta: difference('inputTokens', 'attemptsWithInputTokens'),
            ownBaselineOutputTokensDelta: difference('outputTokens', 'attemptsWithOutputTokens') };
        }),
      }));
      const report = { mode: data.some((row) => row.inspection.observedNativeCodexResults > 0)
        ? 'live-with-approved-native-codex' : 'live-user-mediated', baseline, projects: comparison };
      await exportFile(values.json, JSON.stringify(report, null, 2) + '\n');
      await exportFile(values.markdown, [
        '# Live development benchmark', '',
        'All compared projects use the same pinned requirements and starter state. Missing provider timings remain unavailable.',
        '', '| Strategy | State | Project elapsed (ms) | Combined reported agent time (ms) | Verified checks | Handovers |',
        '| --- | --- | ---: | ---: | ---: | ---: |',
        ...data.map(({ strategy, status, inspection }) => '| ' + [strategy, status, inspection.elapsedMs ?? 'unavailable',
          inspection.combinedReportedAgentMs ?? 'unavailable', inspection.verifiedChecksPassed, inspection.handoversPrepared].join(' | ') + ' |'),
        '', 'The JSON includes context observations, reported execution modes, intervention counts and quota windows by provider.',
      ].join('\n') + '\n');
      return report;
    } finally {
      store.close();
    }
  }
  throw new Error('Unknown benchmark command. Run modelmesh --help.');
}
