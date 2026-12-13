import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AgentResultSchema, ImportResultSchema, makeResult } from '../../protocols/result.js';
import type { AgentResult } from '../../protocols/result.js';
import { Identifier, TaskSchema } from '../../protocols/task.js';
import type { AgentTask } from '../../protocols/task.js';
import { checkedRoot, checkFile } from '../../security/paths.js';
import { redact } from '../../security/secret-redactor.js';
import { checkDispatch } from '../../security/permission-manager.js';
import { validateRegistration } from '../../storage/state-store.js';
import type { StateStore } from '../../storage/state-store.js';
import { readBounded, writeAtomic } from '../../utils/files.js';
import { ContextManager, cleanTask, WorkerContractError } from '../context/context-manager.js';
import type { Router } from '../routing/router.js';
import { classifyProviderError } from '../../adapters/provider-errors.js';
import { runAttempt } from './execution-manager.js';
import { LocalCli } from '../../adapters/local-cli.js';
import { MockAdapter } from '../../adapters/mock-adapter.js';
import { ClaudeAdapter } from '../../adapters/claude-adapter.js';
import { readClaudeContextForStage } from '../../adapters/claude-statusline-store.js';
import type { PerformanceContext } from '../../protocols/performance.js';

export type DispatchAction = 'run' | 'delegate' | 'demo';
export async function acquireHandoverLease(directory: string) {
  const file = path.join(directory, 'handover-lease.sqlite');
  for (const candidate of [file, file + '-journal']) {
    try {
      const entry = await lstat(candidate);
      if (!entry.isFile() || entry.nlink !== 1) throw new Error('Unsafe handover lease file.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const lease = new DatabaseSync(file);
  try { lease.exec('BEGIN IMMEDIATE'); }
  catch {
    lease.close();
    throw new Error('Another process is already handling this staged result.');
  }
  return () => lease.close();
}

function sanitizeResult(result: AgentResult): AgentResult {
  const clean = (value: unknown): unknown => {
    if (typeof value === 'string') return redact(value);
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clean(item)]));
    return value;
  };
  return AgentResultSchema.parse(clean({
    ...result,
    summary: result.summary.trim() || 'Task finished.',
    filesCreated: [],
    filesModified: [],
  }));
}

export class Coordinator {
  constructor(private readonly router: Router, private readonly store: StateStore, private readonly cwd: string,
    private readonly context = new ContextManager()) {}

  async plan(input: unknown, action: DispatchAction) {
    const { task, adapter } = await this.validate(input, action);
    const session = this.store.getSession(task.sessionId);
    if (this.store.hasTask(task.id)) throw new Error('Duplicate task ID.');
    validateRegistration(task, session, this.store.sessionTaskLimit);
    await Promise.all(task.allowedPaths.map((item) => checkFile(task.workspace, item)));
    const capabilities = await adapter.getCapabilities();
    return {
      task, executionMode: capabilities.modes[0],
      policy: capabilities.limits, stagesOnly: task.allowedPaths, modelInvoked: false,
    };
  }

  private async validate(input: unknown, action: DispatchAction) {
    const validated = TaskSchema.parse(input);
    const task = cleanTask({ ...validated, workspace: await checkedRoot(path.resolve(this.cwd, validated.workspace)) });
    await checkDispatch(task, action, this.cwd);
    this.router.select({ target: task.origin });
    const adapter = this.router.select(task);
    if (!(await adapter.getCapabilities()).roles.includes(task.mode)) throw new Error('Provider does not support the requested role.');
    return { task, adapter };
  }

  async dispatch(input: unknown, action: DispatchAction, signal?: AbortSignal, performanceContext?: Omit<PerformanceContext, 'kind'>) {
    const planningStarted = performance.now();
    const { task, adapter } = await this.validate(input, action);
    this.store.register(task, {
      estimate: task.performance, planningMs: Math.round(performance.now() - planningStarted),
      ...performanceContext,
      kind: adapter instanceof MockAdapter ? 'mock' : adapter instanceof LocalCli ? 'real' : 'unknown',
    });
    const directory = this.store.taskDirectory(task.sessionId, task.id);
    const capabilities = await adapter.getCapabilities();
    let result: AgentResult;
    let attempt = 0;
    let prepared = false;
    try {
      const workspace = await this.context.prepare(task, directory);
      prepared = true;
      const quota = await adapter.getQuota();
      if (quota.windows.length) this.store.addPerformanceBaseline(task.id, quota);
      const quotaBlocked = quota.status === 'available' && quota.windows.some((item) =>
        item.confidence === 'verified' && item.usedPercent === 100 && item.resetsAt !== null && Date.parse(item.resetsAt) > Date.now());
      if (quotaBlocked && capabilities.modes.includes('automated')) {
        result = makeResult(task.id, task.target, {
          status: 'blocked_by_quota', summary: 'A verified quota window is exhausted.', errorCategory: 'quota',
          usage: { inputTokens: null, outputTokens: null, quotaBefore: quota, quotaAfter: null },
        });
      } else {
        for (attempt = 1; ; attempt++) {
          if (!this.store.transition(task, ['queued'], 'running', attempt)) {
            return this.current(task, directory, workspace);
          }
          result = sanitizeResult(await runAttempt(adapter, task, workspace, attempt, this.store, signal));
          if (result.errorCategory !== 'process' || result.status !== 'failed' || attempt > task.maxRetries) break;
          try {
            await this.context.reset(task, directory);
          } catch {
            result = { ...result, warnings: [...result.warnings.slice(0, 19), 'Retry skipped because the staged workspace changed.'] };
            break;
          }
          if (!this.store.transition(task, ['running'], 'queued', attempt, result)) break;
        }
      }
      if (result.status === 'awaiting_user_execution') await this.writeHandover(task, directory, workspace, adapter.displayName);
      else result = await this.verifyResult(task, directory, result);
    } catch (error) {
      result = makeResult(task.id, task.target, {
        status: 'failed',
        summary: error instanceof WorkerContractError ? error.message
          : prepared ? 'Task execution or handover could not be recorded.' : 'Context preparation failed.',
        errorCategory: error instanceof WorkerContractError ? 'contract_violation' : prepared ? 'process' : 'workspace',
        errors: [prepared ? 'Inspect ModelMesh state and workspace permissions.' : 'Check owned paths for links, unsupported file types, size and sensitive content.'],
      });
    }
    this.finish(task, result, attempt, ['queued', 'running']);
    return this.current(task, directory, prepared ? await this.context.workspace(task, directory).catch(() => null) : null);
  }

  async importResult(sessionId: string, taskId: string, input: unknown, nativeLocalExecution = false) {
    const identifiedSession = Identifier.parse(sessionId);
    const identifiedTask = Identifier.parse(taskId);
    const pending = this.store.getTask(identifiedSession, identifiedTask);
    if (!pending || pending.state !== 'awaiting_user_execution') throw new Error('Task is not awaiting a user result.');
    const release = nativeLocalExecution ? undefined : await acquireHandoverLease(this.store.taskDirectory(identifiedSession, identifiedTask));
    try { return await this.importPending(identifiedSession, identifiedTask, input, nativeLocalExecution); }
    finally { release?.(); }
  }

  private async importPending(sessionId: string, taskId: string, input: unknown, nativeLocalExecution: boolean) {
    const record = this.store.getTask(Identifier.parse(sessionId), Identifier.parse(taskId));
    if (!record || record.state !== 'awaiting_user_execution') throw new Error('Task is not awaiting a user result.');
    const { task, attempt } = record;
    const { taskId: reportedTask, agent, inputTokens, outputTokens, telemetry, ...fields } = ImportResultSchema.parse(input);
    if (reportedTask !== task.id || agent !== task.target) throw new Error('Result identity does not match this handover.');
    if (this.router.select(task) instanceof LocalCli && telemetry?.billing && telemetry.billing !== 'subscription') {
      throw new Error('This handover accepts subscription execution evidence only.');
    }
    if (telemetry?.cachedInputTokens !== undefined && inputTokens != null && telemetry.cachedInputTokens > inputTokens) {
      throw new Error('Cached input tokens cannot exceed total input tokens.');
    }
    const handedOff = this.store.getSession(task.sessionId)?.events.findLast((entry) =>
      entry.taskId === task.id && entry.attempt === attempt && entry.state === 'awaiting_user_execution')?.timestamp;
    if (telemetry && (telemetry.startedAt || telemetry.endedAt)) {
      const start = telemetry.startedAt ? Date.parse(telemetry.startedAt) : NaN;
      const end = telemetry.endedAt ? Date.parse(telemetry.endedAt) : NaN;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || end > Date.now()
        || (handedOff && start < Date.parse(handedOff))) {
        throw new Error('Supply both execution timestamps within the recorded handover interval.');
      }
    }
    const classified = fields.status === 'failed'
      ? classifyProviderError([...(fields.errors ?? []), fields.stderr ?? ''].join('\n')) : null;
    const status = classified === 'quota' ? 'blocked_by_quota' : fields.status;
    const category = classified ?? fields.errorCategory ?? (
      status === 'blocked_by_quota' ? 'quota' : status === 'blocked_by_provider_policy' ? 'policy'
        : status === 'timed_out' ? 'timeout' : status === 'cancelled' ? 'cancelled' : null
    );
    if (status === 'completed' && ((fields.exitCode != null && fields.exitCode !== 0) || (fields.errors?.length ?? 0) > 0)) {
      throw new Error('A completed result cannot have execution errors or a failing exit code.');
    }
    const directory = this.store.taskDirectory(task.sessionId, task.id);
    const workspace = await this.context.workspace(task, directory).catch(() => null);
    const nativeContext = workspace && handedOff && this.router.select(task) instanceof ClaudeAdapter
      ? await readClaudeContextForStage(workspace, handedOff, telemetry?.endedAt ?? new Date().toISOString()) : undefined;
    const reported = makeResult(task.id, task.target, {
      ...fields, status, errorCategory: category,
      usage: {
        inputTokens: inputTokens ?? null, outputTokens: outputTokens ?? null, quotaBefore: null, quotaAfter: null,
        telemetry, nativeContext, ...(fields.durationMs === undefined ? {} : { reportedDuration: true }),
        ...(nativeLocalExecution ? { nativeLocalExecution: true } : {}),
      },
    });
    const result = await this.verifyResult(task, directory, sanitizeResult(reported));
    if (!this.store.transition(task, ['awaiting_user_execution'], result.status, attempt, result)) {
      throw new Error('Task changed while the result was being imported.');
    }
    return this.current(task, directory, workspace);
  }

  private async verifyResult(task: AgentTask, directory: string, result: AgentResult): Promise<AgentResult> {
    let verified: AgentResult;
    try {
      verified = { ...result, ...await this.context.verify(task, directory) };
    } catch (error) {
      const errors = [...result.errors.slice(0, 19), 'Staged work violated file ownership, link, content, or deletion checks.'];
      if (result.status === 'cancelled' || result.status === 'timed_out') return { ...result, errors };
      return { ...result, status: 'failed', errorCategory: error instanceof WorkerContractError ? 'contract_violation' : 'workspace',
        summary: error instanceof WorkerContractError ? error.message : 'Staged work failed verification.', errors };
    }
    if (task.execution?.phase !== 'implementation' || (verified.status !== 'completed'
      && !(verified.status === 'failed' && verified.errorCategory === null))) return verified;
    const changes = [...verified.filesCreated, ...verified.filesModified];
    if (!changes.length && /(?:^|\n)\s*(?:#{1,6}\s+)?(?:implementation plan\b|plan\s*:|I (?:would|will) (?:implement|create|write)\b)|<tool_(?:use|call)\b/i.test(verified.summary + '\n' + verified.stdout)) {
      return { ...verified, status: 'failed', errorCategory: 'plan_only', summary: 'Worker returned a plan without producing implementation artifacts.' };
    }
    const workspace = await this.context.workspace(task, directory);
    const missing = [];
    for (const name of task.execution.deliverables) {
      const file = await checkFile(workspace, name);
      if (!file || !(await readBounded(file, 256_000)).toString('utf8').trim()) missing.push(name);
    }
    if (missing.length) return {
      ...verified, status: 'failed', errorCategory: 'missing_deliverables', summary: 'Missing or empty deliverables: ' + missing.join(', '),
    };
    if (!changes.length || verified.status !== 'completed') return {
      ...verified, status: 'failed', errorCategory: 'incomplete', summary: 'Implementation did not complete with verified artifact changes.',
    };
    return verified;
  }

  private finish(task: AgentTask, result: AgentResult, attempt: number, expected: ('queued' | 'running')[]) {
    if (this.store.transition(task, expected, result.status, attempt, result)) return;
    const prior = this.store.getTask(task.sessionId, task.id);
    if (prior?.state === 'running' && prior.cancellationRequested) {
      const cancelled = makeResult(task.id, task.target, {
        ...result, status: 'cancelled', summary: 'Task execution was cancelled.', errorCategory: 'cancelled',
      });
      this.store.transition(task, ['running'], 'cancelled', attempt, cancelled);
    }
  }

  private async current(task: AgentTask, directory: string, workspace: string | null) {
    const record = this.store.getTask(task.sessionId, task.id);
    if (!record) throw new Error('Task state could not be read.');
    const handover = path.join(directory, 'handover.md');
    return {
      sessionId: task.sessionId,
      taskId: task.id,
      state: record.state,
      result: record.result,
      workspace,
      handover: record.state === 'awaiting_user_execution' && (await lstat(handover)).isFile() ? handover : null,
    };
  }

  private async writeHandover(task: AgentTask, directory: string, workspace: string, provider: string) {
    const requirements = path.join(directory, 'requirements.md');
    const resultPath = path.join(directory, 'worker-result.json');
    await writeAtomic(resultPath, JSON.stringify({
      taskId: task.id, agent: task.target, status: 'replace-with-actual-status', summary: 'Replace this template with the actual worker result.',
    }, null, 2) + '\n');
    await writeAtomic(path.join(directory, 'handover.md'), [
      '# Handover to ' + provider,
      '',
      '1. Inspect the staged files and requirements. Open the workspace below as a fresh session in your official client.',
      '2. Confirm an eligible subscription in the official client, with API billing and paid fallback unavailable. Stop if eligibility is unknown. Keep normal permission prompts enabled.',
      '3. Paste the contents of requirements.md. Review the work, close the worker session, and save its JSON result over the template.',
      '4. Run the import command from the same initiating directory and state configuration. Inspect the returned file list and review the staged changes before use.',
      '',
      'Workspace',
      '    ' + workspace,
      'Requirements',
      '    ' + requirements,
      'Result template',
      '    ' + resultPath,
      'Import command',
      '    modelmesh import --session ' + task.sessionId + ' --task ' + task.id + ' --result-file <path-to-worker-result.json>',
      '',
    ].join('\n'));
  }
}

export function taskId(prefix: 'task' | 'session'): string {
  return prefix + '-' + randomUUID();
}
