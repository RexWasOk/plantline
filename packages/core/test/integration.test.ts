// The outbox against the real mock ERP over HTTP.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createErpMock } from '../../../apps/erp-mock/src/app';
import {
  cancelOrder,
  confirmOrder,
  dispatchOutbox,
  HttpErpClient,
  many,
  MAX_ATTEMPTS,
  retryDelaySeconds,
  retryOutboxEvent,
  runJob,
} from '../src';
import { fixtures, testDb, type Fixtures } from './helpers';

const db = testDb();
let f: Fixtures;
let server: Server;
let base: string;
let erp: HttpErpClient;

beforeAll(async () => {
  server = createErpMock('key').listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  erp = new HttpErpClient({ baseUrl: base, apiKey: 'key', timeoutMs: 2000 });
});
beforeEach(async () => {
  f = await fixtures(db);
  await setMode('up');
});
afterAll(async () => {
  server.close();
  await db.end();
});

const setMode = (mode: string) =>
  fetch(`${base}/admin/mode`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': 'key' },
    body: JSON.stringify({ mode }),
  });

const events = () =>
  many<{ seq: number; eventType: string; status: string; attempts: number }>(
    db,
    'SELECT seq, event_type, status, attempts FROM outbox_events ORDER BY seq',
  );
const makeDue = () => db.query('UPDATE outbox_events SET next_attempt_at = now()');

async function confirmedThenCancelled() {
  let order = await f.order(5);
  order = await confirmOrder(db, f.admin, order.id, order.version);
  await cancelOrder(db, f.admin, order.id, order.version);
}

describe('ERP outbox', () => {
  it('delivers both events of one order, oldest first', async () => {
    await confirmedThenCancelled();
    expect(await dispatchOutbox(db, erp)).toEqual({ sent: 2, retried: 0, dead: 0 });
    expect((await events()).map((e) => e.status)).toEqual(['sent', 'sent']);
  });

  it('holds later events back while an earlier one is failing, then catches up', async () => {
    await confirmedThenCancelled();
    await setMode('down');
    expect(await dispatchOutbox(db, erp)).toEqual({ sent: 0, retried: 1, dead: 0 });
    expect(await events()).toMatchObject([
      { status: 'pending', attempts: 1 },
      { status: 'pending', attempts: 0 },
    ]);
    // Not due yet: backoff is respected.
    await setMode('up');
    expect(await dispatchOutbox(db, erp)).toMatchObject({ sent: 0 });
    await makeDue();
    expect(await dispatchOutbox(db, erp)).toMatchObject({ sent: 2 });
  });

  it('gives up at once on a rejection and can be retried by an administrator', async () => {
    await confirmedThenCancelled();
    await setMode('reject');
    expect(await dispatchOutbox(db, erp)).toMatchObject({ dead: 1 });
    await setMode('up');
    const [first] = await events();
    await retryOutboxEvent(db, f.admin, first!.seq);
    expect(await dispatchOutbox(db, erp)).toMatchObject({ sent: 2 });
  });

  it('stops after the maximum number of attempts', async () => {
    await confirmedThenCancelled();
    await setMode('down');
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await makeDue();
      await dispatchOutbox(db, erp);
    }
    expect((await events())[0]).toMatchObject({ status: 'dead', attempts: MAX_ATTEMPTS });
  });

  it('keeps retrying when the problem is our credentials, not the message', async () => {
    await confirmedThenCancelled();
    const wrongKey = new HttpErpClient({ baseUrl: base, apiKey: 'wrong', timeoutMs: 2000 });
    expect(await dispatchOutbox(db, wrongKey)).toMatchObject({ retried: 1, dead: 0 });
  });

  it('sends each event once when two workers run together', async () => {
    for (let i = 0; i < 5; i++) await confirmedThenCancelled();
    const [a, b] = await Promise.all([dispatchOutbox(db, erp), dispatchOutbox(db, erp)]);
    expect(a.sent + b.sent).toBe(10);
  });

  it('is idempotent at the ERP', async () => {
    const message = {
      id: '11111111-1111-4111-8111-111111111111',
      eventType: 'goods.received',
      aggregateType: 'requisition',
      aggregateId: 1,
      occurredAt: new Date().toISOString(),
      payload: {},
    };
    expect(await erp.send(message)).toEqual(await erp.send(message));
  });

  it('backs off exponentially up to an hour', () => {
    expect([1, 2, 3, 20].map(retryDelaySeconds)).toEqual([30, 60, 120, 3600]);
  });

  it('records job runs that did work', async () => {
    await confirmedThenCancelled();
    await runJob(db, erp, 'erp-dispatch');
    await runJob(db, erp, 'erp-dispatch'); // idle: not recorded
    await runJob(db, erp, 'housekeeping');
    const runs = await many<{ job: string }>(db, 'SELECT job FROM job_runs ORDER BY id');
    expect(runs.map((r) => r.job)).toEqual(['erp-dispatch', 'housekeeping']);
  });
});
