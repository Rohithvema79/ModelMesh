import assert from 'node:assert/strict';
import ts from 'typescript-js';
import './contract.mjs';
import { acceptance } from '../tests/unit.ts';

const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
assert.ok(!config.error, 'Could not read TypeScript configuration');
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
const program = ts.createProgram(parsed.fileNames, parsed.options);
const errors = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)].filter((item) => item.category === ts.DiagnosticCategory.Error);
assert.equal(errors.length, 0, ts.formatDiagnosticsWithColorAndContext(errors, {
  getCanonicalFileName: (name) => name, getCurrentDirectory: process.cwd, getNewLine: () => '\n',
}));
await acceptance();
console.log('Stock contracts, TypeScript and UI acceptance passed.');
