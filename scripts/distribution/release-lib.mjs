import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, writeFile, rename, unlink, mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const protocol = 1;
export const policy = 'subscription-only';
export const providers = ['codex', 'claude'];
export const platforms = ['win32', 'linux', 'darwin'];
export const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
export const digest = (value) => createHash('sha256').update(value).digest('hex');

export function assertPlatform() {
  if (!platforms.includes(process.platform) || Number(process.versions.node.split('.')[0]) < 24) {
    throw new Error('ModelMesh requires Node.js 24+ on Windows, Linux, or macOS.');
  }
}

export function defaultRoot() {
  const env = process.env;
  const folder = process.platform === 'win32' ? (env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'))
    : process.platform === 'darwin' ? path.join(homedir(), 'Library', 'Application Support')
      : (env.XDG_DATA_HOME || path.join(homedir(), '.local', 'share'));
  return path.resolve(folder, 'ModelMesh');
}

export async function info(file) {
  try { return await lstat(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export async function checkedDirectory(directory, create = false) {
  const entry = await info(directory);
  if (!entry) {
    if (!create) throw new Error('Directory is missing: ' + directory);
    await checkedDirectory(path.dirname(directory), true);
    await mkdir(directory, { mode: 0o700 }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
    return checkedDirectory(directory);
  }
  if (!entry.isDirectory() || entry.isSymbolicLink() || path.relative(directory, await realpath(directory))) {
    throw new Error('Use a canonical directory without symlinks or junctions: ' + directory);
  }
}

export async function regular(file, limit = 40_000_000) {
  await checkedDirectory(path.dirname(file));
  const entry = await info(file);
  if (!entry?.isFile() || entry.nlink !== 1 || entry.size > limit) {
    throw new Error('Expected a bounded regular file: ' + file);
  }
  const bytes = await readFile(file);
  if (bytes.length !== entry.size) throw new Error('File changed while reading: ' + file);
  return bytes;
}

export async function json(file) {
  return JSON.parse(await regular(file, 256_000));
}

export async function atomic(file, value) {
  const previous = await info(file);
  if (previous && (!previous.isFile() || previous.nlink !== 1)) throw new Error('Unsafe installation record.');
  const temporary = file + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, value, { flag: 'wx', mode: 0o600 });
  try { await rename(temporary, file); }
  finally { await unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error; }); }
}

export function runNode(args, options = {}) {
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 8_000_000,
    timeout: 180_000, windowsHide: true, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || 'Node command exited with status ' + result.status);
  return result.stdout;
}

export async function npmCommand(args, options) {
  const directory = path.dirname(process.execPath);
  const candidates = [process.env.npm_execpath, path.join(directory, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(directory, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(directory, '..', 'share', 'nodejs', 'npm', 'bin', 'npm-cli.js')];
  for (const candidate of candidates) {
    if (candidate && path.isAbsolute(candidate) && path.basename(candidate) === 'npm-cli.js' && (await info(candidate))?.isFile()) {
      return runNode([candidate, ...args], options);
    }
  }
  if (process.platform === 'win32') throw new Error('Install Node.js with npm from nodejs.org and rerun with the matching node.exe.');
  const result = spawnSync('npm', args, { encoding: 'utf8', timeout: 180_000, ...options });
  if (result.error || result.status !== 0) throw new Error(result.error?.message ?? result.stderr.trim());
  return result.stdout;
}

export async function installation(root) {
  const file = path.join(root, 'installation.json');
  if (!await info(file)) return null;
  const record = await json(file);
  const slot = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (record.format !== 1 || record.protocol !== protocol || record.billing !== policy
    || (record.current !== null && !slot(record.current)) || (record.previous !== null && !slot(record.previous))
    || !Array.isArray(record.versions) || !record.versions.every(slot)
    || [record.current, record.previous].some((value) => value !== null && !record.versions.includes(value))
    || !Array.isArray(record.skills) || record.skills.some((item) => !providers.includes(item))
    || (record.scope !== 'user' && record.scope !== 'project') || (record.scope === 'project' && !path.isAbsolute(record.project))) {
    throw new Error('A supported ModelMesh installation record is required.');
  }
  return record;
}

export function runtimeEntry(root, slot) {
  return path.join(root, 'versions', slot, 'node_modules', 'modelmesh', 'dist', 'cli', 'index.js');
}

export async function lease(file) {
  const entry = await info(file);
  if (!entry) return false;
  const pid = Number(await regular(file, 32));
  if (!Number.isSafeInteger(pid) || pid < 1) return true; // Publication may still be in progress.
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if (error.code !== 'ESRCH') return true;
    await unlink(file).catch((failure) => { if (failure.code !== 'ENOENT') throw failure; });
    return false;
  }
}

export async function holdLease(file) {
  await writeFile(file, String(process.pid) + '\n', { flag: 'wx', mode: 0o600 });
  return () => unlink(file);
}

export async function verifyRelease(root) {
  const manifest = await json(path.join(root, 'release-manifest.json'));
  const entries = manifest.artifacts;
  if (manifest.format !== 1 || manifest.status !== 'local-prerelease' || manifest.billing !== policy
    || manifest.execution?.minimumEligibleSubscriptions !== 2 || manifest.execution?.singleAgentRequiresConsent !== true
    || manifest.execution?.automaticApiFallback !== false
    || manifest.protocol !== protocol || !semver.test(manifest.version) || !Array.isArray(entries)
    || new Set(entries.map((entry) => entry.file.toLowerCase())).size !== entries.length
    || entries.filter((entry) => entry.kind === 'runtime').length !== 1
    || !providers.every((provider) => entries.filter((entry) => entry.kind === 'skill' && entry.provider === provider
      && entry.protocol === protocol && entry.runtimeVersion === manifest.version && /^[a-f0-9]{64}$/.test(entry.sourceSha256)).length === 1)) {
    throw new Error('Release manifest format, subscription policy, or skill/runtime compatibility is invalid.');
  }
  const files = new Map();
  for (const entry of entries) {
    if (typeof entry.file !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(entry.file)
      || entry.file.split('/').some((part) => !part || part === '.' || part === '..')
      || !/^[a-f0-9]{64}$/.test(entry.sha256) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 1) {
      throw new Error('Invalid artifact reference in release manifest.');
    }
    files.set(entry.file, (await verifiedArtifact(root, entry)));
  }
  if (files.get('VERSION')?.toString('utf8').trim() !== manifest.version
    || !files.has('installers/modelmesh.mjs') || !files.has('installers/release-lib.mjs')) {
    throw new Error('Release artifacts are incomplete.');
  }
  return { manifest, files };
}

async function verifiedArtifact(root, entry) {
  const bytes = await regular(path.join(root, entry.file));
  if (bytes.length !== entry.bytes || digest(bytes) !== entry.sha256) throw new Error('Artifact checksum mismatch: ' + entry.file);
  return bytes;
}
