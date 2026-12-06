import type { Role } from '@plantline/shared';
import { one, type Queryable, type Tx } from '../db/pool';

/** Who is performing an operation. `id` is null for scheduled jobs. */
export interface Actor {
  id: number | null;
  role: Role;
  name: string;
}
export const SYSTEM: Actor = { id: null, role: 'admin', name: 'System' };

export async function audit(
  db: Queryable,
  actor: Actor,
  action: string,
  entityType: string,
  entityId: number | null,
  details: Record<string, unknown> = {},
): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (user_id, action, entity_type, entity_id, details)
     VALUES ($1, $2, $3, $4, $5)`,
    [actor.id, action, entityType, entityId, JSON.stringify(details)],
  );
}

/** Queue an ERP event inside the same transaction as the change it describes. */
export async function emit(
  tx: Tx,
  aggregateType: string,
  aggregateId: number,
  eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await tx.query(
    `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload)
     VALUES ($1, $2, $3, $4)`,
    [aggregateType, aggregateId, eventType, JSON.stringify(payload)],
  );
}

type Sequence = 'order_no' | 'work_order_no' | 'requisition_no' | 'shipment_no' | 'lot_no';

export async function nextNumber(tx: Tx, sequence: Sequence, prefix: string): Promise<string> {
  const row = await one<{ n: number }>(tx, `SELECT nextval('${sequence}_seq') AS n`);
  return `${prefix}-${String(row!.n).padStart(5, '0')}`;
}

/** Serialise decisions that create supply, so two of them cannot cover the same shortage twice. */
export async function lockSupply(tx: Tx): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext('plantline:supply'))`);
}

export async function today(db: Queryable): Promise<string> {
  return (await one<{ d: string }>(db, 'SELECT CURRENT_DATE AS d'))!.d;
}
