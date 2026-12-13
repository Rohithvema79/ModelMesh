import type { AccountStatus, AuthStatus } from './base-adapter.js';

export const codexSubscriptionPlans = new Set(['go', 'plus', 'pro', 'prolite', 'promax', 'team', 'business', 'enterprise', 'edu']);
const otherCodexPlans = new Set(['self_serve_business_prolite', 'self_serve_business_usage_based', 'ent26', 'hc_consumption',
  'law', 'finserv', 'enterprise_cbp_automation', 'enterprise_cbp_usage_based', 'edu_plus', 'edu_pro', 'sci', 'sci_plus']);
export const claudeSubscriptionPlans = new Set(['pro', 'max', 'ultra', 'team', 'enterprise']);

export function unknownAccount(source: string, type: AccountStatus['type'] = 'unknown'): AccountStatus {
  return { type, subscriptionPlan: null, billingMode: 'unknown', source };
}

export function reportedAccount(billingMode: Exclude<AccountStatus['billingMode'], 'unknown'>,
  source: string, subscriptionPlan: string | null = null): AccountStatus {
  return { type: billingMode, subscriptionPlan, billingMode, source };
}

export function codexChatGptAccount(plan: string, source: string): AccountStatus {
  if (plan === 'free') return reportedAccount('free', source, plan);
  if (codexSubscriptionPlans.has(plan)) return reportedAccount('subscription', source, plan);
  return { ...unknownAccount(source, 'chatgpt'), subscriptionPlan: otherCodexPlans.has(plan) ? plan : null };
}

// The children keep their existing sanitized environment. A local sign-in probe
// cannot establish the active billing mode when that environment omits an override.
export function authenticationOverride(keys: RegExp) {
  return Object.keys(process.env).some((name) => keys.test(name));
}

export function hasCodexOverride() {
  return authenticationOverride(/^(?:OPENAI_API_KEY|OPENAI_BASE_URL|AZURE_OPENAI_API_KEY|CODEX_API_KEY|CODEX_ACCESS_TOKEN)$/i);
}

export function hasClaudeOverride() {
  return authenticationOverride(/^(?:ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_BASE_URL|ANTHROPIC_PROFILE|ANTHROPIC_FEDERATION_[A-Z_]+|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_(?:BEDROCK|VERTEX|FOUNDRY|ANTHROPIC_PLATFORM_AWS|ANTHROPIC_PLATFORM_GCP))$/i);
}

export const unknownAuth: AuthStatus = { status: 'unknown', method: null };
