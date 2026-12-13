import { lstat } from 'node:fs/promises';
import path from 'node:path';
import type { AgentTask } from '../protocols/task.js';
import { isMissing } from './paths.js';

export const workerMarker = '.modelmesh-worker.json';

async function checkAncestors(location: string): Promise<void> {
  let directory = path.resolve(location);
  for (;;) {
    try {
      await lstat(path.join(directory, workerMarker));
      throw new Error('ModelMesh workers and reviewers cannot dispatch from a staged workspace.');
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return;
    directory = parent;
  }
}

export async function checkOrchestratorContext(cwd: string): Promise<void> {
  if (process.env.MODELMESH_ROLE === 'worker' || process.env.MODELMESH_ROLE === 'reviewer') {
    throw new Error('ModelMesh workers and reviewers cannot dispatch.');
  }
  await checkAncestors(cwd);
}

export async function checkDispatch(task: AgentTask, action: 'run' | 'delegate' | 'demo', cwd: string): Promise<void> {
  await checkOrchestratorContext(cwd);
  if (path.resolve(cwd) !== path.resolve(task.workspace)) await checkAncestors(task.workspace);
  if (action === 'run') {
    if (task.mode !== 'orchestrator' || task.delegationDepth !== 0 || task.parentTaskId || task.origin !== task.target) {
      throw new Error('Run requires a root orchestrator task on the originating provider.');
    }
    return;
  }
  if (task.mode === 'orchestrator' || task.origin === task.target || task.delegationDepth > (task.parentTaskId ? 1 : 0)) {
    throw new Error('Delegation requires a worker or reviewer assignment from an orchestrator. Recursive delegation is disabled.');
  }
  if (task.parentTaskId && task.delegationDepth !== 1) throw new Error('A task with a parent must have depth 1.');
}
