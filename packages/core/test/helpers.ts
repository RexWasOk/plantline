import {
  addOpeningStock,
  createDb,
  createOrder,
  createUser,
  many,
  one,
  saveCustomer,
  saveItem,
  setBom,
  SYSTEM,
  type Actor,
  type Db,
} from '../src';
import { TEST_DATABASE_URL } from './helpers-env';

export const testDb = () => createDb({ databaseUrl: TEST_DATABASE_URL });
export const PASSWORD = 'Test-Password-1';

export async function day(db: Db, offset: number): Promise<string> {
  return (await one<{ d: string }>(db, 'SELECT CURRENT_DATE + $1::int AS d', [offset]))!.d;
}

/** Empty every table, then create the smallest realistic plant: one product made of one raw. */
export async function fixtures(db: Db) {
  const tables = await many<{ tablename: string }>(
    db,
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`,
  );
  await db.query(`TRUNCATE ${tables.map((t) => t.tablename).join(', ')} RESTART IDENTITY CASCADE`);
  const admin: Actor = await createUser(db, SYSTEM, {
    email: 'admin@test.example',
    name: 'Admin',
    role: 'admin',
    password: PASSWORD,
  });
  const item = (sku: string, type: 'raw' | 'finished', extra = {}) =>
    saveItem(db, admin, {
      sku,
      name: sku,
      type,
      uom: 'kg',
      listPrice: type === 'raw' ? 0 : 100,
      reorderPoint: 0,
      reorderQty: 0,
      leadTimeDays: 2,
      shelfLifeDays: 365,
      isActive: true,
      ...extra,
    });
  const raw = await item('RAW', 'raw');
  const product = await item('PROD', 'finished');
  await setBom(db, admin, product.id, { components: [{ itemId: raw.id, qtyPer: 2 }] });
  const customer = await saveCustomer(db, admin, {
    code: 'ACME',
    name: 'Acme',
    city: '',
    country: '',
    creditLimit: 100_000,
    isActive: true,
  });

  const stock = (itemId: number, qty: number, expiresOn: string | null = null) =>
    addOpeningStock(db, admin, { itemId, qty, supplierLot: '', expiresOn });
  const order = async (qty: number, ref = '', itemId = product.id) =>
    createOrder(db, admin, {
      customerId: customer.id,
      requestedDate: await day(db, 10),
      customerRef: ref,
      notes: '',
      lines: [{ itemId, qty }],
    });
  return { admin, raw, product, customer, item, stock, order };
}
export type Fixtures = Awaited<ReturnType<typeof fixtures>>;
