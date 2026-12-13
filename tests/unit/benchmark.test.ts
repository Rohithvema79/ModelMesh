import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { benchmarkCommand } from '../../src/cli/benchmark.js';
import { benchmarkComparison, runBenchmarks } from '../../src/core/benchmark/simulator.js';
import { workloadIds } from '../../src/core/benchmark/workloads.js';

describe('offline benchmark comparisons', () => {
  test('replays ten workloads against five strategies with paired starting conditions', () => {
    const report = runBenchmarks(42);
    expect(report).toEqual(runBenchmarks(42));
    expect(report.trials).toHaveLength(50);
    expect(report.conditions.actualProviders).toBe(false);
    expect(runBenchmarks(43, 1, ['stock']).trials[0]?.attempts)
      .not.toEqual(report.trials.find((row) => row.workload === 'stock')?.attempts);
    for (const workload of workloadIds) {
      const rows = report.trials.filter((row) => row.workload === workload);
      expect(new Set(rows.map((row) => row.strategy)).size).toBe(5);
      expect(new Set(rows.map((row) => row.baseline)).size).toBe(1);
      expect(new Set(rows.map((row) => row.requirementsHash)).size).toBe(1);
      expect(rows.every((row) => row.wallClockMs === null && row.verifiedTestsPassed === null)).toBe(true);
      expect(rows.find((row) => row.strategy === 'codex-only')?.attempts.every((row) => !row.provider || row.provider === 'codex')).toBe(true);
      expect(rows.find((row) => row.strategy === 'claude-only')?.attempts.every((row) => !row.provider || row.provider === 'claude')).toBe(true);
    }
  });

  test('does not compare success times to incomplete baselines and distinguishes overlap from agent time', () => {
    const report = runBenchmarks(42, 1, ['single-file-fix', 'stock', 'quota-recovery']);
    const rows = benchmarkComparison(report);
    const find = (workload: string, strategy: string) => rows.find((row) => row.workload === workload && row.strategy === strategy)!;
    const simple = find('single-file-fix', 'modelmesh');
    expect(simple.utilization.filter((row) => row.agentMs > 0)).toHaveLength(1);
    expect(simple.overlapMs).toBe(0);
    const stock = find('stock', 'modelmesh');
    expect(stock.overlapMs).toBeGreaterThan(0);
    expect(stock.combinedAgentMs).toBeGreaterThan(stock.modeledElapsedMs);
    expect(find('quota-recovery', 'codex-only').status).toBe('incomplete');
    const recovered = find('quota-recovery', 'modelmesh');
    expect(recovered.status).toBe('completed');
    expect(recovered.versusCodexOnlyMs).toBeNull();
    const provider = stock.utilization.find((row) => row.provider === 'claude')!;
    const base = find('stock', 'claude-only').utilization.find((row) => row.provider === provider.provider)!;
    expect(provider.ownBaselineFiveHourDelta).toBeCloseTo(provider.fiveHour.consumedPoints - base.fiveHour.consumedPoints, 2);
  });

  test('rejects mismatched requirements and duplicate strategy rows', () => {
    const report = runBenchmarks(42, 1, ['calculator']);
    const [base, ...rest] = report.trials;
    expect(() => benchmarkComparison({ ...report, trials: [{ ...base!, requirementsHash: 'mismatch' }, ...rest] }))
      .toThrow(/matching starter snapshots and acceptance criteria/);
    expect(() => benchmarkComparison({ ...report, trials: [...report.trials, base!] })).toThrow(/Duplicate strategy/);
  });

  test('exports paired JSON and Markdown and requires approval to prepare a live run', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'modelmesh-benchmark-test-'));
    try {
      const json = path.join(directory, 'report.json');
      const markdown = path.join(directory, 'report.md');
      await benchmarkCommand(['run', '--workloads', 'calculator', '--json', json, '--markdown', markdown], []);
      const exported = JSON.parse(await readFile(json, 'utf8'));
      expect(exported.mode).toBe('offline-simulation');
      expect(exported.comparisons).toHaveLength(5);
      expect(await readFile(markdown, 'utf8')).toContain('Simulated workload outcomes');
      await expect(benchmarkCommand(['export', '--report', json, '--json', json], [])).rejects.toThrow(/EEXIST/);
      await expect(benchmarkCommand(['prepare-live', '--plan', 'never-read.json'], [])).rejects.toThrow(/approve-live/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
