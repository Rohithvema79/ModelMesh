import { z } from 'zod';
import type { QuotaSnapshot, QuotaWindow } from '../../protocols/agent-state.js';
import { accountQuotaWindows, defaultQuotaMaxAgeMs, quotaFreshness } from '../../protocols/quota-observation.js';
import { Identifier, TaskSchema } from '../../protocols/task.js';
import { WorkCategory } from '../../protocols/work-estimate.js';
import type { PerformanceObservation } from '../../protocols/performance.js';
import { predictPerformance } from '../performance/predictor.js';

const Tokens = z.number().int().min(1).max(10_000_000);
const Minutes = z.number().positive().max(1440);
const Percent = z.number().min(0).max(100);
const TaskType = TaskSchema.shape.type;
const periods = [300, 10080] as const;
type Period = typeof periods[number];
const complexityFactors = { low: 0.85, medium: 1, high: 1.35 } as const;

export const RoutingProfileSchema = z.strictObject({
  provider: Identifier,
  model: z.string().min(1).max(120).optional(),
  billing: z.enum(['subscription', 'api', 'unknown']),
  contextCapacityTokens: Tokens.optional(),
  supportedTaskTypes: z.array(TaskType).min(1).optional(),
  tokensPerPercentagePoint: z.strictObject({
    fiveHour: z.number().min(1).max(1e12),
    weekly: z.number().min(1).max(1e12),
  }),
  coldStartQuota: z.strictObject({ fiveHour: Percent.positive(), weekly: Percent.positive() }).optional(),
});

export const RouteRequestSchema = z.strictObject({
  task: z.strictObject({
    origin: Identifier,
    type: TaskType,
    complexity: z.enum(['low', 'medium', 'high']),
    inputTokens: Tokens,
    outputTokens: Tokens,
    estimatedMinutes: Minutes,
    category: WorkCategory.optional(),
    projectTasks: z.number().int().min(1).max(10000).optional(),
  }),
  profiles: z.array(RoutingProfileSchema).min(1).max(20),
  policy: z.strictObject({
    maxAgeMinutes: z.number().positive().max(1440).default(defaultQuotaMaxAgeMs / 60_000),
    reserveFiveHourPercent: Percent.default(15),
    reserveWeeklyPercent: Percent.default(20),
    reserveContextPercent: Percent.default(10),
    handoverTokens: z.number().int().min(0).max(2_000_000).default(1500),
    handoverMinutes: z.number().min(0).max(1440).default(2),
    minimumBenefitMinutes: z.number().min(0).max(1440).default(3),
    minimumBenefitPercent: Percent.default(10),
    performanceMinSamples: z.number().int().min(3).max(40).optional(),
    coldStartMargin: z.number().min(0).max(1).optional(),
  }).prefault({}),
}).superRefine((request, ctx) => {
  const ids = new Set(request.profiles.map((profile) => profile.provider));
  if (ids.size !== request.profiles.length || !ids.has(request.task.origin)) {
    ctx.addIssue({ code: 'custom', path: ['profiles'], message: 'Supply unique profiles including the task origin' });
  }
});
type RouteRequest = z.infer<typeof RouteRequestSchema>;
type Profile = z.infer<typeof RoutingProfileSchema>;

export interface RoutingHistory {
  provider: string;
  durationMs: number;
  tokens: number | null;
}

interface WindowAssessment {
  periodMinutes: Period;
  remainingPercent: number | null;
  resetsAt: string | null;
  confidence: QuotaWindow['confidence'];
  reservePercent: number;
  expectedConsumptionPercent: number;
  remainingAfterTaskPercent: number | null;
  status: 'missing' | 'ambiguous' | 'expired' | 'stale' | 'incomplete' | 'untrusted' | 'below_reserve' | 'eligible';
  pressure: number | null;
}

function calibrated(estimate: number, measurements: number[]): number {
  if (!measurements.length) return estimate;
  const sorted = measurements.toSorted((left, right) => left - right);
  const lower = sorted[Math.floor((sorted.length - 1) / 2)] ?? estimate;
  const upper = sorted[Math.floor(sorted.length / 2)] ?? estimate;
  const median = (lower + upper) / 2;
  const sample = Math.min(estimate * 2, Math.max(estimate * 0.5, median));
  const weight = Math.min(0.6, sorted.length / (sorted.length + 4));
  return estimate * (1 - weight) + sample * weight;
}

function assessWindow(windows: QuotaWindow[], duration: Period, reserve: number, cost: number,
  requiredConfidence: 'verified' | 'estimated' | null, fresh: boolean, now: Date): WindowAssessment {
  const matching = windows.filter((window) => window.durationMinutes === duration);
  const match = matching.length === 1 ? matching[0] : undefined;
  const remaining = match?.remainingPercent ?? null;
  const projection = remaining === null ? null : remaining - cost;
  const reset = match?.resetsAt ? Date.parse(match.resetsAt) : null;
  let status: WindowAssessment['status'] = 'eligible';
  if (!match) status = matching.length ? 'ambiguous' : 'missing';
  else if (reset !== null && reset <= now.getTime()) status = 'expired';
  else if (!fresh) status = 'stale';
  else if (remaining === null || reset === null || (match.usedPercent !== null && Math.abs(match.usedPercent + remaining - 100) > 0.01)) status = 'incomplete';
  else if (match.confidence !== requiredConfidence) status = 'untrusted';
  else if (remaining - cost < reserve) status = 'below_reserve';
  const timeFraction = reset === null ? 1 : Math.min(1, Math.max(0, (reset - now.getTime()) / (duration * 60_000)));
  const pressure = status === 'eligible' && remaining !== null ? cost / Math.max(cost, remaining - reserve) * (0.25 + 0.75 * timeFraction) : null;
  return {
    periodMinutes: duration, remainingPercent: remaining, resetsAt: match?.resetsAt ?? null,
    confidence: match?.confidence ?? 'unknown', reservePercent: reserve, expectedConsumptionPercent: Number(cost.toFixed(10)),
    remainingAfterTaskPercent: projection !== null && (status === 'eligible' || status === 'below_reserve')
      ? Number(projection.toFixed(10)) : null,
    status, pressure,
  };
}

function assessCandidate(profile: Profile, request: RouteRequest, observations: QuotaSnapshot[], history: RoutingHistory[],
  now: Date, mode: 'live' | 'simulation', evidence?: PerformanceObservation[]) {
  const { task, policy } = request;
  const matches = observations.filter((item) => item.provider === profile.provider);
  const quota = matches.length === 1 ? matches[0] : undefined;
  const provenance = quota?.provenance ?? 'unverified';
  const simulated = provenance === 'simulated';
  const trusted = provenance === 'provider' || (mode === 'simulation' && simulated);
  const requiredConfidence = trusted ? (simulated ? 'estimated' : 'verified') : null;
  const freshness = quota ? quotaFreshness(quota.observedAt, now, policy.maxAgeMinutes * 60_000) : null;
  const primaryBucket = accountQuotaWindows(profile.provider, quota?.windows ?? []);
  const delegated = profile.provider !== task.origin;

  // The legacy injected history is for existing callers. The runtime uses provenance-aware evidence.
  const providerHistory = evidence === undefined ? history.filter((item) => item.provider === profile.provider) : [];
  const historyTokens = providerHistory.flatMap((entry) =>
    entry.tokens !== null && Number.isFinite(entry.tokens) && entry.tokens > 0 ? [entry.tokens] : []);
  const historyMinutes = providerHistory.flatMap((entry) =>
    Number.isFinite(entry.durationMs) && entry.durationMs > 0 ? [entry.durationMs / 60_000] : []);
  const handover = delegated ? { tokens: policy.handoverTokens, minutes: policy.handoverMinutes } : { tokens: 0, minutes: 0 };
  const factor = complexityFactors[task.complexity];
  const baseTokens = task.inputTokens + task.outputTokens;
  const expectedTokens = Math.ceil(calibrated(baseTokens * factor, historyTokens) + handover.tokens);
  const estimatedExecution = calibrated(task.estimatedMinutes * factor, historyMinutes);
  const shortPoint = profile.coldStartQuota?.fiveHour ?? expectedTokens / profile.tokensPerPercentagePoint.fiveHour;
  const weeklyPoint = profile.coldStartQuota?.weekly ?? expectedTokens / profile.tokensPerPercentagePoint.weekly;
  const prediction = evidence === undefined ? null : predictPerformance(evidence, {
    provider: profile.provider, model: profile.model ?? quota?.model ?? null, billing: profile.billing,
    category: task.category ?? task.type, complexity: task.complexity, projectTasks: task.projectTasks ?? null,
    contextTokens: baseTokens, at: now, mode, delegated,
  }, {
    shortPoint, weeklyPoint, executionMinutes: estimatedExecution, handoverMinutes: handover.minutes,
    minimumSamples: policy.performanceMinSamples, coldMargin: policy.coldStartMargin,
  });
  const estimatedMinutes = prediction?.expectedMinutes ?? estimatedExecution + handover.minutes;
  const requiredContextTokens = Math.max(baseTokens + handover.tokens, expectedTokens);

  const context = quota?.contextWindow;
  // These plans assume a fresh worker session. Current utilization can use a different
  // denominator than model capacity, so it remains informational.
  const observedCapacity = trusted && context && context.model !== null && context.model === profile.model
      && quotaFreshness(context.observedAt, now, policy.maxAgeMinutes * 60_000).state === 'fresh'
    ? context.capacityTokens : null;
  const declaredCapacity = profile.contextCapacityTokens ?? null;
  const capacity = observedCapacity === null ? declaredCapacity
    : declaredCapacity === null ? observedCapacity : Math.min(observedCapacity, declaredCapacity);
  const usableContextTokens = capacity === null ? null : Math.floor(capacity * (100 - policy.reserveContextPercent) / 100);

  const windows = periods.map((duration) => assessWindow(
    primaryBucket, duration, duration === 300 ? policy.reserveFiveHourPercent : policy.reserveWeeklyPercent,
    duration === 300 ? prediction?.quota.fiveHour.upper ?? shortPoint : prediction?.quota.weekly.upper ?? weeklyPoint,
    requiredConfidence, freshness?.state === 'fresh', now,
  ));
  const reasons: string[] = [];
  if (profile.billing !== 'subscription') reasons.push('subscription_billing_required');
  if (profile.model && quota?.model && quota.model !== profile.model) reasons.push('quota_model_mismatch');
  if (profile.supportedTaskTypes && !profile.supportedTaskTypes.includes(task.type)) reasons.push('unsupported_task_type');
  if (matches.length > 1) reasons.push('ambiguous_observation');
  else if (!trusted || quota?.status === 'unknown' || quota?.status === 'unsupported') reasons.push('trusted_subscription_observation_required');
  if (usableContextTokens === null) reasons.push('context_capacity_unknown');
  else if (requiredContextTokens > usableContextTokens) reasons.push('insufficient_context');
  for (const window of windows) if (window.status !== 'eligible') reasons.push(window.periodMinutes + 'm_' + window.status);

  const score = reasons.length ? null : estimatedMinutes + 30 * Math.max(...windows.map((window) => window.pressure ?? 0)) + (simulated ? 4 : 0);
  const retryAfter = reasons.length > 0 && reasons.every((reason) => reason.endsWith('_below_reserve'))
    ? windows.flatMap((window) => window.status === 'below_reserve' && window.resetsAt ? [window.resetsAt] : []).sort().at(-1) ?? null
    : null;
  return {
    provider: profile.provider, billing: profile.billing, provenance, delegated, eligible: score !== null, reasons, score,
    observedAt: quota?.observedAt ?? null, freshness: freshness?.state ?? 'unknown', ageMs: freshness?.ageMs ?? null,
    contextCapacityTokens: capacity, usableContextTokens, requiredContextTokens, expectedTokens, estimatedMinutes,
    contextHandover: handover, historySamples: { tokens: historyTokens.length, duration: historyMinutes.length },
    windows, retryAfter, prediction,
  };
}

export function planRoute(input: unknown, observations: QuotaSnapshot[], options: {
  now: Date;
  mode?: 'live' | 'simulation';
  history?: RoutingHistory[];
  performance?: PerformanceObservation[];
}) {
  if (!Number.isFinite(options.now.getTime())) throw new Error('Use a valid planning clock.');
  const request = RouteRequestSchema.parse(input);
  const mode = options.mode ?? 'live';
  const candidates = request.profiles.map((profile) =>
    assessCandidate(profile, request, observations, options.history ?? [], options.now, mode, options.performance));
  const origin = candidates.find((candidate) => !candidate.delegated);
  if (!origin) throw new Error('The planning request requires an origin profile.');
  const alternatives = candidates.flatMap((candidate) => candidate.delegated && candidate.score !== null
    ? [{ provider: candidate.provider, score: candidate.score }] : [])
    .sort((left, right) => left.score - right.score || (left.provider < right.provider ? -1 : 1));
  const best = alternatives[0];
  const minimumBenefit = origin.score === null ? null
    : Math.max(request.policy.minimumBenefitMinutes, origin.score * request.policy.minimumBenefitPercent / 100);
  const improvement = origin.score !== null && best ? origin.score - best.score : null;
  const base = { mode, advisoryOnly: true, evaluatedAt: options.now.toISOString(), candidates, improvement, minimumBenefit };
  if (best && (origin.score === null || (improvement !== null && improvement > 0 && minimumBenefit !== null && improvement >= minimumBenefit))) {
    return { ...base, action: 'delegate', provider: best.provider, reason: origin.score === null ? 'origin_ineligible' : 'meaningful_benefit', retryAfter: null };
  }
  if (origin.score !== null) {
    return { ...base, action: 'keep', provider: origin.provider, reason: best ? 'benefit_below_threshold' : 'no_eligible_delegate', retryAfter: null };
  }
  const retryAfter = candidates.flatMap((candidate) => candidate.retryAfter ? [candidate.retryAfter] : []).sort()[0] ?? null;
  return { ...base, action: 'defer', provider: null, reason: 'no_eligible_provider', retryAfter };
}
