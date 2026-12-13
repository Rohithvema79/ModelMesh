import { copyFile, readdir, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { atomic, checkedDirectory, digest, info, installation, json, policy, protocol, providers, regular, runtimeEntry, semver } from './release-lib.mjs';

const skillName = 'modelmesh-delegate';
const sha = /^[a-f0-9]{64}$/;
// Normalized source fingerprints from the Phase 5 user installs, before protocol
// receipts and the shared release launcher were introduced.
const phase5 = {
  codex: '3b7cc46e4ddfff31cb1f49810b3c692b3d8c563b8974a150251b2f53d877a6a8',
  claude: 'c10334710439ada3bb16a053fcdfcfe72a2912b5aff85144fdb48a50dbc1af20',
};
const samePath = (left, right) => typeof left === 'string' && typeof right === 'string' && path.relative(left, right) === '';
const display = (provider) => provider === 'codex' ? 'Codex' : 'Claude Code';

export function providerConfig(provider) {
  return path.resolve(provider === 'claude' ? process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude')
    : process.env.CODEX_HOME || path.join(homedir(), '.codex'));
}

function skillFile(provider, project) {
  const base = project ? path.join(project, provider === 'codex' ? '.agents' : '.claude')
    : provider === 'codex' ? path.join(homedir(), '.agents') : providerConfig(provider);
  return path.join(base, 'skills', skillName, 'SKILL.md');
}

async function checkAncestors(directory) {
  const entry = await info(directory);
  if (entry) { await checkedDirectory(directory); return; }
  const parent = path.dirname(directory);
  if (parent !== directory) await checkAncestors(parent);
}

async function image(file, limit = 65_536) {
  await checkAncestors(path.dirname(file));
  return await info(file) ? regular(file, limit) : null;
}

function readReceipt(bytes, provider) {
  if (!bytes) return null;
  const text = bytes.toString('utf8');
  const match = /\n<!-- ModelMesh installation ([A-Za-z0-9_-]+) -->\n$/.exec(text);
  if (!match || match[0].length > 4096) return null;
  try {
    const receipt = JSON.parse(Buffer.from(match[1], 'base64url'));
    const body = text.slice(0, match.index);
    if (!receipt || receipt.provider !== provider || !semver.test(receipt.version) ||
      typeof receipt.runtime !== 'string' || !path.isAbsolute(receipt.runtime) ||
      !sha.test(receipt.sourceHash) || digest(body) !== receipt.digest) return null;
    return { receipt, body };
  } catch { return null; }
}

function runtimeParagraph(runtime) {
  return 'The installed ModelMesh CLI entry point is ' + JSON.stringify(runtime.replaceAll(path.sep, '/')) +
    '. Run it as an argument to Node.js from the project directory, quoting the path for the active shell. ' +
    'Substitute that command wherever this skill says modelmesh. Use the same project directory for each call.';
}
const templateReference = /For detailed workflows, load the \[shared workflow reference\]\(references\/WORKFLOW.md\) when needed\./;

function expectedSkill(source, runtime, packageRoot, packaged) {
  const heading = '## Shared runtime';
  return source.replace(heading, heading + '\n\n' + runtimeParagraph(runtime))
    .replace(templateReference, packaged ? 'Run the runtime command \`skill-reference\` to read the installed shared reference.'
      : 'The shared workflow reference is ' + JSON.stringify(path.join(packageRoot, 'docs', 'SKILL_WORKFLOW.md').replaceAll(path.sep, '/')) + '.');
}

async function verifyPackageRoot(packageRoot, entry, bundle) {
  const pkg = await json(path.join(packageRoot, 'package.json'));
  if (pkg.name !== 'modelmesh' || !['./dist/cli/index.js', 'dist/cli/index.js'].includes(pkg.bin?.modelmesh) ||
      !semver.test(pkg.version) || !samePath(await realpath(entry), entry) ||
      digest(await regular(entry)) !== bundle.manifest.installation.developmentEntrySha256)
    throw new Error('The previous ModelMesh runtime does not match this release’s verified entry point.');
  return pkg;
}

async function classify(item, parsed, record, targetRoot, bundle) {
  const { receipt, body } = parsed;
  const localLauncher = path.join(targetRoot, 'modelmesh.mjs');
  if (samePath(receipt.runtime, localLauncher)) {
    if (!record?.current || !record.skills.includes(item.provider) || receipt.protocol !== protocol)
      throw new Error('This receipt names the target launcher, but its ownership is missing from the active installation record.');
    return { kind: 'managed', owner: 'Current packaged installation' };
  }
  if (!bundle?.manifest.installation.developmentEntrySha256)
    throw new Error('This release cannot verify the previous installation.');
  if ((await readdir(path.dirname(item.file))).length !== 1)
    throw new Error('This skill folder contains additional files. Use the previous owner’s skill manager.');

  const runtime = path.normalize(receipt.runtime);
  if (path.basename(runtime) === 'modelmesh.mjs') {
    if (receipt.protocol !== protocol) throw new Error('The packaged skill uses an incompatible protocol.');
    const ownerRoot = path.dirname(runtime);
    const prior = await installation(ownerRoot);
    const sameScope = prior?.scope === record?.scope && (prior.scope !== 'project' || samePath(prior.project, record.project));
    if (!prior?.current || !sameScope || !prior.skills.includes(item.provider) ||
        !bundle.files.get('installers/modelmesh.mjs').equals(await regular(runtime)))
      throw new Error('The previous packaged owner has no matching active record for this skill and scope.');
    const entry = runtimeEntry(ownerRoot, prior.current);
    const packageRoot = path.resolve(path.dirname(entry), '../..');
    const pkg = await verifyPackageRoot(packageRoot, entry, bundle);
    await verifyTemplate(packageRoot, receipt, body, item.provider, bundle, true);
    if (pkg.version !== receipt.version) throw new Error('The packaged runtime and skill versions disagree.');
    return { kind: 'packaged', owner: 'Verified packaged installation', ownerRoot, ownerRecord: prior };
  }

  const packageRoot = path.resolve(path.dirname(runtime), '../..');
  if (!samePath(runtime, path.join(packageRoot, 'dist', 'cli', 'index.js')))
    throw new Error('The receipt points to an unrecognized runtime location.');
  const pkg = await verifyPackageRoot(packageRoot, runtime, bundle);
  if (receipt.version === '0.1.0' && receipt.protocol === undefined) {
    const marker = '## Shared runtime\n\n' + runtimeParagraph(receipt.runtime);
    if (!body.includes(marker) || receipt.sourceHash !== phase5[item.provider] ||
        digest(body.replace(marker, '## Shared runtime')) !== receipt.sourceHash)
      throw new Error('The Phase 5 development skill differs from its known source fingerprint.');
  } else {
    if (receipt.protocol !== protocol || pkg.version !== receipt.version) throw new Error('The development skill uses an incompatible version or protocol.');
    await verifyTemplate(packageRoot, receipt, body, item.provider, bundle, false);
  }
  return { kind: 'development', owner: 'Verified development installation', ownerRoot: packageRoot };
}

async function verifyTemplate(packageRoot, receipt, body, provider, bundle, packaged) {
  const source = (await regular(path.join(packageRoot, 'skills', provider, 'SKILL.md'), 65_536)).toString('utf8').trimEnd();
  const known = bundle.manifest.artifacts.find((entry) => entry.kind === 'skill' && entry.provider === provider);
  if (digest(source) !== known?.sourceTextSha256 || digest(source) !== receipt.sourceHash ||
      expectedSkill(source, receipt.runtime, packageRoot, packaged) !== body)
    throw new Error('The existing skill differs from its verified ModelMesh template.');
}

export async function inspectOwnership(targetRoot, record, bundle) {
  const skills = [];
  for (const provider of providers) {
    const file = skillFile(provider, record.project);
    const item = { provider, file };
    try {
      const folder = await info(path.dirname(file));
      item.directoryExisted = !!folder;
      const bytes = await image(file);
      item.bytes = bytes;
      if (!bytes) {
        if (folder && (await readdir(path.dirname(file))).length)
          throw new Error('The skill directory contains unrelated files.');
        skills.push({ ...item, kind: 'missing', owner: 'Available for installation' });
        continue;
      }
      item.fileSha256 = digest(bytes);
      const parsed = readReceipt(bytes, provider);
      if (!parsed) throw new Error('The file is a third-party, edited, or unverified skill.');
      item.runtime = parsed.receipt.runtime;
      item.version = parsed.receipt.version;
      skills.push({ ...item, ...await classify(item, parsed, record, targetRoot, bundle) });
    } catch (error) {
      skills.push({ ...item, kind: 'blocked', owner: 'Ownership not verified', reason: error.message });
    }
  }
  const token = digest(JSON.stringify(skills.map(({ bytes, ...item }) => item)));
  return { token, skills };
}

export function publicOwnership({ token, skills }) {
  return { token, skills: skills.map(({ bytes, ownerRecord, ...item }) => item) };
}

export function checkSelection(report, selected, migrationToken, backup) {
  const changes = report.skills.filter(({ provider }) => selected.includes(provider));
  for (const item of changes) {
    if (item.kind === 'blocked')
      throw new Error(display(item.provider) + ' skill at ' + item.file + ': ' + item.reason + ' Keep it in place and use its installation owner, or deselect it.');
  }
  const migrations = changes.filter(({ kind }) => kind === 'development' || kind === 'packaged');
  if (migrations.length && (!migrationToken || !backup))
    throw new Error(migrations.map((item) => display(item.provider) + ' is owned by ' + item.runtime).join('. ') +
      '. Review and explicitly approve migration and a backup before continuing.');
  if (migrationToken && (!migrations.length || migrationToken !== report.token))
    throw new Error('The reviewed ownership changed. Run System Requirements again before approving migration.');
  return { changes, migrations };
}

export async function migrationBackup(directory, migrations, targetRoot) {
  if (!path.isAbsolute(directory)) throw new Error('Choose an absolute private migration backup directory.');
  await checkedDirectory(directory);
  if ((await readdir(directory)).length) throw new Error('Use an empty private migration backup directory.');
  const files = new Map();
  for (const item of migrations) {
    files.set('skills/' + item.provider + '/SKILL.md', item.bytes);
    const settings = item.provider === 'codex' ? 'config.toml' : 'settings.json';
    const config = await image(path.join(providerConfig(item.provider), settings), 2_000_000);
    if (config) files.set('provider-config/' + item.provider + '/' + settings, config);
    const name = item.provider + '-' + item.kind;
    const configuration = item.kind === 'packaged' ? path.join(item.ownerRoot, 'installation.json') :
      path.join(item.ownerRoot, '.modelmesh', 'config.json');
    const previous = await image(configuration, 2_000_000);
    if (previous) files.set('modelmesh-config/' + name + '-' + path.basename(configuration), previous);
  }
  const target = await image(path.join(targetRoot, 'installation.json'), 256_000);
  if (target) files.set('modelmesh-config/target-installation.json', target);
  if (process.env.MODELMESH_HOME && path.isAbsolute(process.env.MODELMESH_HOME)) {
    const settings = await image(path.join(process.env.MODELMESH_HOME, 'config.json'), 2_000_000);
    if (settings) files.set('modelmesh-config/configured-state-config.json', settings);
  }
  for (const [relative, data] of files) {
    const file = path.join(directory, relative);
    await checkedDirectory(path.dirname(file), true);
    await writeFile(file, data, { flag: 'wx', mode: 0o600 });
  }
  await writeFile(path.join(directory, 'migration.json'), JSON.stringify({
    format: 1, targetRoot, billing: policy,
    skills: migrations.map(({ provider, file, runtime, version }) => ({ provider, file, runtime, version })),
    files: [...files].map(([file, bytes]) => ({ file, sha256: digest(bytes) })),
  }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

export async function parkSkill(item, transaction) {
  const holding = path.join(path.dirname(path.dirname(item.file)), '.modelmesh-migration-' + randomUUID());
  await rename(item.file, holding);
  transaction.rollback(async () => {
    const current = await image(item.file);
    if (current && !current.equals(await regular(holding)))
      throw new Error('The skill changed during rollback. Restore its backup manually: ' + item.file);
    if (!current) {
      await checkedDirectory(path.dirname(item.file), true);
      await copyFile(holding, item.file, constants.COPYFILE_EXCL);
    }
    await unlink(holding);
  });
  transaction.commit(() => unlink(holding));
  if (digest(await regular(holding)) !== item.fileSha256)
    throw new Error('The reviewed skill changed while it was being moved: ' + item.file);
}

export async function restoreSkill(item, launcher) {
  const current = await image(item.file);
  if (current?.equals(item.bytes ?? Buffer.alloc(0)) || !current && !item.bytes) {
    if (!item.directoryExisted) await removeEmpty(path.dirname(item.file));
    return;
  }
  const receipt = readReceipt(current, item.provider);
  if (current && !samePath(receipt?.receipt.runtime, launcher))
    throw new Error('A different owner changed this skill. Restore the backup manually: ' + item.file);
  if (item.bytes) {
    await checkedDirectory(path.dirname(item.file), true);
    if (current) await atomic(item.file, item.bytes);
    else await writeFile(item.file, item.bytes, { flag: 'wx', mode: 0o600 });
  } else {
    await unlink(item.file);
    if (!item.directoryExisted) await removeEmpty(path.dirname(item.file));
  }
}

export async function removeEmpty(directory) {
  try { await rmdir(directory); }
  catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error; }
}
