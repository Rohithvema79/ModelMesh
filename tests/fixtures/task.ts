import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentTask } from '../../src/protocols/task.js';

export async function testWorkspace() {
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), 'modelmesh-test-'));
  const work = path.join(root, 'work');
  await mkdir(work);
  return { root, work, state: path.join(root, 'state'), dispose: () => rm(root, { recursive: true, force: true }) };
}

export function task(workspace: string, fields: Partial<AgentTask> = {}): AgentTask {
  return {
    id: 'task-001', sessionId: 'session-001', origin: 'mock-codex', target: 'mock-claude', mode: 'worker',
    type: 'implementation', title: 'Calculator', description: 'Implement the calculator.',
    requirements: ['Use TypeScript'], workspace, allowedPaths: ['src/calculator.ts'],
    dependencies: [], acceptanceCriteria: ['Adds correctly'], timeoutMs: 3000,
    maxRetries: 0, delegationDepth: 0, createdAt: '2026-12-12T00:00:00.000Z', ...fields,
  };
}
