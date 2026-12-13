import { z } from 'zod';
import { isWorkspacePath } from '../security/paths.js';
import { containsSensitiveText } from '../security/secret-redactor.js';
import { WorkEstimate } from './work-estimate.js';

export const Identifier = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/)
  .refine((value) => !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value) && !containsSensitiveText(value), 'Reserved identifier');
export const Role = z.enum(['orchestrator', 'worker', 'reviewer']);
export const WorkspacePath = z.string().refine(isWorkspacePath, 'Unsafe or sensitive workspace path');
const Text = z.string().trim().min(1).max(4000);
export const WorkerProtocol = 1;
const ExecutionContract = z.strictObject({
  protocol: z.literal(WorkerProtocol),
  phase: z.enum(['implementation', 'planning']),
  deliverables: z.array(WorkspacePath).max(25),
  authority: z.strictObject({
    version: z.number().int().positive(),
    sha256: z.record(WorkspacePath, z.string().regex(/^[0-9a-f]{64}$/)),
  }),
  repair: z.strictObject({ reason: Text, action: Text }).optional(),
});
export const TaskSchema = z.strictObject({
  id: Identifier,
  sessionId: Identifier,
  parentTaskId: Identifier.optional(),
  origin: Identifier,
  target: Identifier,
  mode: Role,
  type: z.enum(['implementation', 'review', 'analysis', 'testing', 'documentation']),
  title: z.string().trim().min(1).max(200),
  description: Text,
  requirements: z.array(Text).max(30),
  workspace: z.string().min(1).max(2048),
  allowedPaths: z.array(WorkspacePath).max(30),
  contextPaths: z.array(WorkspacePath).max(30).optional(),
  dependencies: z.array(Identifier).max(30),
  acceptanceCriteria: z.array(Text).max(30),
  timeoutMs: z.number().int().min(50).max(3_600_000),
  maxRetries: z.number().int().min(0).max(5),
  delegationDepth: z.number().int().min(0).max(10),
  createdAt: z.iso.datetime(),
  performance: WorkEstimate.optional(),
  execution: ExecutionContract.optional(),
}).superRefine((task, ctx) => {
  const paths = [...task.allowedPaths, ...(task.contextPaths ?? [])].map((item) => item.normalize('NFC').toLowerCase());
  if (paths.some((item, index) => paths.some((other, j) => index !== j && (item === other || other.startsWith(item + '/'))))) {
    ctx.addIssue({ code: 'custom', path: ['allowedPaths'], message: 'Owned paths overlap or alias one another' });
  }
  if (task.dependencies.includes(task.id) || new Set(task.dependencies).size !== task.dependencies.length) {
    ctx.addIssue({ code: 'custom', path: ['dependencies'], message: 'Dependencies must be unique and exclude this task' });
  }
  if (task.execution && (task.execution.deliverables.some((name) => !task.allowedPaths.includes(name))
    || Object.keys(task.execution.authority.sha256).some((name) => !task.contextPaths?.includes(name))
    || (task.execution.phase === 'planning' && (task.allowedPaths.length > 0 || task.type === 'implementation'))
    || (task.execution.phase === 'implementation' && task.execution.deliverables.length === 0))) {
    ctx.addIssue({ code: 'custom', path: ['execution'], message: 'Execution contract is inconsistent with workspace ownership' });
  }
});
export type AgentTask = z.infer<typeof TaskSchema>;
