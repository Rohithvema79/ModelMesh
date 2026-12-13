import path from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { containsSensitiveText } from './secret-redactor.js';

const blocked = /^(?:\.git|\.modelmesh|\.codex|\.claude|\.agents|\.ssh|\.aws|\.gnupg|\.azure|\.kube|\.config|node_modules|\.env(?:[.-].*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|.*(?:credential|password|private[_-]?key|secret|token|keychain).*|auth\.json|id_(?:rsa|dsa|ecdsa|ed25519).*|.*\.(?:pem|key|pfx|p12|kdbx|jks))$/i;
const device = /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])(?:\.|$)/i;

export function isWorkspacePath(value: string): boolean {
  return value.length > 0 && value.length <= 240 && !containsSensitiveText(value)
    && value.split('/').every((part) =>
      !!part && part !== '.' && part !== '..' && !/[\\:*?"<>|\p{Cc}\p{Cf}]/u.test(part)
      && !/[. ]$/.test(part) && !device.test(part) && !blocked.test(part));
}

export function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

export function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export async function checkedRoot(value: string): Promise<string> {
  const resolved = path.resolve(value);
  const item = await lstat(resolved);
  const actual = await realpath(resolved);
  if (!item.isDirectory() || item.isSymbolicLink() || path.relative(resolved, actual) !== '') {
    throw new Error('Workspace must be a real directory without symbolic-link ancestors.');
  }
  return actual;
}

export async function checkFile(root: string, relative: string): Promise<string | null> {
  if (!isWorkspacePath(relative)) throw new Error('Unsafe workspace path.');
  const segments = relative.split('/');
  let current = root;
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    try {
      const item = await lstat(current);
      const last = index === segments.length - 1;
      if (item.isSymbolicLink() || (last ? !item.isFile() || item.nlink !== 1 : !item.isDirectory())) {
        throw new Error('Workspace path is a link or has an unexpected file type.');
      }
      if (path.relative(current, await realpath(current)) !== '') throw new Error('Workspace path has an unsafe alias.');
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }
  return current;
}
