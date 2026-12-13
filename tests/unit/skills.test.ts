import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { skillsCommand } from '../../src/cli/skills.js';
import { testWorkspace } from '../fixtures/task.js';

let fixture: Awaited<ReturnType<typeof testWorkspace>>;
let locations: { home: string; claude: string; cwd: string; packageRoot: string };

beforeEach(async () => {
  fixture = await testWorkspace();
  locations = {
    home: path.join(fixture.root, 'user home'), claude: path.join(fixture.root, 'custom claude'),
    cwd: fixture.work, packageRoot: path.join(fixture.root, 'shared ModelMesh'),
  };
  await mkdir(path.join(locations.packageRoot, 'dist', 'cli'), { recursive: true });
  await writeFile(path.join(locations.packageRoot, 'dist', 'cli', 'index.js'), 'console.log("runtime fixture")');
  await writeFile(path.join(locations.packageRoot, 'package.json'), '{"version":"0.1.0"}');
  for (const provider of ['codex', 'claude']) {
    const directory = path.join(locations.packageRoot, 'skills', provider);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, 'SKILL.md'), '# Test skill\n\n## Shared runtime\n\nInstructions.\n');
  }
});
afterEach(async () => { await fixture.dispose(); });

const run = (args: string[]) => skillsCommand(args, [], locations);
const codex = () => path.join(locations.home, '.agents', 'skills', 'modelmesh-delegate', 'SKILL.md');
const claude = () => path.join(locations.claude, 'skills', 'modelmesh-delegate', 'SKILL.md');
const user = ['--scope', 'user', '--approve-user'];

describe('managed skill installer', () => {
  it('requires explicit authorization for global installation and defaults to the project', async () => {
    await expect(run(['install', '--scope', 'user'])).rejects.toThrow(/approve-user/);
    await expect(readFile(codex())).rejects.toThrow(/ENOENT/);
    const value = await run(['install', '--provider', 'codex']);
    expect(value.skills[0]).toMatchObject({ status: 'installed', scope: 'project' });
    await expect(readFile(path.join(locations.cwd, '.agents/skills/modelmesh-delegate/SKILL.md'), 'utf8')).resolves.toContain('Shared runtime');
    await expect(readFile(claude())).rejects.toThrow(/ENOENT/);
  });

  it('preserves user settings and verifies both versions and the shared runtime', async () => {
    await mkdir(locations.claude, { recursive: true });
    const settings = path.join(locations.claude, 'settings.json');
    await writeFile(settings, '{"env":{"LOCAL_ONLY":"untouched"}}\n');
    const created = await run(['install', ...user]);
    expect(created.skills.map((skill) => skill.status)).toEqual(['installed', 'installed']);
    expect(await readFile(settings, 'utf8')).toBe('{"env":{"LOCAL_ONLY":"untouched"}}\n');
    const expected = path.join(locations.packageRoot, 'dist', 'cli', 'index.js');
    const verified = await run(['status', '--scope', 'user']);
    expect(verified.skills).toEqual(verified.skills.map((skill) => expect.objectContaining({
      upToDate: true, runtimeAvailable: true, receipt: expect.objectContaining({ runtime: expected, version: '0.1.0' }),
    })));
    expect(await readFile(codex(), 'utf8')).toContain('shared ModelMesh/dist/cli/index.js');
    await unlink(expected);
    expect((await run(['status', '--scope', 'user'])).skills[0]).toMatchObject({ runtimeAvailable: false, upToDate: false });
  });

  it('updates a managed version and keeps an unrelated file on uninstall', async () => {
    await run(['install', ...user]);
    const unrelated = path.join(path.dirname(codex()), 'user-notes.md');
    await writeFile(unrelated, 'keep');
    await writeFile(path.join(locations.packageRoot, 'package.json'), '{"version":"0.1.1"}');
    expect((await run(['status', '--scope', 'user'])).skills[0]).toMatchObject({ upToDate: false });
    await expect(run(['install', '--provider', 'codex', ...user])).rejects.toThrow(/skills update/);
    expect((await run(['update', '--provider', 'codex', ...user])).skills[0]).toMatchObject({ receipt: { version: '0.1.1' } });
    await run(['uninstall', '--provider', 'codex', ...user]);
    await expect(readFile(codex())).rejects.toThrow(/ENOENT/);
    expect(await readFile(unrelated, 'utf8')).toBe('keep');
    await expect(readFile(claude(), 'utf8')).resolves.toContain('Shared runtime');
  });

  it('preserves unmanaged and user-modified instructions during install, update and removal', async () => {
    await mkdir(path.dirname(codex()), { recursive: true });
    await writeFile(codex(), 'unmanaged details');
    await expect(run(['install', '--provider', 'codex', ...user])).rejects.toThrow(/Preserving/);
    expect(await readFile(codex(), 'utf8')).toBe('unmanaged details');
    await run(['install', '--provider', 'claude', ...user]);
    await appendFile(claude(), 'personal edits');
    await expect(run(['update', '--provider', 'claude', ...user])).rejects.toThrow(/Preserving/);
    await expect(run(['uninstall', '--provider', 'claude', ...user])).rejects.toThrow(/Preserving/);
    expect(await readFile(claude(), 'utf8')).toContain('personal edits');
  });
});
