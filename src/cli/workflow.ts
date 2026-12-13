import path from 'node:path';
import { z } from 'zod';
import { AgentRegistry } from '../adapters/registry.js';
import { git } from '../core/coordination/project-git.js';
import { graphView, validatePlan } from '../core/coordination/project-graph.js';
import { initProject, projectMetrics } from '../core/coordination/project-runner.js';
import { analyzeProject, requireEligibleAgents } from '../core/coordination/project-routing.js';
import { contractRevision } from '../core/coordination/contracts.js';
import { taskId } from '../core/coordination/coordinator.js';
import { runLocalCodexTask } from '../core/coordination/local-codex.js';
import { quotaForDisplay } from '../protocols/quota-observation.js';
import { ProjectPlanSchema } from '../protocols/project.js';
import { Identifier } from '../protocols/task.js';
import { checkOrchestratorContext } from '../security/permission-manager.js';
import { ProjectStore } from '../storage/project-store.js';
import { StateStore } from '../storage/state-store.js';
import type { ProjectState } from '../storage/project-store.js';
import { readJsonInput } from '../utils/files.js';
import { flags, required, strings } from './args.js';
import { agents } from './diagnostics.js';
import { projectCommand } from './project.js';
import { stockPlan } from './stock-project.js';

const text = z.string().trim().min(1).max(1200);
const tasks = ['define', 'frontend', 'backend', 'tests', 'integrate', 'final'] as const;
const StockDesign = z.strictObject({
  requirements: z.array(text).min(1).max(20),
  architecture: z.array(text).min(1).max(20),
  acceptanceCriteria: z.array(text).min(1).max(20),
  tasks: z.array(z.strictObject({
    id: z.enum(tasks), description: text, dependencies: z.array(z.enum(tasks)).max(5),
    acceptanceTests: z.array(text).min(1).max(10),
  })).length(tasks.length).refine((items) => new Set(items.map((item) => item.id)).size === tasks.length, 'Supply one entry per stock task.'),
  openapi: z.object({ openapi: z.string().regex(/^3\.1\./), paths: z.record(z.string(), z.unknown()) }).loose(),
});

export function inlineStockSchemaReferences(document: z.infer<typeof StockDesign>['openapi']) {
  const components = z.object({ schemas: z.record(z.string(), z.unknown()) }).safeParse(document.components);
  let entries = 0;
  function inline(value: unknown, visiting = new Set<string>(), depth = 0): unknown {
    if (++entries > 12_000 || depth > 64) throw new Error('Expanded OpenAPI exceeds the stock template size limit.');
    if (Array.isArray(value)) return value.map((item) => inline(item, visiting, depth + 1));
    if (!value || typeof value !== 'object') return value;
    if ('$ref' in value) {
      const name = typeof value.$ref === 'string' ? /^#\/components\/schemas\/([\w.-]+)$/.exec(value.$ref)?.[1] : undefined;
      if (!name || !components.success || !Object.hasOwn(components.data.schemas, name) || visiting.has(name)
        || Object.keys(value).length !== 1 || visiting.size > 12) {
        throw new Error('The stock template supports non-recursive OpenAPI component schema references without sibling fields.');
      }
      return inline(components.data.schemas[name], new Set([...visiting, name]), depth + 1);
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, inline(item, visiting, depth + 1)]));
  }
  return { ...document, paths: inline(document.paths) };
}

export function workflowSummary(state: ProjectState) {
  const metrics = projectMetrics(state);
  const revision = state.authority.at(-1);
  return {
    id: state.plan.id, status: state.status, execution: state.plan.strategy.mode === 'mock' ? 'deterministic mock workers'
      : Object.values(state.tasks).some((item) => item.attempts.some((attempt) => attempt.executionMode === 'native-local'))
        ? 'provider handovers with separately approved native Codex execution' : 'user-mediated provider handovers',
    workspace: state.workspace, startingCommit: state.plan.baseCommit, checkpoint: state.checkpoint,
    architecture: state.plan.architecture, requirements: state.plan.requirements,
    contracts: revision?.documents.map(({ path: file, kind, hash }) => ({ file, kind, hash })),
    graph: graphView(state.plan, Object.fromEntries(Object.entries(state.tasks).map(([id, item]) => [id, item.state]))),
    quota: state.observations.map((snapshot) => {
      const display = quotaForDisplay(snapshot, new Date());
      return { provider: display.provider, provenance: display.provenance ?? 'unverified', observedAt: display.observedAt,
        status: display.status, windows: display.windows.map(({ durationMinutes, remainingPercent, resetsAt, confidence }) =>
          ({ durationMinutes, remainingPercent, resetsAt, confidence })) };
    }),
    tasks: state.plan.tasks.map((task) => {
      const record = state.tasks[task.id]!;
      const attempt = record.attempts.at(-1);
      return {
        id: task.id, description: task.description, status: record.state, assigned: task.kind === 'local' ? 'local' : record.assignedAgent,
        reasons: record.reasons, routing: attempt?.routing ?? null, reservedQuota: attempt?.reservation?.windows ?? [],
        outcome: attempt?.outcome ?? null, executionMode: attempt?.executionMode ?? null, attempts: record.attempts.length,
        manualAction: record.state === 'awaiting_user_execution' && attempt?.handover
          ? { provider: attempt.provider, handover: attempt.handover, stage: attempt.stage, sessionId: attempt.sessionId,
            taskId: attempt.id } : null,
      };
    }),
    integration: { accepted: state.status === 'completed' && !!state.validatedCheckpoint,
      validatedCheckpoint: state.validatedCheckpoint ?? null, checksPassed: metrics.checksPassed },
    metrics,
  };
}

export async function workflowCommand(args: string[], options: Parameters<typeof projectCommand>[1]) {
  const [command, ...rest] = args;
  const cwd = process.cwd();
  const root = process.env.MODELMESH_HOME || path.join(cwd, '.modelmesh');
  if (command === 'run-local-codex') {
    const values = flags(rest, { ...strings('id', 'task'), 'approve-turn': { type: 'boolean' } });
    if (values['approve-turn'] !== true) throw new Error('One local Codex turn requires explicit approval with --approve-turn.');
    await checkOrchestratorContext(cwd);
    const project = new ProjectStore(root, Identifier.parse(required(values.id, 'id')));
    const ledger = new StateStore(root);
    try { return await runLocalCodexTask(project, ledger, Identifier.parse(required(values.task, 'task')), cwd, options.signal); }
    finally { ledger.close(); }
  }
  if (command === 'schema') {
    const values = flags(rest, strings('template'));
    const template = z.enum(['project', 'stock']).parse(values.template ?? 'project');
    return z.toJSONSchema(template === 'stock' ? StockDesign : ProjectPlanSchema, { io: 'input' });
  }

  const values = flags(rest, { ...strings('id', 'plan', 'design'), 'live-codex': { type: 'boolean' },
    'no-live-codex': { type: 'boolean' },
    preview: { type: 'boolean' }, 'run-reviewed-code': { type: 'boolean' },
    'plan-only': { type: 'boolean' }, 'allow-single-agent': { type: 'boolean' } });
  const liveCodex = values['no-live-codex'] !== true;
  if (command === 'inspect') {
    const registry = new AgentRegistry(options.adapters.filter((adapter) => adapter.id === 'codex' || adapter.id === 'claude'));
    const [codex, claude, gitLocation, gitHead] = await Promise.all([
      options.codexQuota(liveCodex), options.claudeQuota(),
      git(cwd, ['rev-parse', '--show-toplevel']).catch(() => null), git(cwd, ['rev-parse', '--verify', 'HEAD']).catch(() => null),
    ]);
    const available = await agents(registry, [codex, claude], options.signal);
    return { workspace: gitLocation?.trim() ?? cwd, commit: gitHead?.trim() ?? null, available,
      quota: [codex, claude].map((snapshot) => quotaForDisplay(snapshot)), executesProviderModels: false };
  }
  if (values['plan-only'] === true && command !== 'start') throw new Error('Use --plan-only with workflow start.');
  if (!['start', 'stock', 'resume', 'summary'].includes(command ?? '')) throw new Error('Unknown workflow command. Run modelmesh --help.');
  if (command !== 'summary') await checkOrchestratorContext(cwd);
  let id: string;
  if (command === 'start') {
    const plan = validatePlan(await readJsonInput(required(values.plan, 'plan'), 4_000_000));
    if (plan.strategy.mode !== 'live') throw new Error('Use workflow stock for deterministic mock workers. A custom project uses user-mediated handovers.');
    id = plan.id;
    if (values['plan-only'] === true || values.preview !== true) {
      const started = performance.now();
      const revision = contractRevision(plan);
      const registry = new AgentRegistry(options.adapters);
      const observations = await Promise.all([options.codexQuota(liveCodex), options.claudeQuota()]);
      const ledger = new StateStore(root, true);
      try {
        const { allocation, resources, snapshots, preflight } = await analyzeProject(plan, registry, observations,
          ledger, cwd, undefined, options.signal);
        if (values['plan-only'] === true) return {
          id, status: 'plan-only', executesProviderModels: false, requirements: plan.requirements, stack: plan.stack,
          architecture: plan.architecture, acceptanceCriteria: plan.acceptanceCriteria, graph: graphView(plan),
          contracts: revision.documents.map(({ path: file, kind, hash }) => ({ file, kind, hash })),
          routing: allocation, resources, observations: snapshots.map((snapshot) => quotaForDisplay(snapshot)), preflight,
          planningMs: Math.round(performance.now() - started),
        };
        requireEligibleAgents(preflight, values['allow-single-agent'] === true);
      } finally {
        ledger.close();
      }
    }
    await initProject(new ProjectStore(root, id), plan, cwd);
  } else if (command === 'stock') {
    id = Identifier.parse(values.id ?? taskId('session'));
    const design = typeof values.design === 'string'
      ? StockDesign.parse(await readJsonInput(values.design, 512_000)) : undefined;
    const plan = await stockPlan(id);
    for (const task of plan.tasks) task.assignedAgent = null;
    if (design) {
      plan.requirements = design.requirements;
      plan.architecture = design.architecture;
      plan.acceptanceCriteria = design.acceptanceCriteria;
      plan.contracts.find((item) => item.kind === 'openapi')!.content = JSON.stringify(inlineStockSchemaReferences(design.openapi), null, 2) + '\n';
      for (const task of plan.tasks) Object.assign(task, design.tasks.find((item) => item.id === task.id));
    }
    await initProject(new ProjectStore(root, id), plan, cwd, 'stock-observation');
  } else {
    id = Identifier.parse(required(values.id, 'id'));
  }
  const store = new ProjectStore(root, id);
  if (command !== 'summary') {
    const state = await store.load();
    const projected = values.preview === true ? 'dry-run' : state.template === 'stock-observation' ? 'demo' : 'run';
    const next = [projected, '--id', id];
    if (projected === 'demo') next.push('--resume');
    if (!liveCodex) next.push('--no-live-codex');
    if (values['run-reviewed-code'] === true) next.push('--run-reviewed-code');
    if (values['allow-single-agent'] === true) next.push('--allow-single-agent');
    const result = await projectCommand(next, options);
    if (values.preview === true) return { ...workflowSummary(state), preview: result };
  }
  return workflowSummary(await store.load());
}
