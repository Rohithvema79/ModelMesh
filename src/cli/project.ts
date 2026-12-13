import path from 'node:path';
import { AgentRegistry } from '../adapters/registry.js';
import type { AgentAdapter } from '../adapters/base-adapter.js';
import type { QuotaSnapshot } from '../protocols/agent-state.js';
import { ProjectStore } from '../storage/project-store.js';
import { StateStore } from '../storage/state-store.js';
import { readJson } from '../utils/files.js';
import { checkOrchestratorContext } from '../security/permission-manager.js';
import { contractRevision } from '../core/coordination/contracts.js';
import { graphView, validatePlan } from '../core/coordination/project-graph.js';
import { initProject, ProjectRunner, projectMetrics } from '../core/coordination/project-runner.js';
import { taskId } from '../core/coordination/coordinator.js';
import { demoTools, scenarios, stockObservations, stockPlan, stockWorkers } from './stock-project.js';
import type { StockScenario } from './stock-project.js';
import { flags, required, strings } from './args.js';

export async function projectCommand(args: string[], options: {
  adapters: AgentAdapter[]; signal: AbortSignal; codexQuota: (live: boolean) => Promise<QuotaSnapshot>;
  claudeQuota: () => Promise<QuotaSnapshot>;
}) {
  const [command, ...rest] = args;
  const cwd = process.cwd();
  const root = process.env.MODELMESH_HOME || path.join(cwd, '.modelmesh');
  if (command === 'validate' || command === 'init') {
    const values = flags(rest, strings('plan'));
    const raw = await readJson(required(values.plan, 'plan'), 4_000_000);
    const plan = validatePlan(raw);
    const authority = contractRevision(plan);
    if (command === 'validate') return {
      id: plan.id, graph: graphView(plan), contracts: authority.documents.map(({ path: name, kind, hash }) => ({ path: name, kind, hash })),
    };
    await checkOrchestratorContext(cwd);
    const state = await initProject(new ProjectStore(root, plan.id), plan, cwd);
    return { id: plan.id, status: state.status, workspace: state.workspace, checkpoint: state.checkpoint };
  }

  const values = flags(rest, {
    ...strings('id', 'task', 'request', 'change', 'scenario', 'max-waves'),
    'live-codex': { type: 'boolean' }, 'run-reviewed-code': { type: 'boolean' },
    'no-live-codex': { type: 'boolean' },
    'allow-single-agent': { type: 'boolean' },
    'approve-breaking': { type: 'boolean' }, resume: { type: 'boolean' },
  });
  const id = command === 'demo' ? (typeof values.id === 'string' ? values.id : taskId('session')) : required(values.id, 'id');
  const project = new ProjectStore(root, id);
  if (command === 'cancel') {
    await checkOrchestratorContext(cwd);
    return { id, cancellationRequested: await project.cancel() };
  }
  if (command === 'status' || command === 'graph' || command === 'contracts') {
    const state = await project.load();
    const graph = graphView(state.plan, Object.fromEntries(Object.entries(state.tasks).map(([task, record]) => [task, record.state])));
    if (command === 'graph') return graph;
    if (command === 'contracts') return { authoritative: state.authority, pending: state.changes };
    return { ...state, graph, metrics: projectMetrics(state) };
  }
  if (command !== 'change-request') await checkOrchestratorContext(cwd);
  const scenario = (values.scenario ?? 'normal') as StockScenario;
  if (!scenarios.includes(scenario)) throw new Error('Unknown Stock Observation scenario.');
  const maxWaves = Number(values['max-waves'] ?? 100);
  if (!Number.isInteger(maxWaves) || maxWaves < 1 || maxWaves > 100) throw new Error('Max waves must be an integer from 1 to 100.');
  if (command === 'demo' && !values.resume) await initProject(project, await stockPlan(id), cwd, 'stock-observation');
  const state = await project.load();
  const demo = command === 'demo';
  const stock = state.plan.strategy.mode === 'mock' && state.template === 'stock-observation';
  if (demo && !stock) throw new Error('The demo only resumes projects created from the stock template.');
  const useStock = stock && (demo || command === 'dry-run');
  const registry = new AgentRegistry(useStock ? stockWorkers(scenario, () => project.load()) : options.adapters);
  const ledger = new StateStore(root, command === 'dry-run' || command === 'check' || command === 'cleanup');
  const runner = new ProjectRunner(project, ledger, registry, async (current, now) => {
    if (useStock) return stockObservations(current, now, scenario);
    if (current.plan.strategy.mode === 'mock') return [];
    return Promise.all([options.codexQuota(values['no-live-codex'] !== true), options.claudeQuota()]);
  }, cwd);
  try {
    switch (command) {
      case 'dry-run': return await runner.preview();
      case 'change-request': return await runner.submitChange(await readJson(required(values.request, 'request'), 128_000));
      case 'change-approve':
      case 'change-reject': return await runner.decideChange(required(values.change, 'change'), command === 'change-approve' ? 'approve' : 'reject',
        values['approve-breaking'] === true);
      case 'recover': return await runner.recover(required(values.task, 'task'));
      case 'check': return await runner.validate(values['run-reviewed-code'] === true, options.signal,
        state.plan.strategy.mode === 'mock' ? demoTools : undefined);
      case 'cleanup': return await runner.cleanup();
      case 'run':
      case 'demo': {
        const result = await runner.run({
          signal: options.signal, approvedChecks: demo || values['run-reviewed-code'] === true,
          maxWaves, tools: demo ? demoTools : undefined, mockOnly: demo,
          allowSingleAgent: values['allow-single-agent'] === true,
        });
        if (result.status === 'failed') process.exitCode = 1;
        else if (result.status === 'cancelled' && options.signal.aborted) process.exitCode = 130;
        return {
          id, status: result.status, workspace: result.workspace, checkpoint: result.checkpoint,
          tasks: result.tasks, metrics: projectMetrics(result),
          graph: graphView(result.plan, Object.fromEntries(Object.entries(result.tasks).map(([task, record]) => [task, record.state]))),
        };
      }
      default: throw new Error('Unknown project command. Run modelmesh --help.');
    }
  } finally {
    ledger.close();
  }
}
