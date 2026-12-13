import { parseArgs } from 'node:util';
import type { ParseArgsConfig } from 'node:util';

export const strings = (...keys: string[]): ParseArgsConfig['options'] =>
  Object.fromEntries(keys.map((key) => [key, { type: 'string' }]));

export function flags(args: string[], options: ParseArgsConfig['options'] = {}) {
  try {
    return parseArgs({ args, options, allowPositionals: false, strict: true }).values;
  } catch {
    throw new Error('Invalid command arguments. Run modelmesh --help for usage.');
  }
}

export function required(value: unknown, name: string) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Provide --' + name + '.');
  return value;
}
