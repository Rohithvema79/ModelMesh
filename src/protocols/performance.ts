import { z } from 'zod';
import { ContextWindow, QuotaSnapshot } from './agent-state.js';
import { Identifier } from './task.js';
import { WorkCategory, Complexity, WorkEstimate } from './work-estimate.js';
export const Billing = z.enum(['subscription', 'api', 'unknown']);
export const ExecutionKind = z.enum(['real', 'mock', 'simulated', 'unknown']);
export const Time = z.number().nonnegative();
export const Count = z.number().int().nonnegative();
export const Period = z.union([z.literal(300), z.literal(10080)]);
export const Model = z.string().regex(/^[a-zA-Z0-9._:/-]{1,120}$/);
export const ForecastWindow = z.strictObject({
  period: Period,
  point: z.number().min(0).max(100),
  upper: z.number().min(0).max(100),
  samples: Count,
});

export const ResultTelemetry = z.strictObject({
  model: Model.optional(),
  billing: Billing.optional(),
  cachedInputTokens: Count.optional(),
  contextWindow: ContextWindow.optional(),
  startedAt: z.iso.datetime().optional(),
  endedAt: z.iso.datetime().optional(),
});
export const Attribution = z.enum(['unknown', 'concurrent', 'operator_confirmed_exclusive']);

export const PerformanceContext = z.strictObject({
  kind: ExecutionKind, estimate: WorkEstimate.optional(),
  projectId: Identifier.optional(), projectTaskId: Identifier.optional(),
  model: Model.optional(), billing: Billing.optional(),
  baseline: QuotaSnapshot.optional(),
  forecast: z.array(ForecastWindow).max(2).optional(),
  planningMs: Time.optional(),
  priorRetries: Count.optional(),
});
export type PerformanceContext = z.infer<typeof PerformanceContext>;

export const PerformanceObservation = z.strictObject({
  taskId: Identifier, sessionId: Identifier, attempt: Count, provider: Identifier,
  projectId: Identifier.nullable(), projectTaskId: Identifier.nullable(),
  kind: ExecutionKind, billing: Billing, model: Model.nullable(), modelSource: z.enum(['reported', 'native', 'planned', 'unknown']).optional(),
  executionMode: z.enum(['native-local', 'user-mediated', 'local']).optional(),
  category: WorkCategory, complexity: Complexity.nullable(), projectTasks: Count.nullable(),
  relevantFiles: Count, estimatedContextTokens: Count.nullable(), contextWindow: ContextWindow.nullable(),
  contextSource: z.enum(['reported', 'native', 'unknown']).optional(),
  delegated: z.boolean().optional(),
  startedAt: z.iso.datetime().nullable(), endedAt: z.iso.datetime(),
  outcome: z.enum(['completed', 'failed', 'cancelled', 'timed_out', 'blocked_by_quota', 'blocked_by_provider_policy']),
  executionMs: Time.nullable(), durationSource: z.enum(['measured', 'reported', 'unavailable']),
  planningMs: Time.nullable(), handoverMs: Time.nullable(), integrationMs: Time.nullable(), validationMs: Time.nullable(),
  handoverOverheadMs: Time.nullable().optional(),
  inputTokens: Count.nullable(), outputTokens: Count.nullable(), cachedInputTokens: Count.nullable(),
  retries: Count, acceptance: z.enum(['passed', 'failed', 'unknown']),
  contractViolation: z.boolean().nullable(),
  before: QuotaSnapshot.nullable(), after: QuotaSnapshot.nullable(),
  attribution: Attribution, settled: z.boolean(), resolutionPercent: z.number().positive().max(100),
  forecast: z.array(ForecastWindow).max(2),
});
export type PerformanceObservation = z.infer<typeof PerformanceObservation>;
