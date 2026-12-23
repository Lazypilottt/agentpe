import { expect, test } from 'vitest';
import { budgetIn } from '../src/budget.ts';
import { GOALS } from '../src/goals.ts';

test.each([
  ['weekly groceries under ₹2,000, no sugar drinks', 2_000_00],
  ['Snacks for at most Rs. 499.50', 499_50],
  ['my budget is 1,50,000', 1_50_000_00],
  ['no more than INR 300 please', 300_00],
  ['maximum of ₹750, delivered in the evening', 750_00],
])('reads the limit in “%s”', (goal, paise) => expect(budgetIn(goal)).toBe(paise));

test.each([
  'two litres of milk',
  'rice, at most 5 kg',
  'up to 6 items for breakfast',
  'the ₹40 chips',
  'under ₹0',
])('finds no limit in “%s”', (goal) => expect(budgetIn(goal)).toBeUndefined());

test('every recorded goal states its limit', () => {
  expect(Object.values(GOALS).map(budgetIn)).toEqual([2_000_00, 400_00, 500_00]);
});
