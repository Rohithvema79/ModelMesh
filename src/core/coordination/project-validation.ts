import path from 'node:path';
import { runProcess } from '../process/process-runner.js';
import { providerEnvironment } from '../../utils/platform.js';
import { checkFile } from '../../security/paths.js';
import { redact } from '../../security/secret-redactor.js';
import { validateTypeScript } from './contracts.js';
import { readOwnedChange, validationScript } from './project-git.js';

export async function syntaxChecks(workspace: string, files: string[]): Promise<void> {
  for (const file of files) {
    if (/\.[cm]?tsx?$/.test(file)) validateTypeScript(file, (await readOwnedChange(workspace, file)).toString('utf8'));
    if (file.endsWith('.json')) {
      try { JSON.parse((await readOwnedChange(workspace, file)).toString('utf8')); }
      catch { throw new Error('Invalid JSON output: ' + file); }
    }
    if (/\.[cm]?js$/.test(file)) {
      const result = await runProcess(process.execPath, ['--check', path.join(workspace, file)], {
        cwd: workspace, env: providerEnvironment(), timeoutMs: 5000, maxOutputBytes: 16_000,
      });
      if (result.reason !== 'exited' || result.exitCode !== 0) throw new Error('JavaScript syntax failed: ' + file);
    }
  }
}

export async function projectChecks(workspace: string, scripts: string[], options: {
  approved: boolean; signal?: AbortSignal; tools?: string; timeoutMs?: number; taskId?: string;
}) {
  if (scripts.length && !options.approved) throw new Error('Review the validation scripts and rerun with --run-reviewed-code.');
  const results = [];
  for (const script of scripts) {
    const file = await checkFile(workspace, validationScript(script));
    if (!file) throw new Error('Missing validation script ' + script + '.');
    const executable = process.execPath;
    const result = await runProcess(executable, [
      '--permission', '--allow-fs-read=' + workspace,
      ...(options.tools ? ['--allow-fs-read=' + options.tools] : []), file, options.taskId ?? 'project',
    ], {
      cwd: workspace, env: providerEnvironment(), signal: options.signal,
      timeoutMs: options.timeoutMs ?? 20_000, maxOutputBytes: 64_000,
    });
    const report = { script, durationMs: result.durationMs, exitCode: result.exitCode };
    if (result.reason !== 'exited' || result.exitCode !== 0) {
      throw new Error(script + ' rejected the candidate (' + result.reason + '): ' + redact((result.stderr || result.stdout).slice(0, 1800)).trim());
    }
    results.push(report);
  }
  return results;
}
