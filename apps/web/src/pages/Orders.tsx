import {
  availableOrderActions,
  deliverSchema,
  ORDER_STATUSES,
  shipSchema,
  type ImportResult,
  type OrderDetail as Order,
  type OrderSummary,
  type Page as Paged,
} from '@plantline/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type ChangeEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api, query } from '../api';
import { useCan, useUser } from '../auth';
import { Progress } from '../flow';
import {
  download,
  fmtDate,
  fmtDateTime,
  fmtMoney,
  fmtQty,
  humanise,
  isoDay,
  toCsv,
} from '../format';
import {
  Badge,
  ConfirmButton,
  DataTable,
  DialogButton,
  ErrorState,
  FormDialog,
  Loading,
  Page,
  Pagination,
  Panel,
  Toolbar,
  useAction,
  useListParams,
} from '../ui';

export function Orders() {
  const { q, status, page } = useListParams();
  const canWrite = useCan('orders:write');
  const list = useQuery({
    queryKey: ['orders', q, status, page],
    queryFn: () => api<Paged<OrderSummary>>(`/orders${query({ q, status, page })}`),
    placeholderData: (previous) => previous,
  });
  return (
    <Page
      title="Sales orders"
      actions={
        canWrite && (
          <>
            <Link className="button" to="/orders/import">
              Import CSV
            </Link>
            <Link className="button button-primary" to="/orders/new">
              New order
            </Link>
          </>
        )
      }
    >
      <Toolbar
        search="Search orders"
        placeholder="Order, customer or reference"
        statuses={ORDER_STATUSES}
      />
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : !list.data ? (
        <Loading />
      ) : (
        <>
          <DataTable
            caption="Sales orders"
            rows={list.data.rows}
            rowKey={(o) => o.id}
            empty={q || status ? 'No orders match these filters.' : 'No orders yet.'}
            columns={[
              { header: 'Order', cell: (o) => <Link to={`/orders/${o.id}`}>{o.orderNo}</Link> },
              { header: 'Customer', cell: (o) => o.customerName },
              { header: 'Reference', cell: (o) => o.customerRef },
              {
                header: 'Requested',
                cell: (o) => (
                  <>
                    {fmtDate(o.requestedDate)} {o.atRisk && <Badge value="at_risk" tone="bad" />}
                  </>
                ),
              },
              { header: 'Status', cell: (o) => <Badge value={o.status} /> },
              { header: 'Value', numeric: true, cell: (o) => fmtMoney(o.total) },
            ]}
          />
          <Pagination {...list.data} />
        </>
      )}
    </Page>
  );
}

function Actions({ order }: { order: Order }) {
  const user = useUser();
  const actions = availableOrderActions(order.status, user.role);
  const base = `/orders/${order.id}`;
  const post = (action: string) => () =>
    api(`${base}/${action}`, { body: { version: order.version } });
  // Re-allocating only makes sense when something is actually short or has expired.
  const uncovered =
    order.status === 'confirmed' ||
    order.lines.some((l) => l.reservations.some((r) => r.expiresOn && r.expiresOn <= isoDay()));
  return (
    <>
      <button className="button" onClick={() => window.print()}>
        Print
      </button>
      {actions.includes('edit') && (
        <Link className="button" to={`${base}/edit`}>
          Edit
        </Link>
      )}
      {actions.includes('cancel') && (
        <ConfirmButton
          label="Cancel order"
          danger
          question={`Cancel ${order.orderNo}? Reserved stock is released and unstarted supply is withdrawn.`}
          confirmLabel="Cancel order"
          success="Order cancelled"
          run={post('cancel')}
        />
      )}
      {actions.includes('allocate') && uncovered && (
        <ConfirmButton
          label="Allocate stock"
          question="Reserve any stock that is now free, oldest expiry first?"
          confirmLabel="Allocate stock"
          success="Allocation updated"
          run={post('allocate')}
        />
      )}
      {actions.includes('confirm') && (
        <ConfirmButton
          label="Confirm order"
          primary
          question="This checks the customer's credit, reserves stock and raises work orders or purchase requisitions for anything short."
          confirmLabel="Confirm order"
          success="Order confirmed"
          run={post('confirm')}
        />
      )}
      {actions.includes('ship') && (
        <DialogButton
          label="Ship order"
          primary
          dialog={(close) => (
            <FormDialog
              title="Ship order"
              intro={<p>Posts the goods issue for all reserved lots. This cannot be undone.</p>}
              fields={[
                { name: 'carrier', label: 'Carrier', required: true },
                { name: 'trackingNo', label: 'Tracking number' },
              ]}
              schema={shipSchema.omit({ version: true })}
              submitLabel="Ship order"
              success="Shipment posted"
              submit={(v) => api(`${base}/ship`, { body: { ...v, version: order.version } })}
              onClose={close}
            />
          )}
        />
      )}
      {actions.includes('deliver') && (
        <DialogButton
          label="Confirm delivery"
          primary
          dialog={(close) => (
            <FormDialog
              title="Confirm delivery"
              fields={[
                { name: 'deliveredOn', label: 'Delivered on', type: 'date', initial: isoDay() },
              ]}
              schema={deliverSchema.omit({ version: true })}
              submitLabel="Confirm delivery"
              success="Delivery confirmed"
              submit={(v) => api(`${base}/deliver`, { body: { ...v, version: order.version } })}
              onClose={close}
            />
          )}
        />
      )}
    </>
  );
}

export function OrderDetail() {
  const { id } = useParams();
  const { data: order, error } = useQuery({
    queryKey: ['order', id],
    queryFn: () => api<Order>(`/orders/${id}`),
  });
  if (error) return <ErrorState error={error} />;
  if (!order) return <Loading />;
  return (
    <Page
      title={order.orderNo}
      back={{ to: '/orders', label: 'sales orders' }}
      description={
        <>
          {order.customerName}, requested for {fmtDate(order.requestedDate)}
          {order.customerRef && `, reference ${order.customerRef}`}{' '}
          {order.atRisk && <Badge value="at_risk" tone="bad" />}
        </>
      }
      actions={<Actions order={order} />}
    >
      <Progress status={order.status} />
      {order.notes && <p className="note">{order.notes}</p>}
      <Panel title="Lines" actions={<strong>Total {fmtMoney(order.total)}</strong>}>
        <DataTable
          caption="Order lines"
          rows={order.lines}
          rowKey={(l) => l.id}
          columns={[
            { header: 'Line', cell: (l) => l.lineNo },
            {
              header: 'Item',
              cell: (l) => (
                <>
                  <Link to={`/inventory/${l.itemId}`}>{l.sku}</Link>
                  <small className="muted block">{l.name}</small>
                </>
              ),
            },
            { header: 'Quantity', numeric: true, cell: (l) => fmtQty(l.qty, l.uom) },
            { header: 'Price', numeric: true, cell: (l) => fmtMoney(l.unitPrice) },
            {
              header: 'Reserved lots',
              cell: (l) =>
                l.reservations.length ? (
                  l.reservations.map((r) => (
                    <small className="block" key={r.lotNumber}>
                      {r.lotNumber}: {fmtQty(r.qty, l.uom)}
                    </small>
                  ))
                ) : (
                  <span className="muted">
                    {order.status === 'confirmed' ? 'Waiting for stock' : 'None'}
                  </span>
                ),
            },
            {
              header: 'Supply raised',
              cell: (l) =>
                l.supply.map((s) => (
                  <small className="block" key={s.number}>
                    <Link
                      to={
                        s.kind === 'production'
                          ? `/production/${s.id}`
                          : `/purchasing?q=${s.number}`
                      }
                    >
                      {s.number}
                    </Link>{' '}
                    <Badge value={s.status} />
                  </small>
                )),
            },
          ]}
        />
      </Panel>
      {order.shipment && (
        <Panel title={`Shipment ${order.shipment.shipmentNo}`}>
          <p>
            Sent with {order.shipment.carrier}
            {order.shipment.trackingNo && ` (tracking ${order.shipment.trackingNo})`} on{' '}
            {fmtDate(order.shipment.shippedOn)}.{' '}
            {order.shipment.deliveredOn
              ? `Delivered on ${fmtDate(order.shipment.deliveredOn)}.`
              : 'Not yet delivered.'}
          </p>
          <DataTable
            caption="Shipped lots"
            rows={order.shipment.lines}
            rowKey={(l) => `${l.sku}-${l.lotNumber}`}
            columns={[
              { header: 'Item', cell: (l) => l.sku },
              { header: 'Lot', cell: (l) => l.lotNumber },
              { header: 'Quantity', numeric: true, cell: (l) => fmtQty(l.qty) },
            ]}
          />
        </Panel>
      )}
      <div className="columns no-print">
        <Panel title="History">
          <ol className="timeline">
            {order.history.map((h) => (
              <li key={h.id}>
                <strong>{humanise(h.action)}</strong>
                <span className="muted">
                  {h.userName ?? 'System'}, {fmtDateTime(h.createdAt)}
                </span>
              </li>
            ))}
          </ol>
        </Panel>
        <Panel title="ERP messages">
          <DataTable
            caption="Messages sent to the ERP for this order"
            rows={order.integration}
            rowKey={(e) => e.seq}
            empty="Nothing is sent to the ERP until the order is confirmed."
            columns={[
              { header: 'Event', cell: (e) => humanise(e.eventType) },
              { header: 'Status', cell: (e) => <Badge value={e.status} /> },
              { header: 'ERP document', cell: (e) => e.erpReference ?? 'Not yet' },
            ]}
          />
        </Panel>
      </div>
    </Page>
  );
}

const TEMPLATE = toCsv(
  ['customer_code', 'customer_ref', 'requested_date', 'sku', 'qty', 'unit_price'],
  [['SUNRISE', 'PO-2001', isoDay(10), 'FG-INK-CYAN', 25, '']],
);

export function ImportOrders() {
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const run = useAction((dryRun: boolean) =>
    api<ImportResult>('/orders/import', { body: { csv, dryRun } }),
  );
  const result = run.data;
  const clean = result && !result.errors.length;

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setCsv(await file.text());
    run.reset();
  }

  return (
    <Page
      title="Import orders"
      back={{ to: '/orders', label: 'sales orders' }}
      description="Turn a spreadsheet of customer orders into draft orders instead of retyping them"
      actions={
        <button className="button" onClick={() => download('order-import-template.csv', TEMPLATE)}>
          Download template
        </button>
      }
    >
      <Panel title="Choose a file">
        <div className="field">
          <label htmlFor="file">CSV file</label>
          <input id="file" type="file" accept=".csv,text/csv" onChange={(e) => void choose(e)} />
          <small className="muted">
            One row per line item. Rows with the same customer and reference become one order.
          </small>
        </div>
        <div className="actions">
          <button
            className="button"
            disabled={!csv || run.isPending}
            onClick={() => run.mutate(true)}
          >
            Check file
          </button>
          <button
            className="button button-primary"
            disabled={!clean || !result.dryRun || run.isPending}
            onClick={() => run.mutate(false)}
          >
            Import orders
          </button>
        </div>
      </Panel>
      {result && (
        <div aria-live="polite">
          {result.errors.length > 0 ? (
            <Panel title={`Fix ${result.errors.length} problems in ${fileName}`}>
              <DataTable
                caption="Import errors"
                rows={result.errors}
                rowKey={(e) => `${e.row}-${e.message}`}
                columns={[
                  { header: 'Row', cell: (e) => e.row },
                  { header: 'Problem', cell: (e) => e.message },
                ]}
              />
            </Panel>
          ) : (
            <Panel title={result.dryRun ? 'Ready to import' : 'Imported as drafts'}>
              <DataTable
                caption="Orders in the file"
                rows={result.orders}
                rowKey={(o) => `${o.customerCode}-${o.customerRef}`}
                columns={[
                  { header: 'Customer', cell: (o) => o.customerCode },
                  { header: 'Reference', cell: (o) => o.customerRef },
                  { header: 'Lines', numeric: true, cell: (o) => o.lines },
                  {
                    header: 'Order',
                    cell: (o) =>
                      o.orderNo ? <Link to={`/orders?q=${o.orderNo}`}>{o.orderNo}</Link> : 'New',
                  },
                ]}
              />
            </Panel>
          )}
        </div>
      )}
    </Page>
  );
}
