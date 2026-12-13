import type { AgentTask } from '../protocols/task.js';
import type { AgentResult } from '../protocols/result.js';
import type { QuotaSnapshot } from '../protocols/agent-state.js';

export interface AgentAvailability {
  status: 'available' | 'missing' | 'unsupported';
  version: string | null;
  detail: string;
}
export interface AuthStatus {
  status: 'authenticated' | 'unauthenticated' | 'unknown' | 'unavailable';
  method: 'chatgpt' | 'claude.ai' | 'api-key' | 'provider-token' | 'third-party' | 'mock' | null;
}
export interface AccountStatus {
  type: 'subscription' | 'free' | 'api' | 'third-party' | 'chatgpt' | 'claude.ai' | 'unknown';
  subscriptionPlan: string | null;
  billingMode: 'subscription' | 'free' | 'api' | 'third-party' | 'unknown';
  source: string;
}
export interface AccountProbe {
  authentication: AuthStatus;
  account: AccountStatus;
}
export interface AgentCapabilities {
  modes: ('automated' | 'user-mediated')[];
  roles: ('orchestrator' | 'worker' | 'reviewer')[];
  quotaTelemetry: string;
  limits: string[];
}
export interface ExecutionOptions {
  workspace: string;
  signal: AbortSignal;
  attempt: number;
}
export interface AgentAdapter {
  readonly id: string;
  readonly displayName: string;
  detect(): Promise<AgentAvailability>;
  getAuthenticationStatus(): Promise<AuthStatus>;
  getAccountStatus?(cwd: string, signal?: AbortSignal): Promise<AccountProbe>;
  getCapabilities(): Promise<AgentCapabilities>;
  getQuota(): Promise<QuotaSnapshot>;
  executeTask(task: AgentTask, options: ExecutionOptions): Promise<AgentResult>;
  cancelTask(taskId: string): Promise<void>;
}
