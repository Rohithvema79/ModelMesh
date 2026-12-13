import { recordClaudeStatusLine } from '../adapters/claude-statusline-store.js';

const file = process.argv[2];
if (file) {
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > 512_000) throw new Error('Status-line payload exceeds its limit.');
      chunks.push(buffer);
    }
    const input: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const status = await recordClaudeStatusLine(input, file);
    const quota = status?.windows.map((window) =>
      (window.id === 'five_hour' ? '5h' : '7d') + ' ' + (window.remainingPercent === null ? 'unknown' : window.remainingPercent.toFixed(1) + '% left'));
    const context = status?.contextWindow?.usedPercent;
    console.log(['ModelMesh', ...(quota ?? []), ...(context != null ? ['context ' + context + '% used'] : [])].join(' | '));
  } catch {
    // Do not display the raw payload or paths from a failed native callback.
    console.log('ModelMesh | telemetry unavailable');
    process.exitCode = 1;
  }
}
