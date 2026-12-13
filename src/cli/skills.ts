import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { AgentAdapter } from '../adapters/base-adapter.js';
import { claudeConfigDirectory } from '../adapters/claude-statusline-store.js';
import { checkOrchestratorContext } from '../security/permission-manager.js';
import { isMissing } from '../security/paths.js';
import { readBounded, readJson, writeAtomic } from '../utils/files.js';
import { flags, strings } from './args.js';
import { WorkerProtocol } from '../protocols/task.js';

const name = 'modelmesh-delegate';
const Provider = z.enum(['codex', 'claude']);
type Provider = z.infer<typeof Provider>;
const Scope = z.enum(['project', 'user']);
const Command = z.enum(['status', 'install', 'update', 'repair', 'uninstall']);
const Receipt = z.strictObject({
  provider: Provider, version: z.string(), runtime: z.string(), sourceHash: z.string(),
  digest: z.string(), protocol: z.number().int().optional(),
});
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const root = fileURLToPath(new URL('../../', import.meta.url));

interface Locations { home: string; claude: string; cwd: string; packageRoot: string; launcher?: string }
const defaults = (): Locations => ({
  home: os.homedir(), claude: claudeConfigDirectory(), cwd: process.cwd(), packageRoot: root,
  launcher: process.env.MODELMESH_SHARED_RUNTIME,
});

async function fileInfo(filename: string) {
  try { return await lstat(filename); }
  catch (error) { if (!isMissing(error)) throw error; }
}

async function assertDirectories(directory: string) {
  const parent = path.dirname(directory);
  if (directory !== parent) await assertDirectories(parent);
  const info = await fileInfo(directory);
  if (info && (!info.isDirectory() || info.isSymbolicLink())) throw new Error('The skill location contains a link or non-directory: ' + directory);
}

async function installed(file: string, provider: Provider) {
  const info = await fileInfo(file);
  if (!info) return { status: 'missing' } as const;
  if (!info.isFile() || info.nlink !== 1 || info.isSymbolicLink()) return { status: 'unmanaged' } as const;
  const current = (await readBounded(file, 65_536)).toString('utf8');
  const match = /\n<!-- ModelMesh installation ([^\r\n]+) -->\n$/.exec(current);
  if (!match) return { status: 'unmanaged' } as const;
  let metadata: unknown;
  try { metadata = JSON.parse(Buffer.from(match[1]!, 'base64url').toString('utf8')); }
  catch { return { status: 'modified' } as const; }
  const receipt = Receipt.safeParse(metadata);
  if (!receipt.success || receipt.data.provider !== provider || receipt.data.digest !== digest(current.slice(0, match.index))) {
    return { status: 'modified' } as const;
  }
  const runtime = await fileInfo(receipt.data.runtime);
  return { status: 'installed', receipt: receipt.data, runtimeAvailable: !!runtime?.isFile() } as const;
}

async function manage(provider: Provider, scope: z.infer<typeof Scope>, command: z.infer<typeof Command>, loc: Locations) {
  const base = scope === 'project' ? path.join(loc.cwd, provider === 'codex' ? '.agents' : '.claude')
    : provider === 'codex' ? path.join(loc.home, '.agents') : loc.claude;
  const directory = path.resolve(base, 'skills', name);
  const file = path.join(directory, 'SKILL.md');
  await assertDirectories(directory);
  const current = await installed(file, provider);
  const runtime = loc.launcher ?? path.resolve(loc.packageRoot, 'dist', 'cli', 'index.js');
  const source = path.resolve(loc.packageRoot, 'skills', provider, 'SKILL.md');
  const pkg = z.object({ version: z.string() }).parse(await readJson(path.join(loc.packageRoot, 'package.json')));
  const sourceContent = (await readBounded(source, 65_536)).toString('utf8').trimEnd();
  const sourceHash = digest(sourceContent);
  const info = { provider, scope, directory, file, packagedVersion: pkg.version };
  const upToDate = current.status === 'installed' && current.receipt.sourceHash === sourceHash &&
    current.receipt.runtime === runtime && current.receipt.version === pkg.version && current.runtimeAvailable
    && current.receipt.protocol === WorkerProtocol;
  if (command === 'status') return { ...info, ...current, upToDate,
    compatible: current.status === 'installed' && current.receipt.protocol === WorkerProtocol };
  if (current.status === 'unmanaged' || current.status === 'modified') {
    throw new Error('Preserving an unmanaged or edited skill: ' + file);
  }
  if (command === 'uninstall') {
    if (current.status === 'missing') return { ...info, status: 'missing' };
    await unlink(file);
    // Remove only the empty managed leaf. Extra files and provider settings remain in place.
    if ((await readdir(directory)).length === 0) {
      try { await rmdir(directory); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error; }
    }
    return { ...info, status: 'uninstalled' };
  }
  if (upToDate) return { ...info, ...current, upToDate };
  if (current.status === 'installed' && command === 'install') throw new Error('Run skills update to replace the installed version: ' + file);
  if (current.status === 'missing' && command === 'update') throw new Error('Run skills install first: ' + file);
  if (!(await fileInfo(runtime))?.isFile()) throw new Error('Build or install the ModelMesh runtime before installing the skills.');
  const heading = '## Shared runtime';
  const runtimeText = 'The installed ModelMesh CLI entry point is ' + JSON.stringify(runtime.replaceAll(path.sep, '/')) +
    '. Run it as an argument to Node.js from the project directory, quoting the path for the active shell. ' +
    'Substitute that command wherever this skill says modelmesh. Use the same project directory for each call.';
  if (!sourceContent.includes(heading)) throw new Error('The bundled skill lacks runtime instructions.');
  const referencePath = path.resolve(loc.packageRoot, 'docs', 'SKILL_WORKFLOW.md');
  const reference = loc.launcher
    ? 'Run the runtime command `skill-reference` to read the installed shared reference.'
    : 'The shared workflow reference is ' + JSON.stringify(referencePath.replaceAll(path.sep, '/')) + '.';
  const body = sourceContent.replace(heading, heading + '\n\n' + runtimeText)
    .replace(/For detailed workflows, load the \[shared workflow reference\]\(references\/WORKFLOW.md\) when needed\./, reference);
  const receipt: z.infer<typeof Receipt> = { provider, version: pkg.version, runtime, sourceHash, digest: digest(body), protocol: WorkerProtocol };
  const content = body + '\n<!-- ModelMesh installation ' + Buffer.from(JSON.stringify(receipt)).toString('base64url') + ' -->\n';
  if (current.status === 'missing') {
    // Preserve pre-existing directories unless they are empty. An exclusive file creation guards concurrent installs.
    await mkdir(directory, { recursive: true });
    await assertDirectories(directory);
    if ((await readdir(directory)).length) throw new Error('Preserving an unmanaged skill directory: ' + directory);
    await writeFile(file, content, { flag: 'wx', mode: 0o600 });
  } else {
    await writeAtomic(file, content);
  }
  return { ...info, ...await installed(file, provider), upToDate: true };
}

export async function skillsCommand(args: string[], adapters: AgentAdapter[], locations = defaults()) {
  const [action, ...rest] = args;
  const command = Command.parse(action);
  const values = flags(rest, { ...strings('provider', 'scope'), 'approve-user': { type: 'boolean' } });
  const scope = Scope.parse(values.scope ?? 'project');
  if (command !== 'status') {
    if (scope === 'user' && values['approve-user'] !== true) throw new Error('User-level skill changes require --approve-user.');
    await checkOrchestratorContext(locations.cwd);
  }
  const providers = values.provider === 'both' || values.provider === undefined ? Provider.options : [Provider.parse(values.provider)];
  const skills = [];
  for (const provider of providers) {
    const detection = await adapters.find((item) => item.id === provider)?.detect();
    try { skills.push({ ...await manage(provider, scope, command, locations), detection }); }
    catch (error) {
      if (providers.length === 1) throw error;
      skills.push({ provider, detection, status: 'blocked', reason: error instanceof Error ? error.message : 'Skill operation failed.' });
    }
  }
  return { scope, skills };
}
