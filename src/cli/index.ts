#!/usr/bin/env node
import path from 'node:path';
import { lstat, mkdtemp, readFile, realpath, rmdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { ZodError } from 'zod';
import { CodexAdapter } from '../adapters/codex-adapter.js';
import { ClaudeAdapter } from '../adapters/claude-adapter.js';
import { MockAdapter } from '../adapters/mock-adapter.js';
import { AgentRegistry } from '../adapters/registry.js';
import { ExplicitRouter } from '../core/routing/router.js';
import { Coordinator, taskId } from '../core/coordination/coordinator.js';
import { StateStore } from '../storage/state-store.js';
import { Identifier, TaskSchema, WorkerProtocol } from '../protocols/task.js';
import { manualQuota, parseClaudeQuota } from '../adapters/quota-telemetry.js';
import { readJson, readJsonInput } from '../utils/files.js';
import { redact } from '../security/secret-redactor.js';
import { agents, diagnosticExport, doctor, runtimeVersion } from './diagnostics.js';
import { calculatorTask, demo, verifyCalculator } from './calculator.js';
import { installClaudeStatusLine } from './claude-statusline-install.js';
import { planRoute, RouteRequestSchema } from '../core/routing/planner.js';
import { simulatedClaudeQuota } from '../adapters/claude-quota-fixture.js';
import { readClaudeQuotaObservation } from '../adapters/claude-statusline-store.js';
import { quotaForDisplay } from '../protocols/quota-observation.js';
import { flags, required, strings } from './args.js';
import { projectCommand } from './project.js';
import { performanceCommand } from './performance.js';
import { benchmarkCommand } from './benchmark.js';
import { skillsCommand } from './skills.js';
import { workflowCommand } from './workflow.js';
import { inspectAgents, liveProfiles } from '../core/routing/resources.js';
import { SubscriptionPreflightError } from '../core/coordination/project-routing.js';

const help = `ModelMesh ${runtimeVersion}

  modelmesh doctor [--no-live-codex] [--project ID] [--export NEW_FILE]
  modelmesh agents [--no-live-codex]
  modelmesh skills status|install|update|repair|uninstall [--provider codex|claude|both] [--scope project|user] [--approve-user]
  modelmesh workflow inspect [--no-live-codex]
  modelmesh workflow schema [--template project|stock]
  modelmesh workflow start --plan FILE|- [--plan-only|--preview] [--no-live-codex] [--allow-single-agent] [--run-reviewed-code]
  modelmesh workflow stock [--id ID] [--design -] [--preview]
  modelmesh workflow run-local-codex --id ID --task PROJECT_TASK_ID --approve-turn
  modelmesh workflow resume|summary --id ID [--preview] [--no-live-codex] [--allow-single-agent] [--run-reviewed-code]
  modelmesh run --agent AGENT --task TEXT [--workspace DIR] [--allow PATH ...] [--allow-single-agent]
  modelmesh delegate --from AGENT --to AGENT --task-file FILE [--dry-run]
  modelmesh status --session ID
  modelmesh import --session ID --task ID --result-file FILE
  modelmesh cancel --session ID --task ID
  modelmesh quota [--live-codex] [--claude-status-file FILE] [--fixture FILE]
  modelmesh route --request FILE [--live-codex] [--simulate-claude FILE]
  modelmesh setup-claude-statusline
  modelmesh demo --mock
  modelmesh poc --direction codex-to-claude|claude-to-codex
  modelmesh poc verify --session ID --task ID --run-reviewed-code
  modelmesh project validate|init --plan FILE
  modelmesh project graph|status|contracts|cancel|cleanup --id ID
  modelmesh project dry-run|run --id ID [--no-live-codex] [--allow-single-agent] [--run-reviewed-code]
  modelmesh project demo --id ID [--scenario normal|contract-mismatch|quota-failover|quota-blocked] [--resume] [--max-waves N]
  modelmesh project recover --id ID --task ID
  modelmesh project check --id ID --run-reviewed-code
  modelmesh project change-request --id ID --request FILE
  modelmesh project change-approve|change-reject --id ID --change ID [--approve-breaking]
  modelmesh performance history|profiles|accuracy|overhead [--provider ID] [--kind KIND]
  modelmesh performance attach-quota --task ID --attempt N --provider ID --before FILE --after FILE
  modelmesh benchmark workloads
  modelmesh benchmark run [--seed N] [--repetitions N] [--workloads IDS] [--json FILE] [--markdown FILE]
  modelmesh benchmark compare|export --report FILE [--json FILE] [--markdown FILE]
  modelmesh benchmark prepare-live --plan FILE --strategy STRATEGY --id ID --approve-live
  modelmesh benchmark live-results --ids ID,ID [--json FILE] [--markdown FILE]

Relative workspaces resolve from the calling directory.
Set MODELMESH_HOME to share state across initiating directories (default .modelmesh).
Output is JSON. User-mediated handovers are prepared without starting a provider model.
`;

async function codexQuota(codex: CodexAdapter, live: boolean, signal: AbortSignal) {
  if (!live) return codex.getQuota();
  const directory = await mkdtemp(path.join(await realpath(os.tmpdir()), 'modelmesh-quota-'));
  try {
    return await codex.readRateLimits(directory, signal);
  } finally {
    try { await rmdir(directory); } catch { /* Leave any provider-created files for local review. */ }
  }
}

async function main(args: string[], signal: AbortSignal) {
  const [command, ...rest] = args;
  if (!command || command === 'help' || command === '--help' || rest.includes('--help')) {
    process.stdout.write(help);
    return;
  }
  if (command === '--version') {
    console.log(runtimeVersion);
    return;
  }
  if (command === '--release-info') {
    return { version: runtimeVersion, protocol: WorkerProtocol, stateFormat: 1, billing: 'subscription-only' };
  }
  if (command === 'skill-reference') {
    process.stdout.write(await readFile(new URL('../../docs/SKILL_WORKFLOW.md', import.meta.url), 'utf8'));
    return;
  }

  const codex = new CodexAdapter();
  const claude = new ClaudeAdapter();
  const registry = new AgentRegistry([codex, claude, new MockAdapter()]);
  async function requireLegacySubscriptions(ids: string[], cwd: string, allowSingle = false) {
    const real = [...new Set(ids.filter((id) => id === 'codex' || id === 'claude'))];
    if (!real.length) return;
    if (real.length === 1 && !allowSingle) {
      throw new Error('Single-agent execution requires explicit consent. Use --allow-single-agent or plan-only.');
    }
    const snapshots = await Promise.all(real.map((id) => id === 'codex' ? codexQuota(codex, true, signal) : readClaudeQuotaObservation()));
    const accounts = await inspectAgents(real.map((id) => registry.get(id)), cwd, snapshots, signal);
    if (accounts.some((item) => !item.canUseSubscription || item.subscriptionQuota !== 'available'
      || item.verifiedSubscriptionWindows.some((window) => (window.remainingPercent ?? 0) <= (window.durationMinutes === 300 ? 15 : 20)))) {
      throw new Error('A required provider lacks verified subscription eligibility or quota above the default reserves. Use workflow plan-only.');
    }
  }
  if (command === 'skills') return skillsCommand(rest, registry.list());
  if (command === 'benchmark') return benchmarkCommand(rest, registry.list());
  if (command === 'performance') return performanceCommand(rest);
  if (command === 'project' || command === 'workflow') {
    return (command === 'project' ? projectCommand : workflowCommand)(rest, {
      adapters: registry.list(), signal,
      codexQuota: (live) => codexQuota(codex, live, signal), claudeQuota: readClaudeQuotaObservation,
    });
  }
  if (command === 'doctor' || command === 'agents') {
    const values = flags(rest, { 'live-codex': { type: 'boolean' }, 'no-live-codex': { type: 'boolean' },
      ...(command === 'doctor' ? strings('export', 'project') : {}) });
    const snapshots = await Promise.all([codexQuota(codex, values['no-live-codex'] !== true, signal), readClaudeQuotaObservation()]);
    if (command === 'agents') return agents(registry, snapshots, signal);
    const report = await doctor(registry, snapshots, signal, typeof values.project === 'string' ? values.project : undefined);
    if (typeof values.export === 'string') {
      const file = path.resolve(values.export);
      await writeFile(file, JSON.stringify(diagnosticExport(report), null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      return { file, transmission: 'local-only', includes: ['runtime and OS versions', 'skill and account categories', 'quota and context availability', 'recovery counts'] };
    }
    return report;
  }
  if (command === 'setup-claude-statusline') {
    flags(rest);
    return installClaudeStatusLine();
  }
  if (command === 'quota') {
    const values = flags(rest, { ...strings('claude-status-file', 'fixture'), 'live-codex': { type: 'boolean' } });
    const claudeFile = values['claude-status-file'];
    const fixture = values.fixture;
    const snapshots = [
      await codexQuota(codex, values['live-codex'] === true, signal),
      typeof claudeFile === 'string'
        ? parseClaudeQuota(await readJson(claudeFile, 512_000), (await lstat(claudeFile)).mtime)
        : await readClaudeQuotaObservation(),
      await registry.get('mock').getQuota(),
      ...(typeof fixture === 'string' ? manualQuota(await readJson(fixture)) : []),
    ];
    const now = new Date();
    return snapshots.map((snapshot) => quotaForDisplay(snapshot, now));
  }

  if (command === 'route') {
    const values = flags(rest, { ...strings('request', 'simulate-claude'), 'live-codex': { type: 'boolean' } });
    const request = RouteRequestSchema.parse(await readJson(required(values.request, 'request'), 128_000));
    const simulateFile = values['simulate-claude'];
    const fixture = typeof simulateFile === 'string' ? await readJson(simulateFile, 512_000) : null;
    const observedCodex = await codexQuota(codex, values['live-codex'] === true, signal);
    const observedClaude = typeof simulateFile === 'string' ? null : await readClaudeQuotaObservation();
    const now = new Date();
    const snapshots = [observedCodex, observedClaude ?? simulatedClaudeQuota(fixture, now)];
    const store = new StateStore(process.env.MODELMESH_HOME || path.join(process.cwd(), '.modelmesh'), true);
    try {
      const performance = store.performanceHistory(2000, observedClaude ? 'real' : 'simulated');
      if (!observedClaude) return planRoute(request, snapshots, { now, performance, mode: 'simulation' });
      const resources = await inspectAgents([codex, claude], process.cwd(), snapshots, signal);
      const profiles = liveProfiles(request.profiles, resources);
      return { ...planRoute({ ...request, profiles }, snapshots, { now: new Date(), performance, mode: 'live' }), resources };
    } finally {
      store.close();
    }
  }

  const cwd = process.cwd();
  const store = new StateStore(process.env.MODELMESH_HOME || path.join(cwd, '.modelmesh'),
    command === 'delegate' && rest.includes('--dry-run'));
  const coordinator = new Coordinator(new ExplicitRouter(registry), store, cwd);
  try {
    switch (command) {
      case 'run': {
        const values = flags(rest, { ...strings('agent', 'task', 'workspace'), allow: { type: 'string', multiple: true },
          'allow-single-agent': { type: 'boolean' } });
        const target = required(values.agent, 'agent');
        const description = required(values.task, 'task');
        const workspace = typeof values.workspace === 'string' ? values.workspace : cwd;
        const owned = Array.isArray(values.allow) ? values.allow.filter((value): value is string => typeof value === 'string') : [];
        if (target === 'codex' || target === 'claude') {
          if (!owned.length) throw new Error('An implementation task requires at least one owned deliverable with --allow.');
          await requireLegacySubscriptions([target], path.resolve(workspace), values['allow-single-agent'] === true);
        }
        return await coordinator.dispatch({
          id: taskId('task'), sessionId: taskId('session'), origin: target, target, mode: 'orchestrator',
          type: 'implementation', title: description.slice(0, 200), description,
          requirements: [], workspace, allowedPaths: owned, dependencies: [],
          acceptanceCriteria: [], timeoutMs: 180_000, maxRetries: 0, delegationDepth: 0, createdAt: new Date().toISOString(),
          ...(target === 'codex' || target === 'claude' ? { execution: {
            protocol: WorkerProtocol, phase: 'implementation', deliverables: owned,
            authority: { version: 1, sha256: {} },
          } } : {}),
        }, 'run', signal);
      }
      case 'delegate': {
        const values = flags(rest, { ...strings('from', 'to', 'task-file'), 'dry-run': { type: 'boolean' } });
        const origin = required(values.from, 'from');
        const target = required(values.to, 'to');
        const task = TaskSchema.parse(await readJson(required(values['task-file'], 'task-file'), 512_000));
        if (task.origin !== origin || task.target !== target) throw new Error('Task origin and target must match --from and --to.');
        if (values['dry-run']) return coordinator.plan(task, 'delegate');
        await requireLegacySubscriptions([origin, target], path.resolve(cwd, task.workspace));
        if ((target === 'codex' || target === 'claude') && !task.execution) {
          throw new Error('Live delegation requires a structured execution contract. Use the project workflow to generate it.');
        }
        return await coordinator.dispatch(task, 'delegate', signal);
      }
      case 'status': {
        const { session } = flags(rest, strings('session'));
        const id = required(session, 'session');
        const snapshot = store.getSession(id);
        if (!snapshot) throw new Error('Session not found in this state directory.');
        store.publish(id);
        return snapshot;
      }
      case 'import': {
        const values = flags(rest, strings('session', 'task', 'result-file'));
        return await coordinator.importResult(required(values.session, 'session'), required(values.task, 'task'),
          await readJsonInput(required(values['result-file'], 'result-file'), 1_200_000));
      }
      case 'cancel': {
        const values = flags(rest, strings('session', 'task'));
        return store.requestCancellation(Identifier.parse(required(values.session, 'session')), Identifier.parse(required(values.task, 'task')));
      }
      case 'demo': {
        const values = flags(rest, { mock: { type: 'boolean' } });
        if (!values.mock) throw new Error('Use modelmesh demo --mock.');
        return await demo(store, signal);
      }
      case 'poc': {
        if (rest[0] === 'verify') {
          const values = flags(rest.slice(1), { ...strings('session', 'task'), 'run-reviewed-code': { type: 'boolean' } });
          if (!values['run-reviewed-code']) throw new Error('Review the staged calculator and confirm with --run-reviewed-code.');
          const check = await verifyCalculator(store, Identifier.parse(required(values.session, 'session')),
            Identifier.parse(required(values.task, 'task')), signal);
          if (check.status === 'failed') process.exitCode = 1;
          return check;
        }
        const { direction } = flags(rest, strings('direction'));
        if (direction !== 'codex-to-claude' && direction !== 'claude-to-codex') {
          throw new Error('Choose --direction codex-to-claude or claude-to-codex.');
        }
        const origin = direction === 'codex-to-claude' ? 'codex' : 'claude';
        const task = await calculatorTask(origin, origin === 'codex' ? 'claude' : 'codex');
        await requireLegacySubscriptions([task.origin, task.target], task.workspace);
        return await coordinator.dispatch({ ...task, execution: {
          protocol: WorkerProtocol, phase: 'implementation', deliverables: task.allowedPaths,
          authority: { version: 1, sha256: {} },
        } }, 'delegate', signal);
      }
      default: throw new Error('Unknown command. Run modelmesh --help.');
    }
  } finally {
    store.close();
  }
}

const controller = new AbortController();
const interrupt = () => controller.abort();
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
try {
  const output = await main(process.argv.slice(2), controller.signal);
  if (output !== undefined) {
    console.log(JSON.stringify(output, null, 2));
    if (output && typeof output === 'object' && 'state' in output) {
      const state = output.state;
      if (state === 'failed' || state === 'timed_out' || state === 'blocked_by_quota' || state === 'blocked_by_provider_policy') {
        process.exitCode = 1;
      } else if (state === 'cancelled' && controller.signal.aborted) {
        process.exitCode = 130;
      }
    }
  }
} catch (error) {
  if (error instanceof SubscriptionPreflightError) {
    console.log(JSON.stringify({ state: error.preflight.status, preflight: error.preflight, message: error.message }, null, 2));
  }
  const message = error instanceof ZodError
    ? 'Validation failed at ' + [...new Set(error.issues.map((item) => item.path.join('.') || '(document)'))].join(', ') + '. Check the ModelMesh schema.'
    : error instanceof Error ? redact(error.message) : 'Unexpected error.';
  console.error('[ModelMesh] ' + message);
  process.exitCode = 1;
} finally {
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
}
