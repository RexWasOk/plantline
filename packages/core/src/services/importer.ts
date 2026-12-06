import { orderCreateSchema, type ImportResult, type OrderInput } from '@plantline/shared';
import { parse } from 'csv-parse/sync';
import { many, one, withTx, type Db } from '../db/pool';
import { rejected } from '../errors';
import { audit, today, type Actor } from './context';
import { insertOrder } from './orders';

const REQUIRED = ['customer_code', 'customer_ref', 'requested_date', 'sku', 'qty'];
const MAX_ROWS = 500;

type Row = Record<string, string>;

function parseCsv(csv: string): Row[] {
  let rows: Row[];
  try {
    rows = parse(csv, {
      bom: true,
      trim: true,
      skip_empty_lines: true,
      columns: (header: string[]) => header.map((h) => h.toLowerCase()),
    }) as Row[];
  } catch (error) {
    throw rejected('BAD_CSV', `The file is not valid CSV: ${(error as Error).message}`);
  }
  if (!rows.length) throw rejected('BAD_CSV', 'The file has no data rows');
  if (rows.length > MAX_ROWS)
    throw rejected('BAD_CSV', `Import at most ${MAX_ROWS} rows at a time`);
  const missing = REQUIRED.filter((c) => !(c in rows[0]!));
  if (missing.length) throw rejected('BAD_CSV', `Missing columns: ${missing.join(', ')}`);
  return rows;
}

/**
 * Turn a spreadsheet export into draft orders, one per customer + customer_ref.
 * All or nothing: every problem is reported with its row number and nothing is written.
 */
export async function importOrders(
  db: Db,
  actor: Actor,
  csv: string,
  dryRun: boolean,
): Promise<ImportResult> {
  const rows = parseCsv(csv);
  const customers = new Map(
    (
      await many<{ id: number; code: string }>(db, 'SELECT id, code FROM customers WHERE is_active')
    ).map((c) => [c.code.toUpperCase(), c.id]),
  );
  const items = new Map(
    (
      await many<{ id: number; sku: string }>(
        db,
        `SELECT id, sku FROM items WHERE is_active AND type <> 'raw'`,
      )
    ).map((i) => [i.sku.toUpperCase(), i.id]),
  );
  const now = await today(db);

  const errors: ImportResult['errors'] = [];
  const groups = new Map<string, { firstRow: number; code: string; input: OrderInput }>();
  for (const [index, row] of rows.entries()) {
    const line = index + 2; // 1-based, after the header
    const fail = (message: string) => errors.push({ row: line, message });
    const code = (row.customer_code ?? '').toUpperCase();
    const ref = row.customer_ref ?? '';
    const customerId = customers.get(code);
    const itemId = items.get((row.sku ?? '').toUpperCase());
    const qty = Number(row.qty);
    const unitPrice = row.unit_price ? Number(row.unit_price) : undefined;
    if (!customerId) fail(`Unknown customer code "${code}"`);
    if (!itemId) fail(`Unknown or unsellable SKU "${row.sku}"`);
    if (!ref) fail('customer_ref is required');
    if (!(qty > 0)) fail(`Quantity "${row.qty}" is not a positive number`);
    if (unitPrice !== undefined && !(unitPrice >= 0)) fail(`Price "${row.unit_price}" is invalid`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.requested_date ?? '')) fail('Use dates as YYYY-MM-DD');
    else if (row.requested_date! < now) fail('requested_date is in the past');
    if (!customerId || !itemId || !ref) continue;

    const key = `${code}|${ref.toLowerCase()}`;
    const group = groups.get(key) ?? {
      firstRow: line,
      code,
      input: {
        customerId,
        requestedDate: row.requested_date!,
        customerRef: ref,
        notes: 'Imported from CSV',
        lines: [],
      },
    };
    if (group.input.requestedDate !== row.requested_date) {
      fail(`Rows of order "${ref}" have different requested dates`);
    }
    if (group.input.lines.some((l) => l.itemId === itemId)) {
      fail(`SKU "${row.sku}" appears twice in order "${ref}"`);
    } else {
      group.input.lines.push({ itemId, qty, unitPrice });
    }
    groups.set(key, group);
  }

  for (const group of groups.values()) {
    const existing = await one<{ orderNo: string }>(
      db,
      `SELECT order_no FROM sales_orders
       WHERE customer_id = $1 AND lower(customer_ref) = lower($2) AND status <> 'cancelled'`,
      [group.input.customerId, group.input.customerRef],
    );
    if (existing) {
      errors.push({
        row: group.firstRow,
        message: `Order "${group.input.customerRef}" already exists as ${existing.orderNo}`,
      });
    }
    const valid = orderCreateSchema.safeParse(group.input);
    if (!valid.success && !errors.length) {
      const issue = valid.error.issues[0]!;
      errors.push({ row: group.firstRow, message: `${issue.path.join('.')}: ${issue.message}` });
    }
  }

  const orders: ImportResult['orders'] = [...groups.values()].map((g) => ({
    customerCode: g.code,
    customerRef: g.input.customerRef,
    lines: g.input.lines.length,
  }));
  if (errors.length || dryRun) {
    return { dryRun, orders, errors: errors.sort((a, b) => a.row - b.row) };
  }

  await withTx(db, async (tx) => {
    for (const [index, group] of [...groups.values()].entries()) {
      const id = await insertOrder(tx, actor, group.input);
      const row = await one<{ orderNo: string }>(
        tx,
        'SELECT order_no FROM sales_orders WHERE id = $1',
        [id],
      );
      orders[index]!.orderNo = row!.orderNo;
    }
    await audit(tx, actor, 'order.imported', 'import', null, { orders: orders.length });
  });
  return { dryRun, orders, errors };
}
