import { expect, it } from 'vitest';
import { add, subtract, multiply, divide } from './src/calculator.js';

it('adds and subtracts positive and negative values', () => {
  expect(add(3, -9)).toBe(-6);
  expect(subtract(-2, -4)).toBe(2);
});

it('multiplies and divides using normal number semantics', () => {
  expect(multiply(-2, 3)).toBe(-6);
  expect(divide(1, 8)).toBe(0.125);
});

it.each([0, -0])('throws RangeError for a zero divisor (%s)', (zero) => {
  expect(() => divide(1, zero)).toThrow(RangeError);
});
