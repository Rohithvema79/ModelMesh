import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';

export interface Executable {
  file: string;
  prefix: string[];
}

export async function findExecutable(name: 'codex' | 'claude' | 'git', env = process.env, platform = process.platform): Promise<Executable | null> {
  const win = platform === 'win32';
  const pathApi = win ? path.win32 : path.posix;
  const value = (key: string) => env[key] ?? (win ? Object.entries(env).find(([candidate]) =>
    candidate.toLowerCase() === key.toLowerCase())?.[1] : undefined);
  const pathEntries = (value('PATH') ?? '').split(pathApi.delimiter);
  const fallback = [];
  if (win && name !== 'git') {
    const user = value('USERPROFILE');
    const local = value('LOCALAPPDATA');
    const roaming = value('APPDATA');
    if (name === 'claude' && user && pathApi.isAbsolute(user)) fallback.push(pathApi.join(user, '.local', 'bin'));
    if (local && pathApi.isAbsolute(local)) {
      const winget = pathApi.join(local, 'Microsoft', 'WinGet');
      fallback.push(pathApi.join(winget, 'Links'));
      if (name === 'claude') fallback.push(pathApi.join(winget, 'Packages', 'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe'));
    }
    if (roaming && pathApi.isAbsolute(roaming)) fallback.push(pathApi.join(roaming, 'npm'));
  }
  const seen = new Set<string>();
  for (const entry of [...pathEntries, ...fallback]) {
    const root = entry.replace(/^"(.*)"$/, '$1');
    if (!pathApi.isAbsolute(root)) continue;
    const key = win ? pathApi.normalize(root).toLowerCase() : pathApi.normalize(root);
    if (seen.has(key)) continue;
    seen.add(key);
    const file = pathApi.join(root, name + (win ? '.exe' : ''));
    if (await accessible(file)) return { file, prefix: [] };
    if (win && name !== 'git' && await accessible(pathApi.join(root, name + '.cmd'))) {
      const modules = pathApi.basename(root) === '.bin' ? pathApi.dirname(root) : pathApi.join(root, 'node_modules');
      const packageRoot = pathApi.join(modules, name === 'codex' ? '@openai/codex' : '@anthropic-ai/claude-code');
      const native = pathApi.join(packageRoot, 'bin', 'claude.exe');
      if (name === 'claude' && await accessible(native)) return { file: native, prefix: [] };
      const script = pathApi.join(packageRoot, name === 'codex' ? 'bin/codex.js' : 'cli.js');
      if (await accessible(script)) return { file: process.execPath, prefix: [script] };
    }
  }
  return null;
}

async function accessible(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK);
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

export function providerEnvironment(): NodeJS.ProcessEnv {
  // Forward only fields required to find the user's official client configuration and OS services.
  const keep = /^(?:PATH|PATHEXT|SystemRoot|WINDIR|SystemDrive|ComSpec|TEMP|TMP|TMPDIR|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|ProgramFiles(?:\(x86\))?|LANG|LC_[A-Z_]+|XDG_(?:CONFIG|DATA|CACHE|STATE|RUNTIME)_HOME|XDG_RUNTIME_DIR|CODEX_HOME|CLAUDE_CONFIG_DIR|SSL_CERT_FILE|SSL_CERT_DIR)$/i;
  return Object.fromEntries(Object.keys(process.env).filter((key) => keep.test(key)).map((key) => [key, process.env[key]]));
}
