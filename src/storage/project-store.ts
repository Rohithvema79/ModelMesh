import { mkdir, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { Identifier } from '../protocols/task.js';
import { QuotaSnapshot } from '../protocols/agent-state.js';
import { Commit, ContractChangeSchema, ProjectPlanSchema, ProjectTaskStatus } from '../protocols/project.js';
import { ContractRevision } from '../core/coordination/contracts.js';
import { isMissing } from '../security/paths.js';
import { redact } from '../security/secret-redactor.js';
import { Count, ForecastWindow, Time } from '../protocols/performance.js';
import { readJson, writeAtomicSync } from '../utils/files.js';

export const Reservation = z.strictObject({
  provider: Identifier, windows: z.array(z.strictObject({
    periodMinutes: z.union([z.literal(300), z.literal(10080)]), resetsAt: z.iso.datetime(), percent: z.number().nonnegative(),
  })),
});
export type Reservation = z.infer<typeof Reservation>;

export const Attempt = z.strictObject({
  id: Identifier, sessionId: Identifier, provider: Identifier, startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().optional(), stage: z.string().optional(), handover: z.string().optional(),
  fileBaselines: z.record(z.string(), z.string().nullable()),
  dispatchCheckpoint: Commit,
  contractHashes: z.record(z.string(), z.string()), contractVersion: z.number().int().positive(),
  reservation: Reservation.optional(), released: z.boolean().optional(),
  outcome: z.string().optional(), summary: z.string().optional(),
  changes: z.array(z.string()).optional(), proposedCommit: Commit.optional(), proposedFrom: Commit.optional(),
  candidate: z.string().optional(),
  forecast: z.array(ForecastWindow).max(2).optional(), planningMs: Time.optional(),
  routing: z.strictObject({
    strategy: z.enum(['origin-only', 'multi-agent', 'single-agent']),
    originEstimateMinutes: Time, multiEstimateMinutes: Time,
    originBlockedTasks: z.number().int().nonnegative(), multiBlockedTasks: z.number().int().nonnegative(),
    candidates: z.array(z.strictObject({ provider: Identifier, eligible: z.boolean(), reasons: z.array(z.string()),
      contextCapacityTokens: Count.nullable().optional(), requiredContextTokens: Count.optional() })),
  }).optional(),
  integrationMs: Time.optional(), validationMs: Time.optional(),
  executionMode: z.enum(['native-local', 'user-mediated', 'mock', 'local']).optional(),
});
export type Attempt = z.infer<typeof Attempt>;

const TaskRecord = z.strictObject({
  state: ProjectTaskStatus, assignedAgent: Identifier.nullable(), reasons: z.array(z.string()), attempts: z.array(Attempt),
});
const Event = z.strictObject({
  timestamp: z.iso.datetime(), type: z.string(), taskId: Identifier.optional(),
  message: z.string().optional(), details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});
type Event = z.infer<typeof Event>;

const Change = ContractChangeSchema.extend({
  compatibility: z.enum(['potentially-breaking', 'additive-paths']),
  requiresBreakingApproval: z.boolean(),
  status: z.enum(['pending', 'approved', 'rejected']),
  submittedAt: z.iso.datetime(),
});
const State = z.strictObject({
  format: z.literal(1), plan: ProjectPlanSchema, status: z.enum(['planned', 'running', 'paused', 'completed', 'failed', 'cancelled']),
  template: z.literal('stock-observation').optional(),
  createdAt: z.iso.datetime(), endedAt: z.iso.datetime().optional(),
  workspace: z.string(), source: z.string(), base: Commit, checkpoint: Commit,
  authority: z.array(ContractRevision).min(1), changes: z.array(Change),
  tasks: z.record(Identifier, TaskRecord), events: z.array(Event), observations: z.array(QuotaSnapshot),
  quotaSamples: z.array(z.object({ at: z.iso.datetime(), snapshots: z.array(QuotaSnapshot) })).optional(),
  contractCheckpoint: z.object({ changeId: Identifier, from: Commit, proposed: Commit, revision: ContractRevision }).optional(),
  allocation: z.unknown().optional(),
  validatedCheckpoint: Commit.optional(),
});
export type ProjectState = z.infer<typeof State>;

async function safeDirectory(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || path.relative(directory, await realpath(directory))) throw new Error('Unsafe project state directory.');
}

export class ProjectStore {
  readonly directory: string;
  private readonly file: string;
  private readonly cancelFile: string;

  constructor(stateRoot: string, id: string) {
    this.directory = path.join(path.resolve(stateRoot), 'projects', Identifier.parse(id));
    this.file = path.join(this.directory, 'state.json');
    this.cancelFile = path.join(this.directory, 'cancel.json');
  }

  async load(): Promise<ProjectState> {
    if (path.relative(this.directory, await realpath(this.directory))) throw new Error('Unsafe project state directory.');
    return State.parse(await readJson(this.file, 24_000_000));
  }

  save(state: ProjectState) {
    writeAtomicSync(this.file, JSON.stringify(state, null, 2) + '\n');
  }

  async locked<T>(fn: () => Promise<T>): Promise<T> {
    await safeDirectory(this.directory);
    const file = path.join(this.directory, 'lease.sqlite');
    for (const candidate of [file, file + '-journal']) {
      const info = await lstat(candidate).catch((error) => { if (!isMissing(error)) throw error; return null; });
      if (info && (!info.isFile() || info.nlink !== 1)) throw new Error('Unsafe project lease file.');
    }
    const connection = new DatabaseSync(file);
    try {
      try { connection.exec('BEGIN IMMEDIATE'); }
      catch { throw new Error('Another process is updating this project. Use project status or project cancel.'); }
      const result = await fn();
      connection.exec('COMMIT');
      return result;
    } finally {
      connection.close();
    }
  }

  async ensureNew() {
    try {
      await lstat(this.file);
      throw new Error('This project ID already exists.');
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  async cancel() {
    const state = await this.load();
    if (state.status === 'completed' || state.status === 'cancelled') return false;
    writeAtomicSync(this.cancelFile, JSON.stringify({ timestamp: new Date().toISOString() }) + '\n');
    return true;
  }

  async cancellationRequested() {
    try {
      const item = await lstat(this.cancelFile);
      if (!item.isFile() || item.nlink !== 1) throw new Error('Unsafe cancellation marker.');
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }
}

export function event(state: ProjectState, type: string, taskId?: string, message?: string, details?: Event['details']) {
  state.events.push({ timestamp: new Date().toISOString(), type, taskId, message: message ? redact(message).slice(0, 4000) : undefined, details });
}
