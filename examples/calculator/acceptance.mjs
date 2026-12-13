import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const workspace = process.argv[2];
if (!workspace) throw new Error('Pass the calculator workspace as the first argument.');
const { add, subtract, multiply, divide } = await import(pathToFileURL(path.resolve(workspace, 'src/calculator.ts')).href);
assert.equal(add(2, 3), 5);
assert.equal(subtract(2, 3), -1);
assert.equal(multiply(-2, 3), -6);
assert.equal(divide(6, 4), 1.5);
assert.throws(() => divide(1, 0), RangeError);
assert.throws(() => divide(1, -0), RangeError);
console.log('Calculator acceptance passed (6 assertions).');
