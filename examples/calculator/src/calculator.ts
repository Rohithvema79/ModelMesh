export const add = (left: number, right: number): number => left + right;
export const subtract = (left: number, right: number): number => left - right;
export const multiply = (left: number, right: number): number => left * right;

export function divide(left: number, right: number): number {
  if (right === 0) throw new RangeError('Cannot divide by zero');
  return left / right;
}
