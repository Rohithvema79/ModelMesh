import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AgentRegistry } from '../../adapters/registry.js';
import { TaskSchema, WorkerProtocol } from '../../protocols/task.js';
import type { AgentTask } from '../../protocols/task.js';
import { ContractChangeSchema } from '../../protocols/project.js';
import type { ProjectTask } from '../../protocols/project.js';
import type { QuotaSnapshot } from '../../protocols/agent-state.js';
import { redact } from '../../security/secret-redactor.js';
import type { StateStore } from '../../storage/state-store.js';
import { event, ProjectStore } from '../../storage/project-store.js';
import type { Attempt, ProjectState, Reservation } from '../../storage/project-store.js';
import { writeAtomic } from '../../utils/files.js';
import { readJson } from '../../utils/files.js';
import { validatePlan, graphView } from './project-graph.js';
import { contractRevision, evaluateChange } from './contracts.js';
import type { ContractRevision } from './contracts.js';
import { assertClean, candidateWorkspace, checkpoint, cleanupCandidates, fileHash, git, head, initializeWorkspace, linkDemoToolchain, readOwnedChange, writeManaged } from './project-git.js';
import { projectChecks, syntaxChecks } from './project-validation.js';
import { allocateProject, routingType } from '../routing/project-allocation.js';
import { ExplicitRouter } from '../routing/router.js';
import { Coordinator, taskId } from './coordinator.js';
import { ContextManager } from '../context/context-manager.js';
import { Model } from '../../protocols/performance.js';
import { makeResult } from '../../protocols/result.js';
import { taskObservation } from '../performance/observation.js';
import { analyzeProject, requireEligibleAgents, SubscriptionPreflightError } from './project-routing.js';

type RunOptions = {
  signal?: AbortSignal;
  approvedChecks?: boolean;
  maxWaves?: number;
  tools?: string;
  mockOnly?: boolean;
  allowSingleAgent?: boolean;
};
const active = new Set(['running', 'awaiting_user_execution', 'integrating']);
const blocked = new Set(['pending', 'waiting_dependencies', 'blocked_dependency', 'blocked_quota', 'blocked_provider', 'blocked_context']);
const errorText = (error: unknown) => redact(error instanceof Error ? error.message : 'Unexpected project error.').slice(0, 3000);
const tasksByState = (state: ProjectState) => Object.fromEntries(Object.entries(state.tasks).map(([id, task]) => [id, task.state]));
const versionOf = (state: ProjectState) => state.authority.at(-1) as ContractRevision;

export async function initProject(store: ProjectStore, input: unknown, cwd: string, template?: 'stock-observation') {
  const started = performance.now();
  const plan = validatePlan(input);
  return store.locked(async () => {
    await store.ensureNew();
    const revision = contractRevision(plan);
    const contractValidationMs = Math.round(performance.now() - started);
    const workspace = await initializeWorkspace(plan, cwd);
    const contractStarted = performance.now();
    for (const document of revision.documents) await writeManaged(workspace.workspace, document.path, document.content);
    const commit = await checkpoint(workspace.workspace, 'Install authoritative contracts v1');
    await archiveContracts(store, revision);
    const state: ProjectState = {
      format: 1, plan, template, status: 'planned', createdAt: new Date().toISOString(), ...workspace, checkpoint: commit,
      authority: [revision], changes: [], observations: [], events: [],
      tasks: Object.fromEntries(plan.tasks.map((task) => [task.id, { state: 'pending', assignedAgent: task.assignedAgent, reasons: [], attempts: [] }])),
    };
    event(state, 'project_planned', undefined, undefined, {
      setupMs: Math.round(performance.now() - started), contracts: revision.documents.length, contractValidationMs,
      contractPublishMs: Math.round(performance.now() - contractStarted),
    });
    store.save(state);
    return state;
  });
}

async function archiveContracts(store: ProjectStore, revision: ContractRevision) {
  const directory = path.join(store.directory, 'contracts', 'v' + revision.version);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const manifest = JSON.stringify(revision, null, 2) + '\n';
  const file = path.join(directory, 'revision.json');
  let previous: string | null = null;
  try { previous = await readFile(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (previous !== null && previous !== manifest) throw new Error('A different authoritative revision already exists.');
  for (const document of revision.documents) await writeManaged(directory, document.path, document.content);
  if (previous === null) await writeAtomic(file, manifest);
}

export class ProjectRunner {
  private readonly coordinator: Coordinator;
  private readonly context = new ContextManager();

  constructor(
    private readonly project: ProjectStore,
    private readonly ledger: StateStore,
    private readonly registry: AgentRegistry,
    private readonly observe: (state: ProjectState, now: Date) => Promise<QuotaSnapshot[]>,
    private readonly cwd: string,
  ) {
    this.coordinator = new Coordinator(new ExplicitRouter(registry), ledger, cwd);
  }

  async preview() {
    const state = await this.project.load();
    const { allocation, snapshots, resources, preflight, planningMs } = await this.plan(state);
    return { graph: graphView(state.plan, tasksByState(state)), plan: allocation, observations: snapshots, resources, preflight, planningMs };
  }

  async run(options: RunOptions = {}) {
    return this.project.locked(async () => {
      const state = await this.project.load();
      if (options.mockOnly && state.plan.strategy.mode !== 'mock') throw new Error('The mock runner accepts mock projects only.');
      if (state.status === 'cancelled' || state.status === 'completed') return state;
      // Check before creating any provider handover.
      if (state.plan.strategy.mode === 'live' && !options.approvedChecks
        && (state.plan.checks.length || state.plan.tasks.some((task) => task.checks.length))) {
        throw new Error('Review the project checks and pass --run-reviewed-code before running this plan.');
      }
      let fallbackProvider: string | undefined;
      if (state.plan.strategy.mode === 'live' && !options.signal?.aborted && !await this.project.cancellationRequested()) {
        const { preflight } = await this.plan(state, options.signal);
        requireEligibleAgents(preflight, options.allowSingleAgent);
        if (preflight.status === 'single_agent_confirmation_required') fallbackProvider = preflight.eligibleAgents[0];
      }
      const signal = new AbortController();
      const cancel = () => signal.abort();
      options.signal?.addEventListener('abort', cancel, { once: true });
      if (options.signal?.aborted || await this.project.cancellationRequested()) cancel();
      const poll = setInterval(() => {
        void this.project.cancellationRequested().then((requested) => { if (requested) cancel(); }).catch(cancel);
      }, 100);
      try {
        await this.resumeCheckpoint(state);
        state.status = 'running';
        delete state.endedAt;
        this.project.save(state);
        await this.collect(state, { ...options, signal: signal.signal });
        for (let wave = 0; wave < (options.maxWaves ?? 100) && !signal.signal.aborted; wave++) {
          this.updateDependencies(state);
          const { allocation, snapshots, preflight, planningMs } = await this.plan(state, signal.signal, fallbackProvider);
          if (signal.signal.aborted) break;
          try { requireEligibleAgents(preflight, options.allowSingleAgent); }
          catch (error) {
            if (!(error instanceof SubscriptionPreflightError)) throw error;
            state.status = 'paused';
            this.project.save(state);
            throw error;
          }
          state.observations = snapshots;
          state.quotaSamples = [...(state.quotaSamples ?? []).slice(-99), { at: new Date().toISOString(), snapshots }];
          state.allocation = allocation;
          event(state, 'project_allocated', undefined, undefined, { planningMs, strategy: allocation.strategy });
          for (const record of Object.values(state.tasks)) {
            const attempt = record.attempts.at(-1);
            if (!attempt?.endedAt || !record.assignedAgent) continue;
            const snapshot = snapshots.find((item) => item.provider === attempt.provider);
            if (snapshot) this.ledger.samplePerformanceQuota(attempt.id, snapshot);
          }
          if (preflight.status === 'single_agent_confirmation_required') fallbackProvider ??= preflight.eligibleAgents[0];
          const started = await this.startWave(state, allocation, { ...options, signal: signal.signal }, planningMs, fallbackProvider !== undefined);
          if (started === 0) break;
          await this.collect(state, { ...options, signal: signal.signal });
        }
        await this.finish(state, { ...options, signal: signal.signal });
        return state;
      } finally {
        clearInterval(poll);
        options.signal?.removeEventListener('abort', cancel);
      }
    });
  }

  private async plan(state: ProjectState, signal?: AbortSignal, onlyProvider?: string) {
    const started = performance.now();
    const snapshots = await this.observe(state, new Date());
    const analysis = await analyzeProject(state.plan, this.registry, snapshots, this.ledger, this.cwd, state, signal, onlyProvider);
    return { ...analysis, planningMs: Math.round(performance.now() - started) };
  }

  private updateDependencies(state: ProjectState) {
    for (const entry of graphView(state.plan, tasksByState(state)).tasks) {
      const item = state.tasks[entry.id]!;
      if (!blocked.has(item.state)) continue;
      if (entry.failedDependencies.length) {
        item.state = 'blocked_dependency';
        item.reasons = entry.failedDependencies.map((id) => 'Dependency failed: ' + id);
      } else if (entry.waitingFor.length) {
        item.state = 'waiting_dependencies';
        item.reasons = entry.waitingFor.map((id) => 'Waiting for ' + id);
      } else if (['waiting_dependencies', 'blocked_dependency'].includes(item.state)) {
        item.state = 'pending';
        item.reasons = [];
      }
    }
  }

  private async startWave(state: ProjectState, plan: ReturnType<typeof allocateProject>, options: RunOptions, planningMs: number, singleAgent: boolean) {
    const graph = graphView(state.plan, tasksByState(state));
    const selected = new Map(plan.allocations.map((allocation) => [allocation.taskId, allocation]));
    const busy = Object.values(state.tasks).filter((record) => active.has(record.state));
    const slots = new Map(state.plan.strategy.providers.map((profile) => [
      profile.provider, profile.maxConcurrent - busy.filter((item) => item.assignedAgent === profile.provider).length,
    ]));
    const launch = [];
    const globalLimit = singleAgent || plan.strategy === 'origin-only' ? 1 : state.plan.strategy.maxConcurrent;
    for (const entry of graph.tasks) {
      if (!entry.ready || options.signal?.aborted) continue;
      const task = state.plan.tasks.find((item) => item.id === entry.id)!;
      const record = state.tasks[task.id]!;
      const allocation = selected.get(task.id);
      if (!allocation) {
        if (task.kind === 'worker') {
          const candidates = plan.eligibility[task.id] ?? [];
          const reasons = candidates.flatMap((candidate) => candidate.reasons);
          record.reasons = reasons.length ? [...new Set(reasons)] : ['Project reservations or scheduling horizon leave no eligible slot.'];
          const next = reasons.length && candidates.every((candidate) => candidate.reasons.includes('unavailable_this_run')) ? 'blocked_provider'
            : reasons.length && candidates.every((candidate) => candidate.reasons.includes('insufficient_context')) ? 'blocked_context' : 'blocked_quota';
          if (record.state !== next) event(state, next === 'blocked_provider' ? 'agent_unavailable'
            : next === 'blocked_context' ? 'context_limit_reached' : 'quota_blocked', task.id, record.reasons.join('; '));
          record.state = next;
        }
        continue;
      }
      if (launch.length + busy.length >= globalLimit) continue;
      if (allocation.provider) {
        const count = slots.get(allocation.provider) ?? 0;
        if (count <= 0) continue;
        slots.set(allocation.provider, count - 1);
      }
      // Apply the beam's order before the next wave. Admission here never exceeds one computed reservation.
      launch.push({ task, allocation });
    }
    this.project.save(state);
    // Local checkpoints modify the integration branch and therefore execute serially.
    const local = launch.find(({ task }) => task.kind === 'local');
    if (local) {
      const attempt = await this.startAttempt(state, local.task, null, undefined, local.allocation.finish - local.allocation.start);
      attempt.planningMs = planningMs;
      if (await this.integrate(state, local.task, attempt, [], options)) this.complete(state, local.task, attempt);
      this.project.save(state);
      return 1;
    }
    const attempts = [];
    for (const { task, allocation } of launch) {
      const attempt = await this.startAttempt(state, task, allocation.provider, allocation.reservation, allocation.finish - allocation.start);
      attempt.forecast = allocation.forecast;
      attempt.planningMs = planningMs / launch.length;
      attempt.routing = {
        strategy: singleAgent ? 'single-agent' : plan.strategy === 'multi-agent' ? 'multi-agent' : 'origin-only',
        originEstimateMinutes: plan.single.estimatedMinutes, multiEstimateMinutes: plan.multi.estimatedMinutes,
        originBlockedTasks: plan.single.blocked.length, multiBlockedTasks: plan.multi.blocked.length,
        candidates: plan.eligibility[task.id] ?? [],
      };
      attempts.push({ task, attempt });
    }
    this.project.save(state);
    await Promise.all(attempts.map(({ task, attempt }) => this.dispatch(state, task, attempt, options.signal)));
    return attempts.length;
  }

  private async startAttempt(state: ProjectState, task: ProjectTask, provider: string | null, reservation?: Reservation, estimatedMinutes?: number) {
    const record = state.tasks[task.id]!;
    const revision = versionOf(state);
    const fileBaselines = Object.fromEntries(await Promise.all(task.allowedPaths.map(async (name) => [name, await fileHash(state.workspace, name)])));
    const attempt: Attempt = {
      id: taskId('task'), sessionId: taskId('session'), provider: provider ?? state.plan.strategy.origin,
      startedAt: new Date().toISOString(), fileBaselines, dispatchCheckpoint: state.checkpoint, contractVersion: revision.version,
      contractHashes: Object.fromEntries(revision.documents.filter((doc) => task.contracts.includes(doc.path)).map((doc) => [doc.path, doc.hash])),
      reservation,
      executionMode: provider ? (state.plan.strategy.mode === 'mock' ? 'mock' : 'user-mediated') : 'local',
    };
    record.assignedAgent = provider;
    record.attempts.push(attempt);
    record.state = 'running';
    record.reasons = [];
    event(state, 'task_started', task.id, undefined, {
      provider: provider ?? 'local', attempt: record.attempts.length, contractVersion: revision.version,
      reservedPercent: reservation?.windows.reduce((total, entry) => total + entry.percent, 0) ?? 0,
      estimatedMinutes: estimatedMinutes ?? 0,
      estimatedSwitchingMinutes: provider && provider !== state.plan.strategy.origin ? state.plan.strategy.routingPolicy.handoverMinutes : 0,
    });
    this.project.save(state);
    return attempt;
  }

  private workerTask(state: ProjectState, task: ProjectTask, attempt: Attempt): AgentTask {
    const origin = state.plan.strategy.origin;
    const relevant = task.relevantFiles.concat(task.contracts);
    const parents = task.dependencies.map((id) => {
      const previous = state.tasks[id]?.attempts.at(-1);
      return id + ': ' + (previous?.summary?.slice(0, 550) ?? 'validated');
    });
    const { requirements, architecture } = state.plan;
    const prior = state.tasks[task.id]!.attempts.at(-2);
    const reason = prior?.outcome;
    const repair = reason && reason !== 'completed' ? {
      reason: /^[-_a-z]{1,40}$/.test(reason) ? reason : 'incomplete',
      action: reason === 'contract_violation' || reason === 'contract_changed'
        ? 'Follow the current authoritative contract and rerun the scoped acceptance checks.'
        : 'Produce or correct the required artifacts, then verify the scoped acceptance criteria.',
    } : undefined;
    const scoped = [
      'Use the staged read-only contracts, version ' + attempt.contractVersion + '. Report changes as requests instead of editing authoritative files.',
      'Project requirements: ' + requirements.join(' ').slice(0, 3500),
      'Architecture: ' + architecture.join(' ').slice(0, 3500),
      ...(parents.length ? ['Relevant dependency outcomes: ' + parents.join(' ').slice(0, 3500)] : []),
    ];
    return TaskSchema.parse({
      id: attempt.id, sessionId: attempt.sessionId, origin, target: attempt.provider,
      mode: origin === attempt.provider ? 'orchestrator' : 'worker', type: routingType(task),
      title: task.description.slice(0, 180), description: task.description,
      requirements: repair ? [scoped[0]!, ...parents] : scoped,
      workspace: state.workspace, allowedPaths: task.allowedPaths, contextPaths: relevant,
      dependencies: [], acceptanceCriteria: task.acceptanceTests, timeoutMs: task.timeoutMs,
      maxRetries: 0, delegationDepth: 0, createdAt: attempt.startedAt,
      ...(task.kind === 'worker' ? { execution: {
        protocol: WorkerProtocol,
        phase: task.allowedPaths.length ? 'implementation' : 'planning',
        deliverables: task.expectedOutputs.length ? task.expectedOutputs : task.allowedPaths,
        authority: { version: attempt.contractVersion, sha256: attempt.contractHashes },
        repair,
      } } : {}),
      performance: {
        category: task.estimates.category ?? (task.category === 'planning' ? 'architecture' : routingType(task)),
        complexity: task.estimates.complexity, projectTasks: state.plan.tasks.length,
        contextTokens: task.estimates.inputTokens + task.estimates.outputTokens,
      },
    });
  }

  private async dispatch(state: ProjectState, task: ProjectTask, attempt: Attempt, signal?: AbortSignal) {
    try {
      const input = this.workerTask(state, task, attempt);
      const staged = performance.now();
      const profile = state.plan.strategy.providers.find((item) => item.provider === attempt.provider);
      const model = Model.safeParse(profile?.model);
      const outcome = await this.coordinator.dispatch(input, input.origin === input.target ? 'run' : 'delegate', signal, {
        estimate: input.performance, projectId: state.plan.id, projectTaskId: task.id,
        billing: state.plan.strategy.mode === 'live' ? 'subscription' : profile?.billing,
        model: model.data, baseline: state.observations.find((item) => item.provider === attempt.provider),
        forecast: attempt.forecast, planningMs: attempt.planningMs, priorRetries: state.tasks[task.id]!.attempts.length - 1,
      });
      attempt.stage = outcome.workspace ?? undefined;
      attempt.handover = outcome.handover ?? undefined;
      const metrics = await readJson(path.join(this.ledger.taskDirectory(attempt.sessionId, attempt.id), 'context-metrics.json'))
        .catch(() => null) as { contextBytes?: number; packagingMs?: number } | null;
      const bounds = this.ledger.getSession(attempt.sessionId)?.events;
      const workerStarted = bounds?.find((entry) => entry.state === 'running')?.timestamp;
      const workerEnded = bounds?.at(-1)?.timestamp;
      event(state, 'worker_observed', task.id, undefined, {
        contextBytes: metrics?.contextBytes ?? 0, packagingMs: metrics?.packagingMs ?? 0, handover: !!outcome.handover,
        durationMs: outcome.result?.durationMs ?? 0, dispatchMs: Math.round(performance.now() - staged),
        workerStarted: workerStarted ?? null, workerEnded: workerEnded ?? null,
      });
      if (outcome.state === 'awaiting_user_execution') state.tasks[task.id]!.state = 'awaiting_user_execution';
    } catch (error) {
      const registered = this.ledger.getTask(attempt.sessionId, attempt.id);
      if (!registered) {
        attempt.released = true;
        this.fail(state, task, attempt, 'process', errorText(error), false);
      } else {
        event(state, 'dispatch_interrupted', task.id, errorText(error));
      }
    }
    this.project.save(state);
  }

  private async collect(state: ProjectState, options: RunOptions) {
    for (const task of state.plan.tasks) {
      const record = state.tasks[task.id]!;
      const attempt = record.attempts.at(-1);
      if (!attempt || !active.has(record.state)) continue;
      if (task.kind === 'local') {
        if (record.state === 'integrating' && attempt.proposedCommit && attempt.proposedFrom) {
          if (await this.publishCheckpoint(state, task, attempt)) this.complete(state, task, attempt);
        } else this.fail(state, task, attempt, 'interrupted', 'The local validation attempt was interrupted; recover this task.', false);
        this.project.save(state);
        continue;
      }
      const worker = this.ledger.getTask(attempt.sessionId, attempt.id);
      if (worker?.result?.usage.nativeLocalExecution) attempt.executionMode = 'native-local';
      if (worker?.state === 'awaiting_user_execution' && !options.signal?.aborted) {
        record.state = 'awaiting_user_execution';
        const folder = this.ledger.taskDirectory(attempt.sessionId, attempt.id);
        attempt.handover ??= path.join(folder, 'handover.md');
        attempt.stage ??= await this.context.workspace(worker.task, folder).catch(() => undefined);
        this.project.save(state);
        continue;
      }
      if (options.signal?.aborted && worker && !worker.result?.filesCreated.length && worker.state !== 'completed') {
        this.ledger.requestCancellation(attempt.sessionId, attempt.id);
      }
      if (record.state === 'integrating' && attempt.proposedCommit && attempt.proposedFrom) {
        if (await this.publishCheckpoint(state, task, attempt)) this.complete(state, task, attempt);
      } else if (options.signal?.aborted) {
        record.state = 'cancelled';
        attempt.endedAt = new Date().toISOString();
        attempt.outcome = 'cancelled';
        event(state, 'task_cancelled', task.id);
      } else if (worker?.state === 'completed' && worker.result) {
        attempt.endedAt ??= new Date().toISOString();
        attempt.summary = worker.result.summary;
        if (worker.result.usage.quotaAfter) event(state, 'quota_observed', task.id, undefined, {
          source: worker.result.usage.quotaAfter.source, observedAt: worker.result.usage.quotaAfter.observedAt,
        });
        try {
          const folder = this.ledger.taskDirectory(attempt.sessionId, attempt.id);
          attempt.stage ??= await this.context.workspace(worker.task, folder);
          const changes = await this.context.verify(worker.task, folder);
          if (await this.integrate(state, task, attempt, [...changes.filesCreated, ...changes.filesModified], options)) {
            this.complete(state, task, attempt);
          }
        } catch (error) {
          this.fail(state, task, attempt, 'workspace', errorText(error), false);
        }
      } else {
        if (!worker) attempt.released = true;
        const category = worker?.result?.errorCategory ?? 'interrupted';
        const message = worker?.result?.summary ?? 'Attempt interrupted before a complete result. Existing stage was preserved.';
        this.fail(state, task, attempt, category, message, ['quota', 'authentication', 'installation', 'policy', 'timeout', 'process', 'interrupted'].includes(category));
      }
      this.project.save(state);
    }
  }

  private async integrate(state: ProjectState, task: ProjectTask, attempt: Attempt, changes: string[], options: RunOptions) {
    const started = performance.now();
    let phase = 'integration_conflict';
    let validating: number | undefined;
    try {
      await assertClean(state.workspace, state.checkpoint);
      const revision = versionOf(state);
      for (const [name, hash] of Object.entries(attempt.contractHashes)) {
        if (revision.documents.find((document) => document.path === name)?.hash !== hash) {
          phase = 'contract_changed';
          throw new Error('Authoritative contract changed: ' + name + '. Restage the worker with the new version.');
        }
      }
      for (const file of changes) {
        if (!task.allowedPaths.includes(file)) throw new Error('Ownership conflict on ' + file + '.');
        if (attempt.fileBaselines[file] !== await fileHash(state.workspace, file)) throw new Error('Integration base changed on ' + file + '. Restage against the current checkpoint.');
      }
      const candidate = await candidateWorkspace(state.workspace, state.checkpoint);
      attempt.candidate = candidate;
      for (const file of changes) await writeManaged(candidate, file, await readOwnedChange(attempt.stage!, file));
      for (const file of task.expectedOutputs) {
        if (!attempt.stage) throw new Error('Missing worker stage for ' + file + '.');
        await readOwnedChange(attempt.stage, file);
        await readOwnedChange(candidate, file);
      }
      phase = 'acceptance_failed';
      validating = performance.now();
      if (options.tools) await linkDemoToolchain(candidate, options.tools);
      await syntaxChecks(candidate, changes);
      const checks = await projectChecks(candidate, task.checks, {
        approved: options.approvedChecks === true, tools: options.tools, signal: options.signal, timeoutMs: task.timeoutMs, taskId: task.id,
      });
      attempt.validationMs = Math.round(performance.now() - validating);
      event(state, 'checks_passed', task.id, undefined, { count: checks.length, durationMs: checks.reduce((sum, check) => sum + check.durationMs, 0) });
      if (options.signal?.aborted) throw new Error('Execution cancelled before publishing validation.');
      phase = 'integration_conflict';
      attempt.changes = changes;
      attempt.proposedFrom = state.checkpoint;
      attempt.proposedCommit = await checkpoint(candidate, 'ModelMesh verified task ' + task.id + ' ' + attempt.id);
      state.tasks[task.id]!.state = 'integrating';
      this.project.save(state);
      const published = await this.publishCheckpoint(state, task, attempt);
      attempt.integrationMs = Math.max(0, Math.round(performance.now() - started) - (attempt.validationMs ?? 0));
      if (published) event(state, 'integration_checkpoint', task.id, undefined, { integrationMs: Math.round(performance.now() - started), files: changes.length });
      return published;
    } catch (error) {
      if (validating !== undefined && attempt.validationMs === undefined) attempt.validationMs = Math.round(performance.now() - validating);
      attempt.integrationMs = Math.max(0, Math.round(performance.now() - started) - (attempt.validationMs ?? 0));
      const message = errorText(error);
      if (phase === 'acceptance_failed' && message.includes('OpenAPI contract')) {
        phase = 'contract_violation';
        event(state, 'correction_requested', task.id, 'Align the worker output with the authoritative contract and recover this task.', {
          version: attempt.contractVersion, contracts: Object.keys(attempt.contractHashes).join(', '),
        });
      }
      this.fail(state, task, attempt, phase, message, false);
      return false;
    }
  }

  private async publishCheckpoint(state: ProjectState, task: ProjectTask, attempt: Attempt) {
    try {
      const current = await head(state.workspace);
      if (current !== attempt.proposedCommit) {
        if (current !== attempt.proposedFrom) throw new Error('Integration moved after validation. Review the candidate worktree.');
        await assertClean(state.workspace, current);
        await git(state.workspace, ['merge', '--ff-only', attempt.proposedCommit!]);
      }
      await assertClean(state.workspace, attempt.proposedCommit!);
      state.checkpoint = attempt.proposedCommit!;
      return true;
    } catch (error) {
      this.fail(state, task, attempt, 'integration_conflict', errorText(error), false);
      return false;
    }
  }

  private complete(state: ProjectState, task: ProjectTask, attempt: Attempt) {
    const record = state.tasks[task.id]!;
    record.state = 'completed';
    record.reasons = [];
    attempt.outcome = 'completed';
    attempt.endedAt ??= new Date().toISOString();
    attempt.summary ??= 'Validated local checkpoint.';
    this.performanceOutcome(state, task, attempt, 'completed');
    event(state, 'task_completed', task.id, attempt.summary, { elapsedMs: Date.parse(attempt.endedAt) - Date.parse(attempt.startedAt) });
  }

  private fail(state: ProjectState, task: ProjectTask, attempt: Attempt, category: string, message: string, retry: boolean) {
    const record = state.tasks[task.id]!;
    const tries = record.attempts.filter((item) => item.contractVersion === attempt.contractVersion).length;
    record.state = retry && tries <= task.maxRetries ? 'pending' : 'failed';
    record.reasons = [message];
    attempt.outcome = category;
    attempt.summary = message;
    attempt.endedAt ??= new Date().toISOString();
    this.performanceOutcome(state, task, attempt, category);
    event(state, category === 'quota' ? 'quota_exhausted' : category === 'timeout' ? 'task_timed_out'
      : ['acceptance_failed', 'integration_conflict', 'contract_violation'].includes(category) ? category : 'task_failed',
      task.id, message, { category, retry: record.state === 'pending', elapsedMs: Date.parse(attempt.endedAt) - Date.parse(attempt.startedAt) });
  }

  private performanceOutcome(state: ProjectState, task: ProjectTask, attempt: Attempt, result: string) {
    const acceptance = result === 'completed' && task.checks.length ? 'passed' as const
      : ['acceptance_failed', 'contract_violation'].includes(result) ? 'failed' as const : 'unknown' as const;
    const patch = {
      acceptance, contractViolation: result === 'contract_violation' ? true : task.contracts.length && acceptance === 'passed' ? false : null,
      integrationMs: attempt.integrationMs ?? null, validationMs: attempt.validationMs ?? null,
    };
    this.ledger.completePerformance(attempt.id, patch);
    if (task.kind !== 'local' || !attempt.endedAt) return;
    const work = { ...this.workerTask(state, task, attempt), target: 'modelmesh-local' };
    const durationMs = Math.max(0, Date.parse(attempt.endedAt) - Date.parse(attempt.startedAt));
    const base = taskObservation(work, makeResult(work.id, work.target, {
      status: result === 'completed' ? 'completed' : 'failed', summary: 'Local project task.', durationMs,
    }), 1, { kind: state.plan.strategy.mode === 'mock' ? 'mock' : 'real', estimate: work.performance, projectId: state.plan.id,
      projectTaskId: task.id, planningMs: attempt.planningMs, priorRetries: state.tasks[task.id]!.attempts.length - 1 }, [], attempt.endedAt);
    this.ledger.recordLocalPerformance({ ...base, ...patch, startedAt: attempt.startedAt, executionMs: durationMs, durationSource: 'measured' });
  }

  private async finish(state: ProjectState, options: RunOptions) {
    this.updateDependencies(state);
    const records = Object.values(state.tasks);
    if (options.signal?.aborted) {
      await this.collect(state, options);
      for (const record of records) if (record.state !== 'completed' && record.state !== 'failed') record.state = 'cancelled';
      state.status = 'cancelled';
      event(state, 'project_cancelled');
    } else if (records.every((record) => record.state === 'completed')) {
      try {
        await assertClean(state.workspace, state.checkpoint);
        if (options.tools) await linkDemoToolchain(state.workspace, options.tools);
        const checks = await projectChecks(state.workspace, state.plan.checks, { approved: options.approvedChecks === true, tools: options.tools, signal: options.signal });
        state.validatedCheckpoint = state.checkpoint;
        state.status = 'completed';
        event(state, 'project_accepted', undefined, undefined, { checks: checks.length, validationMs: checks.reduce((sum, check) => sum + check.durationMs, 0) });
      } catch (error) {
        state.status = options.signal?.aborted ? 'cancelled' : 'failed';
        event(state, 'project_acceptance_failed', undefined, errorText(error));
      }
    } else {
      state.status = records.some((record) => record.state === 'failed') ? 'failed' : 'paused';
    }
    if (['completed', 'cancelled', 'failed'].includes(state.status)) state.endedAt = new Date().toISOString();
    this.project.save(state);
  }

  async recover(id: string) {
    return this.project.locked(async () => {
      const state = await this.project.load();
      const task = state.plan.tasks.find((item) => item.id === id);
      const record = state.tasks[id];
      if (!task || !record || record.state !== 'failed' || await this.project.cancellationRequested()) throw new Error('Only a failed task in a noncancelled project can be recovered.');
      const revision = versionOf(state);
      const tries = record.attempts.filter((attempt) => attempt.contractVersion === revision.version).length;
      if (tries > task.maxRetries) throw new Error('The task retry limit has been reached.');
      record.state = 'pending';
      record.reasons = [];
      state.status = 'paused';
      delete state.endedAt;
      event(state, 'task_recovered', id, 'Try from the integration checkpoint, preserving the previous candidate.');
      this.project.save(state);
      return record;
    });
  }

  async submitChange(input: unknown) {
    return this.project.locked(async () => {
      const state = await this.project.load();
      if (state.status === 'completed' || state.status === 'cancelled') throw new Error('Project is closed to contract requests.');
      const request = ContractChangeSchema.parse(input);
      const task = state.plan.tasks.find((item) => item.id === request.taskId);
      if (state.changes.some((item) => item.id === request.id || item.status === 'pending')) throw new Error('Resolve the outstanding contract request before submitting another.');
      if (!task || !task.contracts.includes(request.proposed.path)
        || state.tasks[task.id]?.assignedAgent !== request.requestingAgent) {
        throw new Error('Only the assigned worker consuming this contract can submit a change request.');
      }
      const evaluated = evaluateChange(state.plan, versionOf(state), request);
      const change = { ...evaluated, status: 'pending' as const, submittedAt: new Date().toISOString() };
      state.changes.push(change);
      for (const id of change.affectedTasks) {
        const item = state.tasks[id]!;
        if (blocked.has(item.state)) {
          item.state = 'blocked_contract';
          item.reasons = ['Pending contract change ' + change.id];
        }
      }
      event(state, 'contract_change_requested', request.taskId, change.reason, { breakingApproval: change.requiresBreakingApproval });
      this.project.save(state);
      return change;
    });
  }

  async decideChange(id: string, decision: 'approve' | 'reject', confirmBreaking: boolean) {
    return this.project.locked(async () => {
      const state = await this.project.load();
      await this.resumeCheckpoint(state);
      const change = state.changes.find((record) => record.id === id && record.status === 'pending');
      if (!change) throw new Error('Pending contract request not found.');
      if (decision === 'reject') {
        change.status = 'rejected';
        for (const affected of change.affectedTasks) {
          const item = state.tasks[affected]!;
          if (item.state === 'blocked_contract') { item.state = 'pending'; item.reasons = []; }
        }
        event(state, 'contract_change_rejected', change.taskId);
      } else {
        if (change.requiresBreakingApproval && !confirmBreaking) throw new Error('Use --approve-breaking to confirm the possible breaking change.');
        if (change.affectedTasks.some((task) => active.has(state.tasks[task]!.state))) throw new Error('Settle affected workers before approving this contract.');
        await assertClean(state.workspace, state.checkpoint);
        const prior = versionOf(state);
        const updates = new Map([change.proposed, ...(change.artifacts ?? [])].map((document) => [document.path, document]));
        const revised = contractRevision({ ...state.plan, contracts: prior.documents.map(({ hash: _hash, ...document }) =>
          updates.get(document.path) ?? document) });
        revised.version = prior.version + 1;
        const candidate = await candidateWorkspace(state.workspace, state.checkpoint);
        for (const document of updates.values()) await writeManaged(candidate, document.path, document.content);
        const proposed = await checkpoint(candidate, 'ModelMesh contract v' + revised.version + ' ' + change.id);
        state.contractCheckpoint = { changeId: change.id, revision: revised, from: state.checkpoint, proposed };
        this.project.save(state);
        await this.resumeCheckpoint(state);
      }
      this.project.save(state);
      return change;
    });
  }

  private async resumeCheckpoint(state: ProjectState) {
    const pending = state.contractCheckpoint;
    if (pending) {
      const change = state.changes.find((record) => record.id === pending.changeId)!;
      const current = await head(state.workspace);
      if (current !== pending.proposed) {
        await assertClean(state.workspace, pending.from);
        await git(state.workspace, ['merge', '--ff-only', pending.proposed]);
      }
      await assertClean(state.workspace, pending.proposed);
      await archiveContracts(this.project, pending.revision);
      state.checkpoint = pending.proposed;
      state.authority.push(pending.revision);
      change.status = 'approved';
      for (const id of change.affectedTasks) {
        const item = state.tasks[id]!;
        if (item.state === 'blocked_contract' || (change.requiresBreakingApproval && item.state === 'completed')) {
          item.state = 'pending';
          item.reasons = ['Synchronize authoritative contract v' + pending.revision.version];
        }
      }
      delete state.contractCheckpoint;
      event(state, 'contract_changed', change.taskId, undefined, { version: pending.revision.version, affected: change.affectedTasks.length });
      this.project.save(state);
    }
  }

  async cleanup() {
    return this.project.locked(async () => cleanupCandidates((await this.project.load()).workspace));
  }

  async validate(approved: boolean, signal?: AbortSignal, tools?: string) {
    const state = await this.project.load();
    await assertClean(state.workspace, state.checkpoint);
    return { checkpoint: state.checkpoint, checks: await projectChecks(state.workspace, state.plan.checks, { approved, signal, tools }) };
  }
}

export function projectMetrics(state: ProjectState) {
  const all = Object.values(state.tasks).flatMap((task) => task.attempts);
  const workers = state.events.filter((entry) => entry.type === 'worker_observed' && !entry.details?.handover);
  const intervals = workers.map((worker) => ({
    task: worker.taskId, start: Date.parse(String(worker.details?.workerStarted)), end: Date.parse(String(worker.details?.workerEnded)),
  }));
  const overlaps = intervals.flatMap((left, index) => intervals.slice(index + 1).flatMap((right) => {
    const difference = Math.min(left.end, right.end) - Math.max(left.start, right.start);
    return difference > 0 ? [{ tasks: [left.task, right.task], durationMs: difference }] : [];
  }));
  const sum = (type: string, field: string) => state.events.filter((entry) => entry.type === type)
    .reduce((total, entry) => total + Number(entry.details?.[field] ?? 0), 0);
  return {
    elapsedMs: Date.parse(state.endedAt ?? new Date().toISOString()) - Date.parse(state.createdAt),
    attempts: all.length, overlaps,
    handovers: state.events.filter((entry) => entry.details?.handover).length,
    contextPackageBytes: sum('worker_observed', 'contextBytes'),
    contextPackagingMs: sum('worker_observed', 'packagingMs'),
    planningMs: sum('project_allocated', 'planningMs') + sum('project_planned', 'setupMs'),
    contractValidationMs: sum('project_planned', 'contractValidationMs'),
    contractPublishMs: sum('project_planned', 'contractPublishMs'),
    estimatedSwitchingMinutes: sum('task_started', 'estimatedSwitchingMinutes'),
    workerDispatchMs: sum('worker_observed', 'dispatchMs'),
    integrationMs: sum('integration_checkpoint', 'integrationMs'),
    validationMs: sum('checks_passed', 'durationMs') + sum('project_accepted', 'validationMs'),
    contractViolations: all.filter((attempt) => attempt.outcome === 'contract_violation').length,
    integrationConflicts: all.filter((attempt) => attempt.outcome === 'integration_conflict').length,
    predictedConsumption: all.flatMap((attempt) => attempt.reservation ? [attempt.reservation] : []),
    checksPassed: sum('checks_passed', 'count') + sum('project_accepted', 'checks'),
    retries: Object.values(state.tasks).reduce((count, record) => count + Math.max(0, record.attempts.length - 1), 0),
    failures: all.filter((attempt) => attempt.outcome && attempt.outcome !== 'completed').length,
  };
}
