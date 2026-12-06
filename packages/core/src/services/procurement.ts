import {
  type Page,
  type Requisition,
  type RequisitionCreateInput,
  type RequisitionReceiveInput,
  type RequisitionStatus,
} from '@plantline/shared';
import { like, many, one, withTx, type Db, type Queryable, type Tx } from '../db/pool';
import { conflict, notFound, rejected } from '../errors';
import { allocateWaitingOrders } from './allocation';
import { audit, emit, today, type Actor } from './context';
import { createLot } from './inventory';
import { insertRequisition } from './supply';

/** Suppliers may deliver slightly more than ordered; beyond this it is probably a typo. */
export const OVER_RECEIPT_TOLERANCE = 1.1;

const SELECT = `
  SELECT p.id, p.pr_no, p.item_id, i.sku, i.name AS item_name, i.uom, p.status, p.qty,
         p.qty_received, p.due_date, p.supplier, p.source, o.id AS sales_order_id,
         o.order_no AS sales_order_no
  FROM purchase_requisitions p
  JOIN items i ON i.id = p.item_id
  LEFT JOIN sales_order_lines sl ON sl.id = p.sales_order_line_id
  LEFT JOIN sales_orders o ON o.id = sl.order_id`;

export async function listRequisitions(
  db: Queryable,
  query: { page: number; pageSize: number; q: string; status?: RequisitionStatus },
): Promise<Page<Requisition>> {
  const where = `WHERE ($1 = '' OR p.pr_no ILIKE $2 OR i.sku ILIKE $2 OR p.supplier ILIKE $2)
    AND ($3::text IS NULL OR p.status = $3)`;
  const params = [query.q, like(query.q), query.status ?? null];
  const total = await one<{ n: number }>(
    db,
    `SELECT count(*) AS n FROM purchase_requisitions p JOIN items i ON i.id = p.item_id ${where}`,
    params,
  );
  const rows = await many<Requisition>(
    db,
    `${SELECT} ${where} ORDER BY (p.status IN ('open','ordered')) DESC, p.due_date, p.id
     LIMIT $4 OFFSET $5`,
    [...params, query.pageSize, (query.page - 1) * query.pageSize],
  );
  return { rows, total: total!.n, page: query.page, pageSize: query.pageSize };
}

const getRequisition = async (db: Queryable, id: number) =>
  (await one<Requisition>(db, `${SELECT} WHERE p.id = $1`, [id]))!;

export async function createRequisition(db: Db, actor: Actor, input: RequisitionCreateInput) {
  const id = await withTx(db, async (tx) => {
    if (input.dueDate < (await today(tx))) {
      throw rejected('DATE_IN_PAST', 'The due date cannot be in the past');
    }
    const item = await one(tx, 'SELECT 1 FROM items WHERE id = $1 AND is_active', [input.itemId]);
    if (!item) throw rejected('UNKNOWN_ITEM', 'That item is not available');
    return (await insertRequisition(tx, actor, { ...input, source: 'manual' })).id;
  });
  return getRequisition(db, id);
}

async function transition(tx: Tx, id: number, from: RequisitionStatus[], verb: string) {
  const row = await one<{
    prNo: string;
    itemId: number;
    qty: number;
    status: RequisitionStatus;
    salesOrderLineId: number | null;
  }>(
    tx,
    `SELECT pr_no, item_id, qty, status, sales_order_line_id FROM purchase_requisitions
     WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!row) throw notFound('Requisition');
  if (!from.includes(row.status)) {
    throw conflict('INVALID_STATE', `A ${row.status} requisition cannot be ${verb}`);
  }
  return row;
}

export async function orderRequisition(db: Db, actor: Actor, id: number, supplier: string) {
  await withTx(db, async (tx) => {
    await transition(tx, id, ['open'], 'ordered');
    await tx.query(
      `UPDATE purchase_requisitions SET status = 'ordered', supplier = $2 WHERE id = $1`,
      [id, supplier],
    );
    await audit(tx, actor, 'requisition.ordered', 'requisition', id, { supplier });
  });
  return getRequisition(db, id);
}

/** Goods receipt: create a lot carrying the supplier's batch number, then re-run allocation. */
export async function receiveRequisition(
  db: Db,
  actor: Actor,
  id: number,
  input: RequisitionReceiveInput,
) {
  await withTx(db, async (tx) => {
    const row = await transition(tx, id, ['ordered'], 'received');
    if (input.qtyReceived > row.qty * OVER_RECEIPT_TOLERANCE) {
      throw rejected(
        'OVER_RECEIPT',
        `Received quantity is more than 10% above the ${row.qty} ordered`,
      );
    }
    const lot = await createLot(tx, actor, {
      itemId: row.itemId,
      qty: input.qtyReceived,
      source: 'purchase',
      supplierLot: input.supplierLot,
      expiresOn: input.expiresOn,
      referenceType: 'requisition',
      referenceId: id,
    });
    await tx.query(
      `UPDATE purchase_requisitions SET status = 'received', qty_received = $2, received_at = now()
       WHERE id = $1`,
      [id, input.qtyReceived],
    );
    const allocated = await allocateWaitingOrders(tx, row.itemId, row.salesOrderLineId);
    await emit(tx, 'requisition', id, 'goods.received', {
      requisition: row.prNo,
      lotNumber: lot.lotNumber,
      supplierLot: input.supplierLot,
      qty: input.qtyReceived,
    });
    await audit(tx, actor, 'requisition.received', 'requisition', id, {
      lot: lot.lotNumber,
      qty: input.qtyReceived,
      ordersAllocated: allocated,
    });
  });
  return getRequisition(db, id);
}

export async function cancelRequisition(db: Db, actor: Actor, id: number) {
  await withTx(db, async (tx) => {
    await transition(tx, id, ['open', 'ordered'], 'cancelled');
    await tx.query(`UPDATE purchase_requisitions SET status = 'cancelled' WHERE id = $1`, [id]);
    await audit(tx, actor, 'requisition.cancelled', 'requisition', id);
  });
  return getRequisition(db, id);
}
