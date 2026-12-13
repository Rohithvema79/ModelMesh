import { describe, expect, it, vi } from 'vitest';
import { CodexAdapter } from '../../src/adapters/codex-adapter.js';
import { ClaudeAdapter } from '../../src/adapters/claude-adapter.js';
import { manualQuota, parseClaudeQuota, parseCodexQuota } from '../../src/adapters/quota-telemetry.js';
import { diagnosticExport, doctor } from '../../src/cli/diagnostics.js';
import { AgentRegistry } from '../../src/adapters/registry.js';
import { MockAdapter } from '../../src/adapters/mock-adapter.js';
import type { ProcessResult } from '../../src/core/process/process-runner.js';
import { providerEnvironment } from '../../src/utils/platform.js';
import { task } from '../fixtures/task.js';

const executable = async () => ({ file: process.execPath, prefix: [] });
const outcome = (fields: Partial<ProcessResult> = {}): ProcessResult => ({
  stdout: '', stderr: '', exitCode: 0, durationMs: 1, reason: 'exited', signal: null, ...fields,
});

describe('provider probes', () => {
  it('handles a missing executable without running a subprocess', async () => {
    const run = vi.fn(async () => outcome());
    const adapter = new ClaudeAdapter(async () => null, run);
    expect(await adapter.detect()).toMatchObject({ status: 'missing' });
    expect(await adapter.getAuthenticationStatus()).toEqual({ status: 'unavailable', method: null });
    expect(run).not.toHaveBeenCalled();
  });

  it('inspects CLI versions and handles unsupported output', async () => {
    const adapter = new CodexAdapter(executable, async () => outcome({ stdout: 'codex-cli 0.174.0-alpha.17' }));
    expect(await adapter.detect()).toMatchObject({ status: 'available', version: '0.174.0-alpha.17' });
    expect(await new CodexAdapter(executable, async () => outcome({ stdout: 'unknown' })).detect())
      .toMatchObject({ status: 'unsupported', version: null });
  });

  it('reports Codex sign-in methods while leaving account entitlement unverified', async () => {
    expect(await new CodexAdapter(executable, async () => outcome({ stderr: 'Logged in using ChatGPT\n' })).getAuthenticationStatus())
      .toEqual({ status: 'authenticated', method: 'chatgpt' });
    expect(await new CodexAdapter(executable, async () => outcome({ stdout: 'Logged in using an API key - private' })).getAuthenticationStatus())
      .toEqual({ status: 'authenticated', method: 'api-key' });
    expect(await new CodexAdapter(executable, async () => outcome({ stderr: 'Not logged in', exitCode: 1 })).getAuthenticationStatus())
      .toEqual({ status: 'unauthenticated', method: null });
  });

  it('distinguishes Claude auth failure from bad JSON and discards personal fields', async () => {
    expect(await new ClaudeAdapter(executable, async () => outcome({ stdout: '{"loggedIn":true,"authMethod":"claude.ai","email":"private@example.com"}' })).getAuthenticationStatus())
      .toEqual({ status: 'authenticated', method: 'claude.ai' });
    expect(await new ClaudeAdapter(executable, async () => outcome({ exitCode: 1, stdout: '{"loggedIn":false}' })).getAuthenticationStatus())
      .toEqual({ status: 'unauthenticated', method: null });
    expect(await new ClaudeAdapter(executable, async () => outcome({ stdout: 'diagnostic' })).getAuthenticationStatus())
      .toEqual({ status: 'unknown', method: null });
  });

  it('does not initiate an App Server query on API-key sign-in', async () => {
    const run = vi.fn(async () => outcome({ stdout: 'Logged in using an API key' }));
    expect((await new CodexAdapter(executable, run).readRateLimits('.')).status).toBe('unknown');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('provides OS and tool diagnostics without requiring real provider accounts', async () => {
    const result = await doctor(new AgentRegistry([new MockAdapter()]));
    expect(result.os.platform).toBe(process.platform);
    expect(result.node).toBe(process.version);
    expect(result.agents[0]?.availability.status).toBe('available');
  });

  it.each(['api', 'unknown', 'free', 'third-party'] as const)('blocks handover for %s billing', async (billingMode) => {
    const adapter = new ClaudeAdapter(executable, async () => outcome({ stdout: '2.1.346' }));
    vi.spyOn(adapter, 'getAccountStatus').mockResolvedValue({
      authentication: { status: 'authenticated', method: 'provider-token' },
      account: { type: billingMode, billingMode, subscriptionPlan: null, source: 'fixture' },
    });
    expect(await adapter.executeTask(task(process.cwd(), { target: 'claude' }), {
      workspace: process.cwd(), attempt: 1, signal: new AbortController().signal,
    })).toMatchObject({ status: 'blocked_by_provider_policy', errorCategory: 'policy' });
  });

  it('omits private paths, IDs, and arbitrary provider text from the diagnostic export', async () => {
    const adapter = new ClaudeAdapter(executable, async () => outcome({ stdout: '2.1.346' }));
    vi.spyOn(adapter, 'getAccountStatus').mockResolvedValue({
      authentication: { status: 'authenticated', method: 'api-key' },
      account: { type: 'api', billingMode: 'api', subscriptionPlan: 'private-plan-name', source: 'private@example.org' },
    });
    const report = await doctor(new AgentRegistry([adapter]));
    report.runtime.location = '/private/user/path with spaces/index.js';
    const exported = diagnosticExport(report);
    expect(exported.agents[0]).toMatchObject({ billing: 'api', routingEligible: false, subscriptionQuota: 'not_applicable' });
    expect(JSON.stringify(exported)).not.toMatch(/private|index\.js|account\/read|modelmesh-delegate/i);
  });

  it('builds a provider environment without general application or billing credentials', () => {
    vi.stubEnv('OPENAI_API_KEY', 'example');
    vi.stubEnv('ANTHROPIC_API_KEY', 'example');
    vi.stubEnv('MODELMESH_ARBITRARY_SECRET', 'example');
    try {
      const env = providerEnvironment();
      expect(env).not.toHaveProperty('OPENAI_API_KEY');
      expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
      expect(env).not.toHaveProperty('MODELMESH_ARBITRARY_SECRET');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('quota telemetry', () => {
  it('normalizes multiple documented buckets and keeps missing values null', () => {
    const quota = parseCodexQuota({
      rateLimitsByLimitId: {
        codex: {
          primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1770000000 },
          secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: 1770800000 },
        },
        special: { primary: { windowDurationMins: 300 } },
      },
    });
    expect(quota.status).toBe('partial');
    expect(quota.windows).toEqual([
      expect.objectContaining({ id: 'codex/primary', remainingPercent: 75, confidence: 'verified' }),
      expect.objectContaining({ id: 'codex/secondary', remainingPercent: 100 }),
      expect.objectContaining({ id: 'special/primary', usedPercent: null, remainingPercent: null, resetsAt: null }),
    ]);
    expect(parseCodexQuota({ unexpected: true }).windows).toEqual([]);
  });

  it('parses Claude status-line windows and excludes unrelated data', () => {
    const payload = { model: { private: 'irrelevant' }, rate_limits: {
      five_hour: { used_percentage: 88, resets_at: 1770000000 },
      seven_day: { used_percentage: 10, resets_at: 1770200000 },
    } };
    const quota = parseClaudeQuota(payload);
    expect(quota.status).toBe('available');
    expect(quota.windows.map((entry) => [entry.remainingPercent, entry.durationMinutes])).toEqual([[12, 300], [90, 10080]]);
    expect(quota.model).toBeNull();
    expect(parseClaudeQuota({ rate_limits: {} }).status).toBe('unknown');
    expect(parseClaudeQuota({ rate_limits: { five_hour: { used_percentage: 120 } } }).status).toBe('unknown');
    expect(manualQuota([quota])[0]?.windows[0]?.confidence).toBe('estimated');
  });
});
