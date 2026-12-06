import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  adjustStock,
  completeProduction,
  confirmOrder,
  createProduction,
  createRequisition,
  getItem,
  getOrder,
  getProduction,
  importOrders,
  many,
  one,
  orderRequisition,
  receiveRequisition,
  releaseProduction,
  runPlanning,
  searchLots,
  setBom,
  shipOrder,
  traceLot,
} from '../src';
import { day, fixtures, testDb, type Fixtures } from './helpers';

const db = testDb();
let f: Fixtures;
beforeEach(async () => {
  f = await fixtures(db);
});
afterAll(() => db.end());

async function releasedWorkOrder(qty: number) {
  const wo = await createProduction(db, f.admin, {
    itemId: f.product.id,
    qty,
    dueDate: await day(db, 3),
  });
  return releaseProduction(db, f.admin, wo.id);
}

describe('stock ledger invariants (enforced by the database)', () => {
  it('cannot go negative, even by writing to the ledger directly', async () => {
    const lot = await f.stock(f.raw.id, 5);
    await expect(
      db.query(`INSERT INTO stock_movements (lot_id, type, qty) VALUES ($1,'adjustment',-6)`, [
        lot.id,
      ]),
    ).rejects.toThrow(/violates check constraint/);
  });

  it('keeps movements and the audit trail append-only', async () => {
    await f.stock(f.raw.id, 5);
    await expect(db.query('UPDATE stock_movements SET qty = 500')).rejects.toThrow(/append-only/);
    await expect(db.query('DELETE FROM audit_log')).rejects.toThrow(/append-only/);
  });

  it('does not let an adjustment eat reserved stock', async () => {
    const lot = await f.stock(f.product.id, 10);
    const order = await f.order(8);
    await confirmOrder(db, f.admin, order.id, order.version);
    await expect(
      adjustStock(db, f.admin, { lotId: lot.id, qty: -3, reason: 'damaged' }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_FREE_STOCK' });
    await expect(
      adjustStock(db, f.admin, { lotId: lot.id, qty: -2, reason: 'damaged' }),
    ).resolves.toMatchObject({ qtyOnHand: 8 });
  });
});

describe('production', () => {
  it('consumes components, receives a lot and allocates the waiting order', async () => {
    await f.stock(f.raw.id, 100);
    let order = await f.order(20);
    order = await confirmOrder(db, f.admin, order.id, order.version);
    const woId = order.lines[0]!.supply[0]!.id;
    await releaseProduction(db, f.admin, woId);
    const done = await completeProduction(db, f.admin, woId, { qtyGood: 20, qtyScrap: 1 });

    expect(done).toMatchObject({ status: 'completed', qtyGood: 20 });
    expect(done.outputLot).toMatch(/^LOT-/);
    expect(await getItem(db, f.raw.id)).toMatchObject({ onHand: 58 }); // 100 - (21 × 2)
    expect(await getOrder(db, order.id)).toMatchObject({ status: 'allocated' });
  });

  it('rolls back completely when a component is short', async () => {
    await f.stock(f.raw.id, 10);
    const wo = await releasedWorkOrder(20);
    await expect(
      completeProduction(db, f.admin, wo.id, { qtyGood: 20, qtyScrap: 0 }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_COMPONENTS' });
    expect(await getItem(db, f.raw.id)).toMatchObject({ onHand: 10 });
    expect(await getProduction(db, wo.id)).toMatchObject({ status: 'released', outputLot: null });
  });

  it('can only be completed once, even by two people at the same moment', async () => {
    await f.stock(f.raw.id, 100);
    const wo = await releasedWorkOrder(10);
    const attempt = () => completeProduction(db, f.admin, wo.id, { qtyGood: 10, qtyScrap: 0 });
    const results = await Promise.allSettled([attempt(), attempt()]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await getItem(db, f.raw.id)).toMatchObject({ onHand: 80 });
  });

  it('refuses a bill of materials that contains itself', async () => {
    const semi = await f.item('SEMI', 'finished');
    await setBom(db, f.admin, semi.id, { components: [{ itemId: f.product.id, qtyPer: 1 }] });
    await expect(
      setBom(db, f.admin, f.product.id, { components: [{ itemId: semi.id, qtyPer: 1 }] }),
    ).rejects.toMatchObject({ code: 'BOM_CYCLE' });
  });
});

describe('procurement and traceability', () => {
  it('traces a supplier batch forward to the customer who received it', async () => {
    const pr = await createRequisition(db, f.admin, {
      itemId: f.raw.id,
      qty: 40,
      dueDate: await day(db, 2),
      supplier: '',
    });
    await orderRequisition(db, f.admin, pr.id, 'Supplier Co');
    const receipt = { qtyReceived: 40, supplierLot: 'BATCH-X', expiresOn: null };
    await receiveRequisition(db, f.admin, pr.id, receipt);
    await expect(receiveRequisition(db, f.admin, pr.id, receipt)).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });

    const wo = await releasedWorkOrder(10);
    await completeProduction(db, f.admin, wo.id, { qtyGood: 10, qtyScrap: 0 });
    let order = await f.order(4);
    order = await confirmOrder(db, f.admin, order.id, order.version);
    await shipOrder(db, f.admin, order.id, {
      version: order.version,
      carrier: 'C',
      trackingNo: '',
    });

    const [rawLot] = await searchLots(db, 'BATCH-X');
    const trace = await traceLot(db, rawLot!.id);
    expect(trace.downstream).toMatchObject([{ sku: 'PROD', qty: 20, workOrder: wo.woNo }]);
    expect(trace.affectedShipments).toMatchObject([
      { customerName: 'Acme', orderNo: order.orderNo, qty: 4 },
    ]);

    const productLot = await traceLot(db, trace.downstream[0]!.lotId);
    expect(productLot.upstream).toMatchObject([{ supplierLot: 'BATCH-X', qty: 20 }]);
  });

  it('rejects an implausible over-receipt', async () => {
    const pr = await createRequisition(db, f.admin, {
      itemId: f.raw.id,
      qty: 10,
      dueDate: await day(db, 1),
      supplier: '',
    });
    await orderRequisition(db, f.admin, pr.id, 'S');
    await expect(
      receiveRequisition(db, f.admin, pr.id, {
        qtyReceived: 100,
        supplierLot: '',
        expiresOn: null,
      }),
    ).rejects.toMatchObject({ code: 'OVER_RECEIPT' });
  });
});

describe('planning (MRP)', () => {
  beforeEach(async () => {
    await db.query('UPDATE items SET reorder_point = 50, reorder_qty = 60 WHERE id = $1', [
      f.product.id,
    ]);
    await db.query('UPDATE items SET reorder_point = 20 WHERE id = $1', [f.raw.id]);
  });

  it('explodes demand down the bill of materials, and previewing writes nothing', async () => {
    const preview = await runPlanning(db, f.admin, { dryRun: true });
    expect(preview).toMatchObject([
      { sku: 'PROD', kind: 'production', qty: 60 },
      { sku: 'RAW', kind: 'requisition', qty: 140 }, // 60 × 2 for the work order + 20 safety
    ]);
    expect(await many(db, 'SELECT 1 FROM production_orders')).toHaveLength(0);

    await runPlanning(db, f.admin, { dryRun: false });
    const wo = await one<{ woNo: string }>(db, 'SELECT wo_no FROM production_orders');
    expect(wo!.woNo).toMatch(/^WO-\d{5}$/);
  });

  it('is idempotent, including when two runs race', async () => {
    await Promise.all([
      runPlanning(db, f.admin, { dryRun: false }),
      runPlanning(db, f.admin, { dryRun: false }),
    ]);
    expect(await many(db, 'SELECT 1 FROM production_orders')).toHaveLength(1);
    expect(await many(db, 'SELECT 1 FROM purchase_requisitions')).toHaveLength(1);
    expect(await runPlanning(db, f.admin, { dryRun: false })).toEqual([]);
  });
});

describe('CSV import', () => {
  const header = 'customer_code,customer_ref,requested_date,sku,qty';

  it('reports every bad row and writes nothing', async () => {
    const date = await day(db, 5);
    const csv = [
      header,
      `ACME,A1,${date},PROD,5`,
      `NOPE,A2,${date},PROD,5`,
      `ACME,A3,${date},PROD,-1`,
    ];
    const result = await importOrders(db, f.admin, csv.join('\n'), false);
    expect(result.errors.map((e) => e.row)).toEqual([3, 4]);
    expect(await many(db, 'SELECT 1 FROM sales_orders')).toHaveLength(0);
  });

  it('groups rows into orders, supports a dry run, and will not import twice', async () => {
    const second = await f.item('PROD-2', 'finished');
    const date = await day(db, 5);
    const csv = `${header}\n${[`acme,A1,${date},PROD,5`, `ACME,A1,${date},${second.sku},2`].join('\n')}`;

    const dry = await importOrders(db, f.admin, csv, true);
    expect(dry).toMatchObject({ errors: [], orders: [{ customerRef: 'A1', lines: 2 }] });
    expect(await many(db, 'SELECT 1 FROM sales_orders')).toHaveLength(0);

    const real = await importOrders(db, f.admin, csv, false);
    expect(real.orders[0]!.orderNo).toMatch(/^SO-/);
    const repeat = await importOrders(db, f.admin, csv, false);
    expect(repeat.errors[0]!.message).toContain('already exists');
  });

  it('names missing columns', async () => {
    await expect(importOrders(db, f.admin, 'sku,qty\nPROD,1', true)).rejects.toMatchObject({
      code: 'BAD_CSV',
    });
  });
});
