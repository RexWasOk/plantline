import { z } from 'zod';
import {
  ITEM_TYPES,
  ORDER_STATUSES,
  OUTBOX_STATUSES,
  PRODUCTION_STATUSES,
  REQUISITION_STATUSES,
  ROLES,
  UNITS,
} from './domain';

const hasAtMostDecimals = (places: number) => (v: number) => {
  const scaled = v * 10 ** places;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
};

const id = z.number().int().positive();
const quantity = z
  .number()
  .positive('Must be greater than zero')
  .max(1_000_000_000)
  .refine(hasAtMostDecimals(3), 'Use at most 3 decimal places');
const nonNegativeQuantity = z
  .number()
  .min(0)
  .max(1_000_000_000)
  .refine(hasAtMostDecimals(3), 'Use at most 3 decimal places');
const money = z
  .number()
  .min(0)
  .max(100_000_000_000)
  .refine(hasAtMostDecimals(2), 'Use at most 2 decimal places');
const date = z.iso.date('Use the format YYYY-MM-DD');
const text = (max: number) => z.string().trim().max(max);
const required = (max: number) => z.string().trim().min(1, 'Required').max(max);
const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{1,23}$/, 'Use 2-24 letters, digits or hyphens');
const password = z
  .string()
  .min(10, 'At least 10 characters')
  .max(72, 'At most 72 characters')
  .regex(/[A-Za-z]/, 'Include a letter')
  .regex(/\d/, 'Include a digit');
const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address'));

export const loginSchema = z.object({ email, password: z.string().min(1).max(200) });

export const userCreateSchema = z.object({
  email,
  name: required(80),
  role: z.enum(ROLES),
  password,
});
export const userUpdateSchema = z.object({
  name: required(80).optional(),
  role: z.enum(ROLES).optional(),
  isActive: z.boolean().optional(),
  password: password.optional(),
});
export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: password,
});

export const customerSchema = z.object({
  code,
  name: required(120),
  city: text(80).default(''),
  country: text(80).default(''),
  creditLimit: money,
  isActive: z.boolean().default(true),
});

export const itemSchema = z.object({
  sku: code,
  name: required(120),
  type: z.enum(ITEM_TYPES),
  uom: z.enum(UNITS),
  listPrice: money,
  reorderPoint: nonNegativeQuantity,
  reorderQty: nonNegativeQuantity,
  leadTimeDays: z.number().int().min(0).max(365),
  shelfLifeDays: z.number().int().min(1).max(3650).nullable(),
  isActive: z.boolean().default(true),
});

export const bomSchema = z.object({
  components: z
    .array(
      z.object({
        itemId: id,
        qtyPer: z
          .number()
          .positive()
          .max(1_000_000)
          .refine(hasAtMostDecimals(4), 'Use at most 4 decimal places'),
      }),
    )
    .max(50)
    .refine((c) => new Set(c.map((x) => x.itemId)).size === c.length, 'Components must be unique'),
});

const orderShape = {
  customerId: id,
  requestedDate: date,
  customerRef: text(60).default(''),
  notes: text(1000).default(''),
  lines: z
    .array(z.object({ itemId: id, qty: quantity, unitPrice: money.optional() }))
    .min(1, 'Add at least one line')
    .max(100)
    .refine(
      (l) => new Set(l.map((x) => x.itemId)).size === l.length,
      'Each item may appear on only one line',
    ),
};
export const orderCreateSchema = z.object(orderShape);
export const orderUpdateSchema = z.object({ ...orderShape, version: id });
export const versionSchema = z.object({ version: id });
export const shipSchema = z.object({
  version: id,
  carrier: required(80),
  trackingNo: text(80).default(''),
});
export const deliverSchema = z.object({ version: id, deliveredOn: date });

export const productionCreateSchema = z.object({ itemId: id, qty: quantity, dueDate: date });
export const productionCompleteSchema = z.object({
  qtyGood: quantity,
  qtyScrap: nonNegativeQuantity.default(0),
});

export const requisitionCreateSchema = z.object({
  itemId: id,
  qty: quantity,
  dueDate: date,
  supplier: text(120).default(''),
});
export const requisitionOrderSchema = z.object({ supplier: required(120) });
export const requisitionReceiveSchema = z.object({
  qtyReceived: quantity,
  supplierLot: text(60).default(''),
  expiresOn: date.nullable().default(null),
});

export const adjustmentSchema = z.object({
  lotId: id,
  qty: z
    .number()
    .min(-1_000_000_000)
    .max(1_000_000_000)
    .refine((v) => v !== 0, 'Cannot be zero')
    .refine(hasAtMostDecimals(3), 'Use at most 3 decimal places'),
  reason: z.string().trim().min(3, 'Explain the adjustment').max(300),
});
export const openingStockSchema = z.object({
  itemId: id,
  qty: quantity,
  supplierLot: text(60).default(''),
  expiresOn: date.nullable().default(null),
});

export const importSchema = z.object({
  csv: z.string().min(1, 'The file is empty').max(500_000, 'The file is too large'),
  dryRun: z.boolean().default(true),
});

const page = z.coerce.number().int().min(1).max(100_000).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const q = z.string().trim().max(80).default('');
export const pageQuerySchema = z.object({ page, pageSize, q });
export const orderQuerySchema = pageQuerySchema.extend({
  status: z.enum(ORDER_STATUSES).optional(),
});
export const productionQuerySchema = pageQuerySchema.extend({
  status: z.enum(PRODUCTION_STATUSES).optional(),
});
export const requisitionQuerySchema = pageQuerySchema.extend({
  status: z.enum(REQUISITION_STATUSES).optional(),
});
export const outboxQuerySchema = pageQuerySchema.extend({
  status: z.enum(OUTBOX_STATUSES).optional(),
});
export const itemQuerySchema = pageQuerySchema.extend({
  type: z.enum(ITEM_TYPES).optional(),
  attention: z.enum(['low']).optional(),
  pageSize: z.coerce.number().int().min(1).max(500).default(20),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type UserCreateInput = z.infer<typeof userCreateSchema>;
export type UserUpdateInput = z.infer<typeof userUpdateSchema>;
export type CustomerInput = z.infer<typeof customerSchema>;
export type ItemInput = z.infer<typeof itemSchema>;
export type BomInput = z.infer<typeof bomSchema>;
export type OrderInput = z.infer<typeof orderCreateSchema>;
export type OrderUpdateInput = z.infer<typeof orderUpdateSchema>;
export type ShipInput = z.infer<typeof shipSchema>;
export type DeliverInput = z.infer<typeof deliverSchema>;
export type ProductionCreateInput = z.infer<typeof productionCreateSchema>;
export type ProductionCompleteInput = z.infer<typeof productionCompleteSchema>;
export type RequisitionCreateInput = z.infer<typeof requisitionCreateSchema>;
export type RequisitionReceiveInput = z.infer<typeof requisitionReceiveSchema>;
export type AdjustmentInput = z.infer<typeof adjustmentSchema>;
export type OpeningStockInput = z.infer<typeof openingStockSchema>;
export type PageQuery = z.infer<typeof pageQuerySchema>;
