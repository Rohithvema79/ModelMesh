import type { PerformanceObservation } from '../../protocols/performance.js';
import { accountQuotaWindows } from '../../protocols/quota-observation.js';

type Period = 300 | 10080;
const periods: readonly Period[] = [300, 10080];
type Status = 'measured' | 'not_applicable' | 'missing' | 'scope_mismatch' | 'quota_reset' | 'stale'
  | 'unverified' | 'delayed' | 'concurrent' | 'unattributed' | 'below_resolution' | 'non_monotonic';

export interface QuotaDelta {
  period: Period;
  windowId: string | null;
  resetAt: string | null;
  status: Status;
  observedChange: number | null;
  lower: number | null;
  upper: number | null;
}

export function quotaDeltas(observation: PerformanceObservation, maxAgeMs = 15 * 60_000): QuotaDelta[] {
  const { before, after, provider, startedAt, endedAt, resolutionPercent } = observation;
  const resetCheck = (reset: string, original: number, refreshed: number) =>
    Date.parse(reset) > original && Date.parse(reset) <= refreshed;
  return periods.map((period) => {
    const empty: QuotaDelta = { period, windowId: null, resetAt: null, status: 'missing', observedChange: null, lower: null, upper: null };
    if (observation.billing !== 'subscription') return { ...empty, status: 'not_applicable' };
    if (!before || !after) return empty;
    if (['unknown', 'unsupported'].includes(before.status) || ['unknown', 'unsupported'].includes(after.status)) return empty;
    if (before.provider !== provider || after.provider !== provider || before.model !== after.model
      || (before.model !== null && observation.model !== null && before.model !== observation.model)) {
      return { ...empty, status: 'scope_mismatch' };
    }
    const first = accountQuotaWindows(provider, before.windows).filter((window) => window.durationMinutes === period);
    const last = accountQuotaWindows(provider, after.windows).filter((window) => window.durationMinutes === period);
    if (first.length !== 1 || last.length !== 1) return empty;
    const [a] = first;
    const [b] = last;
    if (!a || !b || a.usedPercent === null || b.usedPercent === null || !a.resetsAt || !b.resetsAt) return empty;
    if (a.id !== b.id) return { ...empty, status: 'scope_mismatch' };
    const start = startedAt ? Date.parse(startedAt) : NaN;
    const end = Date.parse(endedAt);
    const left = Date.parse(before.observedAt);
    const right = Date.parse(after.observedAt);
    const identity = { ...empty, windowId: a.id, resetAt: a.resetsAt };
    const result = (status: Status) => ({ ...identity, status });
    if (b.resetsAt !== a.resetsAt || resetCheck(a.resetsAt, left, right)) return result('quota_reset');
    if (!Number.isFinite(start) || end < start || left > start || right < end || right <= left ||
      start - left > maxAgeMs || right - end > maxAgeMs || Date.parse(a.resetsAt) <= left) return result('stale');
    if (observation.kind !== 'real' || before.provenance !== 'provider' || after.provenance !== 'provider'
      || a.confidence !== 'verified' || b.confidence !== 'verified') return result('unverified');
    const observedChange = Number((b.usedPercent - a.usedPercent).toFixed(10));
    if (observation.attribution === 'concurrent') return { ...result('concurrent'), observedChange };
    if (!observation.settled) return { ...result('delayed'), observedChange };
    if (observation.attribution !== 'operator_confirmed_exclusive') return { ...result('unattributed'), observedChange };
    if (observedChange < 0) return { ...result('non_monotonic'), observedChange };
    const lower = Math.max(0, Number((observedChange - resolutionPercent).toFixed(10)));
    const upper = Math.min(100, Number((observedChange + resolutionPercent).toFixed(10)));
    return { ...identity, status: lower > 0 ? 'measured' : 'below_resolution', observedChange, lower, upper };
  });
}
