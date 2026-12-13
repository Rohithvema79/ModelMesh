import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ClaudeAdapter } from '../../src/adapters/claude-adapter.js';
import { CodexAdapter } from '../../src/adapters/codex-adapter.js';
import { workflowCommand } from '../../src/cli/workflow.js';
import { inspectAgent } from '../../src/core/routing/resources.js';
import type { ProcessResult } from '../../src/core/process/process-runner.js';
import { unknownQuota } from '../../src/protocols/agent-state.js';
import type { QuotaSnapshot } from '../../src/protocols/agent-state.js';
import { testWorkspace } from '../fixtures/task.js';

const executable = async () => ({ file: 'provider-fixture', prefix: [] });
const result = (stdout: string, exitCode = 0): ProcessResult => ({
  reason: 'exited', stdout, stderr: '', exitCode, durationMs: 1, signal: null,
});

function codexAccount(account: unknown, requiresOpenaiAuth = true, loginStatus = 'Logged in using ChatGPT') {
  const probe = new CodexAdapter(executable, async (_file, args, options) => {
    if (args[0] === '--version') return result('codex-cli 0.177.3');
    if (args.join(' ') === 'login status') return result(loginStatus);
    expect(args).toEqual(['app-server']);
    const write = vi.fn();
    const input = { write, end() {} };
    options.onStdout?.('{"id":0,"result":{}}\n', input);
    expect(write.mock.calls.flat().join('')).toContain('"method":"account/read","params":{"refreshToken":false}');
    expect(write.mock.calls.flat().join('')).not.toContain('turn/start');
    options.onStdout?.(JSON.stringify({ id: 1, result: { account, requiresOpenaiAuth } }) + '\n', input);
    return result('');
  });
  return probe;
}

function claudeAccount(payload: unknown, exitCode = 0) {
  return new ClaudeAdapter(executable, async (_file, args, options) => {
    if (args[0] === '--version') return result('2.1.341 (Claude Code)');
    expect(args).toEqual(['auth', 'status']);
    expect(options.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    return result(JSON.stringify(payload), exitCode);
  });
}

function verifiedQuota(provider: 'codex' | 'claude'): QuotaSnapshot {
  return {
    provider, model: null, provenance: 'provider', status: 'available', source: 'official fixture',
    observedAt: new Date().toISOString(),
    windows: [300, 10080].map((durationMinutes) => ({
      id: provider + '/' + (durationMinutes === 300 ? 'primary' : 'secondary'), durationMinutes,
      usedPercent: 20, remainingPercent: 80, resetsAt: new Date(Date.now() + 2 * 3600_000).toISOString(), confidence: 'verified',
    })),
  };
}

describe('official account status', () => {
  it.each([
    [{ type: 'chatgpt', planType: 'plus', email: 'discard@example.com' }, true, 'subscription', 'plus', 'authenticated'],
    [{ type: 'chatgpt', planType: 'free' }, true, 'free', 'free', 'authenticated'],
    [{ type: 'chatgpt', planType: 'future_plan' }, true, 'unknown', null, 'authenticated'],
    [{ type: 'chatgpt' }, true, 'unknown', null, 'authenticated'],
    [{ type: 'apiKey' }, true, 'api', null, 'authenticated'],
    [{ type: 'amazonBedrock', credentialSource: 'awsManaged' }, false, 'third-party', null, 'unknown'],
    [{ type: 'amazonBedrock', usesCodexManagedCredentials: true }, false, 'third-party', null, 'authenticated'],
    [{ type: 'gcp' }, false, 'third-party', null, 'unknown'],
    [{ type: 'chatgpt', planType: 'self_serve_business_usage_based' }, true, 'unknown', 'self_serve_business_usage_based', 'authenticated'],
    [{ type: 'chatgpt', planType: 'plus' }, false, 'unknown', null, 'unknown'],
    [null, true, 'unknown', null, 'unauthenticated'],
  ])('classifies Codex status %j with active OpenAI auth %j', async (account, openai, billingMode, subscriptionPlan, authentication) => {
    const probe = await codexAccount(account, openai).getAccountStatus('.');
    expect(probe).toMatchObject({ authentication: { status: authentication }, account: { billingMode, subscriptionPlan } });
    expect(JSON.stringify(probe)).not.toContain('discard@example.com');
  });

  it('uses the active App Server provider when the saved login is an API key', async () => {
    const adapter = codexAccount({ type: 'gcp' }, false, 'Logged in using an API key');
    expect(await adapter.getAccountStatus('.')).toMatchObject({
      authentication: { status: 'unknown', method: 'third-party' }, account: { type: 'third-party', billingMode: 'third-party' },
    });
  });

  it.each([
    ['claude.ai', 'firstParty', 'max', 'subscription', 'max'],
    ['claude.ai', 'firstParty', 'free', 'free', 'free'],
    ['claude.ai', 'firstParty', null, 'unknown', null],
    ['oauth_token', 'firstParty', null, 'unknown', null],
    ['oauth_token', 'firstParty', 'max', 'unknown', null],
    ['api_key_helper', 'firstParty', 'max', 'api', null],
    ['third_party', 'vertex', 'max', 'third-party', null],
    ['claude.ai', 'bedrock', 'max', 'third-party', null],
    ['claude.ai', 'unrecognized-provider', 'max', 'unknown', null],
  ])('classifies Claude %s on %s with tier %s', async (authMethod, apiProvider, subscriptionType, billingMode, subscriptionPlan) => {
    const adapter = claudeAccount({ loggedIn: true, authMethod, apiProvider, subscriptionType, email: 'discard@example.com' });
    const probe = await adapter.getAccountStatus('.');
    expect(probe).toMatchObject({ authentication: { status: 'authenticated' }, account: { billingMode, subscriptionPlan } });
    expect(JSON.stringify(probe)).not.toContain('discard@example.com');
  });

  it('keeps an account-scope override out of the probe and prevents using cached subscription evidence', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'never-forward-this');
    try {
      const adapter = claudeAccount({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro' });
      const resource = await inspectAgent(adapter, '.', verifiedQuota('claude'));
      expect(resource).toMatchObject({ account: { billingMode: 'unknown' }, canUseSubscription: false, subscriptionQuota: 'unknown' });
      expect(JSON.stringify(resource)).not.toContain('never-forward-this');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('does not treat an expired Claude OAuth sign-in as active', async () => {
    const adapter = claudeAccount({ loggedIn: true, authMethod: 'oauth_token', loginExpiresAt: '2000-01-01T00:00:00Z' });
    expect(await adapter.getAccountStatus('.')).toMatchObject({
      authentication: { status: 'unauthenticated' }, account: { billingMode: 'unknown', subscriptionPlan: null },
    });
  });

  it('keeps subscription quota and context separate from billing and rejects simulated evidence', async () => {
    const adapter = claudeAccount({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' });
    const quota = verifiedQuota('claude');
    const contextWindow = {
      observedAt: quota.observedAt, model: 'claude-fixture', capacityTokens: 100_000, usedPercent: null, remainingPercent: null,
      totalInputTokens: null, totalOutputTokens: null, currentUsage: null,
    };
    const resource = await inspectAgent(adapter, '.', { ...quota, contextWindow });
    expect(resource).toMatchObject({ subscriptionQuota: 'available', contextCapacity: { tokens: 100_000 },
      routingEligibility: { eligible: true } });
    expect(resource.verifiedSubscriptionWindows).toHaveLength(2);
    const simulated = await inspectAgent(adapter, '.', { ...quota, contextWindow, provenance: 'simulated' });
    expect(simulated).toMatchObject({ subscriptionQuota: 'unknown', contextCapacity: null, routingEligibility: { eligible: false } });
    expect(simulated.verifiedSubscriptionWindows).toEqual([]);
    const api = claudeAccount({ loggedIn: true, authMethod: 'api_key' });
    expect(await inspectAgent(api, '.', quota)).toMatchObject({
      subscriptionQuota: 'not_applicable', verifiedSubscriptionWindows: [], routingEligibility: { eligible: false },
    });
  });
});

describe('workflow account preflight', () => {
  const estimated = { complexity: 'medium', inputTokens: 2000, outputTokens: 1000, estimatedMinutes: 2 };

  it('returns resource analysis and routing from plan-only without creating an integration workspace or state store', async () => {
    const fixture = await testWorkspace();
    vi.stubEnv('MODELMESH_HOME', fixture.state);
    try {
      const planFile = path.join(fixture.root, 'plan.json');
      await writeFile(planFile, JSON.stringify({
        id: 'read-only-preflight', workspace: fixture.work, baseCommit: 'a'.repeat(40), contracts: [],
        requirements: ['Implement the project'], architecture: ['Use a local project'], stack: ['Node'],
        acceptanceCriteria: ['Works'], tasks: [{
          id: 'implement', description: 'Write the app', category: 'implementation', kind: 'worker', dependencies: [],
          assignedAgent: null, relevantFiles: [], allowedPaths: ['app.mjs'], expectedOutputs: ['app.mjs'], contracts: [],
          contractVersion: 1, estimates: estimated, acceptanceTests: ['Works'], maxRetries: 0,
        }],
        strategy: { mode: 'live', origin: 'codex', maxConcurrent: 2, providers: ['codex', 'claude'].map((provider) => ({
          provider, billing: provider === 'codex' ? 'unknown' : 'subscription', contextCapacityTokens: 100_000,
          tokensPerPercentagePoint: { fiveHour: 2000, weekly: 5000 }, maxConcurrent: 1,
        })) },
      }));
      const readCodexQuota = vi.fn(async (live: boolean) => live ? verifiedQuota('codex') : unknownQuota('codex', 'metadata disabled'));
      const options = {
        adapters: [
          codexAccount({ type: 'chatgpt', planType: 'plus' }),
          claudeAccount({ loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' }),
        ],
        signal: new AbortController().signal,
        codexQuota: readCodexQuota, claudeQuota: async () => verifiedQuota('claude'),
      };
      const args = ['start', '--plan', planFile];
      expect(await workflowCommand([...args, '--plan-only'], options)).toMatchObject({
        status: 'plan-only', executesProviderModels: false,
        preflight: { status: 'single_agent_confirmation_required', eligibleAgents: ['codex'] },
        routing: { allocations: [{ taskId: 'implement', provider: 'codex' }], eligibility: {
          implement: [{ provider: 'codex', eligible: true }, { provider: 'claude', eligible: false }],
        } },
      });
      expect(readCodexQuota).toHaveBeenLastCalledWith(true);
      expect(await workflowCommand([...args, '--plan-only', '--no-live-codex'], options)).toMatchObject({
        preflight: { status: 'no_eligible_agents' },
      });
      await expect(workflowCommand(args, options)).rejects.toThrow(/do you want to proceed with single-agent execution/i);
      expect(await workflowCommand([...args, '--plan-only'], {
        ...options, adapters: [options.adapters[0]!, claudeAccount({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' })],
      })).toMatchObject({ preflight: { status: 'ready', eligibleAgents: ['claude', 'codex'] } });
      await expect(workflowCommand([...args, '--allow-single-agent'], {
        ...options, codexQuota: async () => unknownQuota('codex', 'telemetry unavailable'),
      })).rejects.toThrow(/no eligible subscription agents/i);
      await expect(access(fixture.state)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(access(path.join(fixture.work, 'app.mjs'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      vi.unstubAllEnvs();
      await fixture.dispose();
    }
  });
});
