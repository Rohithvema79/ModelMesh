import type { QuotaSnapshot, QuotaWindow } from './agent-state.js';

export const defaultQuotaMaxAgeMs = 15 * 60_000;

export function accountQuotaWindows(provider: string, windows: QuotaWindow[]): QuotaWindow[] {
  if (provider !== 'codex') return windows;
  const primary = windows.filter((window) => window.id.startsWith('codex/'));
  if (primary.length) return primary;
  const buckets = new Set(windows.map((window) => window.id.slice(0, window.id.lastIndexOf('/'))));
  return buckets.size <= 1 ? windows : [];
}

export function quotaFreshness(observedAt: string, now: Date, maxAgeMs = defaultQuotaMaxAgeMs) {
  const ageMs = now.getTime() - Date.parse(observedAt);
  const state = !Number.isFinite(ageMs) || ageMs < 0 ? 'clock_mismatch'
    : ageMs > maxAgeMs ? 'stale' : 'fresh';
  return { state, ageMs: Number.isFinite(ageMs) && ageMs >= 0 ? ageMs : null } as const;
}

export function quotaForDisplay(snapshot: QuotaSnapshot, now = new Date()): QuotaSnapshot {
  const windows = snapshot.windows.filter((window) => window.resetsAt === null || Date.parse(window.resetsAt) > now.getTime());
  if (!snapshot.windows.length) return snapshot;
  const freshness = quotaFreshness(snapshot.observedAt, now);
  return {
    ...snapshot,
    windows,
    source: freshness.state === 'fresh' ? snapshot.source : snapshot.source + ' — observation older than 15 minutes or clock mismatch',
    status: !windows.length ? 'unknown'
      : windows.length < snapshot.windows.length || freshness.state !== 'fresh' ? 'partial' : snapshot.status,
  };
}
