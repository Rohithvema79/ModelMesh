import { parseArgs } from 'node:util';
import { mkdtemp, readdir, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertPlatform, atomic, checkedDirectory, defaultRoot, digest, holdLease, info, installation,
  lease, npmCommand, policy, protocol, providers, regular, runNode, runtimeEntry, semver, verifyRelease,
} from './release-lib.mjs';
import { checkSelection, inspectOwnership, migrationBackup, parkSkill, publicOwnership, removeEmpty, restoreSkill } from './skill-ownership.mjs';

const actions = ['inspect', 'status', 'install', 'update', 'repair', 'rollback', 'uninstall'];

async function run() {
  assertPlatform();
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    root: { type: 'string' }, release: { type: 'string' }, project: { type: 'string' },
    provider: { type: 'string' }, 'approve-user': { type: 'boolean' },
    'migration-token': { type: 'string' }, 'migration-backup': { type: 'string' },
  } });
  const [action] = positionals;
  if (positionals.length !== 1 || !actions.includes(action) || (values.provider && ![...providers, 'both', 'none'].includes(values.provider))) {
    throw new Error('Use inspect|status|install|update|repair|rollback|uninstall [--provider codex|claude|both|none] [--project DIR | --approve-user] [--root DIR] [--release DIR].');
  }
  const root = path.resolve(values.root ?? defaultRoot());
  const prior = await installation(root);
  const launcher = path.join(root, 'modelmesh.mjs');
  const token = values['migration-token'];
  const backup = values['migration-backup'];
  if ((token || backup) && (!['install', 'update', 'repair'].includes(action) || !/^[a-f0-9]{64}$/.test(token ?? '') || !backup))
    throw new Error('Migration requires an inspected ownership token, an empty private backup directory and install, update or repair.');
  if (action === 'status') {
    if (!prior?.current) return { installed: false, root };
    return { root, launcher, ...prior, runtime: await inspectRuntime(root, prior.current),
      skills: (await manageSkills(prior, prior.current, 'status')).flatMap((item) => item.skills) };
  }
  const scope = values.project ? 'project' : prior?.scope ?? 'user';
  const project = values.project ? await realpath(path.resolve(values.project)) : prior?.project ?? null;
  const requiredScope = prior?.current && prior.scope;
  if (requiredScope && (prior.scope !== scope || prior.project !== project)) {
    throw new Error('This shared installation already manages a different skill scope. Use the registered scope or uninstall it first.');
  }
  if (action !== 'inspect' && scope === 'user' && !values['approve-user']) throw new Error('User-level changes require --approve-user or a clean --project directory.');
  if (!prior?.current && ['rollback', 'uninstall'].includes(action)) throw new Error('No installed version to ' + action + '.');
  const selected = values.provider === 'none' ? [] : values.provider && values.provider !== 'both'
    ? [values.provider] : values.provider === 'both' ? providers : (prior?.skills.length ? prior.skills : providers);
  const desired = [...new Set([...(prior?.skills ?? []), ...selected])];
  const record = { format: 1, protocol, billing: policy, scope, project, skills: desired,
    current: prior?.current ?? null, previous: prior?.previous ?? null, versions: prior?.versions ?? [] };

  const needsBundle = !['rollback', 'uninstall'].includes(action);
  const releaseRoot = needsBundle ? await realpath(path.resolve(values.release ?? path.dirname(path.dirname(fileURLToPath(import.meta.url))))) : null;
  const bundle = releaseRoot && await verifyRelease(releaseRoot);
  const runtime = bundle && bundle.manifest.artifacts.find((entry) => entry.kind === 'runtime');
  const ownership = await inspectOwnership(root, record, bundle);
  if (action === 'inspect') return publicOwnership(ownership);
  checkSelection(ownership, desired, token, backup);
  const transaction = new Transaction();
  const created = [];
  const leases = [];
  let completed = false;
  try {
    await ensure(root);
    await acquire(root);
    if (JSON.stringify(await installation(root)) !== JSON.stringify(prior)) throw new Error('Installation changed. Retry the command.');
    const active = path.join(root, 'active');
    await ensure(active);
    await checkActive(root);
    let { changes, migrations } = checkSelection(await inspectOwnership(root, record, bundle), desired, token, backup);
    const otherOwners = [...new Set(migrations.filter((item) => item.kind === 'packaged').map((item) => item.ownerRoot))].sort();
    for (const ownerRoot of otherOwners) {
      await acquire(ownerRoot);
      await checkActive(ownerRoot);
    }
    if (otherOwners.length) ({ changes, migrations } = checkSelection(await inspectOwnership(root, record, bundle), desired, token, backup));
    if (migrations.length) await migrationBackup(backup, migrations, root);

    async function prepareSkillChanges() {
      for (const item of changes) {
        if (migrations.includes(item)) await parkSkill(item, transaction);
        transaction.rollback(() => restoreSkill(migrations.includes(item) ? { ...item, bytes: null } : item, launcher));
      }
      for (const ownerRoot of otherOwners) {
        const moved = migrations.filter((item) => item.ownerRoot === ownerRoot);
        const owner = moved[0].ownerRecord;
        const file = path.join(ownerRoot, 'installation.json');
        const contents = await regular(file, 256_000);
        if (JSON.stringify(JSON.parse(contents)) !== JSON.stringify(owner))
          throw new Error('The previous packaged installation changed during migration. Run System Requirements again.');
        const nextOwner = JSON.stringify({ ...owner, skills: owner.skills.filter((provider) => !moved.some((item) => item.provider === provider)) });
        await atomic(file, nextOwner);
        transaction.rollback(async () => {
          if ((await regular(file, 256_000)).toString('utf8') !== nextOwner)
            throw new Error('The previous installation record changed during rollback: ' + file);
          await atomic(file, contents);
        });
      }
    }
    if (action === 'uninstall') {
      await prepareSkillChanges();
      await syncSkills(prior, prior.current, 'uninstall');
      for (const version of prior.versions) await retireSlot(root, version, transaction);
      await atomic(path.join(root, 'installation.json'), JSON.stringify({ ...record, skills: [], current: null, previous: null, versions: [] }));
      completed = true;
      await transaction.finish();
      return { installed: false, root, preserved: ['project workspaces, histories and settings', 'provider settings'] };
    }

    const next = action === 'rollback' ? record.previous : runtime.sha256;
    if (!next) throw new Error('No previous runtime is available for rollback.');
    if (action === 'install' && record.current && next !== record.current) throw new Error('Use update to activate a different release.');
    if (action === 'repair' && record.current && next !== record.current) throw new Error('Repair requires the artifact for the installed release.');
    const versions = path.join(root, 'versions');
    await ensure(versions);
    const entry = runtimeEntry(root, next);
    const reusable = (await info(entry))?.isFile() && (record.versions.includes(next) || action === 'repair');
    if (needsBundle) {
      for (const name of ['modelmesh.mjs', 'release-lib.mjs']) {
        const target = path.join(root, name);
        const artifact = bundle.files.get('installers/' + name);
        if (!await info(target)) {
          await writeFile(target, artifact, { mode: 0o600, flag: 'wx' });
          transaction.rollback(async () => {
            if (!(await regular(target)).equals(artifact)) throw new Error('A launcher changed during rollback: ' + target);
            await unlink(target);
          });
        }
        else if (!prior && !(await regular(target)).equals(artifact)) throw new Error('Preserving an unrelated launcher file: ' + target);
      }
      if (!reusable || action === 'repair') await installSlot(root, next, runtime, bundle.files.get(runtime.file), transaction);
    }
    const details = await inspectRuntime(root, next);
    if (runtime) {
      if (details.version !== bundle.manifest.version) throw new Error('Runtime version differs from the manifest.');
      for (const skill of bundle.manifest.artifacts.filter(({ kind }) => kind === 'skill')) {
        const source = path.resolve(path.dirname(entry), '../../skills', skill.provider, 'SKILL.md');
        if (digest(await regular(source, 65_536)) !== skill.sourceSha256) throw new Error('Skill source checksum mismatch: ' + skill.provider);
      }
    }
    const recheck = checkSelection(await inspectOwnership(root, record, bundle), desired, token, backup);
    for (const item of recheck.changes) {
      const checked = changes.find(({ provider }) => provider === item.provider);
      if (checked.kind !== item.kind || checked.fileSha256 !== item.fileSha256)
        throw new Error('The reviewed skill changed during setup: ' + item.file);
    }
    await prepareSkillChanges();
    const skills = await syncSkills(record, next, 'repair');
    if (!record.skills.every((id) => skills.some(({ provider, receipt, upToDate }) =>
      provider === id && upToDate && receipt.runtime === launcher)))
      throw new Error('The managed skill receipts did not verify after installation.');
    const activated = { ...record, current: next, previous: next === record.current ? record.previous : record.current,
      versions: [...new Set([...record.versions, next])] };
    await atomic(path.join(root, 'installation.json'), JSON.stringify(activated));
    completed = true;
    await transaction.finish();
    return { installed: true, root, launcher, version: details.version, scope, skills, reusedRuntime: Boolean(reusable && action !== 'repair'),
      migrationBackup: migrations.length ? backup : null,
      billing: policy, minimumEligibleSubscriptions: 2, singleAgentRequiresConsent: true };
  } catch (error) {
    if (!completed) {
      const issues = await transaction.revert();
      if (issues.length) throw new Error(error.message + ' Rollback needs attention: ' + issues.join(' ') + (backup ? ' Backup: ' + backup : ''));
    }
    throw error;
  } finally {
    for (const release of leases.reverse()) await release();
    if (!completed) for (const directory of created.reverse()) await removeEmpty(directory);
  }

  async function ensure(directory) {
    const existed = await info(directory);
    await checkedDirectory(directory, true);
    if (!existed) created.push(directory);
  }

  async function acquire(directory) {
    await checkedDirectory(directory);
    const lock = path.join(directory, 'management.lock');
    if (await lease(lock)) throw new Error('Close the ModelMesh maintenance operation at ' + directory + ' before trying again.');
    leases.push(await holdLease(lock));
  }

  async function checkActive(directory) {
    const active = path.join(directory, 'active');
    if (!await info(active)) return;
    await checkedDirectory(active);
    for (const marker of await readdir(active)) {
      if (await lease(path.join(active, marker))) throw new Error('Close active ModelMesh commands at ' + directory + ' before maintenance.');
    }
  }

  async function inspectRuntime(installRoot, slot) {
    const filename = runtimeEntry(installRoot, slot);
    await regular(filename);
    const details = JSON.parse(runNode([filename, '--release-info']));
    if (details.protocol !== protocol || details.billing !== policy || details.stateFormat !== 1 || !semver.test(details.version)) {
      throw new Error('Incompatible ModelMesh runtime, protocol or state format.');
    }
    return details;
  }

  async function manageSkills(record, slot, operation, skillList = record.skills) {
    const cwd = record.project ?? process.cwd();
    const entry = runtimeEntry(root, slot);
    await regular(entry);
    return skillList.map((provider) => JSON.parse(runNode([entry, 'skills', operation, '--scope', record.scope, '--provider', provider,
      ...(record.scope === 'user' && operation !== 'status' ? ['--approve-user'] : [])], {
      cwd, env: { ...process.env, MODELMESH_SHARED_RUNTIME: launcher },
    })));
  }

  async function syncSkills(record, slot, operation) {
    const statuses = (await manageSkills(record, slot, 'status')).flatMap((item) => item.skills);
    if (statuses.some(({ status }) => !['missing', 'installed'].includes(status))) {
      throw new Error('A selected skill is unmanaged or locally edited. Its files were preserved.');
    }
    if (statuses.some(({ status, receipt }) => status === 'installed' && receipt.runtime !== launcher)) {
      throw new Error('A selected skill belongs to a different installation. Remove it with its own skill manager first.');
    }
    return (await manageSkills(record, slot, operation)).flatMap((item) => item.skills);
  }
}

async function retireSlot(root, slot, transaction) {
  if (!/^[a-f0-9]{64}$/.test(slot)) throw new Error('Invalid runtime slot name.');
  const directory = path.join(root, 'versions', slot);
  if (!await info(directory)) return;
  await checkedDirectory(directory);
  const holding = path.join(path.dirname(directory), 'retired-' + randomUUID());
  await rename(directory, holding);
  transaction.rollback(() => rename(holding, directory));
  transaction.commit(() => rm(holding, { recursive: true }));
}

async function installSlot(root, slot, runtime, bytes, transaction) {
  // Publish only after a complete offline install and a runtime identity check.
  const versions = path.join(root, 'versions');
  const temporary = await mkdtemp(path.join(versions, 'install-'));
  let published = false;
  try {
    const archive = path.join(temporary, 'runtime.tgz');
    await writeFile(archive, bytes, { flag: 'wx' });
    await npmCommand(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock',
      '--prefix', temporary, archive], { cwd: temporary });
    const tested = path.join(temporary, 'node_modules', 'modelmesh', 'dist', 'cli', 'index.js');
    const details = JSON.parse(runNode([tested, '--release-info'], { cwd: temporary }));
    if (details.protocol !== protocol || details.billing !== policy || path.basename(runtime.file) !== 'modelmesh-' + details.version + '.tgz') {
      throw new Error('Packaged runtime details do not match the release.');
    }
    // Put the module tree alone in the version slot. Keep temporary inputs out.
    const slotTemp = path.join(temporary, 'published');
    await checkedDirectory(slotTemp, true);
    await rename(path.join(temporary, 'node_modules'), path.join(slotTemp, 'node_modules'));
    const destination = path.join(versions, slot);
    const previous = path.join(temporary, 'previous');
    const replacing = Boolean(await info(destination));
    if (replacing) {
      await checkedDirectory(destination);
      await rename(destination, previous);
    }
    try { await rename(slotTemp, destination); }
    catch (error) {
      if (replacing) await rename(previous, destination);
      throw error;
    }
    published = true;
    transaction.rollback(async () => {
      await checkedDirectory(destination);
      await rm(destination, { recursive: true });
      if (replacing) await rename(previous, destination);
      await rm(temporary, { recursive: true, force: true });
    });
    transaction.commit(() => rm(temporary, { recursive: true, force: true }));
  } finally { if (!published) await rm(temporary, { recursive: true, force: true }); }
}

class Transaction {
  #rollback = [];
  #commit = [];
  rollback(task) { this.#rollback.push(task); }
  commit(task) { this.#commit.push(task); }
  async revert() {
    const issues = [];
    for (const task of this.#rollback.reverse()) {
      try { await task(); } catch (error) { issues.push(error.message); }
    }
    return issues;
  }
  async finish() {
    for (const task of this.#commit) {
      try { await task(); }
      catch (error) { console.error('[ModelMesh installer] Installed state committed. Cleanup needs attention: ' + error.message); }
    }
  }
}

try { console.log(JSON.stringify(await run(), null, 2)); }
catch (error) { console.error('[ModelMesh installer] ' + error.message); process.exitCode = 1; }
