import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(await readFile(join(root, 'release', 'release-manifest.json'), 'utf8'));
const version = manifest.version;
const upgrade = version + (version.includes('-') ? '.999' : '-validation.999');
const build = join(root, 'installer', 'windows', '.build');
const work = await mkdtemp(join(await realpath(tmpdir()), 'ModelMesh-Setup-verify-'));
try {
  const upgradedRelease = join(work, 'upgrade');
  run(process.execPath, ['scripts/release.mjs', '--output', upgradedRelease, '--version', upgrade]);
  run(process.execPath, ['scripts/build-windows-setup.mjs', '--release', upgradedRelease, '--tests']);
  run(process.execPath, ['scripts/build-windows-setup.mjs', '--tests']);
  const tests = join(build, version, 'SetupTests.exe');
  const screenshots = join(root, 'installer', 'windows', 'screenshots');
  run(tests, ['ownership', screenshots]);
  run(tests, [screenshots, join(build, upgrade, 'SetupTests.exe')]);
  run(tests, ['artifact-ui', join(root, 'release', 'installers', 'ModelMesh-Setup.exe'), screenshots]);
} finally {
  await rm(work, { recursive: true, force: true });
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' failed with exit code ' + result.status);
}
