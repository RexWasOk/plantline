// Domain vocabulary shared by the API and the web app, so both agree on what is allowed.

export const ROLES = ['admin', 'sales', 'planner', 'warehouse', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

/** Which roles may perform each write action. Every signed-in user may read. */
export const PERMISSIONS = {
  'customers:write': ['admin', 'sales'],
  'items:write': ['admin', 'planner'],
  'orders:write': ['admin', 'sales'],
  'orders:allocate': ['admin', 'sales', 'planner', 'warehouse'],
  'orders:ship': ['admin', 'warehouse'],
  'orders:deliver': ['admin', 'sales', 'warehouse'],
  'inventory:adjust': ['admin', 'warehouse'],
  'production:plan': ['admin', 'planner'],
  'production:execute': ['admin', 'planner', 'warehouse'],
  'procurement:order': ['admin', 'planner'],
  'procurement:receive': ['admin', 'warehouse'],
  'planning:run': ['admin', 'planner'],
  'integration:manage': ['admin'],
  'audit:read': ['admin', 'planner'],
  'users:manage': ['admin'],
} as const satisfies Record<string, readonly Role[]>;
export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

export const ORDER_STATUSES = [
  'draft',
  'confirmed',
  'allocated',
  'shipped',
  'delivered',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PRODUCTION_STATUSES = ['planned', 'released', 'completed', 'cancelled'] as const;
export type ProductionStatus = (typeof PRODUCTION_STATUSES)[number];

export const REQUISITION_STATUSES = ['open', 'ordered', 'received', 'cancelled'] as const;
export type RequisitionStatus = (typeof REQUISITION_STATUSES)[number];

export const OUTBOX_STATUSES = ['pending', 'sent', 'dead'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const ITEM_TYPES = ['raw', 'semi', 'finished'] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const UNITS = ['kg', 'L', 'pcs', 'drum'] as const;

export type OrderAction = 'edit' | 'confirm' | 'allocate' | 'ship' | 'deliver' | 'cancel';

const ORDER_ACTIONS: Record<OrderAction, { from: readonly OrderStatus[]; needs: Permission }> = {
  edit: { from: ['draft'], needs: 'orders:write' },
  confirm: { from: ['draft'], needs: 'orders:write' },
  // "allocated" is included so stock that expired after reservation can be swapped.
  allocate: { from: ['confirmed', 'allocated'], needs: 'orders:allocate' },
  ship: { from: ['allocated'], needs: 'orders:ship' },
  deliver: { from: ['shipped'], needs: 'orders:deliver' },
  cancel: { from: ['draft', 'confirmed', 'allocated'], needs: 'orders:write' },
};

export function orderActionAllowed(action: OrderAction, status: OrderStatus): boolean {
  return ORDER_ACTIONS[action].from.includes(status);
}

export function availableOrderActions(status: OrderStatus, role: Role): OrderAction[] {
  return (Object.keys(ORDER_ACTIONS) as OrderAction[]).filter(
    (a) => orderActionAllowed(a, status) && can(role, ORDER_ACTIONS[a].needs),
  );
}

/** Quantities carry 3 decimals and money 2. Round after every JS arithmetic step. */
export const round3 = (n: number): number => Math.round((n + Number.EPSILON) * 1000) / 1000;
export const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
