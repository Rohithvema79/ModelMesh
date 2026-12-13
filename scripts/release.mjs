import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { assertPlatform, atomic, checkedDirectory, digest, npmCommand, platforms, policy, protocol, providers, semver, verifyRelease } from './distribution/release-lib.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourcePackage = JSON.parse(await readFile(path.join(root, 'package.json')));
const sourceLock = JSON.parse(await readFile(path.join(root, 'package-lock.json')));
const { values } = parseArgs({ options: { output: { type: 'string' }, version: { type: 'string' }, 'reuse-runtime': { type: 'boolean' } } });
const version = values.version ?? sourcePackage.version;
if (!semver.test(version)) throw new Error('Release version must use semantic versioning.');
assertPlatform();

const output = path.resolve(values.output ?? path.join(root, 'release'));
await checkedDirectory(output, true);
const staging = await mkdtemp(path.join(await realpath(tmpdir()), 'modelmesh-pack-'));
const artifacts = [];
try {
  // npm owns the Node package layout. The clean installation makes the tarball
  // independent of the checkout or its platform-specific development modules.
  const files = ['dist', 'skills', 'docs/SKILL_WORKFLOW.md', 'docs/PROVIDER_COMPATIBILITY.md', 'docs/THIRD_PARTY_NOTICES.md',
    'docs/DEPENDENCIES.json', 'examples/calculator', 'examples/routing', 'examples/stock', 'README.md'];
  for (const file of files.filter((name) => name !== 'docs/DEPENDENCIES.json')) {
    await cp(path.join(root, file), path.join(staging, file), { recursive: true });
  }
  const lock = { ...sourceLock, version, packages: { ...sourceLock.packages, '': { ...sourceLock.packages[''], version } } };
  const pkg = { ...sourcePackage, version, files, scripts: {},
    bundleDependencies: Object.keys(sourcePackage.dependencies) };
  const inventory = Object.entries(lock.packages)
    .filter(([location, entry]) => location && !entry.dev)
    .map(([location, entry]) => ({ package: entry.name ?? location.split('node_modules/').at(-1),
      version: entry.version, license: entry.license ?? 'Review package license files', distribution: 'runtime' }));
  const inventoryText = JSON.stringify(inventory, null, 2) + '\n';
  const entryBytes = await readFile(path.join(staging, 'dist', 'cli', 'index.js'));
  if (values['reuse-runtime']) {
    const base = path.join(root, 'release');
    const previous = await verifyRelease(base);
    const runtime = previous.manifest.artifacts.find((entry) => entry.kind === 'runtime');
    if (previous.manifest.version !== version || runtime.version !== version ||
        !previous.files.get('documentation/DEPENDENCIES.json').equals(Buffer.from(inventoryText)))
      throw new Error('Runtime reuse requires the same verified release version and dependency inventory.');
    const tool = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
    const archived = spawnSync(tool, ['-xOf', path.join(base, runtime.file), 'package/dist/cli/index.js'], { timeout: 15000, windowsHide: true });
    if (archived.status !== 0 || !entryBytes.equals(archived.stdout)) throw new Error('The verified runtime and the local CLI entry point differ.');
    await add(runtime.file, previous.files.get(runtime.file), 'runtime', { name: pkg.name, version });
  } else {
    await writeFile(path.join(staging, 'package.json'), JSON.stringify(pkg, null, 2));
    await writeFile(path.join(staging, 'package-lock.json'), JSON.stringify(lock));
    await npmCommand(['ci', '--offline', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: staging, timeout: 360_000 });
    await writeFile(path.join(staging, 'docs', 'DEPENDENCIES.json'), inventoryText);
    const [{ filename }] = JSON.parse(await npmCommand(['pack', '--ignore-scripts', '--json'], { cwd: staging }));
    await add('runtime/' + filename, await readFile(path.join(staging, filename)), 'runtime', { name: pkg.name, version });
  }

  for (const provider of providers) {
    const skill = 'modelmesh-' + provider + '-' + version + '.tgz';
    const source = await readFile(path.join(root, 'skills', provider, 'SKILL.md'));
    const sourceSha256 = digest(source);
    const metadata = { format: 1, provider, skill: 'modelmesh-delegate', version, protocol, runtimeVersion: version, billing: policy, sourceSha256 };
    await add('skills/' + provider + '/' + skill, archive({
      'modelmesh-delegate/SKILL.md': source,
      'modelmesh-delegate/references/WORKFLOW.md': await readFile(path.join(root, 'docs', 'SKILL_WORKFLOW.md')),
      'modelmesh-delegate/package.json': Buffer.from(JSON.stringify(metadata, null, 2) + '\n'),
      'INSTALL.md': await readFile(path.join(root, 'docs', 'INSTALL.md')),
    }), 'skill', { provider, name: 'modelmesh-delegate', version, protocol, runtimeVersion: version, sourceSha256,
      sourceTextSha256: digest(source.toString('utf8').trimEnd()) });
  }
  for (const name of ['modelmesh-install.mjs', 'modelmesh.mjs', 'release-lib.mjs', 'skill-ownership.mjs']) {
    await add('installers/' + name, await readFile(path.join(root, 'scripts', 'distribution', name)), 'installer');
  }
  for (const name of ['INSTALL.md', 'SKILL_WORKFLOW.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md', 'PROVIDER_COMPATIBILITY.md', 'DEVELOPMENT.md']) {
    await add('documentation/' + name, await readFile(path.join(root, 'docs', name)), 'documentation');
  }
  await add('documentation/DEPENDENCIES.json', inventoryText, 'documentation');
  await add('VERSION', Buffer.from(version + '\n'), 'version');
  const manifest = {
    format: 1, product: 'ModelMesh', version, protocol, stateFormat: 1, status: 'local-prerelease', billing: policy,
    runtimeRequirements: { node: '>=24', npm: 'included with supported Node.js distributions', git: 'required for project workspaces' },
    platforms: { supported: platforms, validationEvidence: 'documentation in the Phase 6 release report' },
    execution: { minimumEligibleSubscriptions: 2, singleAgentRequiresConsent: true, automaticApiFallback: false,
      defaultMode: 'user-mediated', automaticSubscriptionCrossProvider: 'unverified' },
    installation: { kind: 'offline-local', entry: 'installers/modelmesh-install.mjs', instructions: 'documentation/INSTALL.md',
      developmentEntrySha256: digest(entryBytes) },
    limitations: ['Claude subscription live validation pending', 'Provider commercial authorization pending',
      'Native automatic cross-provider subscription execution unverified', 'No public download locations assigned'],
    artifacts,
  };
  const checksums = (data, entries) => entries.map(({ sha256, file }) => sha256 + '  ' + file)
    .concat(digest(data) + '  release-manifest.json').join('\n') + '\n';
  // The manifest inside the all-in-one download describes the extracted files.
  // The external website manifest additionally describes the download itself.
  const bundleEntries = {};
  for (const artifact of artifacts) bundleEntries[artifact.file] = await readFile(path.join(output, artifact.file));
  const inner = JSON.stringify(manifest, null, 2) + '\n';
  bundleEntries['release-manifest.json'] = Buffer.from(inner);
  bundleEntries['checksums.sha256'] = Buffer.from(checksums(inner, artifacts));
  const combined = 'installers/modelmesh-' + version + '-offline.tgz';
  await add(combined, archive(bundleEntries), 'offline-bundle');
  manifest.installation.bundle = combined;
  const contents = JSON.stringify(manifest, null, 2) + '\n';
  await atomic(path.join(output, 'release-manifest.json'), contents);
  await atomic(path.join(output, 'checksums.sha256'), checksums(contents, artifacts));
  await verifyRelease(output);
  console.log(JSON.stringify({ version, output, artifacts: artifacts.length }));
} finally { await rm(staging, { recursive: true, force: true }); }

async function add(file, bytes, kind, metadata = {}) {
  const outputFile = path.resolve(output, file);
  await mkdir(path.dirname(outputFile), { recursive: true });
  await checkedDirectory(path.dirname(outputFile));
  await atomic(outputFile, bytes);
  artifacts.push({ kind, file, bytes: bytes.length, sha256: digest(bytes), ...metadata });
}

function archive(files) {
  // Release payloads use bounded regular USTAR entries with stable metadata.
  const chunks = [];
  for (const [name, bytes] of Object.entries(files)) {
    if (name.length >= 100 || bytes.length > 40_000_000) throw new Error('Release file exceeds the archive format limit.');
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'ascii');
    const field = (value, offset, size) => header.write(value.toString(8).padStart(size - 1, '0'), offset, size - 1, 'ascii');
    field(0o644, 100, 8);
    field(0, 108, 8);
    field(0, 116, 8);
    field(bytes.length, 124, 12);
    field(0, 136, 12);
    header.fill(32, 148, 156);
    header.write('0', 156);
    header.write('ustar\0' + '00', 257);
    field(header.reduce((sum, byte) => sum + byte, 0), 148, 7);
    chunks.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]), { level: 9 });
}
