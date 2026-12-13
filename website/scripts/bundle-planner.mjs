import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const output = await build({
  entryPoints: ['scripts/routing-entry.ts'],
  outfile: 'data/planner.mjs',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2023',
  minify: true,
  legalComments: 'eof',
  write: false,
  metafile: true,
  banner: { js: '// Generated from the ModelMesh runtime planner by npm run sync:planner.' },
  plugins: [{
    name: 'drop-unused-workspace-io',
    setup(builder) {
      // The planner reads TaskSchema.shape.type. The shared task schema imports a pure
      // workspace-path predicate from a module whose separate filesystem functions are unused.
      builder.onResolve({ filter: /^node:(path|fs\/promises)$/ }, ({ importer, path }) => {
        if (/[\\/]src[\\/]security[\\/]paths\.ts$/.test(importer)) {
          return { path, namespace: 'unused-io', external: true, sideEffects: false };
        }
      });
    },
  }],
});
const [file] = output.outputFiles;
assert.ok(Object.values(output.metafile.outputs).every(({ imports }) => imports.length === 0),
  'The browser planner must have no external imports, including workspace filesystem modules.');
await writeFile(file.path, file.contents);
