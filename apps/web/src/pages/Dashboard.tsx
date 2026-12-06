import type { Dashboard as Data } from '@plantline/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api';
import { Pipeline } from '../flow';
import { fmtDate, fmtMoney, fmtQty, fmtShort, plural } from '../format';
import { Badge, DataTable, ErrorState, Loading, Page, Panel } from '../ui';

function WeeklyShipments({ weeks }: { weeks: Data['weeklyShipments'] }) {
  const max = Math.max(1, ...weeks.map((w) => w.value));
  return (
    <figure className="bars">
      <figcaption className="muted">Value shipped per week, last eight weeks</figcaption>
      <ol>
        {weeks.map((w) => (
          <li key={w.weekStart} title={`${fmtMoney(w.value)} in ${plural(w.count, 'shipment')}`}>
            <span className="bar-value" aria-hidden>
              {w.value ? fmtShort(w.value) : '0'}
            </span>
            <span className="bar" style={{ height: `${(w.value / max) * 80}%` }} aria-hidden />
            <span className="bar-label">
              {/* A breakable space lets day and month stack on narrow screens. */}
              {fmtDate(w.weekStart).slice(0, 6).replace('\u00a0', ' ')}
            </span>
            <span className="visually-hidden">
              {fmtMoney(w.value)} in {plural(w.count, 'shipment')}
            </span>
          </li>
        ))}
      </ol>
    </figure>
  );
}

export function Dashboard() {
  const { data, error, refetch } = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api<Data>('/dashboard'),
    refetchInterval: 30_000,
  });
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <Loading />;

  const figures: [string, string, string][] = [
    [
      'Open order value',
      fmtMoney(data.openOrderValue),
      `${plural(data.openOrders, 'order')} in progress`,
    ],
    [
      'On-time delivery',
      data.onTimeDeliveryPct === null ? 'No data' : `${data.onTimeDeliveryPct}%`,
      'Delivered in the last 90 days',
    ],
    [
      'Open work orders',
      String(data.openProduction),
      plural(data.openRequisitions, 'open purchase'),
    ],
    [
      'ERP queue',
      String(data.erpPending),
      data.erpDead ? `${data.erpDead} failed and need attention` : 'No failed messages',
    ],
  ];

  return (
    <Page title="Dashboard" description="What needs attention today">
      <Pipeline counts={data.ordersByStatus} />
      <dl className="figures">
        {figures.map(([label, value, note]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
            <dd className="muted">{note}</dd>
          </div>
        ))}
      </dl>
      <div className="columns">
        <Panel title="Orders at risk">
          <DataTable
            caption="Orders due soon that have not shipped"
            rows={data.atRiskOrders}
            rowKey={(o) => o.id}
            empty="Every order due in the next three days has shipped."
            columns={[
              { header: 'Order', cell: (o) => <Link to={`/orders/${o.id}`}>{o.orderNo}</Link> },
              { header: 'Customer', cell: (o) => o.customerName },
              { header: 'Due', cell: (o) => fmtDate(o.requestedDate) },
              { header: 'Status', cell: (o) => <Badge value={o.status} /> },
            ]}
          />
        </Panel>
        <Panel title="Shipments">
          <WeeklyShipments weeks={data.weeklyShipments} />
        </Panel>
        <Panel
          title={`Below reorder point (${data.lowStockCount})`}
          actions={<Link to="/inventory?status=low">View all</Link>}
        >
          <DataTable
            caption="Items whose projected stock is below the reorder point"
            rows={data.lowStock}
            rowKey={(i) => i.id}
            empty="No item is projected to fall below its reorder point."
            columns={[
              { header: 'Item', cell: (i) => <Link to={`/inventory/${i.id}`}>{i.sku}</Link> },
              { header: 'Projected', numeric: true, cell: (i) => fmtQty(i.projected, i.uom) },
              { header: 'Reorder at', numeric: true, cell: (i) => fmtQty(i.reorderPoint, i.uom) },
            ]}
          />
        </Panel>
        <Panel title="Lots expiring within 30 days">
          <DataTable
            caption="Lots close to their expiry date"
            rows={data.expiringLots}
            rowKey={(l) => l.id}
            empty="Nothing expires in the next 30 days."
            columns={[
              { header: 'Lot', cell: (l) => <Link to={`/trace?lot=${l.id}`}>{l.lotNumber}</Link> },
              { header: 'Item', cell: (l) => l.sku },
              { header: 'On hand', numeric: true, cell: (l) => fmtQty(l.qtyOnHand, l.uom) },
              { header: 'Expires', cell: (l) => fmtDate(l.expiresOn) },
            ]}
          />
        </Panel>
      </div>
    </Page>
  );
}
