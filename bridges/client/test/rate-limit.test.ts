import { expect, test } from 'vitest';
import { rateLimit } from '../src/rate-limit.ts';

const settings = { RATE_LIMIT_PER_MINUTE: '2', CLIENT_IP_HEADER: 'Fly-Client-IP' };
const from = (address?: string) => (name: string) =>
  name === 'fly-client-ip' ? address : undefined;

test('each visitor gets their own number of requests a minute', () => {
  let now = 1_000_000;
  const wait = rateLimit(settings, () => now);
  expect([wait(from('a')), wait(from('a')), wait(from('a'))]).toEqual([0, 0, 60]);
  expect(wait(from('b'))).toBe(0);
  now += 45_500;
  expect(wait(from('a'))).toBe(15);
  now += 14_500;
  expect(wait(from('a'))).toBe(0);
});

test('requests from the private network are not counted', () => {
  const wait = rateLimit(settings);
  expect([1, 2, 3, 4].map(() => wait(from()))).toEqual([0, 0, 0, 0]);
});

test('it is off without settings, and half of them is a mistake', () => {
  const wait = rateLimit({});
  expect([1, 2, 3].map(() => wait(from('a')))).toEqual([0, 0, 0]);
  expect(() => rateLimit({ RATE_LIMIT_PER_MINUTE: '5' })).toThrow('both');
  expect(() => rateLimit({ ...settings, RATE_LIMIT_PER_MINUTE: 'many' })).toThrow('both');
});
