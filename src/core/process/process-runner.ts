import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  reason: 'exited' | 'timeout' | 'cancelled' | 'spawn_error' | 'output_limit' | 'stream_error';
  errorCode?: string;
  durationMs: number;
}

interface Options {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
  input?: string;
  onStdout?: (chunk: string, input: { write(value: string): void; end(): void }) => void;
  onStderr?: (chunk: string) => void;
  maxOutputBytes?: number;
}

export function runProcess(file: string, args: readonly string[], options: Options): Promise<ProcessResult> {
  const begin = performance.now();
  const base: ProcessResult = { stdout: '', stderr: '', exitCode: null, signal: null, reason: 'exited', durationMs: 0 };
  if (options.signal?.aborted) return Promise.resolve({ ...base, reason: 'cancelled' });

  return new Promise((resolve) => {
    const windows = process.platform === 'win32';
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(file, args, {
        cwd: options.cwd, env: options.env, windowsHide: true, shell: false,
        detached: !windows, stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      const errorCode = (error as NodeJS.ErrnoException).code;
      resolve({ ...base, reason: 'spawn_error', errorCode });
      return;
    }

    const result = { ...base };
    const limit = options.maxOutputBytes ?? 512_000;
    let done = false;
    let taskkill: ReturnType<typeof spawn> | undefined;
    let escalation: NodeJS.Timeout | undefined;
    let escape: NodeJS.Timeout | undefined;

    function signalGroup(signal: NodeJS.Signals) {
      if (!child.pid) return;
      try { process.kill(-child.pid, signal); } catch { /* The group already exited or is inaccessible. */ }
    }

    const stop = (reason: 'timeout' | 'cancelled' | 'output_limit' | 'stream_error') => {
      if (result.reason !== 'exited' || done) return;
      result.reason = reason;
      if (windows && child.pid) {
        const system = process.env.SystemRoot ?? 'C:\\Windows';
        taskkill = spawn(path.join(system, 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'],
          { windowsHide: true, shell: false, stdio: 'ignore' });
        taskkill.on('error', () => child.kill());
        taskkill.on('exit', (code) => { if (code !== 0 && !done) child.kill(); });
      } else {
        signalGroup('SIGTERM');
      }
      escalation = setTimeout(() => {
        if (windows) child.kill();
        else signalGroup('SIGKILL');
      }, 350);
      escape = setTimeout(() => {
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        finish();
      }, 2500);
    };

    const cancel = () => stop('cancelled');
    const timeout = setTimeout(() => stop('timeout'), options.timeoutMs);
    options.signal?.addEventListener('abort', cancel, { once: true });
    if (options.signal?.aborted) cancel();

    function finish(code: number | null = null, signal: NodeJS.Signals | null = null) {
      if (done) return;
      done = true;
      if (!windows && ['timeout', 'cancelled', 'output_limit', 'stream_error'].includes(result.reason)) signalGroup('SIGKILL');
      clearTimeout(timeout);
      clearTimeout(escalation);
      clearTimeout(escape);
      taskkill?.unref();
      options.signal?.removeEventListener('abort', cancel);
      resolve({ ...result, exitCode: code, signal, durationMs: Math.round(performance.now() - begin) });
    }

    child.stdin.on('error', () => { /* The command may intentionally close stdin early. */ });
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (result.reason === 'exited') result.reason = 'spawn_error';
      result.errorCode = error.code;
    });
    child.on('close', finish);

    for (const key of ['stdout', 'stderr'] as const) {
      const decoder = new StringDecoder('utf8');
      let received = 0;
      child[key].on('data', (data: Buffer) => {
        if (done) return;
        const remaining = Math.max(0, limit - received);
        received += data.length;
        const chunk = decoder.write(data.subarray(0, remaining));
        result[key] += chunk;
        if (data.length > remaining) { stop('output_limit'); return; }
        if (result.reason !== 'exited') return;
        try {
          if (key === 'stdout') options.onStdout?.(chunk, child.stdin);
          else options.onStderr?.(chunk);
        } catch {
          stop('stream_error');
        }
      });
      child[key].on('end', () => { result[key] += decoder.end(); });
    }
    if (options.input !== undefined) child.stdin.write(options.input);
    if (!options.onStdout) child.stdin.end();
  });
}
