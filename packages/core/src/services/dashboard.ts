import type { Dashboard, HistoryEntry, JobRun, Page } from '@plantline/shared';
import { like, many, one, type Queryable } from '../db/pool';
import { expiringLots } from './inventory';
import { listItems } from './masterdata';
import { AT_RISK_DAYS, ORDER_SELECT } from './orders';

export async function getDashboard(db: Queryable): Promise<Dashboard> {
  const counts = await one<
    Pick<
      Dashboard,
      | 'openOrders'
      | 'openOrderValue'
      | 'onTimeDeliveryPct'
      | 'openProduction'
      | 'openRequisitions'
      | 'erpPending'
      | 'erpDead'
    >
  >(
    db,
    `SELECT
       (SELECT count(*) FROM sales_orders WHERE status IN ('confirmed','allocated','shipped')) AS open_orders,
       (SELECT COALESCE(SUM(t.total), 0) FROM sales_orders o JOIN order_totals t ON t.order_id = o.id
         WHERE o.status IN ('confirmed','allocated','shipped')) AS open_order_value,
       (SELECT ROUND(100.0 * count(*) FILTER (WHERE s.delivered_on <= o.requested_date)
                     / NULLIF(count(*), 0), 1)
          FROM shipments s JOIN sales_orders o ON o.id = s.order_id
         WHERE s.delivered_on > CURRENT_DATE - 90) AS "on_time_delivery_pct",
       (SELECT count(*) FROM production_orders WHERE status IN ('planned','released')) AS open_production,
       (SELECT count(*) FROM purchase_requisitions WHERE status IN ('open','ordered')) AS open_requisitions,
       (SELECT count(*) FROM outbox_events WHERE status = 'pending') AS erp_pending,
       (SELECT count(*) FROM outbox_events WHERE status = 'dead') AS erp_dead`,
  );
  const atRiskOrders = await many<Dashboard['atRiskOrders'][number]>(
    db,
    `${ORDER_SELECT} WHERE o.status IN ('confirmed','allocated')
       AND o.requested_date <= CURRENT_DATE + ${AT_RISK_DAYS}
     ORDER BY o.requested_date, o.id LIMIT 8`,
  );
  const low = await listItems(db, { page: 1, pageSize: 8, q: '', attention: 'low' });
  const ordersByStatus = await many<Dashboard['ordersByStatus'][number]>(
    db,
    `SELECT s.status, count(o.id) AS count
     FROM unnest(ARRAY['draft','confirmed','allocated','shipped','delivered'])
          WITH ORDINALITY AS s(status, position)
     LEFT JOIN sales_orders o ON o.status = s.status
     GROUP BY s.status, s.position ORDER BY s.position`,
  );
  const weeklyShipments = await many<Dashboard['weeklyShipments'][number]>(
    db,
    `SELECT w::date AS week_start, count(DISTINCT s.id) AS count,
            COALESCE(SUM(ROUND(sl.qty * ol.unit_price, 2)), 0) AS value
     FROM generate_series(date_trunc('week', CURRENT_DATE) - interval '7 weeks',
                          date_trunc('week', CURRENT_DATE), interval '1 week') AS w
     LEFT JOIN shipments s ON s.shipped_on >= w::date AND s.shipped_on < (w + interval '1 week')::date
     LEFT JOIN shipment_lines sl ON sl.shipment_id = s.id
     LEFT JOIN sales_order_lines ol ON ol.id = sl.order_line_id
     GROUP BY w ORDER BY w`,
  );
  return {
    ...counts!,
    atRiskOrders,
    lowStockCount: low.total,
    lowStock: low.rows,
    expiringLots: await expiringLots(db),
    ordersByStatus,
    weeklyShipments,
  };
}

export async function listAudit(
  db: Queryable,
  query: { page: number; pageSize: number; q: string },
): Promise<Page<HistoryEntry>> {
  const from = `FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
    WHERE $1 = '' OR a.action ILIKE $2 OR a.entity_type ILIKE $2 OR u.name ILIKE $2`;
  const params = [query.q, like(query.q)];
  const total = await one<{ n: number }>(db, `SELECT count(*) AS n ${from}`, params);
  const rows = await many<HistoryEntry>(
    db,
    `SELECT a.id, a.action, a.entity_type, a.entity_id, u.name AS user_name, a.details, a.created_at
     ${from} ORDER BY a.id DESC LIMIT $3 OFFSET $4`,
    [...params, query.pageSize, (query.page - 1) * query.pageSize],
  );
  return { rows, total: total!.n, page: query.page, pageSize: query.pageSize };
}

export function recentJobRuns(db: Queryable): Promise<JobRun[]> {
  return many<JobRun>(
    db,
    'SELECT id, job, ok, summary, started_at, finished_at FROM job_runs ORDER BY id DESC LIMIT 25',
  );
}
