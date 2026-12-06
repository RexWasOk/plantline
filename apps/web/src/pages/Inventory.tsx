import {
  adjustmentSchema,
  bomSchema,
  ITEM_TYPES,
  itemSchema,
  openingStockSchema,
  UNITS,
  type ItemDetail as Item,
  type ItemPosition,
  type Lot,
  type Page as Paged,
  type TraceNode,
  type TraceResult,
} from '@plantline/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, query } from '../api';
import { useCan } from '../auth';
import { download, fmtDate, fmtDateTime, fmtMoney, fmtQty, humanise, toCsv } from '../format';
import {
  Badge,
  DataTable,
  Dialog,
  DialogButton,
  Empty,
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

function ItemForm({ item, onClose }: { item?: Item; onClose: () => void }) {
  return (
    <FormDialog
      title={item ? `Edit ${item.sku}` : 'New item'}
      fields={[
        { name: 'sku', label: 'SKU', initial: item?.sku },
        { name: 'name', label: 'Name', initial: item?.name },
        {
          name: 'type',
          label: 'Type',
          type: 'select',
          initial: item?.type,
          options: ITEM_TYPES.map((t) => ({ value: t, label: humanise(t) })),
        },
        {
          name: 'uom',
          label: 'Unit',
          type: 'select',
          initial: item?.uom ?? 'kg',
          options: UNITS.map((u) => ({ value: u, label: u })),
        },
        {
          name: 'listPrice',
          label: 'List price (INR)',
          type: 'number',
          initial: item?.listPrice ?? 0,
        },
        {
          name: 'reorderPoint',
          label: 'Reorder point',
          type: 'number',
          initial: item?.reorderPoint ?? 0,
          hint: 'Planning acts when projected stock falls below this',
        },
        {
          name: 'reorderQty',
          label: 'Reorder quantity',
          type: 'number',
          initial: item?.reorderQty ?? 0,
        },
        {
          name: 'leadTimeDays',
          label: 'Lead time (days)',
          type: 'number',
          initial: item?.leadTimeDays ?? 0,
        },
        {
          name: 'shelfLifeDays',
          label: 'Shelf life (days)',
          type: 'number',
          nullable: true,
          initial: item?.shelfLifeDays,
          hint: 'Leave empty if it does not expire',
        },
        { name: 'isActive', label: 'Active', type: 'checkbox', initial: item?.isActive ?? true },
      ]}
      schema={itemSchema}
      submitLabel="Save item"
      success="Item saved"
      submit={(body) =>
        item ? api(`/items/${item.id}`, { method: 'PUT', body }) : api('/items', { body })
      }
      onClose={onClose}
    />
  );
}

export function Inventory() {
  const { q, status, page } = useListParams();
  const canWrite = useCan('items:write');
  const filters = { q, attention: status === 'low' ? 'low' : '' };
  const list = useQuery({
    queryKey: ['items', filters, page],
    queryFn: () => api<Paged<ItemPosition>>(`/items${query({ ...filters, page })}`),
    placeholderData: (previous) => previous,
  });
  const exportAll = useAction(
    () => api<Paged<ItemPosition>>(`/items${query({ ...filters, pageSize: 500 })}`),
    {
      onSuccess: (all) =>
        download(
          'stock-positions.csv',
          toCsv(
            ['sku', 'name', 'uom', 'on_hand', 'reserved', 'available', 'incoming', 'projected'],
            all.rows.map((i) => [
              i.sku,
              i.name,
              i.uom,
              i.onHand,
              i.reserved,
              i.available,
              i.incoming,
              i.projected,
            ]),
          ),
        ),
    },
  );

  return (
    <Page
      title="Inventory"
      description="Projected = available + incoming, minus order and production demand"
      actions={
        <>
          <button className="button" onClick={() => exportAll.mutate(undefined)}>
            Export CSV
          </button>
          {canWrite && (
            <DialogButton label="New item" primary dialog={(c) => <ItemForm onClose={c} />} />
          )}
        </>
      }
    >
      <Toolbar
        search="Search items"
        placeholder="SKU or name"
        statuses={['low']}
        allLabel="All items"
        optionLabel={() => 'Below reorder point'}
      />
      {list.error ? (
        <ErrorState error={list.error} />
      ) : !list.data ? (
        <Loading />
      ) : (
        <>
          <DataTable
            caption="Stock positions"
            rows={list.data.rows}
            rowKey={(i) => i.id}
            empty="No items match."
            columns={[
              {
                header: 'Item',
                cell: (i) => (
                  <>
                    <Link to={`/inventory/${i.id}`}>{i.sku}</Link>
                    <small className="muted block">{i.name}</small>
                  </>
                ),
              },
              { header: 'Type', cell: (i) => humanise(i.type) },
              { header: 'On hand', numeric: true, cell: (i) => fmtQty(i.onHand, i.uom) },
              { header: 'Available', numeric: true, cell: (i) => fmtQty(i.available) },
              { header: 'Incoming', numeric: true, cell: (i) => fmtQty(i.incoming) },
              { header: 'Projected', numeric: true, cell: (i) => fmtQty(i.projected) },
              {
                header: 'Level',
                cell: (i) =>
                  i.projected < i.reorderPoint ? (
                    <Badge value="reorder" tone="bad" />
                  ) : (
                    <Badge value="sufficient" tone="ok" />
                  ),
              },
            ]}
          />
          <Pagination {...list.data} />
        </>
      )}
    </Page>
  );
}

function BomDialog({ item, onClose }: { item: Item; onClose: () => void }) {
  const all = useQuery({
    queryKey: ['items', 'all'],
    queryFn: () => api<Paged<ItemPosition>>('/items?pageSize=500'),
  });
  const [rows, setRows] = useState(
    item.components.map((c) => ({ itemId: String(c.itemId), qtyPer: String(c.qtyPer) })),
  );
  const [problem, setProblem] = useState('');
  const save = useAction((body: unknown) => api(`/items/${item.id}/bom`, { method: 'PUT', body }), {
    success: 'Bill of materials saved',
    onSuccess: onClose,
    quietErrors: true,
  });
  const set = (index: number, patch: object) =>
    setRows((r) => r.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = bomSchema.safeParse({
      components: rows.map((r) => ({ itemId: Number(r.itemId), qtyPer: Number(r.qtyPer) })),
    });
    if (!parsed.success)
      return setProblem('Each row needs a component and a positive quantity, once.');
    setProblem('');
    save.mutate(parsed.data);
  }

  return (
    <Dialog title={`Bill of materials for ${item.sku}`} onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <p className="muted">Quantity of each component needed for 1 {item.uom} of output.</p>
        {(problem || save.error) && (
          <p className="notice notice-error" role="alert">
            {problem || save.error?.message}
          </p>
        )}
        {rows.map((row, index) => (
          <div className="bom-row" key={index}>
            <select
              aria-label={`Component ${index + 1}`}
              value={row.itemId}
              onChange={(e) => set(index, { itemId: e.target.value })}
            >
              <option value="">Select…</option>
              {all.data?.rows
                .filter((i) => i.id !== item.id && i.type !== 'finished')
                .map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.sku} ({i.uom})
                  </option>
                ))}
            </select>
            <input
              aria-label={`Quantity of component ${index + 1}`}
              type="number"
              step="any"
              min="0"
              value={row.qtyPer}
              onChange={(e) => set(index, { qtyPer: e.target.value })}
            />
            <button
              type="button"
              className="button button-small"
              onClick={() => setRows((r) => r.filter((_, i) => i !== index))}
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          className="button button-small"
          onClick={() => setRows((r) => [...r, { itemId: '', qtyPer: '' }])}
        >
          Add component
        </button>
        <div className="dialog-actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button button-primary" disabled={save.isPending}>
            Save components
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function ItemDetail() {
  const { id } = useParams();
  const canWrite = useCan('items:write');
  const canAdjust = useCan('inventory:adjust');
  const { data: item, error } = useQuery({
    queryKey: ['item', id],
    queryFn: () => api<Item>(`/items/${id}`),
  });
  if (error) return <ErrorState error={error} />;
  if (!item) return <Loading />;
  const figures: [string, number][] = [
    ['On hand', item.onHand],
    ['Reserved', item.reserved],
    ['Available', item.available],
    ['Incoming', item.incoming],
    ['Demand', item.orderDemand + item.componentDemand],
    ['Projected', item.projected],
  ];
  return (
    <Page
      title={item.sku}
      description={`${item.name}. ${humanise(item.type)} item, list price ${fmtMoney(item.listPrice)} per ${item.uom}.`}
      back={{ to: '/inventory', label: 'inventory' }}
      actions={
        <>
          {canWrite && (
            <DialogButton label="Edit item" dialog={(c) => <ItemForm item={item} onClose={c} />} />
          )}
          {canWrite && item.type !== 'raw' && (
            <DialogButton
              label="Edit components"
              dialog={(c) => <BomDialog item={item} onClose={c} />}
            />
          )}
          {canAdjust && (
            <DialogButton
              label="Add stock"
              dialog={(close) => (
                <FormDialog
                  title="Add existing stock"
                  intro={<p>For stock already in the building, such as at go-live.</p>}
                  fields={[
                    { name: 'qty', label: `Quantity (${item.uom})`, type: 'number' },
                    { name: 'supplierLot', label: 'Supplier lot' },
                    { name: 'expiresOn', label: 'Expires on', type: 'date', nullable: true },
                  ]}
                  schema={openingStockSchema.omit({ itemId: true })}
                  submitLabel="Add stock"
                  success="Stock added"
                  submit={(v) => api('/stock/opening', { body: { ...v, itemId: item.id } })}
                  onClose={close}
                />
              )}
            />
          )}
        </>
      }
    >
      <dl className="figures compact">
        {figures.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{fmtQty(value, item.uom)}</dd>
          </div>
        ))}
      </dl>
      {item.expired > 0 && (
        <p className="notice notice-error">
          {fmtQty(item.expired, item.uom)} has expired and is excluded from available stock. Write
          it off with an adjustment.
        </p>
      )}
      <Panel title="Lots">
        <DataTable
          caption="Lots with stock"
          rows={item.lots}
          rowKey={(l: Lot) => l.id}
          empty="No stock on hand."
          columns={[
            { header: 'Lot', cell: (l) => <Link to={`/trace?lot=${l.id}`}>{l.lotNumber}</Link> },
            { header: 'Origin', cell: (l) => humanise(l.source) },
            { header: 'Supplier lot', cell: (l) => l.supplierLot },
            { header: 'Expires', cell: (l) => fmtDate(l.expiresOn) },
            { header: 'On hand', numeric: true, cell: (l) => fmtQty(l.qtyOnHand, l.uom) },
            { header: 'Reserved', numeric: true, cell: (l) => fmtQty(l.qtyReserved, l.uom) },
            {
              header: 'Actions',
              cell: (l) =>
                canAdjust && (
                  <DialogButton
                    label="Adjust"
                    small
                    dialog={(close) => (
                      <FormDialog
                        title={`Adjust ${l.lotNumber}`}
                        fields={[
                          {
                            name: 'qty',
                            label: `Change (${item.uom})`,
                            type: 'number',
                            hint: 'Negative to remove stock, positive to add',
                          },
                          { name: 'reason', label: 'Reason' },
                        ]}
                        schema={adjustmentSchema.omit({ lotId: true })}
                        submitLabel="Post adjustment"
                        success="Adjustment posted"
                        submit={(v) => api('/stock/adjustments', { body: { ...v, lotId: l.id } })}
                        onClose={close}
                      />
                    )}
                  />
                ),
            },
          ]}
        />
      </Panel>
      {item.components.length > 0 && (
        <Panel title="Bill of materials">
          <DataTable
            caption="Components"
            rows={item.components}
            rowKey={(c) => c.itemId}
            columns={[
              {
                header: 'Component',
                cell: (c) => <Link to={`/inventory/${c.itemId}`}>{c.sku}</Link>,
              },
              { header: 'Name', cell: (c) => c.name },
              { header: `Per 1 ${item.uom}`, numeric: true, cell: (c) => fmtQty(c.qtyPer, c.uom) },
              { header: 'Available', numeric: true, cell: (c) => fmtQty(c.available, c.uom) },
            ]}
          />
        </Panel>
      )}
      <Panel title="Recent movements">
        <DataTable
          caption="Stock ledger"
          rows={item.movements}
          rowKey={(m) => m.id}
          empty="No movements yet."
          columns={[
            { header: 'When', cell: (m) => fmtDateTime(m.createdAt) },
            { header: 'Movement', cell: (m) => humanise(m.type) },
            { header: 'Lot', cell: (m) => m.lotNumber },
            { header: 'Quantity', numeric: true, cell: (m) => fmtQty(m.qty, item.uom) },
            { header: 'By', cell: (m) => m.userName ?? 'System' },
            { header: 'Note', cell: (m) => m.note },
          ]}
        />
      </Panel>
    </Page>
  );
}

function Tree({ nodes }: { nodes: TraceNode[] }) {
  return (
    <ul className="tree">
      {nodes.map((n) => (
        <li key={`${n.lotId}-${n.workOrder}`}>
          <div>
            <Link to={`/trace?lot=${n.lotId}`}>{n.lotNumber}</Link> <strong>{n.sku}</strong>{' '}
            <span className="muted">
              {n.qty !== null && `${fmtQty(n.qty, n.uom)} via ${n.workOrder}`}
              {n.supplierLot && `, supplier lot ${n.supplierLot}`}
            </span>
          </div>
          {n.children.length > 0 && <Tree nodes={n.children} />}
        </li>
      ))}
    </ul>
  );
}

export function Trace() {
  const [params, setParams] = useSearchParams();
  const lot = params.get('lot');
  const { q } = useListParams();
  const lots = useQuery({
    queryKey: ['lots', q],
    queryFn: () => api<Lot[]>(`/lots${query({ q })}`),
    enabled: !lot,
  });
  const trace = useQuery({
    queryKey: ['trace', lot],
    queryFn: () => api<TraceResult>(`/lots/${lot}/trace`),
    enabled: Boolean(lot),
  });

  if (!lot) {
    return (
      <Page
        title="Traceability"
        description="Follow any lot back to its ingredients and out to customers"
      >
        <Toolbar search="Search lots" placeholder="Lot number, supplier lot or SKU" />
        {lots.error ? (
          <ErrorState error={lots.error} />
        ) : !lots.data ? (
          <Loading />
        ) : (
          <DataTable
            caption="Lots"
            rows={lots.data}
            rowKey={(l) => l.id}
            empty="No lot matches."
            columns={[
              {
                header: 'Lot',
                cell: (l) => (
                  <button className="link-button" onClick={() => setParams({ lot: String(l.id) })}>
                    {l.lotNumber}
                  </button>
                ),
              },
              { header: 'Item', cell: (l) => l.sku },
              { header: 'Supplier lot', cell: (l) => l.supplierLot },
              { header: 'Made or received', cell: (l) => fmtDate(l.producedOn) },
              { header: 'On hand', numeric: true, cell: (l) => fmtQty(l.qtyOnHand, l.uom) },
            ]}
          />
        )}
      </Page>
    );
  }
  if (trace.error) return <ErrorState error={trace.error} />;
  if (!trace.data) return <Loading />;
  const t = trace.data;
  return (
    <Page
      title={`Trace ${t.lot.lotNumber}`}
      description={`${t.lot.sku}: ${t.lot.itemName}`}
      back={{ to: '/trace', label: 'lot search' }}
    >
      <Panel title={`Customers affected (${t.affectedShipments.length})`}>
        <DataTable
          caption="Shipments containing this lot or anything made from it"
          rows={t.affectedShipments}
          rowKey={(s) => `${s.shipmentNo}-${s.lotNumber}`}
          empty="Nothing from this lot has been shipped."
          columns={[
            { header: 'Customer', cell: (s) => s.customerName },
            { header: 'Order', cell: (s) => <Link to={`/orders/${s.orderId}`}>{s.orderNo}</Link> },
            { header: 'Shipment', cell: (s) => s.shipmentNo },
            { header: 'Lot', cell: (s) => s.lotNumber },
            { header: 'Quantity', numeric: true, cell: (s) => fmtQty(s.qty, s.uom) },
            { header: 'Shipped', cell: (s) => fmtDate(s.shippedOn) },
          ]}
        />
      </Panel>
      <div className="columns">
        <Panel title="Made from">
          {t.upstream.length ? <Tree nodes={t.upstream} /> : <Empty>Received as is.</Empty>}
        </Panel>
        <Panel title="Used in">
          {t.downstream.length ? (
            <Tree nodes={t.downstream} />
          ) : (
            <Empty>Not used in production.</Empty>
          )}
        </Panel>
      </div>
    </Page>
  );
}
