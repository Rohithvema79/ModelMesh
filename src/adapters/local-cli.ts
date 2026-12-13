import { findExecutable, providerEnvironment } from '../utils/platform.js';
import type { Executable } from '../utils/platform.js';
import { runProcess } from '../core/process/process-runner.js';
import { makeResult } from '../protocols/result.js';
import type { AgentTask } from '../protocols/task.js';
import type { AccountProbe, AgentAdapter, AgentAvailability, AgentCapabilities, AuthStatus, ExecutionOptions } from './base-adapter.js';
import type { QuotaSnapshot } from '../protocols/agent-state.js';

export abstract class LocalCli implements AgentAdapter {
  abstract readonly id: 'codex' | 'claude';
  abstract readonly displayName: string;
  protected abstract readonly quotaTelemetry: string;
  protected abstract readonly policy: string;

  constructor(protected readonly locate: typeof findExecutable = findExecutable, protected readonly run: typeof runProcess = runProcess) {}

  protected async command(executable: Executable, args: string[], signal?: AbortSignal) {
    return this.run(executable.file, [...executable.prefix, ...args], {
      signal, env: providerEnvironment(), timeoutMs: 5000, maxOutputBytes: 64_000,
    });
  }

  async detect(signal?: AbortSignal): Promise<AgentAvailability> {
    const executable = await this.locate(this.id);
    if (!executable) {
      return { status: 'missing', version: null, detail: 'Install the official client and ensure its native launcher is on PATH.' };
    }
    const result = await this.command(executable, ['--version'], signal);
    const version = /\b(\d+\.\d+\.\d+(?:-[a-z0-9][a-z0-9.-]*)?)\b/i.exec(result.stdout + '\n' + result.stderr)?.[1] ?? null;
    if (result.reason !== 'exited' || result.exitCode !== 0 || version === null) {
      return { status: 'unsupported', version: null, detail: 'The version probe failed or returned an unrecognized format. Check the official CLI installation.' };
    }
    return { status: 'available', version, detail: 'Version probe succeeded. Model access and subscription entitlement are unverified.' };
  }

  async getCapabilities(): Promise<AgentCapabilities> {
    return { modes: ['user-mediated'], roles: ['orchestrator', 'worker', 'reviewer'], quotaTelemetry: this.quotaTelemetry, limits: [this.policy] };
  }

  abstract getAuthenticationStatus(signal?: AbortSignal): Promise<AuthStatus>;
  abstract getAccountStatus(cwd: string, signal?: AbortSignal): Promise<AccountProbe>;
  abstract getQuota(): Promise<QuotaSnapshot>;

  async executeTask(task: AgentTask, options: ExecutionOptions) {
    if (options.signal.aborted) return makeResult(task.id, this.id, {
      status: 'cancelled', summary: 'Dispatch cancelled.', errorCategory: 'cancelled',
    });
    const availability = await this.detect(options.signal);
    const warnings = [this.policy];
    let errorCategory: 'installation' | 'unsupported_version' | null = null;
    if (availability.status !== 'available') {
      warnings.push(availability.detail);
      errorCategory = availability.status === 'missing' ? 'installation' : 'unsupported_version';
    } else {
      const { authentication, account } = await this.getAccountStatus(task.workspace, options.signal);
      if (authentication.status !== 'authenticated' || account.billingMode !== 'subscription') {
        return makeResult(task.id, this.id, {
          status: 'blocked_by_provider_policy', summary: 'An authenticated, verified subscription is required for handover.',
          errorCategory: authentication.status !== 'authenticated' ? 'authentication' : 'policy', warnings,
        });
      }
    }
    if (errorCategory && task.execution) return makeResult(task.id, this.id, {
      status: 'blocked_by_provider_policy', summary: 'The official client is unavailable. Resolve installation before execution.',
      warnings, errorCategory,
    });
    return makeResult(task.id, this.id, {
      status: 'awaiting_user_execution', summary: 'Handover ready for direct execution in the official client.',
      warnings, errorCategory,
    });
  }

  async cancelTask(_taskId: string): Promise<void> {
    // Direct user execution has no ModelMesh-owned provider subprocess.
  }
}
