import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readClaudeStatusLine, recordClaudeStatusLine } from '../../src/adapters/claude-statusline-store.js';
import { ClaudeAdapter } from '../../src/adapters/claude-adapter.js';
import { CodexAdapter } from '../../src/adapters/codex-adapter.js';
import { installClaudeStatusLine } from '../../src/cli/claude-statusline-install.js';
import { findExecutable } from '../../src/utils/platform.js';
import { testWorkspace } from '../fixtures/task.js';

let fixture: Awaited<ReturnType<typeof testWorkspace>>;
const now = new Date('2026-12-12T05:00:00.000Z');
const seconds = (hours: number) => Math.floor(now.getTime() / 1000) + hours * 3600;
const sample = () => ({
  model: { id: 'claude-example', display_name: 'ignored' },
  context_window: {
    context_window_size: 200000, used_percentage: 12.5, remaining_percentage: 87.5,
    total_input_tokens: 5300, total_output_tokens: 720,
    current_usage: { input_tokens: 98, output_tokens: 720, cache_creation_input_tokens: 202, cache_read_input_tokens: 5000 },
  },
  rate_limits: {
    five_hour: { used_percentage: 20, resets_at: seconds(2) },
    seven_day: { used_percentage: 12.4, resets_at: seconds(50) },
    spend_limit: { used_usd: 100 },
  },
  transcript_path: 'private-transcript',
  session_id: 'private-session',
  cwd: 'private-directory',
  cache_fields: { token: 'private' },
});

beforeEach(async () => { fixture = await testWorkspace(); });
afterEach(async () => { await fixture.dispose(); });

describe('Claude status line', () => {
  it('stores an allowlisted snapshot and context with actual timestamps and no session metadata', async () => {
    const file = path.join(fixture.root, 'collector', 'telemetry.json');
    const snapshot = await recordClaudeStatusLine(sample(), file, now);
    expect(snapshot).toMatchObject({
      provider: 'claude', status: 'available', observedAt: now.toISOString(), model: null,
      windows: [
        { id: 'five_hour', usedPercent: 20, remainingPercent: 80, resetsAt: '2026-12-12T07:00:00.000Z' },
        { id: 'seven_day', usedPercent: 12.4, remainingPercent: 87.6, resetsAt: '2026-12-14T07:00:00.000Z' },
      ],
      contextWindow: {
        capacityTokens: 200000, totalInputTokens: 5300, usedPercent: 12.5, model: 'claude-example',
        currentUsage: { cacheReadInputTokens: 5000 },
      },
    });
    expect(await readClaudeStatusLine(file, now)).toEqual(snapshot);
    const raw = await readFile(file, 'utf8');
    expect(raw).not.toMatch(/private-|spend_limit|transcript_path|session_id/);
  });

  it('keeps the earlier measurement and context through startup, then hides expired windows', async () => {
    const file = path.join(fixture.root, 'telemetry.json');
    await recordClaudeStatusLine(sample(), file, now);
    await recordClaudeStatusLine({
      context_window: { context_window_size: 200000, used_percentage: null, current_usage: null },
    }, file, new Date('2026-12-12T05:01:00Z'));
    const result = await readClaudeStatusLine(file, new Date('2026-12-12T07:01:00Z'));
    expect(result).toMatchObject({
      observedAt: now.toISOString(), status: 'partial', contextWindow: { usedPercent: 12.5 },
      windows: [{ id: 'seven_day' }],
    });
    expect(result.source).toContain('older than 15 minutes');
    expect((await readClaudeStatusLine(file, new Date('2026-12-15T00:00:00Z'))).status).toBe('unknown');
  });

  it('accepts a genuine zero without substituting values for missing fields', async () => {
    const file = path.join(fixture.root, 'telemetry.json');
    const snapshot = await recordClaudeStatusLine({ rate_limits: { five_hour: { used_percentage: 0 } } }, file, now);
    expect(snapshot).toMatchObject({
      status: 'partial',
      windows: [{ id: 'five_hour', usedPercent: 0, remainingPercent: 100, resetsAt: null }],
    });
    expect(await recordClaudeStatusLine({ rate_limits: { five_hour: { used_percentage: 101 } } }, file, now)).toBeNull();
  });

  it('parses context independently when a native payload section is malformed', async () => {
    const file = path.join(fixture.root, 'telemetry.json');
    const snapshot = await recordClaudeStatusLine({
      rate_limits: 'invalid', context_window: { used_percentage: 9, current_usage: false },
    }, file, now);
    expect(snapshot).toMatchObject({
      status: 'unknown', windows: [], contextWindow: { usedPercent: 9, currentUsage: null },
    });
  });

  it('does not replace a later observation when callbacks complete out of order', async () => {
    const file = path.join(fixture.root, 'telemetry.json');
    const later = new Date(now.getTime() + 10_000);
    await Promise.all([
      recordClaudeStatusLine(sample(), file, later),
      recordClaudeStatusLine({ rate_limits: { five_hour: { used_percentage: 0, resets_at: seconds(2) } } }, file, now),
    ]);
    const result = await readClaudeStatusLine(file, later);
    expect(result.observedAt).toBe(later.toISOString());
    expect(result.windows).toHaveLength(2);
  });

  it('installs additively, backs up the exact input, and is idempotent', async () => {
    const settingsFile = path.join(fixture.root, 'settings.json');
    const original = '{"env":{"UNRELATED":"example"},"permissions":{"deny":["Bash(git push:*)"]}}\r\n';
    await writeFile(settingsFile, original);
    const result = await installClaudeStatusLine(fixture.root);
    expect(result).toMatchObject({ status: 'configured' });
    expect(await readFile(result.backup!, 'utf8')).toBe(original);
    const current = JSON.parse(await readFile(settingsFile, 'utf8'));
    expect(current).toMatchObject({
      ...JSON.parse(original), statusLine: { type: 'command', command: expect.stringContaining('claude-statusline.js') },
    });
    expect(await installClaudeStatusLine(fixture.root)).toMatchObject({ status: 'already_configured' });
  });

  it('preserves a pre-existing status line and refuses disabled settings', async () => {
    const settingsFile = path.join(fixture.root, 'settings.json');
    const existing = '{"statusLine":{"type":"command","command":"my-statusline"}}';
    await writeFile(settingsFile, existing);
    await expect(installClaudeStatusLine(fixture.root)).rejects.toThrow(/preserved/);
    expect(await readFile(settingsFile, 'utf8')).toBe(existing);
    await writeFile(settingsFile, '{"disableStatusLine":true}');
    await expect(installClaudeStatusLine(fixture.root)).rejects.toThrow(/disabled/);
    await expect(lstat(path.join(fixture.root, 'modelmesh'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('provider discovery and preflight', () => {
  it.skipIf(process.platform !== 'win32')('finds Claude WinGet when the current process PATH is missing', async () => {
    const packageRoot = path.join(fixture.root, 'Microsoft', 'WinGet', 'Packages', 'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe');
    await mkdir(packageRoot, { recursive: true });
    const native = path.join(packageRoot, 'claude.exe');
    await writeFile(native, '');
    expect(await findExecutable('claude', { LocalAppData: fixture.root, Path: '' })).toEqual({ file: native, prefix: [] });
  });

  it.skipIf(process.platform !== 'win32')('resolves npm .cmd shims to the approved executable or script without calling cmd.exe', async () => {
    const app = path.join(fixture.root, 'node_modules');
    const bin = path.join(app, '.bin');
    const claude = path.join(app, '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    const codex = path.join(app, '@openai', 'codex', 'bin', 'codex.js');
    for (const file of [claude, codex, path.join(bin, 'claude.cmd'), path.join(bin, 'codex.cmd')]) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, '');
    }
    expect(await findExecutable('claude', { PATH: '"' + bin + '"' })).toEqual({ file: claude, prefix: [] });
    expect(await findExecutable('codex', { PATH: bin })).toEqual({ file: process.execPath, prefix: [codex] });
    expect(await findExecutable('claude', { PATH: 'node_modules/.bin' })).toBeNull();
  });

  it('returns only the ChatGPT plan from the official account RPC and leaves refresh off', async () => {
    const adapter = new CodexAdapter(async () => ({ file: 'fake', prefix: [] }), async (_file, argv, options) => {
      const base = { reason: 'exited' as const, exitCode: 0, signal: null, durationMs: 1, stdout: '', stderr: '' };
      if (argv[0] === 'login') return { ...base, stdout: 'Logged in using ChatGPT' };
      const commands: string[] = [];
      const stdin = { write(line: string) { commands.push(line); }, end() {} };
      options.onStdout?.('not JSON\n{"id":0,"result":{}}\n', stdin);
      expect(commands.join('')).toContain('"method":"account/read","params":{"refreshToken":false}');
      options.onStdout?.('{"id":1,"result":{"account":{"type":"chatgpt","planType":"plus","email":"discard@example.com"}}}\n', stdin);
      return base;
    });
    expect(await adapter.readChatGptPlan(fixture.root)).toBe('plus');
  });

  it('the Claude adapter reads the configured official status-line cache', async () => {
    const { vi } = await import('vitest');
    vi.stubEnv('CLAUDE_CONFIG_DIR', fixture.root);
    try {
      const at = new Date();
      await recordClaudeStatusLine({ rate_limits: { five_hour: {
        used_percentage: 15, resets_at: Math.floor(at.getTime() / 1000) + 3600,
      } } }, path.join(fixture.root, 'modelmesh', 'telemetry.json'), at);
      expect((await new ClaudeAdapter().getQuota()).windows).toEqual([expect.objectContaining({ remainingPercent: 85 })]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
