import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { Identifier, TaskSchema } from '../protocols/task.js';
import type { AgentTask } from '../protocols/task.js';
import { TaskState } from '../protocols/agent-state.js';
import { AgentResultSchema, makeResult } from '../protocols/result.js';
import type { AgentResult } from '../protocols/result.js';
import type { ExecutionEvent } from '../protocols/events.js';
import { isMissing } from '../security/paths.js';
import { writeAtomicSync } from '../utils/files.js';
import type { RoutingHistory } from '../core/routing/planner.js';
import { PerformanceContext, PerformanceObservation } from '../protocols/performance.js';
import { taskObservation } from '../core/performance/observation.js';

const Config = z.strictObject({ sessionTaskLimit: z.number().int().min(1).max(100) });
const active = new Set<TaskState>(['created', 'validated', 'queued', 'awaiting_approval', 'running', 'awaiting_user_execution']);

interface StoredTask {
  task: AgentTask;
  state: TaskState;
  result: AgentResult | null;
  attempt: number;
  cancellationRequested: boolean;
  owner: number;
}

function safeDirectory(directory: string): void {
  try {
    assertDirectory(directory);
    return;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  safeDirectory(path.dirname(directory));
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  }
  assertDirectory(directory);
}

function assertDirectory(directory: string): void {
  const entry = lstatSync(directory);
  if (!entry.isDirectory() || entry.isSymbolicLink() || path.relative(directory, realpathSync(directory))) {
    throw new Error('ModelMesh state directories must be real directories.');
  }
}

function existingRegularFile(file: string): boolean {
  try {
    const item = lstatSync(file);
    if (item.isSymbolicLink() || !item.isFile() || item.nlink !== 1) throw new Error('Unsafe ModelMesh state file.');
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

export function validateRegistration(task: AgentTask, session: { origin: string; tasks: StoredTask[] } | null, limit: number): void {
  if (session && session.origin !== task.origin) throw new Error('Only the session initiator can register assignments for this session.');
  if ((session?.tasks.length ?? 0) >= limit) throw new Error('Session task limit reached.');
  const parent = session?.tasks.find((item) => item.task.id === task.parentTaskId);
  if (task.parentTaskId && (parent?.task.mode !== 'orchestrator' || parent.state !== 'completed' || parent.task.target !== task.origin)) {
    throw new Error('Parent must be a completed orchestrator task from this session.');
  }
  for (const dependency of task.dependencies) {
    if (!session?.tasks.some((item) => item.task.id === dependency && item.state === 'completed')) {
      throw new Error('Dependencies must be completed tasks from the same session.');
    }
  }
}

export class StateStore {
  private readonly db: DatabaseSync;
  readonly sessionTaskLimit: number;
  readonly root: string;

  constructor(root: string, readOnly = false) {
    this.root = path.resolve(root);
    if (!readOnly) {
      for (const directory of [this.root, ...['state', 'sessions', 'logs'].map((name) => path.join(this.root, name))]) safeDirectory(directory);
    }
    const configFile = path.join(this.root, 'config.json');
    if (!readOnly && !existingRegularFile(configFile)) {
      try {
        writeFileSync(configFile, '{ "sessionTaskLimit": 12 }\n', { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      }
    }
    this.sessionTaskLimit = existingRegularFile(configFile)
      ? Config.parse(JSON.parse(readFileSync(configFile, 'utf8'))).sessionTaskLimit : 12;
    const database = path.join(this.root, 'state', 'modelmesh.sqlite');
    for (const suffix of ['', '-journal', '-wal', '-shm']) existingRegularFile(database + suffix);
    if (readOnly && existingRegularFile(database)) {
      assertDirectory(path.dirname(database));
      this.db = new DatabaseSync(database, { readOnly: true });
      this.db.exec('PRAGMA busy_timeout = 5000');
      return;
    }
    this.db = new DatabaseSync(readOnly ? ':memory:' : database);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, origin TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), task TEXT NOT NULL,
        state TEXT NOT NULL, result TEXT, attempt INTEGER NOT NULL DEFAULT 0,
        cancel_requested INTEGER NOT NULL DEFAULT 0, owner INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS tasks_session_idx ON tasks(session_id);
      CREATE TABLE IF NOT EXISTS events (
        sequence INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), event TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS events_session_idx ON events(session_id);
      CREATE TABLE IF NOT EXISTS performance_context (
        task_id TEXT PRIMARY KEY REFERENCES tasks(id), data TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS performance_observations (
        task_id TEXT NOT NULL, attempt INTEGER NOT NULL, kind TEXT NOT NULL, ended_at TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(task_id, attempt)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS performance_kind_date ON performance_observations(kind, ended_at);
    `);
  }

  close(): void { this.db.close(); }

  sessionDirectory(sessionId: string): string {
    return path.join(this.root, 'sessions', Identifier.parse(sessionId));
  }

  taskDirectory(sessionId: string, taskId: string): string {
    return path.join(this.sessionDirectory(sessionId), 'packages', Identifier.parse(taskId));
  }

  private transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = action();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private decode(row: Record<string, unknown>): StoredTask {
    return {
      task: TaskSchema.parse(JSON.parse(String(row.task))),
      state: TaskState.parse(row.state),
      result: row.result === null ? null : AgentResultSchema.parse(JSON.parse(String(row.result))),
      attempt: Number(row.attempt), cancellationRequested: row.cancel_requested === 1, owner: Number(row.owner),
    };
  }

  getTask(sessionId: string, taskId: string): StoredTask | null {
    const row = this.db.prepare('SELECT * FROM tasks WHERE session_id = ? AND id = ?').get(sessionId, taskId);
    return row ? this.decode(row) : null;
  }

  hasTask(taskId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(taskId);
  }

  routingHistory(type: AgentTask['type'], providers: string[]): RoutingHistory[] {
    const query = this.db.prepare(`
      SELECT result FROM tasks WHERE state = 'completed'
        AND json_extract(task, '$.type') = ? AND json_extract(result, '$.agent') = ?
      ORDER BY rowid DESC LIMIT 20
    `);
    return providers.flatMap((provider) => query.all(type, provider).flatMap((row) => {
      const parsed = AgentResultSchema.safeParse(JSON.parse(String(row.result)));
      if (!parsed.success || parsed.data.status !== 'completed') return [];
      const { inputTokens, outputTokens } = parsed.data.usage;
      const tokens = inputTokens === null || outputTokens === null ? null : inputTokens + outputTokens;
      return [{ provider, durationMs: parsed.data.durationMs, tokens }];
    }));
  }

  getSession(id: string) {
    Identifier.parse(id);
    const session = this.db.prepare('SELECT origin FROM sessions WHERE id = ?').get(id);
    if (!session) return null;
    return {
      id, origin: String(session.origin),
      tasks: this.db.prepare('SELECT * FROM tasks WHERE session_id = ? ORDER BY rowid').all(id).map((row) => this.decode(row)),
      events: this.db.prepare('SELECT event FROM events WHERE session_id = ? ORDER BY sequence').all(id)
        .map((row) => JSON.parse(String(row.event)) as ExecutionEvent),
    };
  }

  register(task: AgentTask, observation: PerformanceContext = { kind: 'unknown', estimate: task.performance }): void {
    this.transaction(() => {
      if (this.hasTask(task.id)) throw new Error('Duplicate task ID.');
      validateRegistration(task, this.getSession(task.sessionId), this.sessionTaskLimit);
      const session = this.sessionDirectory(task.sessionId);
      for (const directory of [session, path.join(session, 'packages'), path.join(session, 'results')]) safeDirectory(directory);
      this.db.prepare('INSERT OR IGNORE INTO sessions VALUES (?, ?)').run(task.sessionId, task.origin);
      this.db.prepare('INSERT INTO tasks (id, session_id, task, state, owner) VALUES (?, ?, ?, ?, ?)')
        .run(task.id, task.sessionId, JSON.stringify(task), 'created', process.pid);
      this.db.prepare('INSERT INTO performance_context VALUES (?, ?)').run(task.id, JSON.stringify(PerformanceContext.parse(observation)));
      for (const state of ['created', 'validated', 'queued'] as const) this.record(task, state, 0, null);
      this.db.prepare('UPDATE tasks SET state = ? WHERE id = ?').run('queued', task.id);
    });
    this.publish(task.sessionId);
  }

  transition(task: AgentTask, expect: readonly TaskState[], state: TaskState, attempt: number, result: AgentResult | null = null): boolean {
    const changed = this.transaction(() => {
      const prior = this.getTask(task.sessionId, task.id);
      if (!prior || !expect.includes(prior.state)) return false;
      if (prior.cancellationRequested && state !== 'cancelled') return false;
      this.db.prepare('UPDATE tasks SET state = ?, result = ?, attempt = ? WHERE id = ?')
        .run(state, result ? JSON.stringify(result) : null, attempt, task.id);
      this.record(task, state, attempt, result);
      if (result && result.status !== 'awaiting_user_execution') this.capturePerformance(task, attempt, result);
      return true;
    });
    if (changed) this.publish(task.sessionId);
    return changed;
  }

  requestCancellation(sessionId: string, taskId: string): StoredTask {
    const pending = this.transaction(() => {
      const item = this.getTask(sessionId, taskId);
      if (!item) throw new Error('Task not found in session.');
      if (!active.has(item.state)) return item;
      this.db.prepare('UPDATE tasks SET cancel_requested = 1 WHERE id = ?').run(taskId);
      let ownerAlive = true;
      try { process.kill(item.owner, 0); } catch (error) { ownerAlive = (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
      if (item.state === 'running' && ownerAlive) return { ...item, cancellationRequested: true };
      const result = makeResult(taskId, item.task.target, {
        status: 'cancelled', summary: 'Local handover cancelled.', errorCategory: 'cancelled',
      });
      this.db.prepare('UPDATE tasks SET state = ?, result = ? WHERE id = ?').run('cancelled', JSON.stringify(result), taskId);
      this.record(item.task, 'cancelled', item.attempt, result);
      this.capturePerformance(item.task, item.attempt, result);
      return { ...item, state: 'cancelled' as const, cancellationRequested: true, result };
    });
    this.publish(sessionId);
    return pending;
  }

  recordCalculatorCheck(task: AgentTask, check: NonNullable<ExecutionEvent['check']>, durationMs: number, exitCode: number | null): void {
    this.transaction(() => {
      const record = this.getTask(task.sessionId, task.id);
      if (record?.state !== 'completed') throw new Error('Calculator verification requires a completed task.');
      const event: ExecutionEvent = {
        timestamp: new Date().toISOString(), sessionId: task.sessionId, taskId: task.id,
        provider: task.target, state: record.state, attempt: record.attempt,
        durationMs, exitCode, errorCategory: check.status === 'passed' ? null : 'process', check,
      };
      this.db.prepare('INSERT INTO events (session_id, event) VALUES (?, ?)').run(task.sessionId, JSON.stringify(event));
      this.mergePerformance(task.id, record.attempt, {
        acceptance: check.status, validationMs: durationMs,
      });
    });
    this.publish(task.sessionId);
  }

  private record(task: AgentTask, state: TaskState, attempt: number, result: AgentResult | null): void {
    const event: ExecutionEvent = {
      timestamp: new Date().toISOString(), sessionId: task.sessionId, taskId: task.id, provider: task.target,
      state, attempt, durationMs: result?.durationMs ?? null, exitCode: result?.exitCode ?? null,
      errorCategory: result?.errorCategory ?? null,
    };
    this.db.prepare('INSERT INTO events (session_id, event) VALUES (?, ?)').run(task.sessionId, JSON.stringify(event));
  }

  private capturePerformance(task: AgentTask, attempt: number, result: AgentResult): void {
    const row = this.db.prepare('SELECT data FROM performance_context WHERE task_id = ?').get(task.id);
    const context = row ? PerformanceContext.parse(JSON.parse(String(row.data))) : { kind: 'unknown' as const };
    const events = this.db.prepare("SELECT event FROM events WHERE session_id = ? AND json_extract(event, '$.taskId') = ? ORDER BY sequence")
      .all(task.sessionId, task.id).map((event) => JSON.parse(String(event.event)) as ExecutionEvent);
    this.savePerformance(taskObservation(task, result, attempt, context, events, events.at(-1)?.timestamp ?? new Date().toISOString()));
  }

  addPerformanceBaseline(taskId: string, snapshot: NonNullable<PerformanceContext['baseline']>): void {
    this.transaction(() => {
      const row = this.db.prepare('SELECT data FROM performance_context WHERE task_id = ?').get(taskId);
      if (!row) return;
      const context = PerformanceContext.parse(JSON.parse(String(row.data)));
      if (!context.baseline) this.db.prepare('UPDATE performance_context SET data = ? WHERE task_id = ?')
        .run(JSON.stringify({ ...context, baseline: snapshot }), taskId);
    });
  }

  private savePerformance(observation: PerformanceObservation): void {
    const checked = PerformanceObservation.parse(observation);
    this.db.prepare(`
      INSERT INTO performance_observations (task_id, attempt, kind, ended_at, data) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(task_id, attempt) DO UPDATE SET ended_at = excluded.ended_at, data = excluded.data
    `).run(checked.taskId, checked.attempt, checked.kind, checked.endedAt, JSON.stringify(checked));
  }

  recordLocalPerformance(observation: PerformanceObservation): void {
    this.transaction(() => {
      const row = this.db.prepare('SELECT 1 FROM performance_observations WHERE task_id = ? AND attempt = ?')
        .get(observation.taskId, observation.attempt);
      if (!row) this.savePerformance(observation);
    });
  }

  private mergePerformance(taskId: string, attempt: number, patch: Partial<PerformanceObservation>): PerformanceObservation | null {
    const row = this.db.prepare('SELECT data FROM performance_observations WHERE task_id = ? AND attempt = ?').get(taskId, attempt);
    if (!row) return null;
    const updated = PerformanceObservation.parse({ ...JSON.parse(String(row.data)), ...patch });
    this.savePerformance(updated);
    return updated;
  }

  completePerformance(taskId: string, patch: Pick<Partial<PerformanceObservation>,
    'acceptance' | 'contractViolation' | 'integrationMs' | 'validationMs' | 'after'>): void {
    this.transaction(() => {
      const row = this.db.prepare('SELECT MAX(attempt) AS latest FROM performance_observations WHERE task_id = ?').get(taskId);
      if (typeof row?.latest === 'number') this.mergePerformance(taskId, row.latest, patch);
    });
  }

  samplePerformanceQuota(taskId: string, snapshot: NonNullable<PerformanceObservation['after']>): void {
    this.transaction(() => {
      const row = this.db.prepare('SELECT data FROM performance_observations WHERE task_id = ? ORDER BY attempt DESC LIMIT 1').get(taskId);
      if (!row) return;
      const sample = PerformanceObservation.parse(JSON.parse(String(row.data)));
      const expected = sample.kind === 'real' ? 'provider' : sample.kind === 'mock' ? 'simulated' : null;
      if (!sample.after && expected && snapshot.provenance === expected && snapshot.windows.length > 0
        && sample.billing === 'subscription' && snapshot.provider === sample.provider && snapshot.observedAt >= sample.endedAt) {
        this.mergePerformance(taskId, sample.attempt, { after: snapshot });
      }
    });
  }

  annotateQuota(taskId: string, attempt: number, evidence: Pick<PerformanceObservation,
    'before' | 'after' | 'attribution' | 'settled' | 'resolutionPercent'>) {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT kind, data FROM performance_observations WHERE task_id = ? AND attempt = ?').get(taskId, attempt);
      if (row?.kind !== 'real') throw new Error('Quota annotation requires a recorded real attempt.');
      const observation = PerformanceObservation.parse(JSON.parse(String(row.data)));
      if (observation.billing !== 'subscription' || evidence.before?.provider !== observation.provider || evidence.after?.provider !== observation.provider) {
        throw new Error('Quota annotation must match the subscription provider for the attempt.');
      }
      return this.mergePerformance(taskId, attempt, evidence);
    });
  }

  performanceHistory(limit = 200, kind?: PerformanceObservation['kind']): PerformanceObservation[] {
    // An older database opened read-only still works ahead of its first write migration.
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'performance_observations'").get()) return [];
    const maximum = Math.max(1, Math.min(20_000, Math.trunc(limit) || 200));
    const rows = kind === undefined
      ? this.db.prepare('SELECT data FROM performance_observations ORDER BY ended_at DESC, task_id, attempt DESC LIMIT ?').all(maximum)
      : this.db.prepare('SELECT data FROM performance_observations WHERE kind = ? ORDER BY ended_at DESC, task_id, attempt DESC LIMIT ?').all(kind, maximum);
    return rows.map((row) => PerformanceObservation.parse(JSON.parse(String(row.data))));
  }

  publish(id: string): void {
    this.transaction(() => {
      const snapshot = this.getSession(id);
      if (!snapshot) return;
      const directory = this.sessionDirectory(id);
      for (const item of [directory, path.join(directory, 'results')]) safeDirectory(item);
      const { events, ...tasks } = snapshot;
      const eventText = events.map((event) => JSON.stringify(event) + '\n').join('');
      writeAtomicSync(path.join(directory, 'events.jsonl'), eventText);
      writeAtomicSync(path.join(this.root, 'logs', id + '.jsonl'), eventText);
      writeAtomicSync(path.join(directory, 'tasks.json'), JSON.stringify(tasks, null, 2) + '\n');
      const references = snapshot.tasks.map(({ task }) => '- ' + task.id + ' ([requirements](packages/' + task.id + '/requirements.md))');
      writeAtomicSync(path.join(directory, 'requirements.md'), '# Session requirements\n\n' + references.join('\n') + '\n');
      const handovers = snapshot.tasks.map(({ task, state }) => '- ' + task.id + ' · ' + state + ' ([handover](packages/' + task.id + '/handover.md))');
      writeAtomicSync(path.join(directory, 'handover.md'), '# Session handovers\n\n' + handovers.join('\n') + '\n');
      for (const { task, result } of snapshot.tasks) {
        if (result) writeAtomicSync(path.join(directory, 'results', task.id + '.json'), JSON.stringify(result, null, 2) + '\n');
      }
    });
  }
}
