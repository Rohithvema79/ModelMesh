import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findExecutable } from '../utils/platform.js';
import { runProcess } from '../core/process/process-runner.js';
import type { AgentRegistry } from '../adapters/registry.js';
import type { QuotaSnapshot } from '../protocols/agent-state.js';
import { inspectAgents } from '../core/routing/resources.js';
import { Identifier, WorkerProtocol } from '../protocols/task.js';
import { ProjectStore } from '../storage/project-store.js';
import { skillsCommand } from './skills.js';

export const runtimeVersion: string = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

export async function agents(registry: AgentRegistry, snapshots: QuotaSnapshot[] = [], signal?: AbortSignal) {
  return inspectAgents(registry.list(), process.cwd(), snapshots, signal);
}

export async function doctor(registry: AgentRegistry, snapshots: QuotaSnapshot[] = [], signal?: AbortSignal, projectId?: string) {
  const executable = await findExecutable('git');
  const git = executable ? await runProcess(executable.file, [...executable.prefix, '--version'], { timeoutMs: 2500 }) : null;
  const version = git?.exitCode === 0 ? /^git version ([\w.-]+)/.exec(git.stdout)?.[1] ?? null : null;
  const scopes = await Promise.all(['project', 'user'].map((scope) => skillsCommand(['status', '--scope', scope], [])));
  const recovery = projectId ? await new ProjectStore(process.env.MODELMESH_HOME || path.join(process.cwd(), '.modelmesh'),
    Identifier.parse(projectId)).load().then((project) => ({
    status: project.status, checkpointsAvailable: Boolean(project.checkpoint),
    pendingHandovers: Object.values(project.tasks).filter(({ state }) => state === 'awaiting_user_execution').length,
    failedTasks: Object.values(project.tasks).filter(({ state }) => state === 'failed').length,
  })) : null;
  return {
    runtime: { version: runtimeVersion, protocol: WorkerProtocol,
      location: process.env.MODELMESH_SHARED_RUNTIME || fileURLToPath(new URL('../cli/index.js', import.meta.url)),
      billing: 'subscription-only' as const, minimumCrossProviderAgents: 2, singleAgentRequiresConsent: true },
    os: { platform: os.platform(), release: os.release(), arch: os.arch() },
    node: process.version,
    git: version ?? 'Unavailable. Install Git and add its executable to PATH.',
    agents: await agents(registry, snapshots, signal),
    skills: scopes,
    recovery,
    help: [
      'Use the official client sign-in command, then rerun modelmesh doctor.',
      'Execution handovers require verified subscription eligibility and the official client.',
      'Run modelmesh demo --mock to check the complete local flow without a provider account.',
    ],
  };
}

export function diagnosticExport(report: Awaited<ReturnType<typeof doctor>>) {
  // Reconstruct the export from approved fields. No free text or paths from
  // provider tools, repositories, user configuration, or state enter it.
  return {
    format: 1, version: runtimeVersion, protocol: WorkerProtocol, billing: 'subscription-only',
    platform: report.os.platform, arch: report.os.arch, node: report.node,
    gitAvailable: !report.git.startsWith('Unavailable'),
    skills: report.skills.map(({ scope, skills }) => ({ scope, skills: skills.map((skill) => ({
      provider: skill.provider, status: skill.status, compatible: 'compatible' in skill && skill.compatible === true,
    })) })),
    agents: report.agents.filter((agent) => agent.id === 'codex' || agent.id === 'claude').map((agent) => ({
      provider: agent.id, availability: agent.availability.status, authentication: agent.authentication.status,
      accountType: agent.account.type, billing: agent.account.billingMode, subscriptionQuota: agent.subscriptionQuota,
      quotaFreshness: agent.quotaFreshness, observedWindows: agent.verifiedSubscriptionWindows.map(({ durationMinutes }) => durationMinutes),
      contextFreshness: agent.contextCapacity?.freshness ?? null, routingEligible: agent.routingEligibility.eligible,
      executionModes: agent.capabilities.modes,
    })),
    recovery: report.recovery,
  };
}
