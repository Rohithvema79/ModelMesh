import { ProjectPlanSchema } from '../../protocols/project.js';
import type { ProjectPlan, ProjectTask, ProjectTaskStatus } from '../../protocols/project.js';
import { containsSensitiveText, redact } from '../../security/secret-redactor.js';

const pathKey = (name: string) => name.normalize('NFC').toLowerCase();
const overlap = (left: string, right: string) => {
  const a = pathKey(left);
  const b = pathKey(right);
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
};

export function orderedTasks(tasks: ProjectTask[]): ProjectTask[] {
  const known = new Map(tasks.map((task) => [task.id, task]));
  if (known.size !== tasks.length) throw new Error('Duplicate project task ID.');
  const result: ProjectTask[] = [];
  const visiting = new Set<string>();
  const done = new Set<string>();
  function visit(task: ProjectTask) {
    if (done.has(task.id)) return;
    if (visiting.has(task.id)) throw new Error('Circular project dependency at ' + task.id + '.');
    visiting.add(task.id);
    for (const id of task.dependencies) {
      const dependency = known.get(id);
      if (!dependency) throw new Error('Unknown project dependency ' + id + '.');
      visit(dependency);
    }
    visiting.delete(task.id);
    done.add(task.id);
    result.push(task);
  }
  for (const task of tasks) visit(task);
  return result;
}

export function validatePlan(input: unknown): ProjectPlan {
  const plan = ProjectPlanSchema.parse(input);
  const ordered = orderedTasks(plan.tasks);
  const providers = new Set(plan.strategy.providers.map((profile) => profile.provider));
  if (providers.size !== plan.strategy.providers.length || !providers.has(plan.strategy.origin)) throw new Error('Project requires unique providers and an origin profile.');
  const authority = new Set(plan.contracts.map((contract) => contract.path));
  const checkPaths = [...plan.checks, ...ordered.flatMap((task) => task.checks)];
  if (plan.contracts.some((contract, index) => plan.contracts.slice(0, index).some((prior) => overlap(prior.path, contract.path)))) {
    throw new Error('Authoritative contract paths must be distinct.');
  }
  if (plan.contracts.some((contract) => containsSensitiveText(contract.content))) throw new Error('Contract contains potentially sensitive text.');
  const ancestors = new Map<string, Set<string>>();
  const planning = new Set(ordered.filter((task) => task.category === 'planning' && task.kind === 'local').map((task) => task.id));
  for (const task of ordered) {
    const parents = new Set(task.dependencies.flatMap((id) => [id, ...(ancestors.get(id) ?? [])]));
    ancestors.set(task.id, parents);
    if (new Set(task.dependencies).size !== task.dependencies.length) throw new Error('Duplicate dependency for ' + task.id + '.');
    if (task.assignedAgent && !providers.has(task.assignedAgent)) throw new Error('Unknown assigned provider on ' + task.id + '.');
    if (task.contractVersion !== 1 || task.contracts.some((name) => !authority.has(name))) throw new Error('Unknown contract or initial contract version on ' + task.id + '.');
    if (task.contracts.length && task.kind === 'worker' && ![...parents].some((id) => planning.has(id))) {
      throw new Error('Contract-dependent worker requires a planning dependency on ' + task.id + '.');
    }
    if (task.kind === 'local' && (task.allowedPaths.length || task.assignedAgent)) throw new Error('Local validation tasks cannot own files or assign a provider.');
    if (task.category === 'planning' && task.kind !== 'local') throw new Error('Planning adopts an authoritative contract before worker dispatch.');
    if (task.expectedOutputs.some((file) => !task.allowedPaths.includes(file))) throw new Error('Expected output must be an owned file on ' + task.id + '.');
    if (task.kind === 'worker' && task.allowedPaths.length > 0 && !task.expectedOutputs.length) throw new Error('Declare worker outputs on ' + task.id + '.');
    if (task.allowedPaths.some((name) => checkPaths.some((script) => overlap(name, script)))) {
      throw new Error('Keep validation entry points in the reviewed base commit; workers can write tests called by them.');
    }
    const ordinary = [...task.allowedPaths, ...task.relevantFiles, ...task.checks, ...task.expectedOutputs];
    if (ordinary.some((name) => pathKey(name) === 'contracts' || pathKey(name).startsWith('contracts/'))) throw new Error('Use contract references for authoritative files.');
    const paths = [...task.allowedPaths, ...task.relevantFiles, ...task.contracts];
    if (paths.some((name, index) => paths.slice(0, index).some((prior) => overlap(prior, name)))) throw new Error('Aliased or overlapping task files on ' + task.id + '.');
  }
  const namedPaths = [...new Set([...plan.baseFiles, ...plan.checks, ...ordered.flatMap((task) => [...task.allowedPaths, ...task.relevantFiles, ...task.checks])])];
  if (namedPaths.some((name, index) => namedPaths.slice(0, index).some((prior) => overlap(prior, name)))) {
    throw new Error('Aliased or file/directory-overlapping project paths.');
  }
  if (namedPaths.some((name) => pathKey(name) === 'contracts' || pathKey(name).startsWith('contracts/'))) {
    throw new Error('Pinned source and validation paths cannot overwrite authoritative contract files.');
  }
  for (const [index, task] of ordered.entries()) {
    for (const prior of ordered.slice(0, index)) {
      if (ancestors.get(task.id)?.has(prior.id)) continue;
      const writes = prior.allowedPaths.some((name) => [...task.allowedPaths, ...task.relevantFiles, ...task.checks].some((other) => overlap(name, other)))
        || task.allowedPaths.some((name) => [...prior.relevantFiles, ...prior.checks].some((other) => overlap(name, other)));
      if (writes) throw new Error('Overlapping file ownership or context requires a dependency between ' + prior.id + ' and ' + task.id + '.');
    }
  }
  return {
    ...plan, requirements: plan.requirements.map(redact), stack: plan.stack.map(redact), architecture: plan.architecture.map(redact),
    acceptanceCriteria: plan.acceptanceCriteria.map(redact),
    tasks: plan.tasks.map((task) => ({ ...task, description: redact(task.description), acceptanceTests: task.acceptanceTests.map(redact) })),
  };
}

export function graphView(plan: ProjectPlan, states: Record<string, ProjectTaskStatus> = {}) {
  const tasks = orderedTasks(plan.tasks);
  const finish = new Map<string, number>();
  const waves = new Map<string, number>();
  const entries = tasks.map((task) => {
    const start = Math.max(0, ...task.dependencies.map((id) => finish.get(id) ?? 0));
    const wave = Math.max(-1, ...task.dependencies.map((id) => waves.get(id) ?? 0)) + 1;
    const state = states[task.id] ?? 'pending';
    const failed = task.dependencies.filter((id) => ['failed', 'cancelled', 'blocked_dependency'].includes(states[id] ?? 'pending'));
    const waiting = task.dependencies.filter((id) => states[id] !== 'completed');
    finish.set(task.id, start + task.estimates.estimatedMinutes);
    waves.set(task.id, wave);
    const ready = ['pending', 'waiting_dependencies', 'blocked_dependency', 'blocked_quota', 'blocked_provider', 'blocked_context'].includes(state)
      && !waiting.length;
    return {
      id: task.id, state, wave, dependencies: task.dependencies, ready,
      waitingFor: waiting, failedDependencies: failed, earliestFinishMinutes: finish.get(task.id),
    };
  });
  return {
    order: tasks.map((task) => task.id), criticalPathMinutes: Math.max(0, ...finish.values()),
    waves: Array.from({ length: 1 + Math.max(-1, ...waves.values()) }, (_, index) => entries.filter((item) => item.wave === index).map((item) => item.id)),
    tasks: entries,
  };
}

export function affectedTasks(plan: ProjectPlan, contract: string): string[] {
  const affected = new Set<string>();
  for (const task of orderedTasks(plan.tasks)) {
    if (task.contracts.includes(contract) || task.dependencies.some((id) => affected.has(id))) affected.add(task.id);
  }
  return [...affected];
}
