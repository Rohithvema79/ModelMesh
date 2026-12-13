import { z } from 'zod';
import { Identifier, WorkspacePath, TaskSchema } from './task.js';
import { RouteRequestSchema, RoutingProfileSchema } from '../core/routing/planner.js';
import { BenchmarkStrategy } from './benchmark.js';

const Text = z.string().trim().min(1).max(4000);
export const Commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const ContractDocument = z.strictObject({
  path: WorkspacePath.refine((name) => name.startsWith('contracts/'), 'Contract must be in contracts/'),
  kind: z.enum(['openapi', 'json-schema', 'typescript', 'authentication', 'errors', 'environment', 'database', 'conventions']),
  content: z.string().min(1).max(96_000),
});
export type ContractDocument = z.infer<typeof ContractDocument>;

export const ProjectTaskSchema = z.strictObject({
  id: Identifier,
  description: Text,
  category: z.enum(['planning', 'implementation', 'analysis', 'review', 'documentation', 'testing', 'integration', 'validation']),
  kind: z.enum(['worker', 'local']),
  dependencies: z.array(Identifier).max(40),
  assignedAgent: Identifier.nullable(),
  relevantFiles: z.array(WorkspacePath).max(20),
  allowedPaths: z.array(WorkspacePath).max(25),
  expectedOutputs: z.array(WorkspacePath).max(25),
  contracts: z.array(WorkspacePath).max(10),
  contractVersion: z.number().int().positive(),
  estimates: RouteRequestSchema.shape.task.omit({ origin: true, type: true }),
  acceptanceTests: z.array(Text).max(20),
  checks: z.array(WorkspacePath).max(10).default([]),
  maxRetries: z.number().int().min(0).max(3),
  timeoutMs: z.number().int().min(50).max(3_600_000).default(180_000),
  state: z.literal('pending').default('pending'),
});
export type ProjectTask = z.infer<typeof ProjectTaskSchema>;
export const ProjectTaskStatus = z.enum([
  'pending', 'waiting_dependencies', 'blocked_dependency', 'blocked_quota', 'blocked_provider', 'blocked_context',
  'blocked_contract', 'running', 'awaiting_user_execution', 'integrating', 'completed', 'failed', 'cancelled',
]);
export type ProjectTaskStatus = z.infer<typeof ProjectTaskStatus>;

export const ProjectPlanSchema = z.strictObject({
  id: Identifier,
  requirements: z.array(Text).min(1).max(30),
  stack: z.array(Text).min(1).max(20),
  architecture: z.array(Text).min(1).max(30),
  workspace: z.string().min(1).max(2048),
  baseCommit: Commit,
  baseFiles: z.array(WorkspacePath).max(50).default([]),
  contracts: z.array(ContractDocument).max(20),
  tasks: z.array(ProjectTaskSchema).min(1).max(40),
  acceptanceCriteria: z.array(Text).min(1).max(20),
  checks: z.array(WorkspacePath).max(10).default([]),
  benchmark: z.strictObject({
    baseline: z.string().regex(/^[0-9a-f]{64}$/),
    providerVersions: z.record(Identifier, z.string().max(120).nullable()),
    node: z.string().max(40),
    preparedAt: z.iso.datetime(),
  }).optional(),
  strategy: z.strictObject({
    mode: z.enum(['mock', 'live']),
    origin: Identifier,
    maxConcurrent: z.number().int().min(1).max(8),
    providers: z.array(RoutingProfileSchema.extend({ maxConcurrent: z.number().int().min(1).max(8) })).min(1).max(8),
    routingPolicy: RouteRequestSchema.shape.policy,
    minParallelBenefitMinutes: z.number().nonnegative().max(1440).default(1),
    setupMinutes: z.number().nonnegative().max(1440).default(0),
    allocation: BenchmarkStrategy.optional(),
  }),
  status: z.literal('planned').default('planned'),
});
export type ProjectPlan = z.infer<typeof ProjectPlanSchema>;

export const ContractChangeSchema = z.strictObject({
  id: Identifier, requestingAgent: Identifier, taskId: Identifier,
  currentVersion: z.number().int().positive(),
  proposed: ContractDocument, reason: Text,
  artifacts: z.array(ContractDocument).max(10).optional(),
  classification: z.enum(['breaking', 'non-breaking']),
  affectedInterfaces: z.array(Text).min(1).max(30),
  affectedTasks: z.array(Identifier).max(40),
});
export type ContractChangeRequest = z.infer<typeof ContractChangeSchema>;
