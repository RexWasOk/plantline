import { describe, expect, it } from 'vitest';
import {
  availableOrderActions,
  can,
  itemSchema,
  orderActionAllowed,
  orderCreateSchema,
  round2,
  round3,
  userCreateSchema,
} from '../src';

describe('permissions', () => {
  it('lets a viewer change nothing', () => {
    for (const status of ['draft', 'confirmed', 'allocated', 'shipped'] as const) {
      expect(availableOrderActions(status, 'viewer')).toEqual([]);
    }
  });

  it('separates selling from shipping', () => {
    expect(can('sales', 'orders:write')).toBe(true);
    expect(can('sales', 'orders:ship')).toBe(false);
    expect(can('warehouse', 'orders:ship')).toBe(true);
    expect(can('warehouse', 'orders:write')).toBe(false);
  });
});

describe('order state machine', () => {
  it.each([
    ['ship', 'allocated', true],
    ['ship', 'confirmed', false],
    ['cancel', 'shipped', false],
    ['edit', 'confirmed', false],
    ['deliver', 'shipped', true],
    ['confirm', 'cancelled', false],
  ] as const)('%s from %s is %s', (action, status, allowed) => {
    expect(orderActionAllowed(action, status)).toBe(allowed);
  });
});

describe('input contracts', () => {
  const order = { customerId: 1, requestedDate: '2030-01-31', lines: [{ itemId: 1, qty: 1.5 }] };

  it('accepts a minimal order and fills defaults', () => {
    expect(orderCreateSchema.parse(order)).toMatchObject({ customerRef: '', notes: '' });
  });

  it.each([
    ['no lines', { lines: [] }],
    [
      'a duplicated item',
      {
        lines: [
          { itemId: 1, qty: 1 },
          { itemId: 1, qty: 2 },
        ],
      },
    ],
    ['a zero quantity', { lines: [{ itemId: 1, qty: 0 }] }],
    ['four decimals', { lines: [{ itemId: 1, qty: 1.0001 }] }],
    ['an impossible date', { requestedDate: '2030-02-30' }],
  ])('rejects %s', (_, change) => {
    expect(orderCreateSchema.safeParse({ ...order, ...change }).success).toBe(false);
  });

  it('normalises emails and codes', () => {
    const user = userCreateSchema.parse({
      email: '  Person@Example.COM ',
      name: 'P',
      role: 'viewer',
      password: 'abcdefghi1',
    });
    expect(user.email).toBe('person@example.com');
    expect(itemSchema.shape.sku.parse(' rm-1a ')).toBe('RM-1A');
  });

  it('requires passwords with length, a letter and a digit', () => {
    for (const password of ['short1', 'onlyletters', '1234567890']) {
      expect(userCreateSchema.shape.password.safeParse(password).success).toBe(false);
    }
  });
});

describe('rounding', () => {
  it('removes binary floating point noise', () => {
    expect(round3(0.1 + 0.2)).toBe(0.3);
    expect(round2(1.005)).toBe(1.01);
  });
});
