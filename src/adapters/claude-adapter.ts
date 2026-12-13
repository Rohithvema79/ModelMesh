import { z } from 'zod';
import type { AccountProbe, AuthStatus } from './base-adapter.js';
import { claudeSubscriptionPlans, hasClaudeOverride, reportedAccount, unknownAccount, unknownAuth } from './account-status.js';
import { LocalCli } from './local-cli.js';
import { parseJsonObject } from '../core/process/output-parser.js';
import { readClaudeStatusLine } from './claude-statusline-store.js';

const Authentication = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string().optional(),
  apiProvider: z.unknown().optional(),
  subscriptionType: z.unknown().optional(),
  loginExpiresAt: z.unknown().optional(),
});
const methods: ReadonlyMap<string, AuthStatus['method']> = new Map([
  ['claude.ai', 'claude.ai'], ['api_key', 'api-key'], ['api_key_helper', 'api-key'],
  ['third_party', 'third-party'], ['oauth_token', 'provider-token'],
]);
const externalProviders = new Set(['bedrock', 'vertex', 'foundry', 'gateway', 'claudeappsgateway', 'anthropicplatformaws', 'anthropicplatformgcp']);

export class ClaudeAdapter extends LocalCli {
  readonly id = 'claude';
  readonly displayName = 'Anthropic Claude Code';
  protected readonly quotaTelemetry = 'Local official status-line cache with optional explicit capture import.';
  protected readonly policy = 'Run Claude Code directly. ModelMesh does not route consumer subscription credentials or invoke Claude Code model turns.';

  async getAuthenticationStatus(signal?: AbortSignal): Promise<AuthStatus> {
    return (await this.probeAuthentication(signal)).authentication;
  }

  private async probeAuthentication(signal?: AbortSignal) {
    const executable = await this.locate(this.id);
    if (!executable) return { authentication: { status: 'unavailable', method: null } satisfies AuthStatus };
    const result = await this.command(executable, ['auth', 'status'], signal);
    const parsed = Authentication.safeParse(parseJsonObject(result.stdout));
    if (result.reason !== 'exited' || !parsed.success) return { authentication: unknownAuth };
    if (result.exitCode === 1 && !parsed.data.loggedIn) return { authentication: { status: 'unauthenticated', method: null } satisfies AuthStatus };
    if (result.exitCode === 0 && parsed.data.loggedIn) {
      const authentication: AuthStatus = { status: 'authenticated', method: methods.get(parsed.data.authMethod ?? '') ?? null };
      return { authentication, status: parsed.data };
    }
    return { authentication: unknownAuth };
  }

  async getAccountStatus(_cwd: string, signal?: AbortSignal): Promise<AccountProbe> {
    const { authentication, status } = await this.probeAuthentication(signal);
    const source = 'Claude Code auth status';
    if (authentication.status !== 'unavailable' && hasClaudeOverride()) {
      return { authentication: unknownAuth, account: unknownAccount(source + ' (local credential or endpoint override)') };
    }
    if (!status) return { authentication, account: unknownAccount(source) };
    const provider = typeof status.apiProvider === 'string' ? status.apiProvider.toLowerCase() : '';
    if (authentication.method === 'third-party' || externalProviders.has(provider)) {
      return { authentication, account: reportedAccount('third-party', source) };
    }
    if (provider && provider !== 'firstparty') return { authentication, account: unknownAccount(source) };
    if (authentication.method === 'api-key') return { authentication, account: reportedAccount('api', source) };
    if ((authentication.method === 'claude.ai' || authentication.method === 'provider-token')
      && typeof status.loginExpiresAt === 'string' && Date.parse(status.loginExpiresAt) <= Date.now()) {
      return { authentication: { status: 'unauthenticated', method: null },
        account: unknownAccount(source, authentication.method === 'claude.ai' ? 'claude.ai' : 'unknown') };
    }
    if (authentication.method !== 'claude.ai') return { authentication, account: unknownAccount(source) };
    const plan = typeof status.subscriptionType === 'string' ? status.subscriptionType.toLowerCase() : '';
    return { authentication, account: plan === 'free' ? reportedAccount('free', source, plan)
      : claudeSubscriptionPlans.has(plan) ? reportedAccount('subscription', source, plan) : unknownAccount(source, 'claude.ai') };
  }

  async getQuota() {
    return readClaudeStatusLine();
  }
}
