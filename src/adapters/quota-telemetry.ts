import { z } from 'zod';
import { QuotaSnapshot, unknownQuota } from '../protocols/agent-state.js';
import { ContextWindow } from '../protocols/agent-state.js';
import type { QuotaSnapshot as Snapshot } from '../protocols/agent-state.js';
import { redact } from '../security/secret-redactor.js';
import { accountQuotaWindows } from '../protocols/quota-observation.js';

const Percent = z.number().min(0).max(100);
const Duration = z.number().int().positive();
const Epoch = z.number().int().nonnegative().max(253402300799);
const Bucket = z.object({
  limitId: z.string().regex(/^[a-z0-9_./-]{1,100}$/i).nullish(),
  primary: z.unknown().optional(),
  secondary: z.unknown().optional(),
});
const CodexPayload = z.object({
  rateLimits: z.unknown().optional(),
  rateLimitsByLimitId: z.record(z.string(), z.unknown()).nullish(),
});
const ClaudePayload = z.object({
  rate_limits: z.unknown().optional(),
  context_window: z.unknown().optional(),
  model: z.unknown().optional(),
});
const ClaudeLimits = z.object({ five_hour: z.unknown().optional(), seven_day: z.unknown().optional() });
const ClaudeContext = z.object({
  context_window_size: z.unknown().optional(),
  used_percentage: z.unknown().optional(),
  remaining_percentage: z.unknown().optional(),
  total_input_tokens: z.unknown().optional(),
  total_output_tokens: z.unknown().optional(),
  current_usage: z.unknown().optional(),
});
const ClaudeUsage = z.object({
  input_tokens: z.unknown().optional(), output_tokens: z.unknown().optional(),
  cache_creation_input_tokens: z.unknown().optional(), cache_read_input_tokens: z.unknown().optional(),
});
const ClaudeModel = z.object({ id: z.string().min(1).max(120) });
const Tokens = z.number().int().nonnegative();
const CodexWindow = z.object({
  usedPercent: z.unknown().optional(), windowDurationMins: z.unknown().optional(), resetsAt: z.unknown().optional(),
});
const ClaudeWindow = z.object({ used_percentage: z.unknown().optional(), resets_at: z.unknown().optional() });

function window(id: string, used: unknown, duration: unknown, resets: unknown): Snapshot['windows'][number] | undefined {
  const percent = Percent.safeParse(used);
  const minutes = Duration.safeParse(duration);
  const epoch = Epoch.safeParse(resets);
  if (!percent.success && !minutes.success && !epoch.success) return undefined;
  return {
    id: redact(id),
    usedPercent: percent.success ? percent.data : null,
    remainingPercent: percent.success ? Number((100 - percent.data).toFixed(10)) : null,
    durationMinutes: minutes.success ? minutes.data : null,
    resetsAt: epoch.success ? new Date(epoch.data * 1000).toISOString() : null,
    confidence: 'verified',
  };
}

function snapshot(provider: string, source: string, windows: Snapshot['windows'], partial: boolean, observation: Date): Snapshot {
  const result: Snapshot = { ...unknownQuota(provider, source), observedAt: observation.toISOString(), provenance: 'unverified' };
  if (!windows.length) return result;
  return QuotaSnapshot.parse({
    ...result,
    windows,
    status: partial || windows.some((entry) => entry.usedPercent === null || entry.resetsAt === null || entry.durationMinutes === null)
      ? 'partial' : 'available',
  });
}

export function parseCodexQuota(input: unknown, observation = new Date()): Snapshot {
  const payload = CodexPayload.safeParse(input);
  const windows: Snapshot['windows'] = [];
  let partial = !payload.success;
  if (payload.success) {
    const buckets = Object.entries(payload.data.rateLimitsByLimitId ?? {});
    for (const [key, value] of (buckets.length ? buckets : [['default', payload.data.rateLimits]] as const).slice(0, 50)) {
      const bucket = Bucket.safeParse(value);
      if (!bucket.success || !/^[a-z0-9_./-]{1,100}$/i.test(key)) { partial = true; continue; }
      for (const slot of ['primary', 'secondary'] as const) {
        if (bucket.data[slot] == null) continue;
        const parsed = CodexWindow.safeParse(bucket.data[slot]);
        const entry = parsed.success
          ? window((buckets.length ? key : bucket.data.limitId ?? key) + '/' + slot,
              parsed.data.usedPercent, parsed.data.windowDurationMins, parsed.data.resetsAt)
          : undefined;
        if (entry) windows.push(entry);
        else partial = true;
      }
    }
    partial ||= buckets.length > 50;
  }
  const accountWindows = accountQuotaWindows('codex', windows);
  partial ||= [300, 10080].some((duration) => accountWindows.filter((window) => window.durationMinutes === duration).length !== 1);
  return snapshot('codex', 'Codex App Server account/rateLimits/read', windows, partial, observation);
}

function observed<T>(schema: z.ZodType<T>, value: unknown): T | null {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseClaudeQuota(input: unknown, observation = new Date(), source = 'User-supplied Claude Code status line'): Snapshot {
  const data = ClaudePayload.safeParse(input);
  const limits = ClaudeLimits.safeParse(data.data?.rate_limits);
  const windows: Snapshot['windows'] = [];
  for (const [id, duration] of [['five_hour', 300], ['seven_day', 10080]] as const) {
    const parsed = ClaudeWindow.safeParse(limits.data?.[id]);
    if (!parsed.success) continue;
    if (!Percent.safeParse(parsed.data.used_percentage).success && !Epoch.safeParse(parsed.data.resets_at).success) continue;
    const entry = window(id, parsed.data.used_percentage, duration, parsed.data.resets_at);
    if (entry) windows.push({ ...entry, confidence: 'estimated' });
  }
  const observedAt = observation.toISOString();
  const result = snapshot('claude', source, windows, windows.length < 2, observation);
  const context = ClaudeContext.safeParse(data.data?.context_window);
  if (!context.success || !Object.keys(context.data).length) return result;
  const fields = context.data;
  const model = ClaudeModel.safeParse(data.data?.model);
  const usage = ClaudeUsage.safeParse(fields.current_usage).data;
  return {
    ...result,
    contextWindow: ContextWindow.parse({
      observedAt, model: model.success ? redact(model.data.id) : null,
      capacityTokens: observed(Tokens, fields.context_window_size),
      usedPercent: observed(Percent, fields.used_percentage),
      remainingPercent: observed(Percent, fields.remaining_percentage),
      totalInputTokens: observed(Tokens, fields.total_input_tokens),
      totalOutputTokens: observed(Tokens, fields.total_output_tokens),
      currentUsage: usage ? {
        inputTokens: observed(Tokens, usage.input_tokens), outputTokens: observed(Tokens, usage.output_tokens),
        cacheCreationInputTokens: observed(Tokens, usage.cache_creation_input_tokens),
        cacheReadInputTokens: observed(Tokens, usage.cache_read_input_tokens),
      } : null,
    }),
  };
}

export function manualQuota(input: unknown): Snapshot[] {
  return z.array(QuotaSnapshot).max(30).parse(input).map((entry) => ({
    ...entry,
    provider: redact(entry.provider),
    model: entry.model === null ? null : redact(entry.model),
    ...(entry.contextWindow ? { contextWindow: {
      ...entry.contextWindow,
      model: entry.contextWindow.model === null ? null : redact(entry.contextWindow.model),
    } } : {}),
    source: 'Manual fixture',
    provenance: 'simulated',
    windows: entry.windows.map((item) => ({
      ...item, id: redact(item.id),
      confidence: item.confidence === 'unknown' ? 'unknown' : 'estimated',
    })),
  }));
}
