import { randomUUID } from 'node:crypto';
import { lstat, open, rename, rm, writeFile } from 'node:fs/promises';
import { constants, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export async function readBounded(file: string, limit: number): Promise<Buffer> {
  const original = await lstat(file);
  if (!original.isFile() || original.nlink !== 1 || original.size > limit) {
    throw new Error('Expected a regular file with one link within the size limit.');
  }
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit || info.nlink !== 1 || info.ino !== original.ino || info.dev !== original.dev) {
      throw new Error('File changed before it could be read.');
    }
    const buffer = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > limit) throw new Error('File exceeds its size limit.');
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

export async function readJson(file: string, limit = 128_000): Promise<unknown> {
  const data = await readBounded(file, limit);
  try {
    return JSON.parse(data.toString('utf8').replace(/^\uFEFF/, '')) as unknown;
  } catch {
    throw new Error('Invalid JSON file.');
  }
}

export async function readJsonInput(filename: string, limit: number): Promise<unknown> {
  if (filename !== '-') return readJson(filename, limit);
  if (process.stdin.isTTY) throw new Error('Pipe a JSON document to standard input.');
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += bytes.length;
    if (size > limit) throw new Error('JSON input exceeds the size limit.');
    buffers.push(bytes);
  }
  try { return JSON.parse(Buffer.concat(buffers).toString('utf8').replace(/^\uFEFF/, '')) as unknown; }
  catch { throw new Error('Invalid JSON on standard input.'); }
}

export async function writeAtomic(file: string, contents: string): Promise<void> {
  const temporary = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, contents, { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function writeAtomicSync(file: string, contents: string): void {
  const temporary = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}
