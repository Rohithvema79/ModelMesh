import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { claudeConfigDirectory, statusLineCache } from '../adapters/claude-statusline-store.js';
import { isMissing } from '../security/paths.js';
import { readBounded, writeAtomic } from '../utils/files.js';

const Settings = z.record(z.string(), z.unknown());
const callback = fileURLToPath(new URL('./claude-statusline.js', import.meta.url));

function quotePath(file: string): string {
  if (/["$\x60\r\n%!]/.test(file)) throw new Error('The status-line paths contain characters unsafe across Windows command shells.');
  return '"' + (process.platform === 'win32' ? file.replaceAll('\\', '/') : file.replaceAll('\\', '\\\\')) + '"';
}

export async function installClaudeStatusLine(configDirectory = claudeConfigDirectory()) {
  const settingsFile = path.join(configDirectory, 'settings.json');
  const cacheFile = statusLineCache(configDirectory);
  const command = 'node ' + quotePath(callback) + ' ' + quotePath(cacheFile);
  let original: Buffer | null = null;
  try {
    original = await readBounded(settingsFile, 512_000);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const settings = original ? Settings.parse(JSON.parse(original.toString('utf8').replace(/^\uFEFF/, ''))) : {};
  if (settings.disableStatusLine === true) throw new Error('Status-line settings are disabled in this profile.');
  if (Object.hasOwn(settings, 'statusLine')) {
    const existing = z.object({ type: z.literal('command'), command: z.string() }).safeParse(settings.statusLine);
    if (existing.success && existing.data.command === command) return { status: 'already_configured', settingsFile, cacheFile };
    throw new Error('An existing statusLine was preserved. Use a Claude --settings overlay for a validation session or integrate the callback with your existing status line.');
  }
  await mkdir(configDirectory, { recursive: true, mode: 0o700 });
  const output = JSON.stringify({ ...settings, statusLine: { type: 'command', command } }, null, 2) + '\n';
  if (!original) {
    await writeFile(settingsFile, output, { flag: 'wx', mode: 0o600 });
    return { status: 'configured', settingsFile, cacheFile, backup: null };
  }
  const backup = settingsFile + '.modelmesh-' + Date.now() + '.bak';
  await writeFile(backup, original, { flag: 'wx', mode: 0o600 });
  if (!(await readBounded(settingsFile, 512_000)).equals(original)) {
    throw new Error('Claude settings changed during installation. The current settings were preserved.');
  }
  await writeAtomic(settingsFile, output);
  return { status: 'configured', settingsFile, cacheFile, backup };
}
