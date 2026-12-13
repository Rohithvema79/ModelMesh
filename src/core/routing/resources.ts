import type { AgentAdapter } from '../../adapters/base-adapter.js';
import { unknownAccount, unknownAuth } from '../../adapters/account-status.js';
import type { QuotaSnapshot } from '../../protocols/agent-state.js';
import { accountQuotaWindows, quotaForDisplay, quotaFreshness } from '../../protocols/quota-observation.js';
import type { z } from 'zod';
import type { RoutingProfileSchema } from './planner.js';

export async function inspectAgent(adapter: AgentAdapter, cwd: string, snapshot?: QuotaSnapshot, signal?: AbortSignal) {
  const [availability, probe, capabilities, quota] = await Promise.all([
    adapter.detect(),
    (adapter.getAccountStatus?.(cwd, signal)
      ?? adapter.getAuthenticationStatus().then((authentication) => ({ authentication, account: unknownAccount('Account status unavailable') })))
      .catch(() => ({ authentication: unknownAuth, account: unknownAccount('Account status probe failed') })),
    adapter.getCapabilities(),
    snapshot ?? adapter.getQuota(),
  ]);
  const now = new Date();
  const observed = quotaForDisplay(quota, now);
  const account = probe.account;
  const trustedQuota = quota.provider === adapter.id && quota.provenance === 'provider';
  const freshness = trustedQuota ? quotaFreshness(quota.observedAt, now).state : 'unknown';
  const windows = accountQuotaWindows(adapter.id, quota.windows);
  const verified = [300, 10080].flatMap((duration) => {
    const matches = windows.filter((window) => window.durationMinutes === duration);
    const window = matches[0];
    return matches.length === 1 && window?.confidence === 'verified' && window.remainingPercent !== null
      && (window.usedPercent === null || Math.abs(window.usedPercent + window.remainingPercent - 100) <= 0.01)
      && window.resetsAt !== null && Date.parse(window.resetsAt) > now.getTime() ? [window] : [];
  });
  const subscriptionQuota = account.billingMode === 'unknown' ? 'unknown'
    : account.billingMode !== 'subscription' ? 'not_applicable'
      : freshness !== 'fresh' || !verified.length ? 'unknown' : verified.length === 2 ? 'available' : 'partial';
  const context = quota.provider === adapter.id && quota.provenance !== 'simulated' ? quota.contextWindow : undefined;
  const contextFreshness = context ? quotaFreshness(context.observedAt, now).state : null;
  const reasons = [
    ...(availability.status === 'available' ? [] : ['client_unavailable']),
    ...(probe.authentication.status === 'authenticated' ? [] : ['authentication_unverified']),
    ...(account.billingMode === 'subscription' ? [] : ['subscription_billing_required']),
    ...(capabilities.modes.includes('user-mediated') ? [] : ['subscription_handover_unsupported']),
  ];
  const quotaReasons = subscriptionQuota !== 'available' ? ['subscription_quota_unverified']
    : verified.some((window) => window.remainingPercent === 0) ? ['subscription_quota_depleted'] : [];
  const contextReasons = trustedQuota && context?.capacityTokens && contextFreshness === 'fresh'
    ? [] : ['context_capacity_requires_plan_or_fresh_observation'];
  return {
    id: adapter.id, name: adapter.displayName, availability, ...probe, capabilities,
    quotaStatus: observed.status, quotaConfidence: [...new Set(observed.windows.map((item) => item.confidence))],
    subscriptionQuota, quotaFreshness: freshness,
    verifiedSubscriptionWindows: account.billingMode === 'subscription' && freshness === 'fresh' ? verified : [],
    contextCapacity: context?.capacityTokens ? {
      tokens: context.capacityTokens, model: context.model, observedAt: context.observedAt,
      freshness: contextFreshness, provenance: quota.provenance ?? 'unverified', source: quota.source,
    } : null,
    canUseSubscription: reasons.length === 0,
    routingEligibility: { eligible: !reasons.length && !quotaReasons.length && !contextReasons.length,
      reasons: [...reasons, ...quotaReasons, ...contextReasons], scope: 'resource_preflight' as const },
  };
}

export type AgentResource = Awaited<ReturnType<typeof inspectAgent>>;

export async function inspectAgents(adapters: AgentAdapter[], cwd: string, snapshots: QuotaSnapshot[] = [], signal?: AbortSignal) {
  return Promise.all(adapters.map((adapter) => inspectAgent(adapter, cwd, snapshots.find((quota) => quota.provider === adapter.id), signal)));
}

export function liveProfiles<T extends z.infer<typeof RoutingProfileSchema>>(profiles: T[], resources: AgentResource[]): T[] {
  return profiles.map((profile) => {
    const resource = resources.find((entry) => entry.id === profile.provider);
    const detected = resource?.account.billingMode;
    // An explicit API profile is an opt-out. Declaring a subscription cannot
    // override active account evidence, and an unspecified profile can use it.
    const billing = profile.billing === 'api' || detected === 'api' ? 'api'
      : resource?.canUseSubscription ? 'subscription' : 'unknown';
    const context = resource?.contextCapacity;
    const model = profile.model ?? (context?.freshness === 'fresh' && context.provenance === 'provider' ? context.model ?? undefined : undefined);
    return { ...profile, billing, model };
  });
}
