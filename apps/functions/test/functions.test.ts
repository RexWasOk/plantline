import { describe, expect, it, vi } from 'vitest';

const timers = vi.hoisted(() => new Map<string, { schedule: string }>());
vi.mock('@azure/functions', () => ({
  app: { timer: (name: string, options: { schedule: string }) => timers.set(name, options) },
}));

describe('Azure Functions registration', () => {
  it('registers a timer for every background job with a six-field schedule', async () => {
    const { SCHEDULES } = await import('../src/index');
    const { JOBS } = await import('@plantline/core');
    expect([...timers.keys()].sort()).toEqual(Object.keys(JOBS).sort());
    for (const schedule of Object.values(SCHEDULES)) {
      expect(schedule.split(' ')).toHaveLength(6);
    }
  });
});
