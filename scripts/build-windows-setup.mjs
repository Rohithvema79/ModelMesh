import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { atomic, checkedDirectory, digest, verifyRelease } from './distribution/release-lib.mjs';

if (process.platform !== 'win32') throw new Error('Build Windows Setup on Windows.');
const { values } = parseArgs({ options: { release: { type: 'string' }, compiler: { type: 'string' }, tests: { type: 'boolean' } } });
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(root, 'installer', 'windows');
const release = resolve(values.release ?? join(root, 'release'));
const framework = join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const compiler = resolve(values.compiler ?? join(source, '.tools', 'roslyn-4.14.0', 'tasks', 'net472', 'csc.exe'));
await stat(compiler);

const { manifest } = await verifyRelease(release);
const work = join(source, '.build', manifest.version);
await mkdir(work, { recursive: true });
const bundle = manifest.artifacts.find(({ kind, file }) => kind === 'offline-bundle' && file === manifest.installation.bundle);
const runtime = manifest.artifacts.find(({ kind }) => kind === 'runtime');
assert.ok(bundle && runtime);
const emit = JSON.stringify;
const entries = manifest.artifacts.filter(({ kind }) => kind !== 'offline-bundle' && kind !== 'windows-setup');
const fields = entries.map(({ file, bytes, sha256 }) =>
  'new PackageEntry(' + emit(file) + ', ' + bytes + ', ' + emit(sha256) + ')');
await writeFile(join(work, 'ReleaseData.cs'), `namespace ModelMeshSetup {
internal static class ReleaseData {
  internal const string Version = ${emit(manifest.version)};
  internal const string BundleHash = ${emit(bundle.sha256)};
  internal const int BundleBytes = ${bundle.bytes};
  internal const string RuntimeHash = ${emit(runtime.sha256)};
  internal const string Installer = ${emit(manifest.installation.entry)};
  internal const int Protocol = ${manifest.protocol};
  internal static readonly PackageEntry[] Files = { ${fields.join(', ')} };
}
}
`);
const testSources = ['SetupTests.cs', 'SetupUiTests.cs', 'SetupOwnershipTests.cs'];
const parts = (await readdir(source)).filter((file) => file.endsWith('.cs') && !testSources.includes(file)).sort().map((file) => join(source, file));
const project = join(work, 'ModelMesh-Setup.exe');
const references = ['mscorlib', 'System', 'System.Core', 'System.Drawing', 'System.Windows.Forms', 'System.Web.Extensions'];
const flags = ['/nologo', '/noconfig', '/nostdlib+', '/optimize+', '/deterministic+', '/debug-', '/utf8output',
  '/langversion:7.3', '/platform:anycpu', '/pathmap:' + root + '=/_/ModelMesh',
  '/win32manifest:' + join(source, 'Setup.manifest'),
  '/resource:' + join(release, bundle.file) + ',ModelMesh.OfflineBundle',
  ...references.map((name) => '/reference:' + join(framework, name + '.dll')),
  join(work, 'ReleaseData.cs'), ...parts];
compile(flags.concat('/target:winexe', '/main:ModelMeshSetup.Program', '/out:' + project));
if (values.tests) {
  compile(flags.concat('/target:exe', '/main:ModelMeshSetup.SetupTests',
    '/out:' + join(work, 'SetupTests.exe'), ...testSources.map((file) => join(source, file))));
}
const bytes = await readFile(project);
const artifact = { kind: 'windows-setup', file: 'installers/ModelMesh-Setup.exe', bytes: bytes.length, sha256: digest(bytes),
  platform: 'win32', version: manifest.version, signature: 'unsigned', embeddedBundleSha256: bundle.sha256 };
await checkedDirectory(join(release, 'installers'));
await atomic(join(release, artifact.file), bytes);
manifest.installation.windowsSetup = artifact.file;
manifest.artifacts = [...manifest.artifacts.filter(({ kind }) => kind !== artifact.kind), artifact];
const manifestData = JSON.stringify(manifest, null, 2) + '\n';
await atomic(join(release, 'release-manifest.json'), manifestData);
await atomic(join(release, 'checksums.sha256'), manifest.artifacts.map(({ sha256, file }) => sha256 + '  ' + file)
  .concat(digest(manifestData) + '  release-manifest.json').join('\n') + '\n');
await verifyRelease(release);
console.log(JSON.stringify(artifact, null, 2));

function compile(args) {
  const result = spawnSync(compiler, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Windows setup compiler failed.');
}
