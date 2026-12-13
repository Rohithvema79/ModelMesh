import { unknownQuota } from '../protocols/agent-state.js';
import type { QuotaSnapshot } from '../protocols/agent-state.js';
import { makeResult } from '../protocols/result.js';
import type { AgentResult } from '../protocols/result.js';
import type { AgentTask } from '../protocols/task.js';
import type { AgentAdapter, AgentAvailability, AgentCapabilities, AuthStatus, ExecutionOptions } from './base-adapter.js';

export type MockWorker = (task: AgentTask, options: ExecutionOptions) => Promise<Partial<AgentResult>>;

export class MockAdapter implements AgentAdapter {
  readonly displayName: string;
  private readonly running = new Map<string, AbortController>();

  constructor(readonly id = 'mock', private readonly worker?: MockWorker, private readonly quota?: QuotaSnapshot) {
    this.displayName = 'Mock (' + id + ')';
  }

  async detect(): Promise<AgentAvailability> {
    return { status: 'available', version: null, detail: 'In-process deterministic adapter.' };
  }

  async getAuthenticationStatus(): Promise<AuthStatus> {
    return { status: 'authenticated', method: 'mock' };
  }

  async getCapabilities(): Promise<AgentCapabilities> {
    return { modes: ['automated'], roles: ['orchestrator', 'worker', 'reviewer'], quotaTelemetry: 'Local test fixtures only.', limits: [] };
  }

  async getQuota() {
    return this.quota ?? unknownQuota(this.id, 'No mock quota configured', 'unsupported');
  }

  async executeTask(task: AgentTask, options: ExecutionOptions): Promise<AgentResult> {
    const controller = new AbortController();
    this.running.set(task.id, controller);
    const signal = AbortSignal.any([options.signal, controller.signal]);
    try {
      const fields = signal.aborted ? undefined : await this.worker?.(task, { ...options, signal });
      return makeResult(task.id, this.id, signal.aborted
        ? { ...fields, status: 'cancelled', summary: 'Mock work cancelled.', errorCategory: 'cancelled' }
        : { status: 'completed', summary: 'Mock task completed.', exitCode: 0, ...fields });
    } finally {
      this.running.delete(task.id);
    }
  }

  async cancelTask(taskId: string): Promise<void> {
    this.running.get(taskId)?.abort();
  }
}
