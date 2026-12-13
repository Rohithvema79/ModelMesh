import { planRoute } from '../data/planner.mjs';
import type { Scenario } from './simulation-scenario';

const providers = ['codex', 'claude'] as const;
const clock = new Date('2026-12-12T12:00:00.000Z');

export function simulate(scenario: Scenario) {
  const profiles = [
    { provider: 'codex', billing: 'subscription', contextCapacityTokens: 128_000, tokensPerPercentagePoint: { fiveHour: 2600, weekly: 5800 } },
    { provider: 'claude', billing: 'subscription', contextCapacityTokens: 200_000, tokensPerPercentagePoint: { fiveHour: 4600, weekly: 7600 } },
  ];

  const observations = providers.map((provider) => {
    const short = provider === 'codex' ? scenario.codexFive : scenario.claudeFive;
    const weekly = provider === 'codex' ? scenario.codexWeek : scenario.claudeWeek;
    const hours = provider === 'codex' ? scenario.codexHours : scenario.claudeHours;
    const days = provider === 'codex' ? scenario.codexDays : scenario.claudeDays;
    return {
      provider, model: null, observedAt: clock.toISOString(), source: 'website-fixture',
      provenance: 'simulated' as const, status: 'available' as const,
      windows: [windowReading(provider + '/five-hour', short, hours * 60, 300), windowReading(provider + '/weekly', weekly, days * 1440, 10080)],
    };
  });

  const { action, provider, reason, candidates } = planRoute({
    task: { origin: 'codex', type: 'implementation', complexity: scenario.complexity,
      inputTokens: scenario.context * 1000, outputTokens: 2000, estimatedMinutes: 12 },
    profiles,
  }, observations, { now: clock, mode: 'simulation' });
  return { action, provider, reason, candidates: candidates.map(({ provider, eligible, reasons }) => ({ provider, eligible, reasons })) };
}

function windowReading(id: string, remainingPercent: number, minutesToReset: number, durationMinutes: number) {
  return {
    id, remainingPercent, usedPercent: 100 - remainingPercent, durationMinutes,
    resetsAt: new Date(clock.getTime() + minutesToReset * 60_000).toISOString(),
    confidence: 'estimated' as const,
  };
}
