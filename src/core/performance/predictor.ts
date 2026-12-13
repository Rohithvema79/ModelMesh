import type { PerformanceObservation } from '../../protocols/performance.js';
import { WorkCategory } from '../../protocols/work-estimate.js';
import { quotaDeltas } from './quota-delta.js';

export const minimumPerformanceSamples = 5;
const alpha = 0.35;

export interface Forecast {
  point: number;
  lower: number;
  upper: number;
  samples: number;
  state: 'calibrated' | 'uncalibrated';
}

interface Sample { point: number; lower: number; upper: number }
interface Query {
  provider: string; model: string | null; billing: PerformanceObservation['billing']; category: WorkCategory;
  complexity: PerformanceObservation['complexity'];
  projectTasks: number | null; contextTokens: number | null;
  mode: 'live' | 'simulation'; at: Date; delegated: boolean;
}

function ewma(values: number[]) {
  const first = values[0] ?? 0;
  let mean = first;
  let variance = 0;
  for (const value of values.slice(1)) {
    const delta = value - mean;
    mean += alpha * delta;
    variance = (1 - alpha) * (variance + alpha * delta * delta);
  }
  return { mean, deviation: Math.sqrt(variance) };
}

export function intervalForecast(samples: Sample[], fallback: number, minimum: number, coldMargin = 0.2): Forecast {
  if (samples.length < minimum) {
    return { point: fallback, lower: Math.max(0, fallback * (1 - coldMargin)), upper: fallback * (1 + coldMargin),
      samples: samples.length, state: 'uncalibrated' };
  }
  const { mean, deviation } = ewma(samples.map((sample) => sample.point));
  const band = ewma(samples.map((sample) => Math.max(sample.point - sample.lower, sample.upper - sample.point))).mean;
  const uncertainty = band + 1.65 * deviation;
  return { point: mean, lower: Math.max(0, mean - uncertainty), upper: mean + uncertainty, samples: samples.length, state: 'calibrated' };
}

function similar(current: number | null, measured: number | null) {
  if (current === null) return true;
  return measured !== null && measured >= current / 2 && measured <= current * 2;
}

export function matchedObservations(observations: PerformanceObservation[], query: Query): PerformanceObservation[] {
  if (!query.model || query.billing === 'unknown' || !query.complexity) return [];
  // Simulations can use simulated history, but real routing uses only observed real executions.
  const kind = query.mode === 'live' ? 'real' : 'simulated';
  return observations.filter((row) => row.kind === kind && row.provider === query.provider && row.model === query.model
    && row.modelSource !== 'planned' && row.billing === query.billing && row.category === query.category
    && row.complexity === query.complexity && similar(query.projectTasks, row.projectTasks)
    && similar(query.contextTokens, row.estimatedContextTokens) && Date.parse(row.endedAt) <= query.at.getTime())
    .sort((left, right) => left.endedAt.localeCompare(right.endedAt) || left.taskId.localeCompare(right.taskId))
    .slice(-40);
}

function numeric(values: Array<number | null>): Sample[] {
  return values.flatMap((value) => value === null ? [] : [{ point: value, lower: value, upper: value }]);
}

export function predictPerformance(observations: PerformanceObservation[], query: Query, options: {
  shortPoint: number; weeklyPoint: number; executionMinutes: number; handoverMinutes: number;
  minimumSamples?: number; coldMargin?: number;
}) {
  const minimum = options.minimumSamples ?? minimumPerformanceSamples;
  const history = matchedObservations(observations, query);
  const bands = history.filter((row) => row.outcome === 'completed').flatMap((row) => quotaDeltas(row));
  const estimate = (period: 300 | 10080, fallback: number) => {
    const samples = bands.flatMap((delta) => delta.period === period && delta.status === 'measured'
      && delta.observedChange !== null && delta.lower !== null && delta.upper !== null
      ? [{ point: delta.observedChange, lower: delta.lower, upper: delta.upper }] : []);
    return intervalForecast(samples, fallback, minimum, options.coldMargin);
  };
  const completed = history.filter((row) => row.outcome === 'completed');
  const execution = intervalForecast(numeric(completed.map((row) => row.executionMs === null ? null : row.executionMs / 60_000)),
    options.executionMinutes, minimum, 0);
  const integration = intervalForecast(numeric(completed.map((row) => row.integrationMs === null ? null : row.integrationMs / 60_000)),
    0, minimum, 0);
  const handovers = query.delegated ? completed.filter((row) => row.delegated === true) : [];
  const handover = intervalForecast(numeric(handovers.map((row) =>
    row.handoverOverheadMs == null ? null : row.handoverOverheadMs / 60_000)),
    query.delegated ? options.handoverMinutes : 0, minimum, 0);
  const evaluated = history.filter((row) => row.acceptance !== 'unknown' || row.contractViolation === true);
  const rework = evaluated.length >= minimum ? ewma(evaluated.map((row) =>
    Number(row.acceptance === 'failed' || row.retries > 0 || row.contractViolation === true))).mean : null;

  return {
    quota: { fiveHour: estimate(300, options.shortPoint), weekly: estimate(10080, options.weeklyPoint) },
    execution, integration, handover, reworkProbability: rework, acceptanceSamples: evaluated.length,
    historySamples: history.length,
    expectedMinutes: execution.point * (1 + (rework ?? 0)) + integration.point + handover.point,
  };
}

export function capabilityProfiles(observations: PerformanceObservation[], minimum = minimumPerformanceSamples) {
  const keys = new Map<string, { provider: string; model: string | null; billing: PerformanceObservation['billing']; kind: PerformanceObservation['kind'] }>();
  for (const { provider, model, billing, kind } of observations) {
    keys.set(JSON.stringify([provider, model, billing, kind]), { provider, model, billing, kind });
  }
  return [...keys.values()].map((identity) => {
    const runs = observations.filter((row) => row.provider === identity.provider && row.model === identity.model
      && row.billing === identity.billing && row.kind === identity.kind);
    return {
      ...identity, categories: WorkCategory.options.map((category) => {
        const rows = runs.filter((row) => row.category === category);
        const rated = rows.filter((row) => row.acceptance !== 'unknown');
        const attributableRatings = rated.filter((row) => row.modelSource !== 'planned');
        const finished = rows.filter((row) => row.executionMs !== null && row.outcome === 'completed');
        const validated = rated.filter((row) => row.acceptance === 'passed').length;
        const totals = (values: number[]) => values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
        const windows = rows.flatMap((row) => quotaDeltas(row));
        const measured = (period: 300 | 10080) => windows.flatMap((item) =>
          item.period === period && item.status === 'measured' && item.observedChange !== null ? [item.observedChange] : []);
        const fiveHour = measured(300);
        const weekly = measured(10080);
        return {
          category, samples: rows.length, state: attributableRatings.length >= minimum && !!identity.model
            ? 'calibrated' : 'uncalibrated',
          acceptanceRate: rated.length ? validated / rated.length : null,
          executionMs: totals(finished.flatMap((row) => row.executionMs === null ? [] : [row.executionMs])),
          retryRate: totals(rows.map((row) => Number(row.retries > 0))),
          contractFailures: rows.filter((row) => row.contractViolation === true).length,
          measuredQuotaSamples: { fiveHour: fiveHour.length, weekly: weekly.length },
          meanMeasuredQuotaPoints: { fiveHour: totals(fiveHour), weekly: totals(weekly) },
        };
      }),
    };
  });
}

export function predictionAccuracy(observations: PerformanceObservation[]) {
  const buckets = new Map<string, { provider: string; model: string | null; period: number; error: number[]; covered: number }>();
  for (const observation of observations) {
    for (const delta of quotaDeltas(observation)) {
      if (delta.status !== 'measured' || delta.observedChange === null) continue;
      const forecast = observation.forecast.find((item) => item.period === delta.period);
      if (!forecast) continue;
      const key = JSON.stringify([observation.provider, observation.model, delta.period]);
      const group = buckets.get(key) ?? { provider: observation.provider, model: observation.model, period: delta.period, error: [], covered: 0 };
      group.error.push(Math.abs(forecast.point - delta.observedChange));
      group.covered += Number(forecast.upper >= delta.observedChange);
      buckets.set(key, group);
    }
  }
  return [...buckets.values()].map(({ error, covered, ...identity }) => ({
    ...identity, samples: error.length,
    meanAbsoluteErrorPoints: error.reduce((sum, value) => sum + value, 0) / error.length,
    upperCoverage: covered / error.length,
  }));
}
