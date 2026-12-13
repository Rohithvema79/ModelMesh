import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'site-only': { type: 'boolean' } } });
if (positionals.length !== 1) throw new Error('Usage: node scripts/prepare-deploy-source.mjs OUTPUT_DIRECTORY [--site-only]');

const repository = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const destination = path.resolve(positionals[0]);
const siteFiles = [
  'app', 'components', 'content', 'data', 'lib', 'public', 'scripts', 'tests',
  '.gitignore', '.vercelignore', 'eslint.config.mjs', 'next.config.ts', 'package.json', 'package-lock.json',
  'playwright.config.ts', 'postcss.config.mjs', 'tsconfig.json', 'vercel.json',
];
const sourceFiles = [
  '.gitignore', 'README.md', 'package.json', 'package-lock.json', 'tsconfig.json', 'vitest.config.ts',
  'examples', 'installer/windows', 'scripts', 'skills', 'src', 'tests',
  ...['ARCHITECTURE', 'DEVELOPMENT', 'INSTALL', 'PROJECTS', 'PROVIDER_COMPATIBILITY', 'ROUTING',
    'SECURITY', 'SKILL_WORKFLOW', 'THIRD_PARTY_NOTICES', 'WINDOWS_SETUP'].map((name) => 'docs/' + name + '.md'),
];
const ignored = new Set([
  '.git', '.vercel', '.deployment', '.modelmesh', '.tools', '.build', '.claude', '.codex', '.agents',
  'node_modules', 'dist', 'screenshots', 'test-results', 'playwright-report', 'coverage',
]);
const allowed = /\.(?:ts|tsx|mts|js|mjs|cjs|json|md|yaml|yml|css|svg|png|cs|ps1|manifest|html|sql|txt)$/i;
const secret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-proj-|sk-ant-api\d+-)[A-Za-z0-9_-]{24,}|AKIA[0-9A-Z]{16}/;
const privatePath = /(?:\b[A-Za-z]:[\\/]+Users[\\/]+|\bD:[\\/]+(?:Signature|ModelMesh))/i;

const files = [];
for (const source of siteFiles) await gather('website/' + source, values['site-only'] ? source : 'website/' + source, true);
if (!values['site-only']) for (const source of sourceFiles) await gather(source, source, false);

const parent = await realpath(path.dirname(destination));
if (path.relative(parent, destination) !== path.basename(destination))
  throw new Error('Use a canonical output directory with no linked parent.');
await mkdir(destination);
for (const { to, bytes } of files) {
  const target = path.join(destination, to);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, bytes, { flag: 'wx' });
}
console.log(JSON.stringify({ destination, scope: values['site-only'] ? 'website' : 'private repository', files: files.length }));

async function gather(from, to, website) {
  const name = path.basename(from);
  if (ignored.has(name) || /^\.next(?:$|-)|^\.env(?:$|\.)/i.test(name)) return;
  const location = path.join(repository, from);
  const stat = await lstat(location);
  if (stat.isSymbolicLink()) throw new Error('Unexpected link in deployment sources: ' + from);
  if (stat.isDirectory()) {
    for (const child of (await readdir(location)).sort()) await gather(from + '/' + child, to + '/' + child, website);
    return;
  }
  if (!stat.isFile() || (!allowed.test(name) && !['.gitignore', '.vercelignore'].includes(name))) return;
  const bytes = await readFile(location);
  if (stat.size > 1_000_000) throw new Error('Unexpected large deployment source: ' + from);
  if (!/\.png$/i.test(from)) {
    const text = bytes.toString('utf8');
    const scannedText = from === 'tests/unit/protocol.test.ts'
      ? text.replace('-----BEGIN ' + String.raw`OPENSSH PRIVATE KEY-----\nprivatecontent\n-----END OPENSSH PRIVATE KEY-----`, '')
      : text;
    if (secret.test(scannedText) || (website && privatePath.test(text)))
      throw new Error('Potential credential or personal path in deployment source: ' + from);
  }
  files.push({ to, bytes });
}
