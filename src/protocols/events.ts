import type { TaskState } from './agent-state.js';
import type { AgentResult } from './result.js';

export interface ExecutionEvent {
  timestamp: string;
  sessionId: string;
  taskId: string;
  provider: string;
  state: TaskState;
  attempt: number;
  durationMs: number | null;
  exitCode: number | null;
  errorCategory: AgentResult['errorCategory'];
  check?: { name: 'calculator'; status: 'passed' | 'failed' };
}
