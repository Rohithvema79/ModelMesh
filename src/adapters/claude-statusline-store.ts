import { lstat, mkdir } from 'node:fs/promises';
import { lstatSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { QuotaSnapshot, unknownQuota } from '../protocols/agent-state.js';
import type { QuotaSnapshot as Snapshot } from '../protocols/agent-state.js';
import { isMissing } from '../security/paths.js';
import { readJson, writeAtomicSync } from '../utils/files.js';
import { parseClaudeQuota } from './quota-telemetry.js';
import { quotaForDisplay } from '../protocols/quota-observation.js';

const source = 'Claude Code status line (cached)';
const fileSchema = z.strictObject({
  version: z.literal(1), snapshot: QuotaSnapshot.refine((value) => value.provider === 'claude'),
  contextWorkspace: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
type Cache = z.infer<typeof fileSchema>;
const locationSchema = z.object({
  cwd: z.string().optional(),
  workspace: z.object({ project_dir: z.string().optional(), current_dir: z.string().optional() }).optional(),
});

function stageDigest(directory: string | undefined): string | undefined {
  if (!directory || !path.isAbsolute(directory)) return undefined;
  const resolved = path.resolve(directory);
  if (path.basename(resolved) !== 'workspace' || !/^modelmesh-worker-[a-z0-9]+$/i.test(path.basename(path.dirname(resolved)))) return undefined;
  return createHash('sha256').update(process.platform === 'win32' ? resolved.toLowerCase() : resolved).digest('hex');
}

export function claudeConfigDirectory(): string {
  return path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
}

export function statusLineCache(directory = claudeConfigDirectory()): string {
  return path.join(directory, 'modelmesh', 'telemetry.json');
}

async function ensureCacheDirectory(file: string): Promise<void> {
  const directory = path.dirname(file);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('The ModelMesh telemetry directory must be a local directory.');
}

async function readCache(file: string): Promise<Cache | null> {
  try {
    const parsed = fileSchema.safeParse(await readJson(file));
    if (parsed.success) return parsed.data;
  } catch (error) {
    if (isMissing(error)) return null;
  }
  return null;
}

export async function readClaudeQuotaObservation(file = statusLineCache()): Promise<Snapshot> {
  return (await readCache(file))?.snapshot ?? unknownQuota('claude', 'No official Claude status-line observation in the local cache');
}

export async function readClaudeStatusLine(file = statusLineCache(), at = new Date()): Promise<Snapshot> {
  return quotaForDisplay(await readClaudeQuotaObservation(file), at);
}

export async function readClaudeContextForStage(workspace: string, from: string, until: string, file = statusLineCache()) {
  const digest = stageDigest(workspace);
  const cached = digest ? await readCache(file) : null;
  const context = cached?.snapshot.contextWindow;
  if (!context || cached?.contextWorkspace !== digest || cached.snapshot.provenance !== 'provider') return undefined;
  const at = Date.parse(context.observedAt);
  return at >= Date.parse(from) && at <= Date.parse(until) ? context : undefined;
}

export async function recordClaudeStatusLine(input: unknown, file: string, at = new Date()): Promise<Snapshot | null> {
  const observation = parseClaudeQuota(input, at, source);
  const incoming: Snapshot = {
    ...observation, provenance: 'provider',
    windows: observation.windows.map((window) => ({ ...window, confidence: 'verified' })),
  };
  if (!incoming.windows.length && !incoming.contextWindow) return null;
  await ensureCacheDirectory(file);
  // Serialize the read/merge/write across independent native status-line callbacks.
  const lockFile = file + '.lock.sqlite';
  for (const candidate of [lockFile, lockFile + '-journal', file]) checkRegularFile(candidate);
  const lock = new DatabaseSync(lockFile);
  try {
    lock.exec('PRAGMA busy_timeout = 1000; BEGIN IMMEDIATE;');
    const previous = cachedUnderLock(file);
    const result = mergeObservation(incoming, previous?.snapshot ?? null);
    const location = locationSchema.safeParse(input).data;
    const contextWorkspace = result.contextWindow === incoming.contextWindow && result.contextWindow
      ? stageDigest(location?.workspace?.project_dir ?? location?.workspace?.current_dir ?? location?.cwd)
      : previous?.contextWorkspace;
    writeAtomicSync(file, JSON.stringify({ version: 1, snapshot: result, contextWorkspace }, null, 2) + '\n');
    lock.exec('COMMIT;');
    return result;
  } finally {
    lock.close();
  }
}

function checkRegularFile(file: string): boolean {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > 128_000) throw new Error('Unsafe telemetry file.');
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

function cachedUnderLock(file: string): Cache | null {
  if (!checkRegularFile(file)) return null;
  try {
    const result = fileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return result.success ? result.data : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function mergeObservation(incoming: Snapshot, previous: Snapshot | null): Snapshot {
  const current = incoming.contextWindow;
  const responseObserved = (current?.totalInputTokens ?? 0) > 0 || (current?.totalOutputTokens ?? 0) > 0
    || Object.values(current?.currentUsage ?? {}).some((count) => count !== null && count > 0);
  const useIncoming = (incoming.windows.length > 0 || responseObserved) && (!previous || previous.observedAt <= incoming.observedAt);
  // Keep the old measurement at startup. A new response without windows supersedes it.
  const quota = useIncoming || !previous ? incoming : previous;
  const priorContext = previous?.contextWindow;
  const meaningful = current && (current.usedPercent !== null || current.currentUsage !== null || current.remainingPercent !== null);
  const contextWindow = current && (!priorContext || (meaningful && current.observedAt >= priorContext.observedAt))
    ? current : priorContext;
  return { ...quota, ...(contextWindow ? { contextWindow } : {}) };
}
