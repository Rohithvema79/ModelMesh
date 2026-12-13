import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { verifyRelease } from '../../scripts/distribution/release-lib.mjs';

const release = new URL('../../release/', import.meta.url);
const data = new URL('../data/', import.meta.url);
const { manifest, files } = await verifyRelease(fileURLToPath(release));
assert.equal(manifest.artifacts.find(({ kind }) => kind === 'offline-bundle')?.file, manifest.installation.bundle);
assert.ok(files.has(manifest.installation.bundle));
assert.ok(files.has(manifest.installation.entry));
assert.ok(files.has(manifest.installation.instructions));
const source = new URL('release-manifest.json', release);
const snapshot = new URL('release-manifest.json', data);

if (process.argv.includes('--check')) {
  assert.deepEqual(JSON.parse(await readFile(snapshot, 'utf8')), JSON.parse(await readFile(source, 'utf8')));
} else {
  await mkdir(data, { recursive: true });
  await copyFile(source, snapshot);
}
console.log(manifest.version + ': checked manifest and ' + files.size + ' on-disk artifact sizes and SHA-256 hashes.');
