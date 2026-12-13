import { createHash } from 'node:crypto';
import type { WorkCategory } from '../../protocols/work-estimate.js';
import type { ProjectPlan, ProjectTask } from '../../protocols/project.js';
import { validatePlan } from '../coordination/project-graph.js';
import type { BenchmarkStrategy } from '../../protocols/benchmark.js';

interface Work {
  id: string;
  category: WorkCategory;
  size: 'low' | 'medium' | 'high';
  needs: string[];
  requirement: string;
  local?: boolean;
  fault?: 'contract' | 'test';
}
interface Workload {
  title: string;
  startingFiles: Record<string, string>;
  branches: Work[];
  depletion?: string;
}

const work = (id: string, category: WorkCategory, size: Work['size'], needs: string[], requirement: string): Work =>
  ({ id, category, size, needs, requirement });
const check = (needs: string[]): Work => ({ ...work('accept', 'testing', 'low', needs, 'Run the fixed acceptance checklist.'), local: true });
const design = (requirement: string): Work => ({ ...work('design', 'architecture', 'low', [], requirement), local: true });

export const workloads: Record<string, Workload> = {
  'single-file-fix': {
    title: 'Repair a single-file boundary condition', startingFiles: { 'src/range.ts': 'export const inRange = (n: number, max: number) => n < max;' },
    branches: [work('fix', 'debugging', 'low', [], 'Handle the inclusive upper bound without changing negative-value behavior.'), check(['fix'])],
  },
  calculator: {
    title: 'TypeScript calculator', startingFiles: { 'README.md': 'Implement arithmetic and handle division by zero.' },
    branches: [work('arithmetic', 'implementation', 'low', [], 'Implement four arithmetic operations and division by zero.'),
      work('tests', 'testing', 'low', ['arithmetic'], 'Cover valid and invalid arithmetic inputs.'), check(['tests'])],
  },
  'rest-api': {
    title: 'Versioned REST inventory API', startingFiles: { 'contracts/api.json': '{"paths":{"/inventory":{"get":{}}}}' },
    branches: [design('Pin the JSON response and errors.'), { ...work('handlers', 'backend', 'medium', ['design'], 'Implement list and detail routes.'), fault: 'contract' },
      work('api-docs', 'documentation', 'low', ['design'], 'Publish an example request and documented errors.'),
      work('schema-tests', 'testing', 'medium', ['handlers'], 'Verify positive and negative contract cases.'), check(['api-docs', 'schema-tests'])],
  },
  'react-dashboard': {
    title: 'Filtered React dashboard', startingFiles: { 'src/dashboard.tsx': 'export const Dashboard = () => null;' },
    branches: [design('Specify filters, loading, and error states.'), work('dashboard', 'frontend', 'medium', ['design'], 'Render the responsive dashboard.'),
      work('filters', 'api-integration', 'medium', ['design'], 'Implement the data adapter and filter contract.'),
      work('ui-tests', 'testing', 'medium', ['dashboard', 'filters'], 'Verify search and loading with fixed data.'), check(['ui-tests'])],
  },
  stock: {
    title: 'Stock Observation', startingFiles: { 'index.html': '<div id="root"></div>', 'contracts/stocks.ts': 'export interface Stock { symbol: string; name: string; price: number }' },
    branches: [design('Pin the Stock Observation OpenAPI contract.'), work('frontend', 'frontend', 'medium', ['design'], 'Implement stock search, watchlist and loading.'),
      work('backend', 'backend', 'medium', ['design'], 'Serve deterministic stock data and missing-symbol errors.'),
      work('tests', 'testing', 'medium', ['frontend', 'backend'], 'Verify OpenAPI and UI acceptance.'),
      { ...work('integrate', 'api-integration', 'low', ['tests'], 'Validate the integration checkpoint.'), local: true }, check(['integrate'])],
  },
  'auth-database': {
    title: 'Authentication and database integration', startingFiles: { 'schema.sql': 'CREATE TABLE users (id TEXT PRIMARY KEY);' },
    branches: [design('Define session and repository interfaces.'), work('session', 'backend', 'high', ['design'], 'Add session validation and expiry.'),
      work('repository', 'database', 'high', ['design'], 'Add a typed repository and migration.'),
      work('bridge', 'api-integration', 'medium', ['session', 'repository'], 'Join the session and repository APIs.'),
      work('auth-tests', 'testing', 'medium', ['bridge'], 'Verify authenticated access, expiry and missing users.'), check(['auth-tests'])],
  },
  'independent-features': {
    title: 'Independent filtering, export, and accessibility features', startingFiles: { 'src/types.ts': 'export type Entry = { id: string; title: string };' },
    branches: [design('Pin the shared Entry format.'), work('filter', 'frontend', 'medium', ['design'], 'Implement accessible filtering.'),
      work('export', 'backend', 'medium', ['design'], 'Export fixed entries as JSON.'), work('guide', 'documentation', 'low', ['design'], 'Document the workflow.'),
      check(['filter', 'export', 'guide'])],
  },
  refactoring: {
    title: 'Behavior-preserving refactor', startingFiles: { 'src/legacy.ts': 'export const trim = (s: string) => s.trim();' },
    branches: [work('inventory', 'large-context', 'high', [], 'Identify public behavior and the internal module boundaries.'),
      work('refactor', 'refactoring', 'high', ['inventory'], 'Extract modules while maintaining the exported interface.'),
      work('regression', 'testing', 'medium', ['refactor'], 'Exercise the pinned public behavior.'), check(['regression'])],
  },
  'testing-debugging': {
    title: 'Multi-module testing and debugging', startingFiles: { 'src/a.ts': 'export const normalize = (s: string) => s.toLowerCase();', 'src/b.ts': 'export const stable = true;' },
    branches: [design('Isolate the failing normalization cases.'), { ...work('debug', 'debugging', 'medium', ['design'], 'Correct Unicode normalization.'), fault: 'test' },
      work('regressions', 'testing', 'medium', ['design'], 'Cover the module contract.'), check(['debug', 'regressions'])],
  },
  'quota-recovery': {
    title: 'Quota exhaustion and pending work recovery', startingFiles: { 'src/contract.ts': 'export type Result = { ok: boolean };' },
    branches: [work('warmup', 'backend', 'low', [], 'Establish the first completed checkpoint.'),
      work('pending', 'backend', 'high', ['warmup'], 'Implement the pending feature inside the remaining quota.'),
      work('acceptance', 'testing', 'medium', ['pending'], 'Validate that completed work still integrates.'),
      check(['acceptance'])], depletion: 'warmup',
  },
};
export const workloadIds = Object.keys(workloads);
export function benchmarkDigest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function workloadPlan(id: string, strategy: BenchmarkStrategy): { plan: ProjectPlan; workload: Workload; baseline: string } {
  const workload = workloads[id];
  if (!workload || !Object.hasOwn(workloads, id)) throw new Error('Unknown benchmark workload.');
  const baseline = benchmarkDigest(workload.startingFiles);
  const tasks: ProjectTask[] = workload.branches.map((item) => ({
    id: item.id, description: item.requirement, category: item.local ? 'validation' : item.category === 'testing' ? 'testing' : 'implementation',
    kind: item.local ? 'local' : 'worker', dependencies: item.needs, assignedAgent: null,
    relevantFiles: [], allowedPaths: item.local ? [] : ['src/' + item.id + '.ts'], expectedOutputs: item.local ? [] : ['src/' + item.id + '.ts'],
    contracts: [], contractVersion: 1, acceptanceTests: [item.requirement], checks: [],
    estimates: { category: item.category, complexity: item.size,
      inputTokens: item.size === 'high' ? 12000 : item.size === 'medium' ? 4200 : 950,
      outputTokens: item.size === 'high' ? 3500 : item.size === 'medium' ? 1400 : 300,
      estimatedMinutes: item.local ? 0.4 : item.size === 'high' ? 14 : item.size === 'medium' ? 5 : 1.5 },
    state: 'pending', maxRetries: 1, timeoutMs: 180000,
  }));
  const plan = validatePlan({
    id: 'benchmark-' + id, workspace: '.', baseCommit: baseline, requirements: [workload.title],
    stack: ['TypeScript', 'synthetic fixture'], architecture: ['Use the same dependency graph and starter snapshot across strategies.'],
    contracts: [], checks: [], acceptanceCriteria: workload.branches.map((item) => item.requirement), tasks,
    strategy: {
      mode: 'mock', origin: strategy === 'claude-only' ? 'claude' : 'codex', maxConcurrent: 2, allocation: strategy,
      providers: ['codex', 'claude'].map((provider) => ({
        provider, model: provider + '-fixture-v1', billing: 'subscription', contextCapacityTokens: 120000, maxConcurrent: 1,
        tokensPerPercentagePoint: { fiveHour: 2000, weekly: 6000 },
      })),
      routingPolicy: { handoverTokens: 450, handoverMinutes: 0.8, coldStartMargin: 0.2 },
    },
  });
  return { plan, workload, baseline };
}
