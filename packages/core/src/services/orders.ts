import {
  orderActionAllowed,
  round2,
  round3,
  type DeliverInput,
  type OrderAction,
  type OrderDetail,
  type OrderInput,
  type OrderLine,
  type OrderStatus,
  type OrderSummary,
  type OrderUpdateInput,
  type Page,
  type ShipInput,
} from '@plantline/shared';
import { createHash } from 'node:crypto';
import { like, many, one, withTx, type Db, type Queryable, type Tx } from '../db/pool';
import { conflict, isUniqueViolation, notFound, rejected } from '../errors';
import { allocateOrder, type Shortage } from './allocation';
import { audit, emit, lockSupply, nextNumber, today, type Actor } from './context';
import { postMovement } from './inventory';
import { createSupply } from './supply';

/** Orders due within this many days that have not shipped are flagged. */
export const AT_RISK_DAYS = 3;

export const ORDER_SELECT = `
  SELECT o.id, o.order_no, o.customer_id, c.name AS customer_name, o.status, o.requested_date,
         o.customer_ref, COALESCE(t.total, 0) AS total, COALESCE(t.line_count, 0) AS line_count,
         (o.status IN ('confirmed','allocated') AND o.requested_date <= CURRENT_DATE + ${AT_RISK_DAYS}) AS at_risk
  FROM sales_orders o
  JOIN customers c ON c.id = o.customer_id
  LEFT JOIN order_totals t ON t.order_id = o.id`;

export async function listOrders(
  db: Queryable,
  query: { page: number; pageSize: number; q: string; status?: OrderStatus },
): Promise<Page<OrderSummary>> {
  const where = `WHERE ($1 = '' OR o.order_no ILIKE $2 OR c.name ILIKE $2 OR o.customer_ref ILIKE $2)
    AND ($3::text IS NULL OR o.status = $3)`;
  const params = [query.q, like(query.q), query.status ?? null];
  const total = await one<{ n: number }>(
    db,
    `SELECT count(*) AS n FROM sales_orders o JOIN customers c ON c.id = o.customer_id ${where}`,
    params,
  );
  const rows = await many<OrderSummary>(
    db,
    `${ORDER_SELECT} ${where} ORDER BY o.id DESC LIMIT $4 OFFSET $5`,
    [...params, query.pageSize, (query.page - 1) * query.pageSize],
  );
  return { rows, total: total!.n, page: query.page, pageSize: query.pageSize };
}

export async function getOrder(db: Queryable, id: number): Promise<OrderDetail> {
  const order = await one<Omit<OrderDetail, 'lines' | 'shipment' | 'history' | 'integration'>>(
    db,
    `SELECT s.*, o.notes, o.version, o.created_at, u.name AS created_by_name
     FROM (${ORDER_SELECT} WHERE o.id = $1) s
     JOIN sales_orders o ON o.id = s.id
     LEFT JOIN users u ON u.id = o.created_by`,
    [id],
  );
  if (!order) throw notFound('Order');
  const lines = await many<OrderLine>(
    db,
    `SELECT sl.id, sl.line_no, sl.item_id, i.sku, i.name, i.uom, sl.qty, sl.unit_price,
       COALESCE((SELECT SUM(qty) FROM reservations WHERE order_line_id = sl.id), 0) AS reserved_qty,
       COALESCE((SELECT json_agg(json_build_object('lotNumber', l.lot_number, 'qty', r.qty,
                   'expiresOn', l.expires_on) ORDER BY r.id)
                 FROM reservations r JOIN lots l ON l.id = r.lot_id
                 WHERE r.order_line_id = sl.id), '[]') AS reservations,
       COALESCE((SELECT json_agg(s) FROM (
                   SELECT 'production' AS kind, id, wo_no AS number, status
                   FROM production_orders WHERE sales_order_line_id = sl.id
                   UNION ALL
                   SELECT 'requisition', id, pr_no, status
                   FROM purchase_requisitions WHERE sales_order_line_id = sl.id) s), '[]') AS supply
     FROM sales_order_lines sl JOIN items i ON i.id = sl.item_id
     WHERE sl.order_id = $1 ORDER BY sl.line_no`,
    [id],
  );
  const shipment = await one<{ id: number } & NonNullable<OrderDetail['shipment']>>(
    db,
    `SELECT s.id, s.shipment_no, s.carrier, s.tracking_no, s.shipped_on, s.delivered_on,
       (SELECT json_agg(json_build_object('sku', i.sku, 'lotNumber', l.lot_number, 'qty', sl.qty)
                        ORDER BY i.sku, l.lot_number)
        FROM shipment_lines sl JOIN lots l ON l.id = sl.lot_id JOIN items i ON i.id = l.item_id
        WHERE sl.shipment_id = s.id) AS lines
     FROM shipments s WHERE s.order_id = $1`,
    [id],
  );
  const history = await many<OrderDetail['history'][number]>(
    db,
    `SELECT a.id, a.action, a.entity_type, a.entity_id, u.name AS user_name, a.details, a.created_at
     FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
     WHERE a.entity_type = 'sales_order' AND a.entity_id = $1 ORDER BY a.id`,
    [id],
  );
  const integration = await many<OrderDetail['integration'][number]>(
    db,
    `SELECT seq, id, event_type, aggregate_type, aggregate_id, status, attempts, last_error,
            erp_reference, created_at, sent_at
     FROM outbox_events WHERE aggregate_type = 'sales_order' AND aggregate_id = $1 ORDER BY seq`,
    [id],
  );
  return { ...order, lines, shipment: shipment ?? null, history, integration };
}

async function writeLines(tx: Tx, orderId: number, lines: OrderInput['lines']): Promise<void> {
  await tx.query('DELETE FROM sales_order_lines WHERE order_id = $1', [orderId]);
  for (const [index, line] of lines.entries()) {
    const item = await one<{ sku: string; type: string; isActive: boolean; listPrice: number }>(
      tx,
      'SELECT sku, type, is_active, list_price FROM items WHERE id = $1',
      [line.itemId],
    );
    if (!item?.isActive) throw rejected('UNKNOWN_ITEM', `Line ${index + 1}: item is not available`);
    if (item.type === 'raw') {
      throw rejected('NOT_SELLABLE', `Line ${index + 1}: ${item.sku} is a raw material`);
    }
    await tx.query(
      `INSERT INTO sales_order_lines (order_id, line_no, item_id, qty, unit_price)
       VALUES ($1,$2,$3,$4,$5)`,
      [orderId, (index + 1) * 10, line.itemId, line.qty, line.unitPrice ?? item.listPrice],
    );
  }
}

async function checkHeader(tx: Tx, input: OrderInput): Promise<void> {
  if (input.requestedDate < (await today(tx))) {
    throw rejected('DATE_IN_PAST', 'The requested date cannot be in the past');
  }
  const customer = await one<{ isActive: boolean }>(
    tx,
    'SELECT is_active FROM customers WHERE id = $1',
    [input.customerId],
  );
  if (!customer?.isActive) throw rejected('UNKNOWN_CUSTOMER', 'That customer is not active');
}

const duplicateRef = (error: unknown) =>
  isUniqueViolation(error, 'sales_orders_customer_ref_key')
    ? conflict('DUPLICATE_CUSTOMER_REF', 'This customer already has an order with that reference')
    : error;

/** Insert a draft order inside an existing transaction (also used by CSV import). */
export async function insertOrder(tx: Tx, actor: Actor, input: OrderInput): Promise<number> {
  await checkHeader(tx, input);
  const orderNo = await nextNumber(tx, 'order_no', 'SO');
  const row = await one<{ id: number }>(
    tx,
    `INSERT INTO sales_orders (order_no, customer_id, requested_date, customer_ref, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [orderNo, input.customerId, input.requestedDate, input.customerRef, input.notes, actor.id],
  ).catch((error) => {
    throw duplicateRef(error);
  });
  await writeLines(tx, row!.id, input.lines);
  await audit(tx, actor, 'order.created', 'sales_order', row!.id, { orderNo });
  return row!.id;
}

/**
 * Create a draft order. With an idempotency key, a retried request (double click,
 * lost response) returns the order created the first time instead of a duplicate.
 */
export async function createOrder(
  db: Db,
  actor: Actor,
  input: OrderInput,
  idempotencyKey?: string,
): Promise<OrderDetail> {
  const id = await withTx(db, async (tx) => {
    if (!idempotencyKey || actor.id === null) return insertOrder(tx, actor, input);
    const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const claimed = await tx.query(
      `INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES ($1,$2,$3)
       ON CONFLICT DO NOTHING`,
      [actor.id, idempotencyKey, hash],
    );
    if (!claimed.rowCount) {
      const earlier = await one<{ requestHash: string; resourceId: number }>(
        tx,
        'SELECT request_hash, resource_id FROM idempotency_keys WHERE user_id=$1 AND key=$2',
        [actor.id, idempotencyKey],
      );
      if (earlier!.requestHash !== hash) {
        throw rejected(
          'IDEMPOTENCY_KEY_REUSED',
          'That Idempotency-Key was used for another request',
        );
      }
      return earlier!.resourceId;
    }
    const orderId = await insertOrder(tx, actor, input);
    await tx.query('UPDATE idempotency_keys SET resource_id=$3 WHERE user_id=$1 AND key=$2', [
      actor.id,
      idempotencyKey,
      orderId,
    ]);
    return orderId;
  });
  return getOrder(db, id);
}

interface LockedOrder {
  id: number;
  orderNo: string;
  customerId: number;
  status: OrderStatus;
  requestedDate: string;
  version: number;
}

/** Lock the order, then check the caller saw its latest version and the action is legal. */
async function lockOrder(
  tx: Tx,
  id: number,
  version: number,
  action: OrderAction,
): Promise<LockedOrder> {
  const order = await one<LockedOrder>(
    tx,
    `SELECT id, order_no, customer_id, status, requested_date, version
     FROM sales_orders WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!order) throw notFound('Order');
  if (order.version !== version) {
    throw conflict('STALE_VERSION', 'Someone else changed this order. Reload and try again.');
  }
  if (!orderActionAllowed(action, order.status)) {
    throw conflict('INVALID_STATE', `A ${order.status} order cannot be ${action}ed`);
  }
  return order;
}

const setStatus = (tx: Tx, id: number, status: OrderStatus) =>
  tx.query(
    'UPDATE sales_orders SET status = $2, version = version + 1, updated_at = now() WHERE id = $1',
    [id, status],
  );

export async function updateOrder(
  db: Db,
  actor: Actor,
  id: number,
  input: OrderUpdateInput,
): Promise<OrderDetail> {
  await withTx(db, async (tx) => {
    await lockOrder(tx, id, input.version, 'edit');
    await checkHeader(tx, input);
    await tx
      .query(
        `UPDATE sales_orders SET customer_id=$2, requested_date=$3, customer_ref=$4, notes=$5,
           version = version + 1, updated_at = now() WHERE id=$1`,
        [id, input.customerId, input.requestedDate, input.customerRef, input.notes],
      )
      .catch((error) => {
        throw duplicateRef(error);
      });
    await writeLines(tx, id, input.lines);
    await audit(tx, actor, 'order.updated', 'sales_order', id);
  });
  return getOrder(db, id);
}

/** Create work orders or requisitions for shortages that nothing already on the way will cover. */
async function coverShortages(
  tx: Tx,
  actor: Actor,
  order: LockedOrder,
  shortages: Shortage[],
): Promise<string[]> {
  await lockSupply(tx);
  const created: string[] = [];
  const due = await one<{ d: string }>(tx, 'SELECT GREATEST(CURRENT_DATE, $1::date - 1) AS d', [
    order.requestedDate,
  ]);
  for (const shortage of shortages) {
    const position = await one<{ projected: number }>(
      tx,
      'SELECT projected FROM item_positions WHERE item_id = $1',
      [shortage.itemId],
    );
    const qty = round3(Math.min(shortage.qty, -position!.projected));
    if (qty <= 0) continue;
    const supply = await createSupply(tx, actor, {
      itemId: shortage.itemId,
      qty,
      dueDate: due!.d,
      source: 'sales_order',
      salesOrderLineId: shortage.lineId,
    });
    created.push(supply.number);
  }
  return created;
}

async function eventPayload(tx: Tx, orderId: number): Promise<Record<string, unknown>> {
  const row = await one<Record<string, unknown>>(
    tx,
    `SELECT o.order_no AS "orderNo", c.code AS "customerCode", o.customer_ref AS "customerRef",
            o.requested_date AS "requestedDate",
            (SELECT json_agg(json_build_object('lineNo', sl.line_no, 'sku', i.sku, 'qty', sl.qty,
                     'uom', i.uom, 'unitPrice', sl.unit_price) ORDER BY sl.line_no)
             FROM sales_order_lines sl JOIN items i ON i.id = sl.item_id
             WHERE sl.order_id = o.id) AS lines
     FROM sales_orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1`,
    [orderId],
  );
  return row!;
}

/** Credit check, reserve stock, and trigger make-or-buy for anything missing. */
export async function confirmOrder(
  db: Db,
  actor: Actor,
  id: number,
  version: number,
): Promise<OrderDetail> {
  await withTx(db, async (tx) => {
    const order = await lockOrder(tx, id, version, 'confirm');
    if (order.requestedDate < (await today(tx))) {
      throw rejected('DATE_IN_PAST', 'Update the requested date before confirming');
    }
    // Locking the customer stops two confirmations from both squeezing under the limit.
    const customer = await one<{ creditLimit: number; isActive: boolean }>(
      tx,
      'SELECT credit_limit, is_active FROM customers WHERE id = $1 FOR UPDATE',
      [order.customerId],
    );
    if (!customer!.isActive) throw rejected('UNKNOWN_CUSTOMER', 'That customer is not active');
    const money = await one<{ exposure: number; total: number }>(
      tx,
      `SELECT
         COALESCE((SELECT SUM(t.total) FROM sales_orders o JOIN order_totals t ON t.order_id = o.id
           WHERE o.customer_id = $1 AND o.status IN ('confirmed','allocated','shipped')), 0) AS exposure,
         COALESCE((SELECT total FROM order_totals WHERE order_id = $2), 0) AS total`,
      [order.customerId, id],
    );
    const afterwards = round2(money!.exposure + money!.total);
    if (afterwards > customer!.creditLimit) {
      throw rejected(
        'CREDIT_LIMIT_EXCEEDED',
        `Credit limit exceeded: open orders would reach ${afterwards} against a limit of ${customer!.creditLimit}`,
        { exposure: money!.exposure, orderTotal: money!.total, limit: customer!.creditLimit },
      );
    }
    await tx.query('UPDATE sales_orders SET confirmed_at = now() WHERE id = $1', [id]);
    await setStatus(tx, id, 'confirmed');
    const { shortages } = await allocateOrder(tx, id);
    const supply = shortages.length ? await coverShortages(tx, actor, order, shortages) : [];
    await emit(tx, 'sales_order', id, 'sales_order.confirmed', await eventPayload(tx, id));
    await audit(tx, actor, 'order.confirmed', 'sales_order', id, {
      shortLines: shortages.length,
      supply,
    });
  });
  return getOrder(db, id);
}

export async function allocate(
  db: Db,
  actor: Actor,
  id: number,
  version: number,
): Promise<OrderDetail> {
  await withTx(db, async (tx) => {
    const order = await lockOrder(tx, id, version, 'allocate');
    const { status, shortages } = await allocateOrder(tx, id);
    const supply = shortages.length ? await coverShortages(tx, actor, order, shortages) : [];
    await audit(tx, actor, 'order.allocated', 'sales_order', id, { status, supply });
  });
  return getOrder(db, id);
}

/** Goods issue: turn reservations into shipment lines and ledger movements. */
export async function shipOrder(
  db: Db,
  actor: Actor,
  id: number,
  input: ShipInput,
): Promise<OrderDetail> {
  await withTx(db, async (tx) => {
    await lockOrder(tx, id, input.version, 'ship');
    const picks = await many<{
      id: number;
      orderLineId: number;
      lotId: number;
      lotNumber: string;
      qty: number;
      expired: boolean;
    }>(
      tx,
      `SELECT r.id, r.order_line_id, r.lot_id, l.lot_number, r.qty,
              COALESCE(l.expires_on <= CURRENT_DATE, false) AS expired
       FROM reservations r
       JOIN sales_order_lines sl ON sl.id = r.order_line_id
       JOIN lots l ON l.id = r.lot_id
       WHERE sl.order_id = $1 ORDER BY r.lot_id FOR UPDATE OF l`,
      [id],
    );
    const expired = picks.filter((p) => p.expired).map((p) => p.lotNumber);
    if (expired.length) {
      throw rejected(
        'LOT_EXPIRED',
        `Reserved stock has expired (${expired.join(', ')}). Allocate again before shipping.`,
      );
    }
    const shipmentNo = await nextNumber(tx, 'shipment_no', 'SH');
    const shipment = await one<{ id: number }>(
      tx,
      `INSERT INTO shipments (shipment_no, order_id, carrier, tracking_no)
       VALUES ($1,$2,$3,$4) RETURNING id`,
      [shipmentNo, id, input.carrier, input.trackingNo],
    );
    for (const pick of picks) {
      // Release the reservation first: on-hand may never drop below reserved.
      await tx.query('DELETE FROM reservations WHERE id = $1', [pick.id]);
      await tx.query(
        `INSERT INTO shipment_lines (shipment_id, order_line_id, lot_id, qty) VALUES ($1,$2,$3,$4)
         ON CONFLICT (shipment_id, order_line_id, lot_id)
         DO UPDATE SET qty = shipment_lines.qty + EXCLUDED.qty`,
        [shipment!.id, pick.orderLineId, pick.lotId, pick.qty],
      );
      await postMovement(tx, actor, {
        lotId: pick.lotId,
        type: 'shipment',
        qty: -pick.qty,
        referenceType: 'shipment',
        referenceId: shipment!.id,
      });
    }
    await setStatus(tx, id, 'shipped');
    await emit(tx, 'sales_order', id, 'shipment.posted', {
      ...(await eventPayload(tx, id)),
      shipmentNo,
      carrier: input.carrier,
      trackingNo: input.trackingNo,
      lots: picks.map((p) => ({ lotNumber: p.lotNumber, qty: p.qty })),
    });
    await audit(tx, actor, 'order.shipped', 'sales_order', id, {
      shipmentNo,
      carrier: input.carrier,
    });
  });
  return getOrder(db, id);
}

export async function deliverOrder(
  db: Db,
  actor: Actor,
  id: number,
  input: DeliverInput,
): Promise<OrderDetail> {
  await withTx(db, async (tx) => {
    const order = await lockOrder(tx, id, input.version, 'deliver');
    const shipment = await one<{ shippedOn: string; shipmentNo: string }>(
      tx,
      'SELECT shipped_on, shipment_no FROM shipments WHERE order_id = $1',
      [id],
    );
    if (input.deliveredOn < shipment!.shippedOn || input.deliveredOn > (await today(tx))) {
      throw rejected('INVALID_DELIVERY_DATE', 'Delivery must be between the ship date and today');
    }
    await tx.query('UPDATE shipments SET delivered_on = $2 WHERE order_id = $1', [
      id,
      input.deliveredOn,
    ]);
    await setStatus(tx, id, 'delivered');
    await emit(tx, 'sales_order', id, 'delivery.confirmed', {
      orderNo: order.orderNo,
      shipmentNo: shipment!.shipmentNo,
      deliveredOn: input.deliveredOn,
    });
    await audit(tx, actor, 'order.delivered', 'sales_order', id, {
      deliveredOn: input.deliveredOn,
    });
  });
  return getOrder(db, id);
}

export async function cancelOrder(
  db: Db,
  actor: Actor,
  id: number,
  version: number,
): Promise<OrderDetail> {
  await withTx(db, async (tx) => {
    const order = await lockOrder(tx, id, version, 'cancel');
    await tx.query(
      `DELETE FROM reservations r USING sales_order_lines sl
       WHERE sl.id = r.order_line_id AND sl.order_id = $1`,
      [id],
    );
    // Withdraw supply created for this order that nobody has started on.
    await tx.query(
      `UPDATE production_orders p SET status = 'cancelled' FROM sales_order_lines sl
       WHERE p.sales_order_line_id = sl.id AND sl.order_id = $1
         AND p.status = 'planned' AND p.source = 'sales_order'`,
      [id],
    );
    await tx.query(
      `UPDATE purchase_requisitions p SET status = 'cancelled' FROM sales_order_lines sl
       WHERE p.sales_order_line_id = sl.id AND sl.order_id = $1
         AND p.status = 'open' AND p.source = 'sales_order'`,
      [id],
    );
    await setStatus(tx, id, 'cancelled');
    // The ERP only knows about orders that were confirmed.
    if (order.status !== 'draft') {
      await emit(tx, 'sales_order', id, 'sales_order.cancelled', { orderNo: order.orderNo });
    }
    await audit(tx, actor, 'order.cancelled', 'sales_order', id);
  });
  return getOrder(db, id);
}
