import type {
  BomComponent,
  BomInput,
  Customer,
  CustomerInput,
  ItemDetail,
  ItemInput,
  ItemPosition,
  Page,
} from '@plantline/shared';
import { like, many, one, withTx, type Db, type Queryable } from '../db/pool';
import { conflict, isUniqueViolation, notFound, rejected } from '../errors';
import { audit, type Actor } from './context';
import { LOT_SELECT, MOVEMENT_SELECT } from './inventory';

const CUSTOMER_SELECT = `
  SELECT c.id, c.code, c.name, c.city, c.country, c.credit_limit, c.is_active,
         COALESCE((SELECT SUM(t.total) FROM sales_orders o JOIN order_totals t ON t.order_id = o.id
                   WHERE o.customer_id = c.id
                     AND o.status IN ('confirmed','allocated','shipped')), 0) AS exposure
  FROM customers c`;

export async function listCustomers(
  db: Queryable,
  query: { page: number; pageSize: number; q: string },
): Promise<Page<Customer>> {
  const where = `WHERE ($1 = '' OR c.name ILIKE $2 OR c.code ILIKE $2 OR c.city ILIKE $2)`;
  const params = [query.q, like(query.q)];
  const total = await one<{ n: number }>(
    db,
    `SELECT count(*) AS n FROM customers c ${where}`,
    params,
  );
  const rows = await many<Customer>(
    db,
    `${CUSTOMER_SELECT} ${where} ORDER BY c.name LIMIT $3 OFFSET $4`,
    [...params, query.pageSize, (query.page - 1) * query.pageSize],
  );
  return { rows, total: total!.n, page: query.page, pageSize: query.pageSize };
}

export async function saveCustomer(
  db: Db,
  actor: Actor,
  input: CustomerInput,
  id?: number,
): Promise<Customer> {
  const values = [
    input.code,
    input.name,
    input.city,
    input.country,
    input.creditLimit,
    input.isActive,
  ];
  try {
    return await withTx(db, async (tx) => {
      const row = id
        ? await one<{ id: number }>(
            tx,
            `UPDATE customers SET code=$1, name=$2, city=$3, country=$4, credit_limit=$5, is_active=$6
             WHERE id=$7 RETURNING id`,
            [...values, id],
          )
        : await one<{ id: number }>(
            tx,
            `INSERT INTO customers (code, name, city, country, credit_limit, is_active)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
            values,
          );
      if (!row) throw notFound('Customer');
      await audit(tx, actor, id ? 'customer.updated' : 'customer.created', 'customer', row.id, {
        creditLimit: input.creditLimit,
      });
      return (await one<Customer>(tx, `${CUSTOMER_SELECT} WHERE c.id = $1`, [row.id]))!;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('CODE_TAKEN', 'That customer code is in use');
    throw error;
  }
}

export const POSITION_SELECT = `
  SELECT i.id, i.sku, i.name, i.type, i.uom, i.list_price, i.reorder_point, i.reorder_qty,
         i.lead_time_days, i.shelf_life_days, i.is_active,
         p.on_hand, p.reserved, p.expired, p.available, p.order_demand, p.component_demand,
         p.incoming, p.projected, p.has_bom
  FROM items i JOIN item_positions p ON p.item_id = i.id`;

export async function listItems(
  db: Queryable,
  query: { page: number; pageSize: number; q: string; type?: string; attention?: 'low' },
): Promise<Page<ItemPosition>> {
  const where = `WHERE ($1 = '' OR i.sku ILIKE $2 OR i.name ILIKE $2)
    AND ($3::text IS NULL OR i.type = $3)
    AND ($4::boolean IS FALSE OR (i.is_active AND p.projected < i.reorder_point))`;
  const params = [query.q, like(query.q), query.type ?? null, query.attention === 'low'];
  const total = await one<{ n: number }>(
    db,
    `SELECT count(*) AS n FROM items i JOIN item_positions p ON p.item_id = i.id ${where}`,
    params,
  );
  const rows = await many<ItemPosition>(
    db,
    `${POSITION_SELECT} ${where} ORDER BY i.sku LIMIT $5 OFFSET $6`,
    [...params, query.pageSize, (query.page - 1) * query.pageSize],
  );
  return { rows, total: total!.n, page: query.page, pageSize: query.pageSize };
}

export async function getItem(db: Queryable, id: number): Promise<ItemDetail> {
  const item = await one<ItemPosition>(db, `${POSITION_SELECT} WHERE i.id = $1`, [id]);
  if (!item) throw notFound('Item');
  const components = await many<BomComponent>(
    db,
    `SELECT c.id AS item_id, c.sku, c.name, c.uom, b.qty_per, p.available
     FROM bom_components b
     JOIN items c ON c.id = b.component_item_id
     JOIN item_positions p ON p.item_id = c.id
     WHERE b.parent_item_id = $1 ORDER BY c.sku`,
    [id],
  );
  const lots = await many<ItemDetail['lots'][number]>(
    db,
    `${LOT_SELECT} WHERE l.item_id = $1 AND l.qty_on_hand > 0
     ORDER BY l.expires_on NULLS LAST, l.id`,
    [id],
  );
  const movements = await many<ItemDetail['movements'][number]>(
    db,
    `${MOVEMENT_SELECT} WHERE l.item_id = $1 ORDER BY m.id DESC LIMIT 50`,
    [id],
  );
  return { ...item, components, lots, movements };
}

export async function saveItem(
  db: Db,
  actor: Actor,
  input: ItemInput,
  id?: number,
): Promise<ItemDetail> {
  const values = [
    input.sku,
    input.name,
    input.type,
    input.uom,
    input.listPrice,
    input.reorderPoint,
    input.reorderQty,
    input.leadTimeDays,
    input.shelfLifeDays,
    input.isActive,
  ];
  try {
    const itemId = await withTx(db, async (tx) => {
      if (id) {
        const current = await one<{ uom: string; hasStockHistory: boolean; hasBom: boolean }>(
          tx,
          `SELECT uom, EXISTS (SELECT 1 FROM lots WHERE item_id = $1) AS has_stock_history,
                  EXISTS (SELECT 1 FROM bom_components WHERE parent_item_id = $1) AS has_bom
           FROM items WHERE id = $1 FOR UPDATE`,
          [id],
        );
        if (!current) throw notFound('Item');
        if (current.uom !== input.uom && current.hasStockHistory) {
          throw rejected('UOM_LOCKED', 'The unit cannot change once the item has stock history');
        }
        if (input.type === 'raw' && current.hasBom) {
          throw rejected('HAS_BOM', 'A raw material cannot have a bill of materials');
        }
      }
      const row = await one<{ id: number }>(
        tx,
        id
          ? `UPDATE items SET sku=$1, name=$2, type=$3, uom=$4, list_price=$5, reorder_point=$6,
               reorder_qty=$7, lead_time_days=$8, shelf_life_days=$9, is_active=$10
             WHERE id=$11 RETURNING id`
          : `INSERT INTO items (sku, name, type, uom, list_price, reorder_point, reorder_qty,
               lead_time_days, shelf_life_days, is_active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        id ? [...values, id] : values,
      );
      await audit(tx, actor, id ? 'item.updated' : 'item.created', 'item', row!.id);
      return row!.id;
    });
    return await getItem(db, itemId);
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('SKU_TAKEN', 'That SKU is in use');
    throw error;
  }
}

/** Replace an item's bill of materials, refusing anything that would make it contain itself. */
export async function setBom(
  db: Db,
  actor: Actor,
  itemId: number,
  input: BomInput,
): Promise<ItemDetail> {
  await withTx(db, async (tx) => {
    // One BOM edit at a time: two edits could each be valid yet form a cycle together.
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('plantline:bom'))`);
    const parent = await one<{ type: string }>(tx, 'SELECT type FROM items WHERE id = $1', [
      itemId,
    ]);
    if (!parent) throw notFound('Item');
    if (parent.type === 'raw' && input.components.length) {
      throw rejected('RAW_NO_BOM', 'A raw material cannot have a bill of materials');
    }
    await tx.query('DELETE FROM bom_components WHERE parent_item_id = $1', [itemId]);
    for (const c of input.components) {
      const cycle = await one(
        tx,
        `WITH RECURSIVE below(id) AS (
           SELECT $1::int
           UNION SELECT b.component_item_id FROM bom_components b JOIN below ON b.parent_item_id = below.id
         ) SELECT 1 FROM below WHERE id = $2`,
        [c.itemId, itemId],
      );
      if (cycle) throw rejected('BOM_CYCLE', 'This component would make the item contain itself');
      const exists = await one(tx, 'SELECT 1 FROM items WHERE id = $1 AND is_active', [c.itemId]);
      if (!exists) throw rejected('UNKNOWN_COMPONENT', 'A component is missing or inactive');
      await tx.query(
        'INSERT INTO bom_components (parent_item_id, component_item_id, qty_per) VALUES ($1,$2,$3)',
        [itemId, c.itemId, c.qtyPer],
      );
    }
    await audit(tx, actor, 'item.bom_changed', 'item', itemId, { components: input.components });
  });
  return getItem(db, itemId);
}
