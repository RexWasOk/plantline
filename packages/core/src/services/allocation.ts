import { round3, type OrderStatus } from '@plantline/shared';
import { many, one, type Tx } from '../db/pool';
import { lockFreeLots } from './inventory';

export interface Shortage {
  lineId: number;
  itemId: number;
  qty: number;
}

/**
 * Reserve stock for every uncovered line of a confirmed or allocated order, FEFO.
 * The caller must already hold a lock on the order row. Partial reservation is allowed;
 * the order becomes "allocated" only when every line is fully covered.
 */
export async function allocateOrder(
  tx: Tx,
  orderId: number,
): Promise<{ status: OrderStatus; shortages: Shortage[] }> {
  // Release anything that has expired since it was reserved, so it can be replaced.
  await tx.query(
    `DELETE FROM reservations r USING sales_order_lines sl, lots l
     WHERE sl.id = r.order_line_id AND sl.order_id = $1
       AND l.id = r.lot_id AND l.expires_on <= CURRENT_DATE`,
    [orderId],
  );
  // Item order gives every transaction the same lot-locking sequence.
  const lines = await many<Shortage>(
    tx,
    `SELECT sl.id AS line_id, sl.item_id,
            sl.qty - COALESCE((SELECT SUM(qty) FROM reservations WHERE order_line_id = sl.id), 0) AS qty
     FROM sales_order_lines sl WHERE sl.order_id = $1 ORDER BY sl.item_id`,
    [orderId],
  );
  const shortages: Shortage[] = [];
  for (const line of lines) {
    let need = round3(line.qty);
    if (need <= 0) continue;
    for (const lot of await lockFreeLots(tx, line.itemId)) {
      if (need <= 0) break;
      const take = round3(Math.min(lot.free, need));
      await tx.query('INSERT INTO reservations (order_line_id, lot_id, qty) VALUES ($1,$2,$3)', [
        line.lineId,
        lot.id,
        take,
      ]);
      need = round3(need - take);
    }
    if (need > 0) shortages.push({ ...line, qty: need });
  }
  const status: OrderStatus = shortages.length ? 'confirmed' : 'allocated';
  await tx.query(
    `UPDATE sales_orders SET status = $2, version = version + 1, updated_at = now()
     WHERE id = $1 AND status <> $2`,
    [orderId, status],
  );
  return { status, shortages };
}

/**
 * New stock arrived: offer it to waiting orders, the one it was made or bought for first,
 * then by requested date. Returns the numbers of the orders that became fully allocated.
 */
export async function allocateWaitingOrders(
  tx: Tx,
  itemId: number,
  preferredLineId: number | null = null,
): Promise<string[]> {
  const waiting = await many<{ id: number; orderNo: string }>(
    tx,
    `SELECT o.id, o.order_no FROM sales_orders o
     JOIN sales_order_lines sl ON sl.order_id = o.id AND sl.item_id = $1
     WHERE o.status = 'confirmed'
     ORDER BY (sl.id IS NOT DISTINCT FROM $2) DESC, o.requested_date, o.id
     FOR UPDATE OF o`,
    [itemId, preferredLineId],
  );
  const completed: string[] = [];
  for (const order of waiting) {
    const free = await one<{ qty: number }>(
      tx,
      `SELECT COALESCE(SUM(qty_on_hand - qty_reserved), 0) AS qty FROM lots
       WHERE item_id = $1 AND (expires_on IS NULL OR expires_on > CURRENT_DATE)`,
      [itemId],
    );
    if (free!.qty <= 0) break;
    const result = await allocateOrder(tx, order.id);
    if (result.status === 'allocated') completed.push(order.orderNo);
  }
  return completed;
}
