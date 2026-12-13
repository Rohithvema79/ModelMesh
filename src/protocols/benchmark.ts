import { z } from 'zod';

export const BenchmarkStrategy = z.enum(['codex-only', 'claude-only', 'round-robin', 'greedy-quota', 'modelmesh']);
export type BenchmarkStrategy = z.infer<typeof BenchmarkStrategy>;
