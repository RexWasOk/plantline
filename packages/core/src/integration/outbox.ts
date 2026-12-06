import type { OutboxEvent, OutboxStatus, Page } from '@plantline/shared';
import { like, many, one, type Db, type Queryable } from '../db/pool';
import { conflict } from '../errors';
import { audit, type Actor } from '../services/context';
import { ErpError, type ErpClient, type ErpMessage } from './erp-client';

export const MAX_ATTEMPTS = 8;
// Must outlast a whole batch of timeouts (20 x 5s), or a second worker would re-send in-flight events.
const LEASE_SECONDS = 180;
const BATCH = 20;

/** Exponential backoff: 30s, 1m, 2m, 4m ... capped at one hour. */
export const retryDelaySeconds = (attempts: number) =>
  Math.min(30 * 2 ** Math.max(attempts - 1, 0), 3600);

interface Claimed extends ErpMessage {
  seq: number;
  attempts: number;
}

/**
 * Claim due events. Only the oldest unsent event of each aggregate is eligible, so the ERP never
 * sees "shipped" before "confirmed". The lease and SKIP LOCKED let several workers run safely
 * without holding a database lock during the HTTP call.
 */
function claim(db: Db): Promise<Claimed[]> {
  return many<Claimed>(
    db,
    `UPDATE outbox_events SET next_attempt_at = now() + make_interval(secs => ${LEASE_SECONDS})
     WHERE seq IN (
       SELECT e.seq FROM outbox_events e
       WHERE e.status = 'pending' AND e.next_attempt_at <= now()
         AND NOT EXISTS (SELECT 1 FROM outbox_events p
           WHERE p.aggregate_type = e.aggregate_type AND p.aggregate_id = e.aggregate_id
             AND p.seq < e.seq AND p.status <> 'sent')
       ORDER BY e.seq LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
     RETURNING seq, id, event_type, aggregate_type, aggregate_id, payload, attempts,
               created_at AS occurred_at`,
  );
}

export async function dispatchOutbox(db: Db, erp: ErpClient) {
  const summary = { sent: 0, retried: 0, dead: 0 };
  // Several rounds so that a chain of events for one order drains in a single run.
  for (let round = 0; round < 10; round++) {
    const events = (await claim(db)).sort((a, b) => a.seq - b.seq);
    if (!events.length) break;
    for (const { seq, attempts, ...message } of events) {
      try {
        const { reference } = await erp.send(message);
        await db.query(
          `UPDATE outbox_events SET status = 'sent', sent_at = now(), attempts = attempts + 1,
             erp_reference = $2, last_error = NULL WHERE seq = $1`,
          [seq, reference],
        );
        summary.sent++;
      } catch (error) {
        const made = attempts + 1;
        const dead = (error instanceof ErpError && error.permanent) || made >= MAX_ATTEMPTS;
        await db.query(
          `UPDATE outbox_events SET status = $2, attempts = $3, last_error = $4,
             next_attempt_at = now() + make_interval(secs => $5) WHERE seq = $1`,
          [
            seq,
            dead ? 'dead' : 'pending',
            made,
            (error as Error).message.slice(0, 500),
            retryDelaySeconds(made),
          ],
        );
        summary[dead ? 'dead' : 'retried']++;
      }
    }
  }
  return summary;
}

export async function listOutbox(
  db: Queryable,
  query: { page: number; pageSize: number; q: string; status?: OutboxStatus },
): Promise<Page<OutboxEvent>> {
  const where = `WHERE ($1 = '' OR event_type ILIKE $2 OR erp_reference ILIKE $2)
    AND ($3::text IS NULL OR status = $3)`;
  const params = [query.q, like(query.q), query.status ?? null];
  const total = await one<{ n: number }>(
    db,
    `SELECT count(*) AS n FROM outbox_events ${where}`,
    params,
  );
  const rows = await many<OutboxEvent>(
    db,
    `SELECT seq, id, event_type, aggregate_type, aggregate_id, status, attempts, last_error,
            erp_reference, created_at, sent_at
     FROM outbox_events ${where} ORDER BY seq DESC LIMIT $4 OFFSET $5`,
    [...params, query.pageSize, (query.page - 1) * query.pageSize],
  );
  return { rows, total: total!.n, page: query.page, pageSize: query.pageSize };
}

/** Put a dead or waiting event back at the front of the queue. */
export async function retryOutboxEvent(db: Db, actor: Actor, seq: number): Promise<void> {
  const result = await db.query(
    `UPDATE outbox_events SET status = 'pending', attempts = 0, next_attempt_at = now()
     WHERE seq = $1 AND status <> 'sent'`,
    [seq],
  );
  if (!result.rowCount) throw conflict('INVALID_STATE', 'Only unsent events can be retried');
  await audit(db, actor, 'integration.retried', 'outbox_event', seq);
}
