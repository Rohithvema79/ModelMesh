import { describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runProcess } from '../../src/core/process/process-runner.js';
import { parseJsonl } from '../../src/core/process/output-parser.js';

describe('cross-platform process runner', () => {
  it('passes literals without invoking a shell and streams stdout and stderr separately', async () => {
    const safe = 'spaces & | ; $() % " quotes';
    let streamed = '';
    const result = await runProcess(process.execPath, ['-e',
      'process.stdout.write(process.argv[1]);process.stderr.write("diagnostic");', safe], {
      timeoutMs: 4000, onStdout: (text, stdin) => { streamed += text; stdin.end(); },
    });
    expect(result).toMatchObject({ stdout: safe, stderr: 'diagnostic', reason: 'exited', exitCode: 0 });
    expect(streamed).toBe(safe);
  });

  it('handles missing executables', async () => {
    expect(await runProcess(path.join(os.tmpdir(), 'nonexistent-modelmesh-test-executable'), [], { timeoutMs: 1000 }))
      .toMatchObject({ reason: 'spawn_error', errorCode: 'ENOENT' });
  });

  it('exits on timeout and retains partial output', async () => {
    const result = await runProcess(process.execPath, ['-e', 'console.log("partial");setInterval(() => {}, 1000)'], { timeoutMs: 700 });
    expect(result.reason).toBe('timeout');
    expect(result.stdout).toContain('partial');
  });

  it('cancels before launch and while a process is running', async () => {
    const controller = new AbortController();
    expect(await runProcess(process.execPath, [], { timeoutMs: 1000, signal: AbortSignal.abort() }))
      .toMatchObject({ reason: 'cancelled', durationMs: 0 });
    const execution = runProcess(process.execPath, ['-e', 'console.log("ready");setInterval(() => {}, 1000)'], {
      timeoutMs: 4000, signal: controller.signal,
      onStdout: () => controller.abort(),
    });
    expect(await execution).toMatchObject({ reason: 'cancelled', stdout: expect.stringContaining('ready') });
  });

  it('stops a child process tree on cancellation', async () => {
    const controller = new AbortController();
    const script = [
      'const { spawn } = require("node:child_process");',
      'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {stdio: "ignore"});',
      'console.log(child.pid);',
      'setInterval(() => {}, 1000);',
    ].join(' ');
    const result = await runProcess(process.execPath, ['-e', script], {
      timeoutMs: 5000, signal: controller.signal, onStdout: () => controller.abort(),
    });
    expect(result.reason).toBe('cancelled');
    const pid = Number(result.stdout.trim());
    expect(pid).toBeGreaterThan(0);
    await delay(200);
    if (process.platform === 'linux') {
      // A container's init process may leave a terminated grandchild as a zombie.
      const { readFile } = await import('node:fs/promises');
      const status = await readFile('/proc/' + pid + '/stat', 'utf8').catch(() => '');
      expect(status === '' || /\) Z /.test(status)).toBe(true);
    } else {
      expect(() => process.kill(pid, 0)).toThrow();
    }
  });

  it('caps captured output and tolerates malformed JSONL', async () => {
    const result = await runProcess(process.execPath, ['-e', 'process.stdout.write("x".repeat(4096))'], {
      timeoutMs: 4000, maxOutputBytes: 120,
    });
    expect(result.reason).toBe('output_limit');
    expect(result.stdout).toHaveLength(120);
    expect(parseJsonl('{"a":1}\n[]\nnot JSON\n\n{"b":2}\r\n')).toEqual({
      events: [{ a: 1 }, { b: 2 }], malformed: 2,
    });
  });
});
