import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNode, verifyRelease } from './distribution/release-lib.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const release = path.join(repo, 'release');
const { manifest } = await verifyRelease(release);
const root = await mkdtemp(path.join(await realpath(tmpdir()), 'mesh Vérification '));
const sandboxRelease = path.join(root, 'down loaded');
const project = path.join(root, 'project é');
const installRoot = path.join(root, 'runtime é');
const state = path.join(root, 'project history');
const fakeHome = path.join(root, 'isolated home');
const bin = path.join(fakeHome, 'bin');
const launcher = path.join(installRoot, 'modelmesh.mjs');
const env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, LOCALAPPDATA: fakeHome, APPDATA: fakeHome,
  CODEX_HOME: path.join(fakeHome, '.codex'), CLAUDE_CONFIG_DIR: path.join(fakeHome, '.claude'), MODELMESH_HOME: state,
  npm_config_cache: path.join(fakeHome, 'empty npm cache') };
for (const key of Object.keys(env)) {
  if (/^(?:openai_|anthropic_|codex_|claude_|modelmesh_)/i.test(key)
    && !['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'MODELMESH_HOME'].includes(key)) delete env[key];
}
const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
env[pathKey] = [bin, path.dirname(process.execPath), env[pathKey]].filter(Boolean).join(path.delimiter);

const report = [];
try {
  await mkdir(sandboxRelease);
  tar('-xf', path.join(release, manifest.installation.bundle), '-C', sandboxRelease);
  await verifyRelease(sandboxRelease);
  for (const skill of manifest.artifacts.filter(({ kind }) => kind === 'skill')) {
    const archive = path.join(release, skill.file);
    const names = tar('-tf', archive).trim().split(/\r?\n/);
    assert.deepEqual(names, ['modelmesh-delegate/SKILL.md', 'modelmesh-delegate/references/WORKFLOW.md', 'modelmesh-delegate/package.json', 'INSTALL.md']);
    const metadata = JSON.parse(tar('-xOf', archive, 'modelmesh-delegate/package.json'));
    assert.equal(metadata.sourceSha256, skill.sourceSha256);
    assert.equal(metadata.runtimeVersion, manifest.version);
  }
  await mkdir(bin, { recursive: true });
  for (const provider of ['claude', 'codex']) await installProbeFixture(provider);
  await mkdir(path.join(project, '.claude'), { recursive: true });
  const settings = path.join(project, '.claude', 'settings.json');
  await writeFile(settings, '{"statusLine":{"type":"command","command":"existing-local-statusline"}}\n');
  const savedSettings = await readFile(settings);

  const first = install(sandboxRelease, 'install', '--project', project, '--provider', 'codex');
  assert.equal(first.version, manifest.version);
  assert.equal(first.skills[0].detection.status, 'available');
  assert.equal(first.skills.length, 1);
  const second = install(sandboxRelease, 'install', '--project', project, '--provider', 'claude');
  assert.equal(second.reusedRuntime, true);
  const status = install(sandboxRelease, 'status');
  assert.equal(status.runtime.protocol, 1);
  assert.equal(status.skills.length, 2);
  for (const skill of status.skills) {
    assert.equal(skill.compatible, true);
    assert.equal(skill.receipt.runtime, launcher);
    assert.equal(skill.detection.status, 'available');
    assert.match(await readFile(skill.file, 'utf8'), /subscription/i);
  }
  assert.match(runNode([launcher, 'skill-reference'], { cwd: project, env }), /eligible coding subscriptions/);
  report.push('Offline runtime, later second skill, Windows npm shims or POSIX launchers, shared discovery and compatibility');

  const doctor = cli('doctor', '--no-live-codex');
  assert.equal(doctor.runtime.billing, 'subscription-only');
  assert.equal(doctor.agents.find((agent) => agent.id === 'codex').account.billingMode, 'subscription');
  assert.equal(doctor.agents.find((agent) => agent.id === 'claude').account.billingMode, 'api');
  const exported = path.join(root, 'safe diagnostic.json');
  cli('doctor', '--no-live-codex', '--export', exported);
  assert.doesNotMatch(await readFile(exported, 'utf8'), /Vérification|private@example\.com|existing-local-statusline/);
  assert.throws(() => cli('doctor', '--no-live-codex', '--export', exported));
  report.push('Official protocol fixtures, API exclusion, allowlisted diagnostic export and overwrite protection');

  git('init', '--template=');
  await writeFile(path.join(project, 'README.md'), 'Clean-room acceptance baseline.\n');
  git('add', 'README.md');
  git('-c', 'user.name=ModelMesh', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Acceptance baseline');
  const initial = git('rev-parse', 'HEAD');
  const livePlan = {
    id: 'prerelease-eligibility', requirements: ['Provide a TypeScript value.'], stack: ['TypeScript'], architecture: ['One module.'],
    workspace: project, baseCommit: initial, baseFiles: ['README.md'], contracts: [], acceptanceCriteria: ['Value is exported.'],
    tasks: [{ id: 'module', kind: 'worker', category: 'implementation', dependencies: [], assignedAgent: null,
      relevantFiles: [], description: 'Implement the value.', allowedPaths: ['src/value.ts'], expectedOutputs: ['src/value.ts'],
      contracts: [], contractVersion: 1, estimates: { inputTokens: 150, outputTokens: 100, estimatedMinutes: 1, complexity: 'low' },
      acceptanceTests: ['Value is exported.'], maxRetries: 1 }],
    strategy: { mode: 'live', origin: 'codex', maxConcurrent: 2, providers: ['codex', 'claude'].map((provider) => ({
      provider, billing: 'unknown', contextCapacityTokens: 100000, maxConcurrent: 1,
      tokensPerPercentagePoint: { fiveHour: 5000, weekly: 12000 },
    })), routingPolicy: {} },
  };
  const preview = cliInput(livePlan, 'workflow', 'start', '--plan', '-', '--plan-only');
  assert.equal(preview.status, 'plan-only');
  assert.equal(preview.executesProviderModels, false);
  assert.deepEqual(preview.preflight.eligibleAgents, ['codex']);
  assert.equal(preview.preflight.status, 'single_agent_confirmation_required');
  await assert.rejects(stat(state), { code: 'ENOENT' });
  assert.throws(() => cliInput(livePlan, 'workflow', 'start', '--plan', '-'), /single-agent/i);
  await assert.rejects(stat(state), { code: 'ENOENT' });
  const paused = cliInput(livePlan, 'workflow', 'start', '--plan', '-', '--allow-single-agent');
  const handover = paused.tasks[0].manualAction;
  assert.equal(handover.provider, 'codex');
  assert.throws(() => cliInput({ taskId: handover.taskId, agent: 'claude', status: 'completed', summary: 'Wrong provider' },
    'import', '--session', handover.sessionId, '--task', handover.taskId, '--result-file', '-'), /identity/);
  assert.throws(() => cliInput({ taskId: handover.taskId, agent: 'codex', status: 'completed', summary: 'API work', telemetry: { billing: 'api' } },
    'import', '--session', handover.sessionId, '--task', handover.taskId, '--result-file', '-'), /subscription execution/);
  const importOptions = ['import', '--session', handover.sessionId, '--task', handover.taskId, '--result-file', '-'];
  const rejected = rejectedCli({ taskId: handover.taskId, agent: 'codex', status: 'completed',
    summary: 'Implementation plan:\n1. Create the API.\n<tool_use>Write</tool_use>' }, ...importOptions);
  assert.equal(rejected.result.errorCategory, 'plan_only');
  rejectedCli(undefined, 'workflow', 'resume', '--id', livePlan.id);
  cli('project', 'recover', '--id', livePlan.id, '--task', 'module');
  const repair = cli('workflow', 'resume', '--id', livePlan.id, '--allow-single-agent').tasks[0].manualAction;
  await writeFile(path.join(repair.stage, 'src', 'value.ts'), 'export const result = 1;\n');
  cliInput({ taskId: repair.taskId, agent: 'codex', status: 'completed', summary: 'Offline fixture produced one artifact.' },
    'import', '--session', repair.sessionId, '--task', repair.taskId, '--result-file', '-');
  assert.equal(cli('workflow', 'resume', '--id', livePlan.id).integration.accepted, true);
  report.push('Plan-only preserves state, one-agent consent, malformed identity and API proof blocked, plan-only worker output rejected and repaired');

  const failure = rejectedCli(undefined, 'project', 'demo', '--id', 'stock-release', '--scenario', 'contract-mismatch');
  assert.equal(failure.tasks.backend.attempts[0].outcome, 'contract_violation');
  const frontend = failure.tasks.frontend.attempts[0].id;
  cli('project', 'recover', '--id', 'stock-release', '--task', 'backend');
  const accepted = cli('project', 'demo', '--id', 'stock-release', '--resume');
  assert.equal(accepted.status, 'completed');
  assert.equal(accepted.tasks.frontend.attempts[0].id, frontend);
  assert.equal(accepted.tasks.backend.attempts.length, 2);
  assert(accepted.metrics.checksPassed >= 6);
  assert(accepted.metrics.overlaps.some(({ durationMs }) => durationMs > 0));
  report.push('Packaged offline parallel stock workload, contract rejection, bounded recovery and validated integration');

  const broken = path.join(root, 'broken release');
  await cp(sandboxRelease, broken, { recursive: true });
  const runtime = manifest.artifacts.find((entry) => entry.kind === 'runtime');
  await writeFile(path.join(broken, runtime.file), 'corrupted');
  assert.throws(() => install(broken, 'update'), /checksum mismatch/);
  await rm(path.join(broken, runtime.file));
  assert.throws(() => install(broken, 'update'), /regular file/);
  await cp(path.join(release, runtime.file), path.join(broken, runtime.file));
  const altered = structuredClone(manifest);
  altered.artifacts.find((entry) => entry.kind === 'skill').protocol = 2;
  await writeFile(path.join(broken, 'release-manifest.json'), JSON.stringify(altered));
  assert.throws(() => install(broken, 'update'), /compatibility/);
  const original = structuredClone(manifest);
  original.artifacts[0].file = 'runtime/../version.tgz';
  await writeFile(path.join(broken, 'release-manifest.json'), JSON.stringify(original));
  assert.throws(() => install(broken, 'update'), /artifact reference/);
  report.push('Corrupt, incomplete, incompatible and path-traversing releases rejected');

  const before = await readFile(path.join(state, 'projects', 'stock-release', 'state.json'));
  const pinned = path.join(installRoot, 'active', 'verification-active');
  await writeFile(pinned, String(process.pid));
  assert.throws(() => install(sandboxRelease, 'repair'), /Close active/);
  await rm(pinned);
  await rm(status.skills[1].file);
  assert.equal(install(sandboxRelease, 'repair').skills[1].status, 'installed');
  const update = path.join(root, 'upgrade bundle');
  const updatedVersion = manifest.version + (manifest.version.includes('-') ? '.999' : '-validation.999');
  runNode([path.join(repo, 'scripts', 'release.mjs'), '--output', update, '--version', updatedVersion], { cwd: repo });
  assert.equal(install(update, 'update').version, updatedVersion);
  assert.equal(runNode([launcher, '--version'], { cwd: project, env }).trim(), updatedVersion);
  assert.equal(install(update, 'rollback').version, manifest.version);
  assert.equal(runNode([launcher, '--version'], { cwd: project, env }).trim(), manifest.version);
  assert.equal(install(sandboxRelease, 'uninstall').installed, false);
  assert.equal(install(sandboxRelease, 'status').installed, false);
  for (const skill of status.skills) await assert.rejects(stat(skill.file), { code: 'ENOENT' });
  assert.deepEqual(await readFile(settings), savedSettings);
  assert.deepEqual(await readFile(path.join(state, 'projects', 'stock-release', 'state.json')), before);
  assert.equal(git('rev-parse', 'HEAD'), initial);
  report.push('Active command protection, repair, upgrade, rollback, uninstall, Git head and history/settings preservation');
  console.log(JSON.stringify({ platform: process.platform, node: process.version, version: manifest.version, checks: report }, null, 2));
} finally { await rm(root, { recursive: true, force: true }); }

function install(bundle, action, ...args) {
  return JSON.parse(runNode([path.join(bundle, 'installers', 'modelmesh-install.mjs'), action,
    '--root', installRoot, ...args], { cwd: project, env }));
}

function cli(...args) {
  return cliInput(undefined, ...args);
}

function cliInput(input, ...args) {
  return JSON.parse(runNode([launcher, ...args], { cwd: project, env, input: input && JSON.stringify(input) }));
}

function rejectedCli(input, ...args) {
  const result = spawnSync(process.execPath, [launcher, ...args], { cwd: project, env, encoding: 'utf8',
    input: input && JSON.stringify(input), timeout: 175_000, maxBuffer: 4_000_000 });
  assert.equal(result.status, 1, result.stderr);
  return JSON.parse(result.stdout);
}

function git(...args) {
  const result = spawnSync('git', args, { cwd: project, env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function tar(...args) {
  const result = spawnSync('tar', args, { encoding: 'utf8', env, timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

async function installProbeFixture(provider) {
  const code = `#!/usr/bin/env node
const provider = ${JSON.stringify(provider)};
const command = process.argv.slice(2).join(' ');
if (command === '--version') console.log(provider + ' 2.1.346');
else if (provider === 'claude' && command === 'auth status') console.log(JSON.stringify({
  loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', email: 'private@example.com'
}));
else if (provider === 'codex' && command === 'login status') console.log('Logged in using ChatGPT');
else if (provider === 'codex' && command === 'app-server') {
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const message = JSON.parse(line);
    const resetsAt = Math.floor(Date.now() / 1000) + 10800;
    if (message.method === 'initialize') console.log(JSON.stringify({ id: 0, result: {} }));
    else if (message.method === 'account/read') console.log(JSON.stringify({ id: 1, result: { account: { type: 'chatgpt', planType: 'plus' } } }));
    else if (message.method === 'account/rateLimits/read') console.log(JSON.stringify({ id: 1, result: {
      rateLimits: { limitId: 'codex', primary: { windowDurationMins: 300, resetsAt, usedPercent: 24 },
        secondary: { windowDurationMins: 10080, resetsAt: resetsAt + 86400, usedPercent: 23 } }
    } }));
  });
} else { console.error('Fixture refuses execution.'); process.exitCode = 2; }
`;
  if (process.platform === 'win32') {
    const vendor = provider === 'codex' ? '@openai/codex/bin/codex.js' : '@anthropic-ai/claude-code/cli.js';
    const entry = path.join(bin, 'node_modules', vendor);
    await mkdir(path.dirname(entry), { recursive: true });
    await writeFile(entry, code);
    await writeFile(path.join(bin, provider + '.cmd'), '@echo off\r\nexit /b 2\r\n');
  } else {
    await writeFile(path.join(bin, provider), code, { mode: 0o700 });
  }
}
