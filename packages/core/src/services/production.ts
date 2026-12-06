import {
  round3,
  type Page,
  type ProductionCompleteInput,
  type ProductionCreateInput,
  type ProductionDetail,
  type ProductionOrder,
  type ProductionStatus,
} from '@plantline/shared';
import { like, many, one, withTx, type Db, type Queryable, type Tx } from '../db/pool';
import { conflict, notFound, rejected } from '../errors';
import { allocateWaitingOrders } from './allocation';
import { audit, emit, today, type Actor } from './context';
import { createLot, issueFefo } from './inventory';
import { insertProductionOrder } from './supply';

const SELECT = `
  SELECT p.id, p.wo_no, p.item_id, i.sku, i.name AS item_name, i.uom, p.status, p.qty_planned,
         p.qty_good, p.qty_scrap, p.due_date, p.source, o.id AS sales_order_id,
         o.order_no AS sales_order_no
  FROM production_orders p
  JOIN items i ON i.id = p.item_id
  LEFT JOIN sales_order_lines sl ON sl.id = p.sales_order_line_id
  LEFT JOIN sales_orders o ON o.id = sl.order_id`;

export async function listProduction(
  db: Queryable,
  query: { page: number; pageSize: number; q: string; status?: ProductionStatus },
): Promise<Page<ProductionOrder>> {
  const where = `WHERE ($1 = '' OR p.wo_no ILIKE $2 OR i.sku ILIKE $2 OR i.name ILIKE $2)
    AND ($3::text IS NULL OR p.status = $3)`;
  const params = [query.q, like(query.q), query.status ?? null];
  const total = await one<{ n: number }>(
    db,
    `SELECT count(*) AS n FROM production_orders p JOIN items i ON i.id = p.item_id ${where}`,
    params,
  );
  const rows = await many<ProductionOrder>(
    db,
    `${SELECT} ${where} ORDER BY (p.status IN ('planned','released')) DESC, p.due_date, p.id
     LIMIT $4 OFFSET $5`,
    [...params, query.pageSize, (query.page - 1) * query.pageSize],
  );
  return { rows, total: total!.n, page: query.page, pageSize: query.pageSize };
}

export async function getProduction(db: Queryable, id: number): Promise<ProductionDetail> {
  const order = await one<ProductionOrder>(db, `${SELECT} WHERE p.id = $1`, [id]);
  if (!order) throw notFound('Work order');
  const components = await many<ProductionDetail['components'][number]>(
    db,
    `SELECT i.sku, i.name, i.uom, ROUND($2::numeric * b.qty_per, 3) AS required, p.available
     FROM bom_components b
     JOIN items i ON i.id = b.component_item_id
     JOIN item_positions p ON p.item_id = i.id
     WHERE b.parent_item_id = $1 ORDER BY i.sku`,
    [order.itemId, order.qtyPlanned],
  );
  const lot = await one<{ lotNumber: string }>(
    db,
    'SELECT lot_number FROM lots WHERE production_order_id = $1',
    [id],
  );
  return { ...order, components, outputLot: lot?.lotNumber ?? null };
}

export async function createProduction(
  db: Db,
  actor: Actor,
  input: ProductionCreateInput,
): Promise<ProductionDetail> {
  const id = await withTx(db, async (tx) => {
    if (input.dueDate < (await today(tx))) {
      throw rejected('DATE_IN_PAST', 'The due date cannot be in the past');
    }
    const bom = await one(
      tx,
      `SELECT 1 FROM bom_components b JOIN items i ON i.id = b.parent_item_id
       WHERE i.id = $1 AND i.is_active LIMIT 1`,
      [input.itemId],
    );
    if (!bom) throw rejected('NO_BOM', 'Only active items with a bill of materials can be made');
    const created = await insertProductionOrder(tx, actor, { ...input, source: 'manual' });
    return created.id;
  });
  return getProduction(db, id);
}

async function lockProduction(tx: Tx, id: number) {
  const order = await one<{
    id: number;
    woNo: string;
    itemId: number;
    status: ProductionStatus;
    salesOrderLineId: number | null;
  }>(
    tx,
    `SELECT id, wo_no, item_id, status, sales_order_line_id FROM production_orders
     WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!order) throw notFound('Work order');
  return order;
}

export async function releaseProduction(db: Db, actor: Actor, id: number) {
  await withTx(db, async (tx) => {
    const order = await lockProduction(tx, id);
    if (order.status !== 'planned') {
      throw conflict('INVALID_STATE', 'Only planned work orders can be released');
    }
    await tx.query(
      `UPDATE production_orders SET status = 'released', released_at = now() WHERE id = $1`,
      [id],
    );
    await audit(tx, actor, 'production.released', 'production_order', id);
  });
  return getProduction(db, id);
}

/**
 * Confirm output: backflush components FEFO, receive the product as a new lot (which links the
 * genealogy), then offer it to waiting sales orders. Any component shortage rolls everything back.
 */
export async function completeProduction(
  db: Db,
  actor: Actor,
  id: number,
  input: ProductionCompleteInput,
) {
  await withTx(db, async (tx) => {
    const order = await lockProduction(tx, id);
    if (order.status !== 'released') {
      throw conflict('INVALID_STATE', 'Only released work orders can be completed');
    }
    const components = await many<{ itemId: number; sku: string; uom: string; qtyPer: number }>(
      tx,
      `SELECT i.id AS item_id, i.sku, i.uom, b.qty_per FROM bom_components b
       JOIN items i ON i.id = b.component_item_id WHERE b.parent_item_id = $1 ORDER BY i.id`,
      [order.itemId],
    );
    if (!components.length) throw rejected('NO_BOM', 'The bill of materials is empty');
    const consumed = round3(input.qtyGood + input.qtyScrap);
    const shortages: { sku: string; missing: number; uom: string }[] = [];
    for (const c of components) {
      const missing = await issueFefo(tx, actor, c.itemId, round3(consumed * c.qtyPer), {
        type: 'production_issue',
        referenceType: 'production_order',
        referenceId: id,
      });
      if (missing > 0) shortages.push({ sku: c.sku, missing, uom: c.uom });
    }
    if (shortages.length) {
      const list = shortages.map((s) => `${s.sku} (${s.missing} ${s.uom})`).join(', ');
      throw rejected('INSUFFICIENT_COMPONENTS', `Not enough free stock of ${list}`, { shortages });
    }
    const lot = await createLot(tx, actor, {
      itemId: order.itemId,
      qty: input.qtyGood,
      source: 'production',
      productionOrderId: id,
      referenceType: 'production_order',
      referenceId: id,
    });
    await tx.query(
      `UPDATE production_orders SET status = 'completed', qty_good = $2, qty_scrap = $3,
         completed_at = now() WHERE id = $1`,
      [id, input.qtyGood, input.qtyScrap || null],
    );
    const allocated = await allocateWaitingOrders(tx, order.itemId, order.salesOrderLineId);
    await emit(tx, 'production_order', id, 'production.completed', {
      workOrder: order.woNo,
      lotNumber: lot.lotNumber,
      qtyGood: input.qtyGood,
      qtyScrap: input.qtyScrap,
    });
    await audit(tx, actor, 'production.completed', 'production_order', id, {
      lot: lot.lotNumber,
      qtyGood: input.qtyGood,
      qtyScrap: input.qtyScrap,
      ordersAllocated: allocated,
    });
  });
  return getProduction(db, id);
}

export async function cancelProduction(db: Db, actor: Actor, id: number) {
  await withTx(db, async (tx) => {
    const order = await lockProduction(tx, id);
    if (order.status !== 'planned' && order.status !== 'released') {
      throw conflict('INVALID_STATE', `A ${order.status} work order cannot be cancelled`);
    }
    await tx.query(`UPDATE production_orders SET status = 'cancelled' WHERE id = $1`, [id]);
    await audit(tx, actor, 'production.cancelled', 'production_order', id);
  });
  return getProduction(db, id);
}
