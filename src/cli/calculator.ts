import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MockAdapter } from '../adapters/mock-adapter.js';
import { AgentRegistry } from '../adapters/registry.js';
import { ExplicitRouter } from '../core/routing/router.js';
import { Coordinator, taskId } from '../core/coordination/coordinator.js';
import { runProcess } from '../core/process/process-runner.js';
import type { StateStore } from '../storage/state-store.js';
import type { AgentTask } from '../protocols/task.js';
import { providerEnvironment } from '../utils/platform.js';
import { ContextManager } from '../core/context/context-manager.js';

const calculator = fileURLToPath(new URL('../../examples/calculator/', import.meta.url));

export async function calculatorTask(origin: string, target: string): Promise<AgentTask> {
  const workspace = await mkdtemp(path.join(await realpath(os.tmpdir()), 'modelmesh-calculator-'));
  return {
    id: taskId('task'), sessionId: taskId('session'), origin, target, mode: 'worker',
    type: 'implementation', title: 'Implement a TypeScript calculator',
    description: 'Implement the named exports add, subtract, multiply and divide in src/calculator.ts.',
    requirements: ['Use TypeScript number parameters and results.', 'Throw RangeError on a zero divisor.'],
    workspace, allowedPaths: ['src/calculator.ts'], dependencies: [],
    acceptanceCriteria: ['Each arithmetic operation returns the correct result.', 'Both positive and negative zero divisors throw RangeError.'],
    timeoutMs: 180_000, maxRetries: 0, delegationDepth: 0, createdAt: new Date().toISOString(),
  };
}

export async function verifyCalculator(store: StateStore, sessionId: string, taskId: string, signal: AbortSignal) {
  const record = store.getTask(sessionId, taskId);
  if (record?.state !== 'completed' || !record.task.allowedPaths.includes('src/calculator.ts')) {
    throw new Error('Pass a completed calculator task from this state directory.');
  }
  const directory = store.taskDirectory(sessionId, taskId);
  const context = new ContextManager();
  await context.verify(record.task, directory);
  const workspace = await context.workspace(record.task, directory);
  const accepted = await runProcess(process.execPath, [
    '--permission', '--allow-fs-read=' + calculator, '--allow-fs-read=' + workspace,
    path.join(calculator, 'acceptance.mjs'), workspace,
  ], {
    cwd: workspace, timeoutMs: 10_000, signal, env: providerEnvironment(),
  });
  const status = accepted.reason === 'exited' && accepted.exitCode === 0 ? 'passed' : 'failed';
  store.recordCalculatorCheck(record.task, { name: 'calculator', status }, accepted.durationMs, accepted.exitCode);
  return { status, durationMs: accepted.durationMs, exitCode: accepted.exitCode };
}

export async function demo(store: StateStore, signal: AbortSignal) {
  const sample = await readFile(path.join(calculator, 'src', 'calculator.ts'));
  const worker = async (_task: AgentTask, options: { workspace: string }) => {
    await writeFile(path.join(options.workspace, 'src', 'calculator.ts'), sample, { flag: 'wx' });
    return { summary: 'Mock worker produced the calculator module.' };
  };
  const coordinator = new Coordinator(new ExplicitRouter(new AgentRegistry([
    new MockAdapter('mock-codex', worker), new MockAdapter('mock-claude', worker),
  ])), store, process.cwd());
  const directions = [['mock-codex', 'mock-claude'], ['mock-claude', 'mock-codex']] as const;
  const outcomes = [];
  for (const [origin, target] of directions) {
    const task = await calculatorTask(origin, target);
    const dispatch = await coordinator.dispatch(task, 'demo', signal);
    if (dispatch.state !== 'completed' || !dispatch.workspace) throw new Error('Mock calculator handover failed.');
    const acceptance = await verifyCalculator(store, dispatch.sessionId, dispatch.taskId, signal);
    if (acceptance.status !== 'passed') throw new Error('Mock calculator acceptance failed.');
    outcomes.push({ origin, target, ...dispatch, acceptance });
  }
  return { mode: 'mock', modelInvocations: 0, outcomes };
}
