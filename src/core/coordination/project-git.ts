import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Commit } from '../../protocols/project.js';
import type { ProjectPlan } from '../../protocols/project.js';
import { checkedRoot, checkFile, isMissing, isWorkspacePath } from '../../security/paths.js';
import { containsSensitiveText } from '../../security/secret-redactor.js';
import { findExecutable, providerEnvironment } from '../../utils/platform.js';
import { readBounded } from '../../utils/files.js';
import { runProcess } from '../process/process-runner.js';

const limit = 256_000;
const copyMode = { mode: 0o600 } as const;
export async function git(cwd: string, args: string[]): Promise<string> {
  const executable = await findExecutable('git');
  if (!executable) throw new Error('Git is required for project isolation.');
  const env = { ...providerEnvironment(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' };
  const attempt = await runProcess(executable.file, [
    ...executable.prefix, '--literal-pathspecs', '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
    '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=ModelMesh', '-c', 'user.email=modelmesh@localhost', ...args,
  ], { cwd, env, timeoutMs: 20_000, maxOutputBytes: limit * 2 });
  if (attempt.reason !== 'exited' || attempt.exitCode !== 0) throw new Error('Git ' + args[0] + ' failed (' + attempt.reason + ', exit ' + attempt.exitCode + ').');
  return attempt.stdout;
}

export async function commit(cwd: string, message: string): Promise<string> {
  await git(cwd, ['commit', '--allow-empty', '-m', message]);
  return head(cwd);
}

export async function head(cwd: string): Promise<string> {
  return Commit.parse((await git(cwd, ['rev-parse', 'HEAD'])).trim());
}

export async function checkpoint(cwd: string, message: string): Promise<string> {
  await git(cwd, ['add', '--all']);
  return commit(cwd, message);
}

export async function initializeWorkspace(plan: ProjectPlan, cwd: string) {
  const source = await checkedRoot(path.resolve(cwd, plan.workspace));
  const gitRoot = await realpath((await git(source, ['rev-parse', '--show-toplevel'])).trim());
  if (path.relative(source, gitRoot)) throw new Error('Project workspace must be the Git checkout root.');
  await git(source, ['cat-file', '-e', plan.baseCommit + '^{commit}']);
  const directory = await mkdtemp(path.join(await realpath(os.tmpdir()), 'modelmesh-project-'));
  const workspace = path.join(directory, 'integration');
  await mkdir(workspace);
  const paths = new Set([...plan.baseFiles, ...plan.checks, ...plan.tasks.flatMap((task) => [
    ...task.relevantFiles, ...task.allowedPaths, ...task.checks,
  ])]);
  for (const name of paths) {
    const info = await git(source, ['ls-tree', '-z', plan.baseCommit, '--', name]);
    if (!info) continue;
    if (!/^100(?:644|755) blob [a-f0-9]+\t/.test(info)) throw new Error('Base path must be a tracked regular file: ' + name);
    const content = await git(source, ['show', plan.baseCommit + ':' + name]);
    if (Buffer.byteLength(content) > limit || content.includes('\0') || content.includes('\ufffd') || containsSensitiveText(content)) {
      throw new Error('Base file is binary, sensitive, or exceeds its size limit: ' + name);
    }
    await writeManaged(workspace, name, content);
  }
  await git(workspace, ['init', '--template=', '-b', 'modelmesh-integration']);
  await mkdir(path.join(workspace, '.git', 'info'), { recursive: true });
  await writeFile(path.join(workspace, '.git', 'info', 'exclude'), '/node_modules\n', copyMode);
  const base = await checkpoint(workspace, 'ModelMesh isolated base ' + plan.baseCommit);
  return { source, workspace, base, checkpoint: base };
}

export async function writeManaged(workspace: string, name: string, content: string | Buffer): Promise<void> {
  const existing = await checkFile(workspace, name);
  const file = existing ?? path.join(workspace, name);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, content, existing ? copyMode : { ...copyMode, flag: 'wx' });
}

export async function fileHash(workspace: string, name: string): Promise<string | null> {
  const file = await checkFile(workspace, name);
  return file ? createHash('sha256').update(await readBounded(file, limit)).digest('hex') : null;
}

export async function readOwnedChange(workspace: string, name: string): Promise<Buffer> {
  const file = await checkFile(workspace, name);
  if (!file) throw new Error('Missing worker output ' + name + '.');
  const bytes = await readBounded(file, limit);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0') || containsSensitiveText(text)) throw new Error('Rejected sensitive or non-text output ' + name + '.');
  return bytes;
}

export async function assertClean(workspace: string, expected: string) {
  if (await head(workspace) !== expected || (await git(workspace, ['status', '--short', '--untracked-files=all'])).trim()) {
    throw new Error('Integration workspace changed outside ModelMesh. Preserve the changes and restore or review the workspace before continuing.');
  }
}

export async function candidateWorkspace(workspace: string, at: string): Promise<string> {
  const candidate = await mkdtemp(path.join(path.dirname(workspace), 'candidate-'));
  await git(workspace, ['worktree', 'add', '--detach', candidate, at]);
  return candidate;
}

export async function linkDemoToolchain(workspace: string, tools: string) {
  const directory = await checkedRoot(tools);
  const destination = path.join(workspace, 'node_modules');
  try {
    if (await realpath(destination) !== directory) throw new Error('A different toolchain is present in the isolated workspace.');
  } catch (error) {
    if (!isMissing(error)) throw error;
    await symlink(directory, destination, process.platform === 'win32' ? 'junction' : 'dir');
  }
}

export async function cleanupCandidates(workspace: string): Promise<{ removed: string[]; retained: string[] }> {
  const entries = (await git(workspace, ['worktree', 'list', '--porcelain', '-z'])).split('\0');
  const parent = path.dirname(workspace);
  const result = { removed: [] as string[], retained: [] as string[] };
  for (const entry of entries) {
    if (!entry.startsWith('worktree ')) continue;
    const target = path.resolve(entry.slice('worktree '.length));
    if (path.relative(parent, path.dirname(target)) || !/^candidate-[a-z0-9]+$/i.test(path.basename(target))) continue;
    const item = await lstat(target).catch(() => null);
    if (!item?.isDirectory() || item.isSymbolicLink()) { result.retained.push(target); continue; }
    try {
      const dirty = (await git(target, ['status', '--short', '--untracked-files=all', '--ignored'])).trim();
      if (dirty) { result.retained.push(target); continue; }
      await git(workspace, ['worktree', 'remove', target]);
      result.removed.push(target);
    } catch {
      result.retained.push(target);
    }
  }
  return result;
}

export function validationScript(name: string): string {
  if (!isWorkspacePath(name) || !name.endsWith('.mjs')) throw new Error('Validation scripts must be owned .mjs files.');
  return name;
}
