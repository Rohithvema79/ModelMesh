export const durationMs = 13_000;
export const prompt = 'Build a full-stack application';

export const phases = [
  { at: 0, phase: 'Receiving your request', codex: 'Awaiting request', claude: 'Awaiting request', result: 'Awaiting allocation' },
  { at: 1500, phase: 'Analyzing quota and task dependencies', codex: 'Analyzing resources', claude: 'Analyzing resources', result: 'Awaiting allocation' },
  { at: 4000, phase: 'Parallel execution in progress', codex: 'Frontend · Building', claude: 'Backend · Building', result: 'Waiting for workers' },
  { at: 8000, phase: 'Parallel execution in progress', codex: 'Frontend · Complete', claude: 'Backend · Building', result: 'Waiting for workers' },
  { at: 9500, phase: 'Validating shared contracts', codex: 'Frontend · Complete', claude: 'Backend · Complete', result: 'Running acceptance tests' },
  { at: 11000, phase: '✓ Project integrated', codex: 'Frontend · Complete', claude: 'Backend · Complete', result: '✓ Integration passed' },
];

export function orchestrationFrame(elapsedMs: number) {
  const time = elapsedMs % durationMs;
  return {
    time,
    phaseIndex: phases.findLastIndex(({ at }) => at <= time),
    characters: Math.min(prompt.length, Math.floor(time * 22 / 1000)),
    codexWidth: progress(time, 4000),
    claudeWidth: progress(time, 5500),
  };
}

function progress(time: number, runtime: number) {
  return 122 * Math.min(1, Math.max(0, (time - 4000) / runtime));
}
