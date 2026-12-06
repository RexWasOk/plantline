// Demo data for a fictional ink and coatings maker. History is produced by calling the real
// services, so stock, genealogy, audit trail and ERP events are all consistent with each other.
import type { Role } from '@plantline/shared';
import { createUser } from '../services/auth';
import { SYSTEM, type Actor } from '../services/context';
import { addOpeningStock } from '../services/inventory';
import { saveCustomer, saveItem, setBom } from '../services/masterdata';
import { confirmOrder, createOrder, deliverOrder, shipOrder } from '../services/orders';
import { completeProduction, createProduction, releaseProduction } from '../services/production';
import { createRequisition, orderRequisition } from '../services/procurement';
import { one, type Db } from './pool';

const USERS: [string, string, Role][] = [
  ['admin@plantline.example', 'Asha Admin', 'admin'],
  ['sales@plantline.example', 'Sameer Sales', 'sales'],
  ['planner@plantline.example', 'Priya Planner', 'planner'],
  ['warehouse@plantline.example', 'Wasim Warehouse', 'warehouse'],
  ['viewer@plantline.example', 'Vani Viewer', 'viewer'],
];

type ItemRow = [
  sku: string,
  name: string,
  type: 'raw' | 'semi' | 'finished',
  uom: 'kg' | 'L',
  price: number,
  reorderPoint: number,
  reorderQty: number,
  leadDays: number,
  shelfDays: number,
];

const ITEMS: ItemRow[] = [
  ['RM-PIG-BLUE', 'Phthalocyanine blue 15:3 pigment', 'raw', 'kg', 0, 150, 300, 14, 720],
  ['RM-PIG-BLK', 'Carbon black pigment', 'raw', 'kg', 0, 100, 200, 14, 720],
  ['RM-RESIN-PU', 'Polyurethane resin', 'raw', 'kg', 0, 600, 1000, 10, 365],
  ['RM-SOLV-EA', 'Ethyl acetate solvent', 'raw', 'L', 0, 800, 1500, 7, 540],
  ['RM-ADD-WAX', 'Polyethylene wax additive', 'raw', 'kg', 0, 80, 100, 21, 540],
  ['SF-VARNISH', 'PU varnish base', 'semi', 'kg', 0, 100, 300, 2, 180],
  ['SF-DISP-BLUE', 'Blue pigment dispersion', 'semi', 'kg', 0, 50, 200, 2, 120],
  ['FG-INK-CYAN', 'Flexographic process cyan ink', 'finished', 'kg', 720, 100, 250, 3, 180],
  ['FG-INK-BLACK', 'Gravure black ink', 'finished', 'kg', 540, 80, 200, 3, 180],
  ['FG-COAT-GLOSS', 'Gloss overprint varnish', 'finished', 'kg', 460, 60, 150, 2, 150],
];

const BOMS: Record<string, [string, number][]> = {
  'SF-VARNISH': [
    ['RM-RESIN-PU', 0.45],
    ['RM-SOLV-EA', 0.55],
  ],
  'SF-DISP-BLUE': [
    ['RM-PIG-BLUE', 0.35],
    ['RM-RESIN-PU', 0.15],
    ['RM-SOLV-EA', 0.5],
  ],
  'FG-INK-CYAN': [
    ['SF-DISP-BLUE', 0.45],
    ['SF-VARNISH', 0.5],
    ['RM-ADD-WAX', 0.05],
  ],
  'FG-INK-BLACK': [
    ['RM-PIG-BLK', 0.15],
    ['SF-VARNISH', 0.8],
    ['RM-ADD-WAX', 0.05],
  ],
  'FG-COAT-GLOSS': [
    ['SF-VARNISH', 0.95],
    ['RM-ADD-WAX', 0.05],
  ],
};

const CUSTOMERS: [string, string, string, number][] = [
  ['SUNRISE', 'Sunrise Flexipack (demo)', 'Pune', 2_000_000],
  ['DECCAN', 'Deccan Labels (demo)', 'Hyderabad', 1_200_000],
  ['COASTAL', 'Coastal Cartons (demo)', 'Chennai', 900_000],
  ['NORTHLINE', 'Northline Packaging (demo)', 'Gurugram', 1_500_000],
  ['SMALLCO', 'Small Co Printers (demo)', 'Nagpur', 25_000],
];

async function dayFromToday(db: Db, offset: number): Promise<string> {
  return (await one<{ d: string }>(db, 'SELECT CURRENT_DATE + $1::int AS d', [offset]))!.d;
}

/** Returns false, changing nothing, if the database already has users. */
export async function seed(db: Db, password: string): Promise<boolean> {
  const existing = await one<{ n: number }>(db, 'SELECT count(*) AS n FROM users');
  if (existing!.n > 0) return false;

  let admin: Actor = SYSTEM;
  for (const [email, name, role] of USERS) {
    const user = await createUser(db, SYSTEM, { email, name, role, password });
    if (role === 'admin') admin = user;
  }

  const items = new Map<string, number>();
  for (const [sku, name, type, uom, listPrice, rop, roq, lead, shelf] of ITEMS) {
    const item = await saveItem(db, admin, {
      sku,
      name,
      type,
      uom,
      listPrice,
      reorderPoint: rop,
      reorderQty: roq,
      leadTimeDays: lead,
      shelfLifeDays: shelf,
      isActive: true,
    });
    items.set(sku, item.id);
  }
  const id = (sku: string) => items.get(sku)!;
  for (const [parent, components] of Object.entries(BOMS)) {
    await setBom(db, admin, id(parent), {
      components: components.map(([sku, qtyPer]) => ({ itemId: id(sku), qtyPer })),
    });
  }

  const customers = new Map<string, number>();
  for (const [code, name, city, creditLimit] of CUSTOMERS) {
    const c = await saveCustomer(db, admin, {
      code,
      name,
      city,
      country: 'India',
      creditLimit,
      isActive: true,
    });
    customers.set(code, c.id);
  }

  const opening: [string, number, string, number | null][] = [
    ['RM-PIG-BLUE', 420, 'PB-2291', null],
    ['RM-PIG-BLK', 130, 'CB-0877', null],
    ['RM-RESIN-PU', 1900, 'PU-5530', null],
    ['RM-SOLV-EA', 2400, 'EA-1182', null],
    ['RM-ADD-WAX', 140, 'WX-3301', null],
    ['RM-ADD-WAX', 90, 'WX-3190', 18], // close to expiry: consumed first, and flagged
  ];
  for (const [sku, qty, supplierLot, expiresInDays] of opening) {
    await addOpeningStock(db, admin, {
      itemId: id(sku),
      qty,
      supplierLot,
      expiresOn: expiresInDays === null ? null : await dayFromToday(db, expiresInDays),
    });
  }

  // Semi-finished goods first, so that finished goods have something to consume.
  for (const [sku, qty] of [
    ['SF-VARNISH', 1100],
    ['SF-DISP-BLUE', 350],
    ['FG-INK-CYAN', 600],
    ['FG-INK-BLACK', 450],
    ['FG-COAT-GLOSS', 260],
  ] as const) {
    const wo = await createProduction(db, admin, {
      itemId: id(sku),
      qty,
      dueDate: await dayFromToday(db, 0),
    });
    await releaseProduction(db, admin, wo.id);
    await completeProduction(db, admin, wo.id, { qtyGood: qty, qtyScrap: 0 });
  }

  const order = async (code: string, ref: string, inDays: number, lines: [string, number][]) =>
    createOrder(db, admin, {
      customerId: customers.get(code)!,
      customerRef: ref,
      requestedDate: await dayFromToday(db, inDays),
      notes: '',
      lines: lines.map(([sku, qty]) => ({ itemId: id(sku), qty })),
    });

  // Delivered history, backdated across the last seven weeks. One was late.
  const history: [string, string, [string, number][], number, boolean][] = [
    ['SUNRISE', 'SF-PO-1001', [['FG-INK-CYAN', 80]], 45, false],
    ['DECCAN', 'DL-7781', [['FG-INK-BLACK', 60]], 37, false],
    ['COASTAL', 'CC-204', [['FG-COAT-GLOSS', 40]], 30, true],
    [
      'NORTHLINE',
      'NL-5512',
      [
        ['FG-INK-CYAN', 70],
        ['FG-INK-BLACK', 40],
      ],
      22,
      false,
    ],
    ['SUNRISE', 'SF-PO-1019', [['FG-INK-BLACK', 90]], 15, false],
    ['DECCAN', 'DL-7902', [['FG-INK-CYAN', 55]], 8, false],
  ];
  for (const [code, ref, lines, daysAgo, late] of history) {
    let o = await order(code, ref, 5, lines);
    o = await confirmOrder(db, admin, o.id, o.version);
    o = await shipOrder(db, admin, o.id, {
      version: o.version,
      carrier: 'Blue Dart',
      trackingNo: `BD${900000 + o.id}`,
    });
    await deliverOrder(db, admin, o.id, {
      version: o.version,
      deliveredOn: await dayFromToday(db, 0),
    });
    await db.query(
      `UPDATE shipments SET shipped_on = CURRENT_DATE - $2::int,
         delivered_on = CURRENT_DATE - $2::int + 2 WHERE order_id = $1`,
      [o.id, daysAgo],
    );
    await db.query(
      `UPDATE sales_orders SET requested_date = CURRENT_DATE - $2::int + $3::int WHERE id = $1`,
      [o.id, daysAgo, late ? 1 : 3],
    );
  }

  let shipped = await order('NORTHLINE', 'NL-5630', 2, [['FG-COAT-GLOSS', 50]]);
  shipped = await confirmOrder(db, admin, shipped.id, shipped.version);
  await shipOrder(db, admin, shipped.id, {
    version: shipped.version,
    carrier: 'Gati',
    trackingNo: 'GT-44120',
  });

  const ready = await order('SUNRISE', 'SF-PO-1042', 6, [['FG-INK-CYAN', 120]]);
  await confirmOrder(db, admin, ready.id, ready.version);

  // More than is in stock: confirmation raises a work order and the order shows as at risk.
  const short = await order('COASTAL', 'CC-251', 2, [['FG-INK-BLACK', 400]]);
  await confirmOrder(db, admin, short.id, short.version);

  await order('DECCAN', 'DL-8003', 12, [
    ['FG-INK-CYAN', 40],
    ['FG-COAT-GLOSS', 30],
  ]);

  const pr = await createRequisition(db, admin, {
    itemId: id('RM-PIG-BLK'),
    qty: 200,
    dueDate: await dayFromToday(db, 5),
    supplier: '',
  });
  await orderRequisition(db, admin, pr.id, 'Eastern Carbon (demo)');
  return true;
}
