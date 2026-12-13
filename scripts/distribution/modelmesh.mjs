import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPlatform, checkedDirectory, holdLease, installation, lease, regular, runtimeEntry } from './release-lib.mjs';

try {
  assertPlatform();
  const launcher = await realpath(fileURLToPath(import.meta.url));
  const root = path.dirname(launcher);
  const management = path.join(root, 'management.lock');
  if (await lease(management)) throw new Error('Installation maintenance is in progress.');
  const active = path.join(root, 'active');
  await checkedDirectory(active, true);
  const release = await holdLease(path.join(active, process.pid + '-' + randomUUID()));
  try {
    if (await lease(management)) throw new Error('Installation maintenance is in progress.');
    const record = await installation(root);
    if (!record?.current) throw new Error('ModelMesh is not installed. Run the release installer.');
    const entry = runtimeEntry(root, record.current);
    await regular(entry);
    const worker = spawn(process.execPath, [entry, ...process.argv.slice(2)], {
      stdio: 'inherit', windowsHide: true, env: { ...process.env, MODELMESH_SHARED_RUNTIME: launcher },
    });
    const forward = (signal) => worker.kill(signal);
    process.on('SIGINT', forward);
    process.on('SIGTERM', forward);
    try {
      process.exitCode = await new Promise((resolve, reject) => {
        worker.once('error', reject);
        worker.once('exit', (code, signal) => resolve(code ?? (signal === 'SIGINT' ? 130 : 1)));
      });
    } finally {
      process.off('SIGINT', forward);
      process.off('SIGTERM', forward);
    }
  } finally { await release(); }
} catch (error) {
  console.error('[ModelMesh] ' + error.message);
  process.exitCode = 1;
}
