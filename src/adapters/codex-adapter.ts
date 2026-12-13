import { unknownQuota } from '../protocols/agent-state.js';
import { z } from 'zod';
import { providerEnvironment } from '../utils/platform.js';
import { parseJsonObject } from '../core/process/output-parser.js';
import type { AccountProbe, AuthStatus } from './base-adapter.js';
import { codexChatGptAccount, hasCodexOverride, reportedAccount, unknownAccount, unknownAuth } from './account-status.js';
import { LocalCli } from './local-cli.js';
import { parseCodexQuota } from './quota-telemetry.js';

export class CodexAdapter extends LocalCli {
  readonly id = 'codex';
  readonly displayName = 'OpenAI Codex';
  protected readonly quotaTelemetry = 'Read-only ChatGPT rate windows through the official App Server.';
  protected readonly policy = 'ModelMesh prepares a handover for Codex. Account eligibility, execution and approval stay in the official client.';

  async getAuthenticationStatus(signal?: AbortSignal): Promise<AuthStatus> {
    const executable = await this.locate(this.id);
    if (!executable) return { status: 'unavailable', method: null };
    const result = await this.command(executable, ['login', 'status'], signal);
    const output = result.stdout + '\n' + result.stderr;
    if (result.reason === 'exited') {
      if (result.exitCode === 0 && /(?:^|\r?\n)Logged in using ChatGPT\s*(?:$|\r?\n)/i.test(output)) {
        return { status: 'authenticated', method: 'chatgpt' };
      }
      if (result.exitCode === 0 && /(?:^|\r?\n)Logged in using (?:an? )?API key\b/i.test(output)) {
        return { status: 'authenticated', method: 'api-key' };
      }
      if (result.exitCode === 0 && /(?:^|\r?\n)Logged in using (?:an? )?(?:Amazon )?Bedrock\b/i.test(output)) {
        return { status: 'authenticated', method: 'third-party' };
      }
      if (result.exitCode === 1 && /(?:^|\r?\n)Not logged in\b/i.test(output)) {
        return { status: 'unauthenticated', method: null };
      }
    }
    return { status: 'unknown', method: null };
  }

  async getAccountStatus(cwd: string, signal?: AbortSignal): Promise<AccountProbe> {
    const login = await this.getAuthenticationStatus(signal);
    const source = 'Codex CLI login status';
    if (login.status === 'unavailable') return { authentication: login, account: unknownAccount(source) };
    if (hasCodexOverride()) {
      return { authentication: unknownAuth, account: unknownAccount(source + ' (local credential or endpoint override)') };
    }
    const rpcSource = 'Codex App Server account/read';
    const payload = await this.readAppServer(cwd, { method: 'account/read', params: { refreshToken: false } }, signal, login);
    const result = z.object({
      account: z.object({ type: z.string(), planType: z.string().nullish(), credentialSource: z.string().optional(),
        usesCodexManagedCredentials: z.boolean().optional() }).nullable(),
      requiresOpenaiAuth: z.boolean().optional(),
    }).safeParse(payload);
    if (!result.success) {
      if (login.method === 'api-key' || login.method === 'third-party') {
        return { authentication: login, account: reportedAccount(login.method === 'api-key' ? 'api' : 'third-party', source) };
      }
      return { authentication: login, account: unknownAccount(source, login.method === 'chatgpt' ? 'chatgpt' : 'unknown') };
    }
    const { account, requiresOpenaiAuth } = result.data;
    if (account?.type === 'amazonBedrock' || account?.type === 'gcp') {
      const managed = account.type === 'amazonBedrock' &&
        (account.credentialSource === 'codexManaged' || account.usesCodexManagedCredentials === true);
      const authentication: AuthStatus = {
        status: managed ? 'authenticated' : 'unknown', method: 'third-party',
      };
      return { authentication, account: reportedAccount('third-party', rpcSource) };
    }
    if (requiresOpenaiAuth === false) {
      return { authentication: unknownAuth, account: unknownAccount(rpcSource + ' (active provider does not require OpenAI authentication)') };
    }
    if (account?.type === 'apiKey') {
      return { authentication: { status: 'authenticated', method: 'api-key' }, account: reportedAccount('api', rpcSource) };
    }
    if (account?.type === 'chatgpt') {
      const plan = account.planType?.toLowerCase() ?? '';
      const authentication = { status: 'authenticated', method: 'chatgpt' } as const;
      return { authentication, account: codexChatGptAccount(plan, rpcSource) };
    }
    return { authentication: account === null && requiresOpenaiAuth === true ? { status: 'unauthenticated', method: null } : unknownAuth,
      account: unknownAccount(rpcSource) };
  }

  async getQuota() {
    return unknownQuota(this.id, 'Run modelmesh quota --live-codex for the official account query');
  }

  async readRateLimits(cwd: string, signal?: AbortSignal) {
    const unavailable = unknownQuota(this.id, 'Codex App Server account/rateLimits/read');
    if (hasCodexOverride()) return unavailable;
    const payload = await this.readAppServer(cwd, { method: 'account/rateLimits/read' }, signal);
    return payload === undefined ? unavailable : { ...parseCodexQuota(payload), provenance: 'provider' as const };
  }

  async readLocalSubscriptionAvailability(cwd: string, signal?: AbortSignal) {
    const payload = await this.readAppServer(cwd, { method: 'account/rateLimits/read' }, signal);
    const credit = z.object({
      rateLimits: z.object({ credits: z.object({ hasCredits: z.literal(false), unlimited: z.literal(false) }) }),
    }).safeParse(payload);
    if (!credit.success) return null;
    return { ...parseCodexQuota(payload), provenance: 'provider' as const };
  }

  async readChatGptPlan(cwd: string, signal?: AbortSignal): Promise<string | null> {
    const { authentication, account } = await this.getAccountStatus(cwd, signal);
    return authentication.method === 'chatgpt' && account.billingMode === 'subscription' ? account.subscriptionPlan : null;
  }

  private async readAppServer(cwd: string, request: { method: 'account/rateLimits/read' | 'account/read'; params?: { refreshToken: false } },
    signal?: AbortSignal, login?: AuthStatus) {
    const executable = await this.locate(this.id);
    if (!executable || (!login && (await this.getAuthenticationStatus(signal)).method !== 'chatgpt')) return undefined;
    let buffer = '';
    let initialized = false;
    let payload: unknown;
    const init = {
      id: 0, method: 'initialize',
      params: { clientInfo: { name: 'modelmesh', title: 'ModelMesh', version: '0.1.0' } },
    };
    const result = await this.run(executable.file, [...executable.prefix, 'app-server'], {
      cwd, signal, env: providerEnvironment(), timeoutMs: 12_000, maxOutputBytes: 512_000,
      input: JSON.stringify(init) + '\n',
      onStdout(chunk, stdin) {
        buffer += chunk;
        for (;;) {
          const newline = buffer.indexOf('\n');
          if (newline < 0) break;
          const message = parseJsonObject(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
          if (!message) continue;
          if (message.id === 0 && !initialized) {
            if (!message.result || message.error) { stdin.end(); break; }
            initialized = true;
            stdin.write('{"method":"initialized","params":{}}\n' + JSON.stringify({ id: 1, ...request }) + '\n');
          } else if (message.id === 1 && initialized) {
            if (!message.error) payload = message.result;
            stdin.end();
            break;
          }
        }
      },
    });
    return result.reason === 'exited' && result.exitCode === 0 ? payload : undefined;
  }
}
