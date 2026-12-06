import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  allocate,
  cancelOrder,
  confirmOrder,
  createOrder,
  deliverOrder,
  getItem,
  getOrder,
  getProduction,
  one,
  saveCustomer,
  shipOrder,
  updateOrder,
} from '../src';
import { day, fixtures, testDb, type Fixtures } from './helpers';

const db = testDb();
let f: Fixtures;
beforeEach(async () => {
  f = await fixtures(db);
});
afterAll(() => db.end());

const ship = (id: number, version: number) =>
  shipOrder(db, f.admin, id, { version, carrier: 'Carrier', trackingNo: 'T1' });

describe('order to delivery', () => {
  it('moves an in-stock order through every stage and queues ERP events in order', async () => {
    await f.stock(f.product.id, 50);
    let order = await f.order(20);
    expect(order).toMatchObject({ status: 'draft', total: 2000 });

    order = await confirmOrder(db, f.admin, order.id, order.version);
    expect(order.status).toBe('allocated');
    expect(order.lines[0]!.reservedQty).toBe(20);

    order = await ship(order.id, order.version);
    expect(order.status).toBe('shipped');
    expect(order.shipment!.lines).toMatchObject([{ sku: 'PROD', qty: 20 }]);
    expect(await getItem(db, f.product.id)).toMatchObject({ onHand: 30, reserved: 0 });

    order = await deliverOrder(db, f.admin, order.id, {
      version: order.version,
      deliveredOn: await day(db, 0),
    });
    expect(order.status).toBe('delivered');
    expect(order.integration.map((e) => e.eventType)).toEqual([
      'sales_order.confirmed',
      'shipment.posted',
      'delivery.confirmed',
    ]);
    expect(order.history.map((h) => h.action)).toEqual([
      'order.created',
      'order.confirmed',
      'order.shipped',
      'order.delivered',
    ]);
  });

  it('reserves the lot that expires first', async () => {
    const later = await f.stock(f.product.id, 10, await day(db, 200));
    const sooner = await f.stock(f.product.id, 10, await day(db, 30));
    const draft = await f.order(15);
    const order = await confirmOrder(db, f.admin, draft.id, draft.version);
    expect(order.lines[0]!.reservations).toMatchObject([
      { lotNumber: sooner.lotNumber, qty: 10 },
      { lotNumber: later.lotNumber, qty: 5 },
    ]);
  });

  it('raises a work order for a shortage, sized to the shortfall', async () => {
    await f.stock(f.product.id, 8);
    const draft = await f.order(20);
    const order = await confirmOrder(db, f.admin, draft.id, draft.version);

    expect(order.status).toBe('confirmed');
    expect(order.lines[0]!.reservedQty).toBe(8);
    const supply = order.lines[0]!.supply;
    expect(supply).toMatchObject([{ kind: 'production', status: 'planned' }]);
    expect(await getProduction(db, supply[0]!.id)).toMatchObject({ qtyPlanned: 12 });

    // Retrying allocation must not raise a second work order for the same shortage.
    const again = await allocate(db, f.admin, order.id, order.version);
    expect(again.lines[0]!.supply).toHaveLength(1);
  });

  it('releases stock and withdraws unstarted supply on cancel', async () => {
    await f.stock(f.product.id, 8);
    let order = await f.order(20);
    order = await confirmOrder(db, f.admin, order.id, order.version);
    order = await cancelOrder(db, f.admin, order.id, order.version);

    expect(order.status).toBe('cancelled');
    expect(order.lines[0]).toMatchObject({ reservedQty: 0, supply: [{ status: 'cancelled' }] });
    expect(await getItem(db, f.product.id)).toMatchObject({ reserved: 0, available: 8 });
  });

  it('blocks confirmation above the credit limit and leaves no trace', async () => {
    await f.stock(f.product.id, 2000);
    const order = await f.order(1001); // 100 100 against a limit of 100 000
    await expect(confirmOrder(db, f.admin, order.id, order.version)).rejects.toMatchObject({
      code: 'CREDIT_LIMIT_EXCEEDED',
    });
    expect(await getOrder(db, order.id)).toMatchObject({ status: 'draft', integration: [] });
  });

  it('rejects a change based on an outdated version', async () => {
    const order = await f.order(1);
    const input = {
      customerId: f.customer.id,
      requestedDate: order.requestedDate,
      customerRef: '',
      notes: 'first',
      lines: [{ itemId: f.product.id, qty: 2 }],
      version: order.version,
    };
    await updateOrder(db, f.admin, order.id, input);
    await expect(updateOrder(db, f.admin, order.id, input)).rejects.toMatchObject({
      code: 'STALE_VERSION',
    });
  });

  it('refuses illegal transitions, raw materials, past dates and duplicate references', async () => {
    const order = await f.order(1, 'PO-1');
    await expect(ship(order.id, order.version)).rejects.toMatchObject({ code: 'INVALID_STATE' });
    await expect(f.order(1, 'po-1')).rejects.toMatchObject({ code: 'DUPLICATE_CUSTOMER_REF' });
    await expect(f.order(1, '', f.raw.id)).rejects.toMatchObject({ code: 'NOT_SELLABLE' });
    await expect(
      createOrder(db, f.admin, {
        customerId: f.customer.id,
        requestedDate: await day(db, -1),
        customerRef: '',
        notes: '',
        lines: [{ itemId: f.product.id, qty: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'DATE_IN_PAST' });
  });

  it('will not ship stock that expired after it was reserved, and can swap it', async () => {
    const stale = await f.stock(f.product.id, 10, await day(db, 5));
    let order = await f.order(10);
    order = await confirmOrder(db, f.admin, order.id, order.version);
    await db.query('UPDATE lots SET expires_on = CURRENT_DATE WHERE id = $1', [stale.id]);
    const fresh = await f.stock(f.product.id, 10);

    await expect(ship(order.id, order.version)).rejects.toMatchObject({ code: 'LOT_EXPIRED' });
    order = await allocate(db, f.admin, order.id, order.version);
    expect(order.lines[0]!.reservations).toMatchObject([{ lotNumber: fresh.lotNumber }]);
  });
});

describe('concurrency', () => {
  it('never reserves the same stock twice', async () => {
    await f.stock(f.product.id, 100);
    const orders = await Promise.all([f.order(70), f.order(70), f.order(70)]);
    const results = await Promise.all(
      orders.map((o) => confirmOrder(db, f.admin, o.id, o.version)),
    );
    const reserved = results.reduce((sum, o) => sum + o.lines[0]!.reservedQty, 0);
    expect(reserved).toBe(100);
    expect(results.filter((o) => o.status === 'allocated')).toHaveLength(1);
    // 210 ordered against 100 in stock: supply covers exactly the 110 missing.
    const supply = await one<{ qty: number }>(
      db,
      'SELECT SUM(qty_planned) AS qty FROM production_orders',
    );
    expect(supply!.qty).toBe(110);
  });

  it('cannot slip two orders under one credit limit', async () => {
    await saveCustomer(db, f.admin, { ...f.customer, creditLimit: 1500 }, f.customer.id);
    await f.stock(f.product.id, 100);
    const orders = await Promise.all([f.order(10), f.order(10)]);
    const results = await Promise.allSettled(
      orders.map((o) => confirmOrder(db, f.admin, o.id, o.version)),
    );
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('creates one order for a repeated idempotency key', async () => {
    const input = {
      customerId: f.customer.id,
      requestedDate: await day(db, 3),
      customerRef: '',
      notes: '',
      lines: [{ itemId: f.product.id, qty: 1 }],
    };
    const [a, b] = await Promise.all([
      createOrder(db, f.admin, input, 'key-12345678'),
      createOrder(db, f.admin, input, 'key-12345678'),
    ]);
    expect(a.id).toBe(b.id);
    await expect(
      createOrder(db, f.admin, { ...input, notes: 'different' }, 'key-12345678'),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
  });
});
