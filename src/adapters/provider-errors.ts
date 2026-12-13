import type { AgentResult } from '../protocols/result.js';

export function classifyProviderError(message: string): AgentResult['errorCategory'] {
  if (/\b(?:401 Unauthorized|authentication_error|invalid_api_key|not logged in)\b/i.test(message)) return 'authentication';
  if (/\b(?:429 Too Many Requests|rate_limit_error|usage_limit_reached|rate_limit_exceeded|insufficient_quota)\b/i.test(message)) return 'quota';
  return null;
}
