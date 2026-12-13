import { expect, it } from 'vitest';
import { CodexAdapter } from '../../src/adapters/codex-adapter.js';
import { simulatedClaudeQuota } from '../../src/adapters/claude-quota-fixture.js';
import { planRoute } from '../../src/core/routing/planner.js';
import request from '../../examples/routing/calculator.route.json';
import claudeFixture from '../../examples/routing/claude.subscription.fixture.json';
import { testWorkspace } from '../fixtures/task.js';

it.skipIf(process.env.MODELMESH_TEST_LIVE_CODEX !== '1')(
  'plans with a real Codex account observation and explicitly simulated Claude subscription data', async () => {
    const fixture = await testWorkspace();
    try {
      const quota = await new CodexAdapter().readRateLimits(fixture.work);
      const now = new Date();
      expect(quota.provenance).toBe('provider');
      expect(quota.windows.map((item) => item.durationMinutes)).toEqual(expect.arrayContaining([300, 10080]));
      const simulated = simulatedClaudeQuota(claudeFixture, now);
      const plan = planRoute(request, [quota, simulated], { now, mode: 'simulation' });
      const [codex, claude] = plan.candidates;
      expect(plan).toMatchObject({ mode: 'simulation', advisoryOnly: true });
      expect(codex).toMatchObject({ provenance: 'provider', freshness: 'fresh' });
      expect(codex?.windows.every((item) => item.remainingPercent !== null && item.resetsAt !== null)).toBe(true);
      expect(claude).toMatchObject({ provenance: 'simulated', eligible: true });
      expect(planRoute(request, [quota, simulated], { now }).candidates[1]?.eligible).toBe(false);
    } finally {
      await fixture.dispose();
    }
  },
);
