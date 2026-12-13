import { spawn } from 'node:child_process';

const [mode = 'dev', port = '3000'] = process.argv.slice(2);
if (!['dev', 'start'].includes(mode) || !/^\d{1,5}$/.test(port)) {
  throw new Error('Usage: node scripts/serve.mjs [dev|start] [port]');
}

const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', mode, '--hostname', '127.0.0.1', '--port', port], {
  stdio: 'inherit',
  env: { ...process.env, MODELMESH_LOCAL_DOWNLOADS: '1', NEXT_TELEMETRY_DISABLED: '1' },
});
child.on('exit', (code) => { process.exitCode = code ?? 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
