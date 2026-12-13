import path from 'node:path';
import { z } from 'zod';
import { CodexAdapter } from '../../adapters/codex-adapter.js';
import { classifyProviderError } from '../../adapters/provider-errors.js';
import type { QuotaSnapshot } from '../../protocols/agent-state.js';
import { accountQuotaWindows, quotaFreshness } from '../../protocols/quota-observation.js';
import { Count } from '../../protocols/performance.js';
import type { AgentTask } from '../../protocols/task.js';
import { checkOrchestratorContext } from '../../security/permission-manager.js';
import type { Attempt, ProjectState, ProjectStore } from '../../storage/project-store.js';
import type { StateStore } from '../../storage/state-store.js';
import { readBounded } from '../../utils/files.js';
import { findExecutable, providerEnvironment } from '../../utils/platform.js';
import { ContextManager } from '../context/context-manager.js';
import { parseJsonl } from '../process/output-parser.js';
import { runProcess } from '../process/process-runner.js';
import type { ProcessResult } from '../process/process-runner.js';
import { deductReserved, outstandingReservations, reserveOrchestration } from '../routing/project-allocation.js';
import { acquireHandoverLease, Coordinator } from './coordinator.js';
import { ExplicitRouter } from '../routing/router.js';
import { AgentRegistry } from '../../adapters/registry.js';

const nativeUsage = z.object({
  input_tokens: Count.optional(), output_tokens: Count.optional(), cached_input_tokens: Count.optional(),
});

export function localCodexQuotaIsEligible(state: ProjectState, attempt: Attempt, snapshot: QuotaSnapshot, now: Date) {
  const policy = state.plan.strategy.routingPolicy;
  if (snapshot.provider !== 'codex' || snapshot.provenance !== 'provider'
    || quotaFreshness(snapshot.observedAt, now, policy.maxAgeMinutes * 60_000).state !== 'fresh'
    || attempt.provider !== 'codex' || attempt.released || attempt.reservation?.provider !== 'codex') return false;
  const adjusted = deductReserved([snapshot], [
    ...outstandingReservations(state, now), ...reserveOrchestration([snapshot], state.plan.strategy.origin, now),
  ])[0]!;
  return ([300, 10080] as const).every((period) => {
    const windows = accountQuotaWindows('codex', adjusted.windows).filter((item) => item.durationMinutes === period);
    const quota = windows.length === 1 ? windows[0] : undefined;
    const reserved = attempt.reservation?.windows.find((item) => item.periodMinutes === period);
    const minimum = period === 300 ? policy.reserveFiveHourPercent : policy.reserveWeeklyPercent;
    return !!quota && !!reserved && quota.confidence === 'verified' && quota.remainingPercent !== null
      && quota.remainingPercent >= minimum && quota.resetsAt === reserved.resetsAt && Date.parse(quota.resetsAt) > now.getTime();
  });
}

export function localCodexResult(task: AgentTask, process: ProcessResult, startedAt: string, endedAt: string) {
  const { events, malformed } = parseJsonl(process.stdout);
  const terminal = events.filter((event) => event.type === 'turn.completed' || event.type === 'turn.failed');
  const invoked = terminal.some((event) => event.type === 'turn.completed') || events.some((event) => event.type === 'turn.started');
  const completed = process.reason === 'exited' && process.exitCode === 0 && malformed === 0 &&
    terminal.length === 1 && terminal[0]?.type === 'turn.completed';
  const rejectedTool = events.some((event) => event.type === 'item.completed' &&
    z.object({ item: z.object({ type: z.literal('command_execution'), exit_code: z.null() }) }).safeParse(event).success);
  const fulfilled = completed && !rejectedTool;
  const usage = nativeUsage.safeParse(terminal[0]?.usage).data;
  const quotaError = !completed && classifyProviderError(process.stderr) === 'quota';
  const status = fulfilled ? 'completed' : process.reason === 'timeout' ? 'timed_out' : process.reason === 'cancelled' ? 'cancelled'
    : quotaError ? 'blocked_by_quota' : rejectedTool ? 'blocked_by_provider_policy' : 'failed';
  return {
    invoked, result: {
      taskId: task.id, agent: 'codex', status, exitCode: process.exitCode,
      summary: fulfilled ? 'The approved local Codex turn completed. Staged changes require normal project validation.'
        : rejectedTool ? 'Native Codex could not obtain permission for a requested shell action.'
        : 'The local Codex turn did not complete successfully. Review the attempt before retrying.',
      inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens,
      ...(invoked ? { telemetry: {
        billing: 'subscription', startedAt, endedAt,
        cachedInputTokens: usage?.cached_input_tokens !== undefined && usage.cached_input_tokens <= (usage.input_tokens ?? -1)
          ? usage.cached_input_tokens : undefined,
      } } : {}),
    },
  };
}

export async function runLocalCodexTask(project: ProjectStore, ledger: StateStore, taskId: string, cwd: string,
  signal: AbortSignal, adapter = new CodexAdapter()) {
  await checkOrchestratorContext(cwd);
  return project.locked(async () => {
    if (signal.aborted || await project.cancellationRequested()) throw new Error('The project is cancelled.');
    const state = await project.load();
    const record = state.tasks[taskId];
    const attempt = record?.attempts.at(-1);
    const profile = state.plan.strategy.providers.find((candidate) => candidate.provider === 'codex');
    if (state.plan.strategy.mode !== 'live' || record?.state !== 'awaiting_user_execution' ||
      attempt?.provider !== 'codex' || !profile || profile.billing === 'api') {
      throw new Error('Select a live Codex subscription task with an outstanding handover.');
    }
    const stored = ledger.getTask(attempt.sessionId, attempt.id);
    if (!stored || stored.state !== 'awaiting_user_execution' || stored.task.target !== 'codex') {
      throw new Error('The Codex handover is no longer pending.');
    }
    const task = stored.task;
    const context = new ContextManager();
    const directory = ledger.taskDirectory(task.sessionId, task.id);
    const workspace = await context.workspace(task, directory);
    const files = await context.verify(task, directory);
    if (files.filesCreated.length || files.filesModified.length) throw new Error('The staged workspace already has edits. Review and import them through the native-client handover.');
    const executable = await findExecutable('codex');
    if (!executable) throw new Error('Install the official Codex CLI to run this task.');
    const [identity, available] = await Promise.all([
      adapter.getAccountStatus(workspace, signal), adapter.readLocalSubscriptionAvailability(workspace, signal),
    ]);
    if (identity.account.billingMode !== 'subscription' || !available || !localCodexQuotaIsEligible(state, attempt, available, new Date())) {
      throw new Error('The account or both quota windows could not be verified for a local Codex turn with paid credits unavailable. The handover remains pending.');
    }
    const requirements = await readBounded(path.join(directory, 'requirements.md'), 512_000);
    const release = await acquireHandoverLease(directory);
    const cancellation = new AbortController();
    const monitor = setInterval(() => {
      void project.cancellationRequested().then((requested) => { if (requested) cancellation.abort(); })
        .catch(() => cancellation.abort());
    }, 200);
    try {
      if (ledger.getTask(attempt.sessionId, attempt.id)?.state !== 'awaiting_user_execution') {
        throw new Error('The Codex handover changed while preparing execution.');
      }
      const turnSignal = AbortSignal.any([signal, cancellation.signal]);
      const startedAt = new Date().toISOString();
      const process = await runProcess(executable.file, [...executable.prefix,
        'exec', '--json', '--ephemeral', '--ignore-user-config', '--sandbox', 'workspace-write',
        '--skip-git-repo-check', '--cd', workspace, '-'], {
        cwd: workspace, env: { ...providerEnvironment(), MODELMESH_ROLE: 'worker' },
        input: 'Implement this single staged ModelMesh assignment. Use the standard sandbox. Do not start any agent or orchestration session.\n\n'
          + requirements.toString('utf8'),
        signal: turnSignal, timeoutMs: task.timeoutMs, maxOutputBytes: 3_000_000,
      });
      const { invoked, result } = localCodexResult(task, process, startedAt, new Date().toISOString());
      const coordinator = new Coordinator(new ExplicitRouter(new AgentRegistry([adapter])), ledger, cwd, context);
      const imported = await coordinator.importResult(task.sessionId, task.id, result, true);
      if (invoked && !turnSignal.aborted) {
        const after = await adapter.readRateLimits(workspace, turnSignal).catch(() => null);
        if (after?.provenance === 'provider' && after.windows.length) ledger.annotateQuota(task.id, stored.attempt, {
          before: available, after, attribution: 'unknown', settled: false, resolutionPercent: 1,
        });
      }
      return { id: state.plan.id, projectTaskId: taskId, execution: 'native-local-codex', status: imported.state,
        providerStartObserved: invoked, taskId: task.id, sessionId: task.sessionId, result: imported.result };
    } finally {
      clearInterval(monitor);
      release();
    }
  });
}
