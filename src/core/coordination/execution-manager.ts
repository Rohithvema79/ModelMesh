import type { AgentAdapter } from '../../adapters/base-adapter.js';
import { AgentResultSchema, makeResult } from '../../protocols/result.js';
import type { AgentResult } from '../../protocols/result.js';
import type { AgentTask } from '../../protocols/task.js';
import type { StateStore } from '../../storage/state-store.js';
import { classifyProviderError } from '../../adapters/provider-errors.js';

export async function runAttempt(adapter: AgentAdapter, task: AgentTask, workspace: string, attempt: number, store: StateStore, external?: AbortSignal): Promise<AgentResult> {
  const controller = new AbortController();
  const start = performance.now();
  let elapsed = false;
  let cancelGrace: NodeJS.Timeout | undefined;
  let finishAbort!: () => void;
  const stopped = new Promise<undefined>((resolve) => { finishAbort = () => resolve(undefined); });
  const cancel = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    void adapter.cancelTask(task.id).catch(() => undefined);
    // A provider gets time to terminate its process tree and return bounded partial output.
    cancelGrace = setTimeout(finishAbort, 3000);
  };
  const timeout = setTimeout(() => { elapsed = true; cancel(); }, task.timeoutMs);
  const poll = setInterval(() => {
    try {
      if (store.getTask(task.sessionId, task.id)?.cancellationRequested) cancel();
    } catch {
      cancel();
    }
  }, 100);
  external?.addEventListener('abort', cancel, { once: true });

  let outcome: AgentResult | undefined;
  try {
    if (external?.aborted || store.getTask(task.sessionId, task.id)?.cancellationRequested) cancel();
    if (!controller.signal.aborted) {
      const received = await Promise.race([adapter.executeTask(task, { workspace, signal: controller.signal, attempt }), stopped]);
      const parsed = AgentResultSchema.safeParse(received);
      if (parsed.success && parsed.data.agent === adapter.id && parsed.data.taskId === task.id) outcome = parsed.data;
    }
  } catch {
    outcome = makeResult(task.id, adapter.id, {
      status: 'failed', summary: 'The adapter could not complete the task.', errorCategory: 'process',
    });
  } finally {
    clearInterval(poll);
    clearTimeout(timeout);
    clearTimeout(cancelGrace);
    external?.removeEventListener('abort', cancel);
  }

  const durationMs = Math.round(performance.now() - start);
  if (controller.signal.aborted) {
    return makeResult(task.id, adapter.id, {
      ...outcome, durationMs, status: elapsed ? 'timed_out' : 'cancelled',
      summary: elapsed ? 'Task exceeded its execution timeout.' : 'Task execution was cancelled.',
      errorCategory: elapsed ? 'timeout' : 'cancelled',
    });
  }
  if (!outcome || outcome.agent !== adapter.id || outcome.taskId !== task.id) {
    return makeResult(task.id, adapter.id, {
      status: 'failed', summary: 'The adapter returned an invalid result identity.', durationMs, errorCategory: 'malformed_output',
    });
  }
  const errorCategory = outcome.status === 'failed'
    ? classifyProviderError([...outcome.errors, outcome.stderr].join('\n')) ?? outcome.errorCategory
    : outcome.errorCategory;
  if (outcome.status === 'failed' && errorCategory === 'quota') return { ...outcome, durationMs, errorCategory, status: 'blocked_by_quota' };
  return { ...outcome, durationMs, errorCategory };
}
