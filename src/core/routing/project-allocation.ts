import type { ProjectPlan, ProjectTask } from '../../protocols/project.js';
import type { QuotaSnapshot } from '../../protocols/agent-state.js';
import type { Reservation, ProjectState } from '../../storage/project-store.js';
import { orderedTasks } from '../coordination/project-graph.js';
import { planRoute } from './planner.js';
import type { RoutingHistory } from './planner.js';
import type { PerformanceContext, PerformanceObservation } from '../../protocols/performance.js';

type Candidate = ReturnType<typeof planRoute>['candidates'][number];
type Allocation = { taskId: string; provider: string | null; start: number; finish: number; reservation?: Reservation; forecast?: PerformanceContext['forecast'] };
interface Schedule {
  allocations: Allocation[];
  blocked: string[];
  reservations: Reservation[];
  slots: Record<string, number[]>;
  global: number[];
  finish: Record<string, number>;
  makespan: number;
  cost: number;
}
const beamWidth = 24;
export const orchestrationHeadroom = { fiveHour: 3, weekly: 2 } as const;

export function reserveOrchestration(snapshots: QuotaSnapshot[], origin: string, now: Date): Reservation[] {
  const observed = snapshots.find((snapshot) => snapshot.provider === origin && snapshot.provenance === 'provider');
  if (!observed) return [];
  const windows = observed.windows.flatMap<Reservation['windows'][number]>(({ durationMinutes, resetsAt, confidence }) => {
    if (!resetsAt || Date.parse(resetsAt) <= now.getTime() || confidence !== 'verified'
      || (durationMinutes !== 300 && durationMinutes !== 10080)) return [];
    return [{ periodMinutes: durationMinutes, resetsAt,
      percent: durationMinutes === 300 ? orchestrationHeadroom.fiveHour : orchestrationHeadroom.weekly }];
  }).filter((window, index, all) => all.findIndex((other) => other.periodMinutes === window.periodMinutes) === index);
  return windows.length ? [{ provider: origin, windows }] : [];
}

export function outstandingReservations(state: ProjectState, now = new Date()): Reservation[] {
  return Object.values(state.tasks).flatMap((record) => record.attempts.flatMap((attempt) => {
    if (!attempt.reservation || attempt.released) return [];
    const windows = attempt.reservation.windows.filter((window) => {
      const active = !attempt.endedAt;
      return active || Date.parse(window.resetsAt) > now.getTime();
    });
    return windows.length ? [{ ...attempt.reservation, windows }] : [];
  }));
}

export function deductReserved(snapshots: QuotaSnapshot[], reservations: Reservation[]): QuotaSnapshot[] {
  return snapshots.map((snapshot) => ({
    ...snapshot, windows: snapshot.windows.map((window) => {
      if (snapshot.provider === 'codex' && snapshot.windows.some((entry) => entry.id.startsWith('codex/')) && !window.id.startsWith('codex/')) return window;
      if (window.remainingPercent === null) return window;
      const total = reservations.filter((item) => item.provider === snapshot.provider).flatMap((item) => item.windows)
        .filter((entry) => entry.periodMinutes === window.durationMinutes)
        .reduce((sum, entry) => sum + entry.percent, 0);
      if (!total) return window;
      const remainingPercent = Math.max(0, window.remainingPercent - total);
      return { ...window, remainingPercent, usedPercent: 100 - remainingPercent };
    }),
  }));
}

export function routingType(task: ProjectTask) {
  return task.category === 'planning' || task.category === 'integration' || task.category === 'validation' ? 'testing' : task.category;
}

function assessment(plan: ProjectPlan, task: ProjectTask, snapshots: QuotaSnapshot[], now: Date, history: RoutingHistory[],
  performance?: PerformanceObservation[]) {
  return planRoute({
    task: { origin: plan.strategy.origin, type: routingType(task), ...task.estimates, projectTasks: plan.tasks.length },
    profiles: plan.strategy.providers.map(({ maxConcurrent, ...provider }) => provider),
    policy: plan.strategy.routingPolicy,
  }, snapshots, { now, mode: plan.strategy.mode === 'mock' ? 'simulation' : 'live', history, performance }).candidates;
}

function slotIndex(slots: number[]): number {
  return slots.reduce((best, ready, index) => ready < (slots[best] ?? Infinity) ? index : best, 0);
}

function place(schedule: Schedule, task: ProjectTask, candidate: Candidate | null, startAfter: number, now: Date): Schedule | null {
  const provider = candidate?.provider ?? null;
  const deadline = candidate?.windows.reduce((first, item) => Math.min(first, Date.parse(item.resetsAt ?? '')), Infinity) ?? Infinity;
  const slots = provider ? schedule.slots[provider] ?? [] : [];
  const agentSlot = slotIndex(slots);
  const globalSlot = slotIndex(schedule.global);
  const start = Math.max(startAfter, schedule.global[globalSlot] ?? 0, slots[agentSlot] ?? 0);
  const finish = start + (candidate?.estimatedMinutes ?? task.estimates.estimatedMinutes);
  if (now.getTime() + finish * 60_000 > deadline) return null;
  const reservation: Reservation | undefined = candidate ? {
    provider: candidate.provider,
    windows: candidate.windows.flatMap((item) => item.resetsAt ? [{
      periodMinutes: item.periodMinutes, resetsAt: item.resetsAt, percent: item.expectedConsumptionPercent,
    }] : []),
  } : undefined;
  const forecast = candidate?.prediction ? candidate.windows.map(({ periodMinutes, expectedConsumptionPercent }) => {
    const estimate = periodMinutes === 300 ? candidate.prediction?.quota.fiveHour : candidate.prediction?.quota.weekly;
    return { period: periodMinutes, point: estimate?.point ?? expectedConsumptionPercent,
      upper: expectedConsumptionPercent, samples: estimate?.samples ?? 0 };
  }) : undefined;
  return {
    ...schedule, allocations: [...schedule.allocations, { taskId: task.id, provider, start, finish, reservation, forecast }],
    reservations: reservation ? [...schedule.reservations, reservation] : schedule.reservations,
    slots: provider ? { ...schedule.slots, [provider]: slots.map((value, index) => index === agentSlot ? finish : value) } : schedule.slots,
    global: schedule.global.map((value, index) => index === globalSlot ? finish : value),
    finish: { ...schedule.finish, [task.id]: finish },
    makespan: Math.max(schedule.makespan, finish), cost: schedule.cost + (candidate?.score ?? task.estimates.estimatedMinutes),
  };
}

function rank(left: Schedule, right: Schedule) {
  return left.blocked.length - right.blocked.length || left.makespan - right.makespan || left.cost - right.cost
    || JSON.stringify(left.allocations.map(({ taskId, provider }) => [taskId, provider]))
      .localeCompare(JSON.stringify(right.allocations.map(({ taskId, provider }) => [taskId, provider])), 'en');
}

export function allocateProject(plan: ProjectPlan, states: Record<string, string>, snapshots: QuotaSnapshot[], options: {
  now: Date; reservations?: Reservation[]; historyByType?: Record<string, RoutingHistory[]>;
  unavailable?: Record<string, string[]>;
  activeAssignments?: Record<string, string | null>;
  performance?: PerformanceObservation[];
}) {
  const ordered = orderedTasks(plan.tasks);
  const active = new Set(ordered.filter((task) => ['running', 'awaiting_user_execution', 'integrating'].includes(states[task.id] ?? '')).map((task) => task.id));
  const remaining = ordered.filter((task) => states[task.id] !== 'completed' && !active.has(task.id));
  const busy = ordered.filter((task) => active.has(task.id));
  function remainingSlots(capacity: number, provider?: string): number[] {
    return [
      ...Array<number>(capacity).fill(0),
      ...busy.filter((task) => !provider || options.activeAssignments?.[task.id] === provider).map((task) => task.estimates.estimatedMinutes),
    ].sort((a, b) => a - b).slice(-capacity);
  }
  const orchestration = plan.strategy.mode === 'live' ? reserveOrchestration(snapshots, plan.strategy.origin, options.now) : [];
  const externalReservations = [...(options.reservations ?? []), ...orchestration];
  const seed = (single: boolean): Schedule => ({
    allocations: [], blocked: [], reservations: externalReservations, slots: Object.fromEntries(
      plan.strategy.providers.map((provider) => [provider.provider, remainingSlots(single ? 1 : provider.maxConcurrent, provider.provider)])),
    global: remainingSlots(single ? 1 : plan.strategy.maxConcurrent), finish: Object.fromEntries(ordered.flatMap((task) =>
      states[task.id] === 'completed' ? [[task.id, 0]] : active.has(task.id) ? [[task.id, task.estimates.estimatedMinutes]] : [])),
    makespan: 0, cost: 0,
  });
  const denied = (task: ProjectTask, candidate: Candidate) => options.unavailable?.[task.id]?.includes(candidate.provider) ?? false;
  const policy = plan.strategy.allocation ?? 'modelmesh';
  const providerOrder = plan.strategy.providers.map((profile) => profile.provider);
  const workers = ordered.filter((task) => task.kind === 'worker').map((task) => task.id);
  function search(single: boolean, heuristic?: 'round-robin' | 'greedy-quota'): Schedule {
    let beam = [seed(single)];
    for (const task of remaining) {
      const branches = beam.flatMap((schedule) => {
        const blocked = { ...schedule, blocked: [...schedule.blocked, task.id] };
        if (['cancelled', 'failed', 'blocked_contract'].includes(states[task.id] ?? '')
          || task.dependencies.some((id) => schedule.finish[id] === undefined)) return [blocked];
        const start = Math.max(0, ...task.dependencies.map((id) => schedule.finish[id] ?? 0));
        if (task.kind === 'local') return [place(schedule, task, null, start, options.now) ?? blocked];
        const adjusted = deductReserved(snapshots, schedule.reservations);
        const choices = assessment(plan, task, adjusted, options.now, options.historyByType?.[routingType(task)] ?? [],
          options.performance).filter((candidate) =>
          candidate.eligible && !denied(task, candidate) && (!single || candidate.provider === plan.strategy.origin));
        if (heuristic === 'round-robin') {
          const index = workers.indexOf(task.id) % providerOrder.length;
          const position = (provider: string) => (providerOrder.indexOf(provider) - index + providerOrder.length) % providerOrder.length;
          choices.sort((left, right) => position(left.provider) - position(right.provider));
        } else if (heuristic === 'greedy-quota') {
          const headroom = (candidate: Candidate) => Math.min(...candidate.windows.map((window) =>
            (window.remainingAfterTaskPercent ?? 0) - window.reservePercent));
          choices.sort((left, right) => headroom(right) - headroom(left) || left.provider.localeCompare(right.provider));
        } else {
          choices.sort((left, right) => Number(right.provider === task.assignedAgent) - Number(left.provider === task.assignedAgent));
        }
        const placements = choices.flatMap((candidate) => {
          const result = place(schedule, task, candidate, start, options.now);
          return result ? [result] : [];
        });
        return heuristic ? [placements[0] ?? blocked] : [...placements, blocked];
      });
      beam = branches.sort(rank).slice(0, beamWidth);
    }
    return beam[0] ?? seed(single);
  }
  const single = search(true);
  const multi = search(false, policy === 'round-robin' || policy === 'greedy-quota' ? policy : undefined);
  const comparison = (schedule: Schedule, allAgents: boolean) => ({
    blocked: schedule.blocked,
    estimatedMinutes: Math.max(schedule.makespan, ...Object.values(schedule.finish)) + plan.strategy.setupMinutes
      + Number(allAgents && schedule.allocations.some((task) => task.provider && task.provider !== plan.strategy.origin)) * 0.5,
  });
  const baseline = comparison(single, false);
  const alternative = comparison(multi, true);
  const benefit = alternative.blocked.length < baseline.blocked.length || (alternative.blocked.length === baseline.blocked.length
    && baseline.estimatedMinutes - alternative.estimatedMinutes >= plan.strategy.minParallelBenefitMinutes
    && alternative.estimatedMinutes < baseline.estimatedMinutes);
  const useMulti = policy === 'modelmesh' ? benefit : policy === 'round-robin' || policy === 'greedy-quota';
  const chosen = useMulti ? multi : single;
  const eligibility = Object.fromEntries(remaining.filter((task) => task.kind === 'worker').map((task) => [task.id,
    assessment(plan, task, deductReserved(snapshots, externalReservations), options.now, options.historyByType?.[routingType(task)] ?? [],
      options.performance)
      .map((candidate) => ({ provider: candidate.provider, eligible: candidate.eligible && !denied(task, candidate),
        contextCapacityTokens: candidate.contextCapacityTokens, requiredContextTokens: candidate.requiredContextTokens,
        reasons: denied(task, candidate) ? [...candidate.reasons, 'unavailable_this_run'] : candidate.reasons })),
  ]));
  return { strategy: useMulti ? 'multi-agent' : 'origin-only', policy, single: baseline, multi: alternative,
    allocations: chosen.allocations, blocked: chosen.blocked, eligibility, orchestration };
}
