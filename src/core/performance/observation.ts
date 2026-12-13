import type { AgentTask } from '../../protocols/task.js';
import type { AgentResult } from '../../protocols/result.js';
import { Model, PerformanceObservation } from '../../protocols/performance.js';
import type { PerformanceContext } from '../../protocols/performance.js';
import type { ExecutionEvent } from '../../protocols/events.js';

function measuredInterval(previous: string | undefined, next: string) {
  return previous ? Math.max(0, Date.parse(next) - Date.parse(previous)) : null;
}

export function taskObservation(task: AgentTask, result: AgentResult, attempt: number, context: PerformanceContext,
  events: ExecutionEvent[], endedAt: string): PerformanceObservation {
  const related = events.filter((entry) => entry.taskId === task.id && entry.attempt === attempt);
  const stage = related.find((entry) => entry.state === 'running')?.timestamp;
  const handover = related.find((entry) => entry.state === 'awaiting_user_execution')?.timestamp;
  const telemetry = result.usage.telemetry;
  const native = result.usage.nativeContext;
  const estimate = context.estimate ?? task.performance;
  const explicitModel = telemetry?.model ?? result.usage.quotaAfter?.model ?? result.usage.quotaBefore?.model;
  const reportedModel = Model.safeParse(explicitModel ?? native?.model);
  const billing = telemetry?.billing && context.billing && telemetry.billing !== context.billing
    ? 'unknown' : telemetry?.billing ?? context.billing ?? 'unknown';
  const startedAt = context.kind === 'real' ? telemetry?.startedAt ?? null : stage ?? null;
  const completedAt = telemetry?.endedAt ?? endedAt;
  const reportedInterval = telemetry?.endedAt ? measuredInterval(telemetry.startedAt, telemetry.endedAt) : null;
  const durationSource = context.kind === 'real'
    ? result.usage.reportedDuration || reportedInterval !== null ? 'reported' : 'unavailable'
    : stage && result.status !== 'awaiting_user_execution' ? 'measured' : 'unavailable';
  const handoverMs = measuredInterval(handover, endedAt);
  const handoverOverheadMs = handoverMs === null || reportedInterval === null ? null : Math.max(0, handoverMs - reportedInterval);
  const contextWindow = native ?? telemetry?.contextWindow;
  const withinTask = !!startedAt && !!contextWindow && Date.parse(contextWindow.observedAt) >= Date.parse(startedAt)
    && Date.parse(contextWindow.observedAt) <= Date.parse(completedAt);

  return PerformanceObservation.parse({
    taskId: task.id, sessionId: task.sessionId, attempt, provider: task.target,
    projectId: context.projectId ?? null, projectTaskId: context.projectTaskId ?? null,
    kind: context.kind, model: reportedModel.success ? reportedModel.data : context.model ?? null, billing,
    executionMode: result.usage.nativeLocalExecution ? 'native-local' : context.kind === 'real' && handover ? 'user-mediated' : 'local',
    modelSource: reportedModel.success ? explicitModel ? 'reported' : 'native' : context.model ? 'planned' : 'unknown',
    category: estimate?.category ?? task.type, complexity: estimate?.complexity ?? null,
    projectTasks: estimate?.projectTasks ?? null, relevantFiles: task.allowedPaths.length + (task.contextPaths?.length ?? 0),
    delegated: task.origin !== task.target,
    estimatedContextTokens: estimate?.contextTokens ?? null, contextWindow: native ?? (withinTask ? contextWindow : null),
    contextSource: native ? 'native' : withinTask ? 'reported' : 'unknown',
    startedAt, endedAt: completedAt, outcome: result.status,
    executionMs: durationSource === 'unavailable' ? null : reportedInterval ?? result.durationMs, durationSource,
    planningMs: context.planningMs ?? null, handoverMs, handoverOverheadMs, integrationMs: null, validationMs: null,
    inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens, cachedInputTokens: telemetry?.cachedInputTokens ?? null,
    retries: (context.priorRetries ?? 0) + Math.max(0, attempt - 1), acceptance: 'unknown', contractViolation: null,
    before: result.usage.quotaBefore ?? context.baseline ?? null, after: result.usage.quotaAfter,
    attribution: 'unknown', settled: false, resolutionPercent: 1, forecast: context.forecast ?? [],
  });
}
