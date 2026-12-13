import type { AgentRegistry } from '../../adapters/registry.js';
import type { QuotaSnapshot } from '../../protocols/agent-state.js';
import type { ProjectPlan } from '../../protocols/project.js';
import type { ProjectState } from '../../storage/project-store.js';
import type { StateStore } from '../../storage/state-store.js';
import { allocateProject, outstandingReservations } from '../routing/project-allocation.js';
import { inspectAgents, liveProfiles } from '../routing/resources.js';

export async function analyzeProject(plan: ProjectPlan, registry: AgentRegistry, snapshots: QuotaSnapshot[], ledger: StateStore,
  cwd: string, state?: ProjectState, signal?: AbortSignal, onlyProvider?: string) {
  const started = performance.now();
  const resources = await inspectAgents(registry.list(), cwd, snapshots, signal);
  const unavailable = Object.fromEntries(plan.tasks.map((task) => {
    const failedProviders = (state?.tasks[task.id]?.attempts ?? []).flatMap((attempt) =>
      ['authentication', 'quota', 'installation', 'policy', 'unsupported_version'].includes(attempt.outcome ?? '') ? [attempt.provider] : []);
    const denied = plan.strategy.providers.filter(({ provider }) => {
      if (onlyProvider && provider !== onlyProvider) return true;
      const resource = resources.find((entry) => entry.id === provider);
      return plan.strategy.mode === 'live' ? !resource?.canUseSubscription
        : resource?.availability.status !== 'available' || !resource.capabilities.modes.includes('automated') || resource.authentication.method !== 'mock';
    }).map(({ provider }) => provider);
    return [task.id, [...denied, ...failedProviders]];
  }));
  const effectivePlan = plan.strategy.mode === 'mock' ? plan
    : { ...plan, strategy: { ...plan.strategy, providers: liveProfiles(plan.strategy.providers, resources) } };
  const states = Object.fromEntries(Object.entries(state?.tasks ?? {}).map(([id, task]) => [id, task.state]));
  // Sample the clock after the account probes so a window that expires while
  // probing cannot admit an assignment with an already expired reservation.
  const evaluatedAt = new Date();
  const allocation = allocateProject(effectivePlan, states, snapshots, {
    now: evaluatedAt, reservations: state && outstandingReservations(state, evaluatedAt), unavailable,
    performance: ledger.performanceHistory(2000, plan.strategy.mode === 'live' ? 'real' : 'simulated'),
    activeAssignments: Object.fromEntries(Object.entries(state?.tasks ?? {}).map(([id, task]) => [id, task.assignedAgent])),
  });

  const remaining = Object.entries(allocation.eligibility).filter(([id]) =>
    !['cancelled', 'failed', 'blocked_contract', 'blocked_dependency'].includes(states[id] ?? 'pending'));
  const eligible = [...new Set(remaining.flatMap(([, candidates]) =>
    candidates.filter((candidate) => candidate.eligible).map((candidate) => candidate.provider)))].sort();
  const required = plan.strategy.mode === 'live' && remaining.length > 0;
  const question = required && eligible.length === 1
    ? 'Only one eligible subscription agent is available (' + eligible[0] + '). Do you want to proceed with single-agent execution?' : null;
  const preflight = { required, minimumEligibleAgents: required ? 2 : 0, eligibleAgents: eligible,
    status: !required || eligible.length >= 2 ? 'ready' : eligible.length === 1 ? 'single_agent_confirmation_required' : 'no_eligible_agents',
    question,
  } as const;
  return { allocation, resources, snapshots, preflight, planningMs: Math.round(performance.now() - started) };
}

export class SubscriptionPreflightError extends Error {
  constructor(readonly preflight: Awaited<ReturnType<typeof analyzeProject>>['preflight']) {
    super(preflight.status === 'single_agent_confirmation_required'
      ? preflight.question + ' If you approve, rerun with --allow-single-agent.'
      : 'No eligible subscription agents are available. Use plan-only to review the account, quota, and context requirements.');
  }
}

export function requireEligibleAgents(preflight: Awaited<ReturnType<typeof analyzeProject>>['preflight'],
  allowSingleAgent = false) {
  if (preflight.status === 'ready' || (allowSingleAgent && preflight.status === 'single_agent_confirmation_required')) return;
  throw new SubscriptionPreflightError(preflight);
}
