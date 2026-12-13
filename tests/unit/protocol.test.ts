import { describe, expect, it } from 'vitest';
import { AgentRegistry } from '../../src/adapters/registry.js';
import { MockAdapter } from '../../src/adapters/mock-adapter.js';
import { ExplicitRouter } from '../../src/core/routing/router.js';
import { TaskSchema } from '../../src/protocols/task.js';
import { ImportResultSchema } from '../../src/protocols/result.js';
import { QuotaSnapshot, unknownQuota } from '../../src/protocols/agent-state.js';
import { containsSensitiveText, redact } from '../../src/security/secret-redactor.js';
import { isWorkspacePath } from '../../src/security/paths.js';
import { task } from '../fixtures/task.js';

describe('validated protocols and routing', () => {
  it('registers adapters and resolves only explicit targets', () => {
    const one = new MockAdapter('first');
    const two = new MockAdapter('second');
    const registry = new AgentRegistry([one, two]);
    expect(registry.list()).toEqual([one, two]);
    const router = new ExplicitRouter(registry);
    expect(router.select({ target: 'second' })).toBe(two);
    expect(() => router.select({ target: 'other' })).toThrow(/Unknown agent/);
    expect(() => new AgentRegistry([one, one])).toThrow(/Duplicate/);
  });

  it('accepts valid task and parent records', () => {
    expect(TaskSchema.parse(task('.')).id).toBe('task-001');
    expect(TaskSchema.parse(task('.', { parentTaskId: 'root-task', delegationDepth: 1 })).parentTaskId).toBe('root-task');
  });

  it.each([
    { id: '../task' }, { sessionId: 'con' }, { createdAt: 'yesterday' }, { mode: 'guest' },
    { timeoutMs: 0 }, { maxRetries: -1 }, { dependencies: ['task-001'] },
    { allowedPaths: ['SRC/a.ts', 'src/A.ts'] }, { allowedPaths: ['src/a', 'src/a/b.ts'] },
  ])('rejects invalid task data %j', (fields) => {
    expect(TaskSchema.safeParse({ ...task('.'), ...fields }).success).toBe(false);
  });

  it.each(['../a', 'src/../../a', 'C:/workspace/a', '//host/a', 'src\\a.ts', 'a.ts:ads', 'a/aux.txt',
    'a/.env.test', '.ssh/id_rsa', 'a/credentials.json', 'a/private_key.txt', 'a/file.pem', 'a/.git/config', 'a/file.'])
  ('rejects unsafe workspace path %s', (relative) => {
    expect(isWorkspacePath(relative)).toBe(false);
  });

  it('retains known-safe Unicode and directory paths', () => {
    expect(isWorkspacePath('src/métriques.ts')).toBe(true);
  });

  it('validates unknown quota without usage values', () => {
    expect(QuotaSnapshot.parse(unknownQuota('codex', 'test'))).toMatchObject({ status: 'unknown', windows: [] });
  });

  it('rejects untrusted file lists and unfinished result templates on import', () => {
    const result = { taskId: 'task-1', agent: 'claude', summary: 'Finished', status: 'completed' };
    expect(ImportResultSchema.safeParse(result).success).toBe(true);
    expect(ImportResultSchema.safeParse({ ...result, filesCreated: ['src/test.ts'] }).success).toBe(false);
    expect(ImportResultSchema.safeParse({ ...result, status: 'replace-with-actual-status' }).success).toBe(false);
  });

  it('redacts structured credentials, bearer tokens, private keys and terminal controls', () => {
    const sensitive = 'sk-examplelongcredential';
    const message = '{"apiKey":"' + sensitive + '"}\nBearer opaqueCredentialsHere\npassword="two words"\n'
      + '-----BEGIN OPENSSH PRIVATE KEY-----\nprivatecontent\n-----END OPENSSH PRIVATE KEY-----\n\x1b[2J';
    expect(containsSensitiveText(message)).toBe(true);
    const sanitized = redact(message);
    expect(sanitized).toContain('[REDACTED]');
    for (const value of [sensitive, 'opaqueCredentialsHere', 'two words', 'privatecontent', '\x1b']) {
      expect(sanitized).not.toContain(value);
    }
    expect(redact('Implement arithmetic.')).toBe('Implement arithmetic.');
  });
});
