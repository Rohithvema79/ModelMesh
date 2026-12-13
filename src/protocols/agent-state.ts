import { z } from 'zod';

export const TaskState = z.enum([
  'created', 'validated', 'queued', 'awaiting_approval', 'running', 'completed', 'failed',
  'cancelled', 'timed_out', 'blocked_by_quota', 'blocked_by_provider_policy', 'awaiting_user_execution',
]);
export type TaskState = z.infer<typeof TaskState>;

export const QuotaWindow = z.strictObject({
  id: z.string().min(1).max(200),
  usedPercent: z.number().min(0).max(100).nullable(),
  remainingPercent: z.number().min(0).max(100).nullable(),
  resetsAt: z.iso.datetime().nullable(),
  durationMinutes: z.number().positive().nullable(),
  confidence: z.enum(['verified', 'estimated', 'unknown']),
});
export type QuotaWindow = z.infer<typeof QuotaWindow>;
const TokenCount = z.number().int().nonnegative().nullable();
export const ContextWindow = z.strictObject({
  observedAt: z.iso.datetime(),
  model: z.string().max(120).nullable(),
  capacityTokens: TokenCount,
  usedPercent: z.number().min(0).max(100).nullable(),
  remainingPercent: z.number().min(0).max(100).nullable(),
  totalInputTokens: TokenCount,
  totalOutputTokens: TokenCount,
  currentUsage: z.strictObject({
    inputTokens: TokenCount,
    outputTokens: TokenCount,
    cacheCreationInputTokens: TokenCount,
    cacheReadInputTokens: TokenCount,
  }).nullable(),
});
export const QuotaSnapshot = z.strictObject({
  provider: z.string().min(1),
  model: z.string().nullable(),
  windows: z.array(QuotaWindow).max(100),
  observedAt: z.iso.datetime(),
  source: z.string().min(1),
  provenance: z.enum(['provider', 'unverified', 'simulated']).optional(),
  status: z.enum(['available', 'partial', 'unsupported', 'unknown']),
  contextWindow: ContextWindow.optional(),
});
export type QuotaSnapshot = z.infer<typeof QuotaSnapshot>;

export function unknownQuota(provider: string, source: string, status: 'unknown' | 'unsupported' = 'unknown'): QuotaSnapshot {
  return { provider, model: null, windows: [], observedAt: new Date().toISOString(), source, status };
}
