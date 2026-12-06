import { describe, expect, it } from 'vitest';
import { withoutPort } from '../src/app';

describe('client address used for rate limiting', () => {
  it.each([
    ['203.0.113.7:51234', '203.0.113.7'],
    ['203.0.113.7', '203.0.113.7'],
    ['[2001:db8::1]:443', '2001:db8::1'],
    ['2001:db8::1', '2001:db8::1'],
    ['::ffff:127.0.0.1', '::ffff:127.0.0.1'],
  ])('reads %s as %s', (given, expected) => {
    expect(withoutPort(given)).toBe(expected);
  });
});
