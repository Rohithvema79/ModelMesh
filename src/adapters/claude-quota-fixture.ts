import { z } from 'zod';
import { parseClaudeQuota } from './quota-telemetry.js';
import { QuotaSnapshot } from '../protocols/agent-state.js';

const Fixture = z.strictObject({
  kind: z.literal('simulated_claude_subscription'),
  observedAt: z.iso.datetime(),
  rebase: z.boolean().default(false),
  statusLine: z.record(z.string(), z.unknown()),
});

export function simulatedClaudeQuota(input: unknown, now = new Date()): QuotaSnapshot {
  const fixture = Fixture.parse(input);
  const observation = new Date(fixture.observedAt);
  const snapshot = parseClaudeQuota(fixture.statusLine, observation, 'Simulated Claude subscription status line');
  // Rebase a demonstration without changing the relative time to either reset.
  const delta = fixture.rebase ? now.getTime() - observation.getTime() : 0;
  const observedAt = new Date(observation.getTime() + delta).toISOString();
  const windows = snapshot.windows.map((window) => ({
    ...window,
    resetsAt: window.resetsAt === null ? null : new Date(Date.parse(window.resetsAt) + delta).toISOString(),
    confidence: 'estimated',
  }));
  return QuotaSnapshot.parse({
    ...snapshot, provenance: 'simulated', observedAt, windows,
    ...(snapshot.contextWindow ? { contextWindow: { ...snapshot.contextWindow, observedAt } } : {}),
  });
}
