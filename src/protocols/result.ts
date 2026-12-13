import { z } from 'zod';
import { ContextWindow, QuotaSnapshot } from './agent-state.js';
import { Identifier, WorkspacePath } from './task.js';
import { ResultTelemetry } from './performance.js';

export const ResultStatus = z.enum([
  'completed', 'failed', 'cancelled', 'timed_out', 'blocked_by_quota',
  'blocked_by_provider_policy', 'awaiting_user_execution',
]);
export const ErrorCategory = z.enum([
  'authentication', 'installation', 'unsupported_version', 'quota', 'policy', 'process',
  'malformed_output', 'workspace', 'timeout', 'cancelled',
  'plan_only', 'incomplete', 'missing_deliverables', 'contract_violation',
]);
export const AgentResultSchema = z.strictObject({
  taskId: Identifier,
  agent: Identifier,
  status: ResultStatus,
  summary: z.string().min(1).max(8000),
  filesCreated: z.array(WorkspacePath).max(30),
  filesModified: z.array(WorkspacePath).max(30),
  durationMs: z.number().int().nonnegative(),
  exitCode: z.number().int().nullable(),
  usage: z.strictObject({
    inputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
    quotaBefore: QuotaSnapshot.nullable(),
    quotaAfter: QuotaSnapshot.nullable(),
    telemetry: ResultTelemetry.optional(),
    reportedDuration: z.boolean().optional(),
    nativeLocalExecution: z.boolean().optional(),
    nativeContext: ContextWindow.optional(),
  }),
  warnings: z.array(z.string().max(2000)).max(20),
  errors: z.array(z.string().max(2000)).max(20),
  errorCategory: ErrorCategory.nullable(),
  stdout: z.string().max(512_000),
  stderr: z.string().max(512_000),
});
export type AgentResult = z.infer<typeof AgentResultSchema>;

export const ImportResultSchema = z.strictObject({
  taskId: Identifier,
  agent: Identifier,
  status: ResultStatus.exclude(['awaiting_user_execution']),
  summary: z.string().trim().min(1).max(8000),
  durationMs: z.number().int().nonnegative().optional(),
  exitCode: z.number().int().nullable().optional(),
  warnings: z.array(z.string().max(2000)).max(18).optional(),
  errors: z.array(z.string().max(2000)).max(18).optional(),
  errorCategory: ErrorCategory.nullable().optional(),
  stdout: z.string().max(512_000).optional(),
  stderr: z.string().max(512_000).optional(),
  inputTokens: z.number().int().nonnegative().nullable().optional(),
  outputTokens: z.number().int().nonnegative().nullable().optional(),
  telemetry: ResultTelemetry.optional(),
});

export function makeResult(taskId: string, agent: string, fields: Pick<AgentResult, 'status' | 'summary'> & Partial<AgentResult>): AgentResult {
  return AgentResultSchema.parse({
    filesCreated: [], filesModified: [], durationMs: 0, exitCode: null,
    usage: { inputTokens: null, outputTokens: null, quotaBefore: null, quotaAfter: null },
    warnings: [], errors: [], errorCategory: null, stdout: '', stderr: '',
    ...fields, taskId, agent,
  });
}
