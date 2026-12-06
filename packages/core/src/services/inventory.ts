import {
  round3,
  type AdjustmentInput,
  type Lot,
  type OpeningStockInput,
  type TraceNode,
  type TraceResult,
} from '@plantline/shared';
import { like, many, one, withTx, type Db, type Queryable, type Tx } from '../db/pool';
import { notFound, rejected } from '../errors';
import { audit, nextNumber, type Actor } from './context';

export const LOT_SELECT = `
  SELECT l.id, l.lot_number, l.item_id, i.sku, i.uom, l.source, l.supplier_lot, l.produced_on,
         l.expires_on, l.qty_on_hand, l.qty_reserved
  FROM lots l JOIN items i ON i.id = l.item_id`;

export const MOVEMENT_SELECT = `
  SELECT m.id, l.lot_number, m.type, m.qty, m.note, u.name AS user_name, m.created_at
  FROM stock_movements m
  JOIN lots l ON l.id = m.lot_id
  LEFT JOIN users u ON u.id = m.user_id`;

export type MovementType =
  | 'opening'
  | 'purchase_receipt'
  | 'production_receipt'
  | 'production_issue'
  | 'shipment'
  | 'adjustment';

/** The only way stock changes: append to the ledger; a trigger updates the lot balance. */
export async function postMovement(
  tx: Tx,
  actor: Actor,
  m: {
    lotId: number;
    type: MovementType;
    qty: number;
    referenceType?: string;
    referenceId?: number;
    note?: string;
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO stock_movements (lot_id, type, qty, reference_type, reference_id, note, user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      m.lotId,
      m.type,
      m.qty,
      m.referenceType ?? null,
      m.referenceId ?? null,
      m.note ?? '',
      actor.id,
    ],
  );
}

export async function createLot(
  tx: Tx,
  actor: Actor,
  lot: {
    itemId: number;
    qty: number;
    source: 'opening' | 'purchase' | 'production';
    supplierLot?: string;
    productionOrderId?: number;
    expiresOn?: string | null;
    referenceType?: string;
    referenceId?: number;
  },
): Promise<{ id: number; lotNumber: string }> {
  const lotNumber = await nextNumber(tx, 'lot_no', 'LOT');
  // Without an explicit expiry, derive one from the item's shelf life.
  const row = await one<{ id: number; expired: boolean }>(
    tx,
    `INSERT INTO lots (lot_number, item_id, source, supplier_lot, production_order_id, expires_on)
     SELECT $1, i.id, $3, $4, $5, COALESCE($6::date, CURRENT_DATE + i.shelf_life_days)
     FROM items i WHERE i.id = $2
     RETURNING id, COALESCE(expires_on <= CURRENT_DATE, false) AS expired`,
    [
      lotNumber,
      lot.itemId,
      lot.source,
      lot.supplierLot ?? '',
      lot.productionOrderId ?? null,
      lot.expiresOn ?? null,
    ],
  );
  if (!row) throw notFound('Item');
  if (row.expired) throw rejected('ALREADY_EXPIRED', 'The expiry date must be in the future');
  const type = {
    opening: 'opening',
    purchase: 'purchase_receipt',
    production: 'production_receipt',
  };
  await postMovement(tx, actor, {
    lotId: row.id,
    type: type[lot.source] as MovementType,
    qty: lot.qty,
    referenceType: lot.referenceType,
    referenceId: lot.referenceId,
  });
  return { id: row.id, lotNumber };
}

interface FreeLot {
  id: number;
  free: number;
  expiresOn: string | null;
}

/**
 * Lock an item's unexpired lots with free stock and return them first-expired-first-out.
 * Rows are locked in id order so that concurrent callers cannot deadlock each other.
 */
export async function lockFreeLots(tx: Tx, itemId: number): Promise<FreeLot[]> {
  const lots = await many<FreeLot>(
    tx,
    `SELECT id, qty_on_hand - qty_reserved AS free, expires_on FROM lots
     WHERE item_id = $1 AND qty_on_hand > qty_reserved
       AND (expires_on IS NULL OR expires_on > CURRENT_DATE)
     ORDER BY id FOR UPDATE`,
    [itemId],
  );
  const key = (l: FreeLot) => l.expiresOn ?? '9999-12-31';
  return lots.sort((a, b) => key(a).localeCompare(key(b)) || a.id - b.id);
}

/** Issue `qty` of an item FEFO. Returns the quantity that could not be covered. */
export async function issueFefo(
  tx: Tx,
  actor: Actor,
  itemId: number,
  qty: number,
  reference: { type: MovementType; referenceType: string; referenceId: number },
): Promise<number> {
  let remaining = qty;
  for (const lot of await lockFreeLots(tx, itemId)) {
    if (remaining <= 0) break;
    const take = round3(Math.min(lot.free, remaining));
    await postMovement(tx, actor, { lotId: lot.id, qty: -take, ...reference });
    remaining = round3(remaining - take);
  }
  return remaining;
}

export async function adjustStock(db: Db, actor: Actor, input: AdjustmentInput): Promise<Lot> {
  return withTx(db, async (tx) => {
    const lot = await one<Lot>(tx, `${LOT_SELECT} WHERE l.id = $1 FOR UPDATE OF l`, [input.lotId]);
    if (!lot) throw notFound('Lot');
    const free = round3(lot.qtyOnHand - lot.qtyReserved);
    if (input.qty < 0 && -input.qty > free) {
      throw rejected(
        'INSUFFICIENT_FREE_STOCK',
        `Only ${free} is free on ${lot.lotNumber}; the rest is reserved for orders`,
      );
    }
    await postMovement(tx, actor, {
      lotId: lot.id,
      type: 'adjustment',
      qty: input.qty,
      note: input.reason,
    });
    await audit(tx, actor, 'stock.adjusted', 'item', lot.itemId, {
      lot: lot.lotNumber,
      qty: input.qty,
      reason: input.reason,
    });
    return (await one<Lot>(tx, `${LOT_SELECT} WHERE l.id = $1`, [lot.id]))!;
  });
}

/** Load stock that already exists on the shop floor, typically at go-live. */
export async function addOpeningStock(
  db: Db,
  actor: Actor,
  input: OpeningStockInput,
): Promise<Lot> {
  return withTx(db, async (tx) => {
    const { id, lotNumber } = await createLot(tx, actor, { ...input, source: 'opening' });
    await audit(tx, actor, 'stock.opening_added', 'item', input.itemId, {
      lot: lotNumber,
      qty: input.qty,
    });
    return (await one<Lot>(tx, `${LOT_SELECT} WHERE l.id = $1`, [id]))!;
  });
}

export function searchLots(db: Queryable, q: string): Promise<Lot[]> {
  return many<Lot>(
    db,
    `${LOT_SELECT} WHERE $1 = '' OR l.lot_number ILIKE $2 OR l.supplier_lot ILIKE $2 OR i.sku ILIKE $2
     ORDER BY l.id DESC LIMIT 50`,
    [q, like(q)],
  );
}

export function expiringLots(db: Queryable, withinDays = 30): Promise<Lot[]> {
  return many<Lot>(
    db,
    `${LOT_SELECT} WHERE l.qty_on_hand > 0 AND l.expires_on <= CURRENT_DATE + $1::int
     ORDER BY l.expires_on, l.id LIMIT 20`,
    [withinDays],
  );
}

// ---------------------------------------------------------------------------
// Traceability
// ---------------------------------------------------------------------------

interface TraceRow extends Omit<TraceNode, 'children' | 'qty' | 'workOrder'> {
  productionOrderId: number | null;
}

const TRACE_LOT = `
  SELECT l.id AS lot_id, l.lot_number, i.sku, i.name AS item_name, i.uom, l.supplier_lot, l.source,
         l.production_order_id
  FROM lots l JOIN items i ON i.id = l.item_id`;

const MAX_DEPTH = 10;

async function inputsOf(db: Queryable, lot: TraceRow, depth: number): Promise<TraceNode[]> {
  if (!lot.productionOrderId || depth >= MAX_DEPTH) return [];
  const rows = await many<TraceRow & { qty: number; workOrder: string }>(
    db,
    `SELECT t.*, -SUM(m.qty) AS qty, p.wo_no AS work_order
     FROM stock_movements m
     JOIN (${TRACE_LOT}) t ON t.lot_id = m.lot_id
     JOIN production_orders p ON p.id = m.reference_id
     WHERE m.type = 'production_issue' AND m.reference_id = $1
     GROUP BY t.lot_id, t.lot_number, t.sku, t.item_name, t.uom, t.supplier_lot, t.source,
              t.production_order_id, p.wo_no
     ORDER BY t.lot_number`,
    [lot.productionOrderId],
  );
  return Promise.all(
    rows.map(async (r) => toNode(r, r.qty, r.workOrder, await inputsOf(db, r, depth + 1))),
  );
}

async function outputsOf(db: Queryable, lot: TraceRow, depth: number): Promise<TraceNode[]> {
  if (depth >= MAX_DEPTH) return [];
  const rows = await many<TraceRow & { qty: number; workOrder: string }>(
    db,
    `SELECT t.*, used.qty, p.wo_no AS work_order
     FROM (SELECT reference_id, -SUM(qty) AS qty FROM stock_movements
           WHERE type = 'production_issue' AND lot_id = $1 GROUP BY reference_id) used
     JOIN production_orders p ON p.id = used.reference_id
     JOIN (${TRACE_LOT}) t ON t.production_order_id = p.id
     ORDER BY t.lot_number`,
    [lot.lotId],
  );
  return Promise.all(
    rows.map(async (r) => toNode(r, r.qty, r.workOrder, await outputsOf(db, r, depth + 1))),
  );
}

function toNode(
  row: TraceRow,
  qty: number | null,
  workOrder: string | null,
  children: TraceNode[],
): TraceNode {
  const { productionOrderId: _, ...rest } = row;
  return { ...rest, qty, workOrder, children };
}

const idsIn = (nodes: TraceNode[]): number[] =>
  nodes.flatMap((n) => [n.lotId, ...idsIn(n.children)]);

/** Backward genealogy, forward genealogy and every customer shipment a recall would touch. */
export async function traceLot(db: Queryable, lotId: number): Promise<TraceResult> {
  const lot = await one<TraceRow>(db, `${TRACE_LOT} WHERE l.id = $1`, [lotId]);
  if (!lot) throw notFound('Lot');
  const upstream = await inputsOf(db, lot, 0);
  const downstream = await outputsOf(db, lot, 0);
  const affectedShipments = await many<TraceResult['affectedShipments'][number]>(
    db,
    `SELECT s.shipment_no, o.id AS order_id, o.order_no, c.name AS customer_name, l.lot_number, i.uom,
            SUM(sl.qty) AS qty, s.shipped_on
     FROM shipment_lines sl
     JOIN shipments s ON s.id = sl.shipment_id
     JOIN sales_orders o ON o.id = s.order_id
     JOIN customers c ON c.id = o.customer_id
     JOIN lots l ON l.id = sl.lot_id
     JOIN items i ON i.id = l.item_id
     WHERE sl.lot_id = ANY($1::int[])
     GROUP BY s.shipment_no, o.id, o.order_no, c.name, l.lot_number, i.uom, s.shipped_on
     ORDER BY s.shipped_on DESC, s.shipment_no`,
    [[lotId, ...idsIn(downstream)]],
  );
  return { lot: toNode(lot, null, null, []), upstream, downstream, affectedShipments };
}
