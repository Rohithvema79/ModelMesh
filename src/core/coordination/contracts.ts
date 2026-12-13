import { createHash } from 'node:crypto';
import { Ajv } from 'ajv';
import { z } from 'zod';
import ts from 'typescript-js';
import { ContractDocument } from '../../protocols/project.js';
import type { ContractChangeRequest, ProjectPlan } from '../../protocols/project.js';
import { containsSensitiveText, redact } from '../../security/secret-redactor.js';
import { affectedTasks } from './project-graph.js';

const Json = z.record(z.string(), z.unknown());
const Schema = z.union([Json, z.boolean()]);
const Operation = z.object({
  responses: z.record(z.string(), z.object({
    description: z.string().min(1),
    content: z.object({ 'application/json': z.object({ schema: Schema }).optional() }).optional(),
  }).passthrough()),
}).passthrough();
const OpenApi = z.object({
  openapi: z.string().regex(/^3\.[01]\.\d+$/),
  info: z.object({ title: z.string().min(1), version: z.string().min(1) }),
  paths: z.record(z.string().startsWith('/'), Json),
});
const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']);
const ajv = new Ajv({ strict: false, allErrors: true });
const digest = (content: string) => createHash('sha256').update(content).digest('hex');

export const StoredContract = ContractDocument.extend({ hash: z.string().regex(/^[0-9a-f]{64}$/) });
export const ContractRevision = z.strictObject({
  version: z.number().int().positive(), establishedAt: z.iso.datetime(), documents: z.array(StoredContract),
});
export type ContractRevision = z.infer<typeof ContractRevision>;

export function validateTypeScript(filename: string, content: string): void {
  const result = ts.transpileModule(content, {
    fileName: filename, reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.Preserve },
  });
  const issues = result.diagnostics?.filter((item) => item.category === ts.DiagnosticCategory.Error) ?? [];
  if (issues.length) throw new Error('TypeScript syntax failed in ' + filename + ' (' + issues.map((issue) => 'TS' + issue.code).join(', ') + ').');
}

function parseOpenApi(content: string) {
  const document = OpenApi.parse(JSON.parse(content));
  for (const [route, rawItem] of Object.entries(document.paths)) {
    const operations = Object.entries(rawItem).filter(([method]) => methods.has(method));
    if (!operations.length) throw new Error('OpenAPI route ' + route + ' needs an inline operation.');
    for (const [method, rawOperation] of operations) {
      const { responses } = Operation.parse(rawOperation);
      if (!Object.keys(responses).length) throw new Error('OpenAPI operation ' + method + ' ' + route + ' needs a response.');
      for (const response of Object.values(responses)) {
        const schema = response.content?.['application/json']?.schema;
        if (schema !== undefined) ajv.compile(schema);
      }
    }
  }
  return document;
}

export function validateContract(input: unknown): z.infer<typeof StoredContract> {
  const draft = ContractDocument.parse(input);
  if (containsSensitiveText(draft.content)) throw new Error('Contract contains potentially sensitive text.');
  try {
    if (draft.kind === 'openapi') parseOpenApi(draft.content);
    else if (draft.kind === 'json-schema') ajv.compile(Schema.parse(JSON.parse(draft.content)));
    else if (draft.kind === 'typescript') validateTypeScript(draft.path, draft.content);
    else if (!draft.content.trim()) throw new Error('Empty convention.');
    else if (draft.path.endsWith('.json')) Json.parse(JSON.parse(draft.content));
  } catch {
    throw new Error('Invalid ' + draft.kind + ' contract ' + draft.path + '. Check the document structure and supported schema subset.');
  }
  return { ...draft, hash: digest(draft.content) };
}

export function contractRevision(plan: ProjectPlan, at = new Date()): ContractRevision {
  return { version: 1, establishedAt: at.toISOString(), documents: plan.contracts.map(validateContract) };
}

function canonical(input: unknown): unknown {
  if (Array.isArray(input)) return input.map(canonical);
  if (input !== null && typeof input === 'object') {
    return Object.fromEntries(Object.entries(input).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => [key, canonical(value)]));
  }
  return input;
}

export function evaluateChange(plan: ProjectPlan, revision: ContractRevision, change: ContractChangeRequest) {
  if (change.currentVersion !== revision.version) throw new Error('The request targets a stale contract version.');
  const current = revision.documents.find((document) => document.path === change.proposed.path);
  if (!current || current.kind !== change.proposed.kind) throw new Error('Contract change must reference an existing document of the same kind.');
  const proposed = validateContract(change.proposed);
  if (current.hash === proposed.hash) throw new Error('The proposed contract has no changes.');
  const paths = new Set([current.path]);
  for (const artifact of change.artifacts ?? []) {
    const existing = revision.documents.find((document) => document.path === artifact.path);
    if (paths.has(artifact.path) || !existing || existing.kind !== artifact.kind) {
      throw new Error('Regenerated artifacts must be distinct existing authoritative documents of the same kind.');
    }
    validateContract(artifact);
    paths.add(artifact.path);
  }
  let compatibility: 'potentially-breaking' | 'additive-paths' = 'potentially-breaking';
  if (current.kind === 'openapi') {
    const previous = parseOpenApi(current.content).paths;
    const next = parseOpenApi(proposed.content).paths;
    const { paths: _before, ...oldRoot } = JSON.parse(current.content);
    const { paths: _after, ...newRoot } = JSON.parse(proposed.content);
    if (Object.keys(next).length > Object.keys(previous).length
      && JSON.stringify(canonical(oldRoot)) === JSON.stringify(canonical(newRoot))
      && Object.entries(previous).every(([route, item]) => Object.hasOwn(next, route)
        && JSON.stringify(canonical(item)) === JSON.stringify(canonical(next[route])))) {
      compatibility = 'additive-paths';
    }
  }
  const calculated = [...new Set([...paths].flatMap((name) => affectedTasks(plan, name)))];
  if (change.affectedTasks.some((id) => !calculated.includes(id))) throw new Error('Request names a task outside the affected graph.');
  return {
    ...change, reason: redact(change.reason), affectedInterfaces: change.affectedInterfaces.map(redact),
    proposed: { path: proposed.path, kind: proposed.kind, content: proposed.content },
    affectedTasks: calculated, compatibility,
    requiresBreakingApproval: change.classification === 'breaking' || compatibility !== 'additive-paths' || paths.size > 1,
  };
}
