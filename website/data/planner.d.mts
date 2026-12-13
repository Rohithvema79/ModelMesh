type Window = {
  id: string; usedPercent: number; remainingPercent: number; resetsAt: string;
  durationMinutes: number; confidence: 'estimated';
};
type Observation = {
  provider: string; model: null; windows: Window[]; observedAt: string;
  source: string; provenance: 'simulated'; status: 'available';
};
export function planRoute(
  input: unknown,
  observations: Observation[],
  options: { now: Date; mode: 'simulation' },
): {
  action: 'keep' | 'delegate' | 'defer';
  reason: string;
  provider: string | null;
  candidates: { provider: string; eligible: boolean; reasons: string[] }[];
};
