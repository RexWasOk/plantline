import { one, type Tx } from '../db/pool';
import { audit, nextNumber, type Actor } from './context';

export interface SupplyRequest {
  itemId: number;
  qty: number;
  dueDate: string;
  source: 'sales_order' | 'planning' | 'manual';
  salesOrderLineId?: number | null;
  supplier?: string;
  /** Planning previews are rolled back; sequences are not, so previews must not draw numbers. */
  preview?: boolean;
}

/** Create a work order. Numbers come from a sequence, so they are never reused. */
export async function insertProductionOrder(tx: Tx, actor: Actor, req: SupplyRequest) {
  const number = req.preview
    ? `PREVIEW-WO-${req.itemId}`
    : await nextNumber(tx, 'work_order_no', 'WO');
  const row = await one<{ id: number }>(
    tx,
    `INSERT INTO production_orders (wo_no, item_id, qty_planned, due_date, sales_order_line_id, source)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [number, req.itemId, req.qty, req.dueDate, req.salesOrderLineId ?? null, req.source],
  );
  await audit(tx, actor, 'production.created', 'production_order', row!.id, {
    number,
    source: req.source,
  });
  return { kind: 'production' as const, id: row!.id, number };
}

export async function insertRequisition(tx: Tx, actor: Actor, req: SupplyRequest) {
  const number = req.preview
    ? `PREVIEW-PR-${req.itemId}`
    : await nextNumber(tx, 'requisition_no', 'PR');
  const row = await one<{ id: number }>(
    tx,
    `INSERT INTO purchase_requisitions
       (pr_no, item_id, qty, due_date, supplier, sales_order_line_id, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [
      number,
      req.itemId,
      req.qty,
      req.dueDate,
      req.supplier ?? '',
      req.salesOrderLineId ?? null,
      req.source,
    ],
  );
  await audit(tx, actor, 'requisition.created', 'requisition', row!.id, {
    number,
    source: req.source,
  });
  return { kind: 'requisition' as const, id: row!.id, number };
}

/** Make it if there is a bill of materials, otherwise buy it. */
export async function createSupply(tx: Tx, actor: Actor, req: SupplyRequest) {
  const bom = await one(tx, 'SELECT 1 FROM bom_components WHERE parent_item_id = $1 LIMIT 1', [
    req.itemId,
  ]);
  return bom ? insertProductionOrder(tx, actor, req) : insertRequisition(tx, actor, req);
}
