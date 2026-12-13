const markers = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|AKIA[A-Z0-9]{16}|xox[bpars]-[A-Za-z0-9-]{10,})\b/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
  /\bBearer[ \t]+[A-Za-z0-9._~+/-]{8,}=*/gi,
  /(["']?(?:[\w.-]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|password|passwd|secret)|authorization)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}\]]+)/gi,
];

export function redact(value: string): string {
  for (const marker of markers) {
    value = value.replace(marker, (_match, prefix) =>
      typeof prefix === 'string' ? prefix + '[REDACTED]' : '[REDACTED]');
  }
  // Strip terminal controls and visual direction overrides from untrusted content.
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');
}

export function containsSensitiveText(value: string): boolean {
  return markers.some((marker) => {
    const found = marker.test(value);
    marker.lastIndex = 0;
    return found;
  });
}
