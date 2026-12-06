import {
  PRODUCTION_STATUSES,
  productionCompleteSchema,
  productionCreateSchema,
  REQUISITION_STATUSES,
  requisitionCreateSchema,
  requisitionOrderSchema,
  requisitionReceiveSchema,
  type ItemPosition,
  type JobRun,
  type Page as Paged,
  type PlanningSuggestion,
  type ProductionDetail as WorkOrder,
  type ProductionOrder,
  type Requisition,
} from '@plantline/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { api, query } from '../api';
import { useCan } from '../auth';
import { fmtDate, fmtDateTime, fmtQty, humanise, isoDay } from '../format';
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
  useListParams,
  type Field,
} from '../ui';

const useItems = () =>
  useQuery({
    queryKey: ['items', 'all'],
    queryFn: () => api<Paged<ItemPosition>>('/items?pageSize=500'),
  });

const itemField = (items: ItemPosition[]): Field => ({
  name: 'itemId',
  label: 'Item',
  type: 'select',
  numeric: true,
  options: items.map((i) => ({ value: i.id, label: `${i.sku}: ${i.name}` })),
});

const salesLink = (
  row: { salesOrderId: number | null; salesOrderNo: string | null },
  other: string,
) =>
  row.salesOrderId ? (
    <Link to={`/orders/${row.salesOrderId}`}>{row.salesOrderNo}</Link>
  ) : (
    humanise(other)
  );

function NewWorkOrder({ onClose }: { onClose: () => void }) {
  const items = useItems();
  const navigate = useNavigate();
  if (!items.data) return null;
  return (
    <FormDialog
      title="New work order"
      fields={[
        itemField(items.data.rows.filter((i) => i.hasBom && i.isActive)),
        { name: 'qty', label: 'Quantity', type: 'number' },
        { name: 'dueDate', label: 'Due date', type: 'date', initial: isoDay(3) },
      ]}
      schema={productionCreateSchema}
      submitLabel="Create work order"
      success="Work order created"
      submit={async (body) => {
        const created = await api<WorkOrder>('/production', { body });
        void navigate(`/production/${created.id}`);
      }}
      onClose={onClose}
    />
  );
}

export function Production() {
  const { q, status, page } = useListParams();
  const canPlan = useCan('production:plan');
  const list = useQuery({
    queryKey: ['production', q, status, page],
    queryFn: () => api<Paged<ProductionOrder>>(`/production${query({ q, status, page })}`),
    placeholderData: (previous) => previous,
  });
  return (
    <Page
      title="Production"
      actions={
        canPlan && (
          <DialogButton
            label="New work order"
            primary
            dialog={(c) => <NewWorkOrder onClose={c} />}
          />
        )
      }
    >
      <Toolbar
        search="Search work orders"
        placeholder="Number or item"
        statuses={PRODUCTION_STATUSES}
      />
      {list.error ? (
        <ErrorState error={list.error} />
      ) : !list.data ? (
        <Loading />
      ) : (
        <>
          <DataTable
            caption="Work orders"
            rows={list.data.rows}
            rowKey={(w) => w.id}
            empty="No work orders match."
            columns={[
              {
                header: 'Work order',
                cell: (w) => <Link to={`/production/${w.id}`}>{w.woNo}</Link>,
              },
              { header: 'Item', cell: (w) => w.sku },
              { header: 'Quantity', numeric: true, cell: (w) => fmtQty(w.qtyPlanned, w.uom) },
              { header: 'Due', cell: (w) => fmtDate(w.dueDate) },
              { header: 'For', cell: (w) => salesLink(w, w.source) },
              { header: 'Status', cell: (w) => <Badge value={w.status} /> },
            ]}
          />
          <Pagination {...list.data} />
        </>
      )}
    </Page>
  );
}

export function ProductionDetail() {
  const { id } = useParams();
  const canExecute = useCan('production:execute');
  const canPlan = useCan('production:plan');
  const { data: wo, error } = useQuery({
    queryKey: ['workorder', id],
    queryFn: () => api<WorkOrder>(`/production/${id}`),
  });
  if (error) return <ErrorState error={error} />;
  if (!wo) return <Loading />;
  const open = wo.status === 'planned' || wo.status === 'released';
  const post = (action: string) => () => api(`/production/${wo.id}/${action}`, { method: 'POST' });
  return (
    <Page
      title={wo.woNo}
      back={{ to: '/production', label: 'production' }}
      description={`${fmtQty(wo.qtyPlanned, wo.uom)} of ${wo.itemName}, due ${fmtDate(wo.dueDate)}`}
      actions={
        <>
          {canPlan && open && (
            <ConfirmButton
              label="Cancel work order"
              danger
              question={`Cancel ${wo.woNo}?`}
              confirmLabel="Cancel work order"
              success="Work order cancelled"
              run={post('cancel')}
            />
          )}
          {canExecute && wo.status === 'planned' && (
            <ConfirmButton
              label="Release"
              primary
              question="Release this work order to the shop floor?"
              confirmLabel="Release"
              success="Work order released"
              run={post('release')}
            />
          )}
          {canExecute && wo.status === 'released' && (
            <DialogButton
              label="Report output"
              primary
              dialog={(close) => (
                <FormDialog
                  title="Report output"
                  intro={
                    <p>Components are issued from stock automatically, oldest expiry first.</p>
                  }
                  fields={[
                    {
                      name: 'qtyGood',
                      label: `Good quantity (${wo.uom})`,
                      type: 'number',
                      initial: wo.qtyPlanned,
                    },
                    { name: 'qtyScrap', label: `Scrap (${wo.uom})`, type: 'number', initial: 0 },
                  ]}
                  schema={productionCompleteSchema}
                  submitLabel="Complete work order"
                  success="Output received into stock"
                  submit={(body) => api(`/production/${wo.id}/complete`, { body })}
                  onClose={close}
                />
              )}
            />
          )}
        </>
      }
    >
      <dl className="figures compact">
        <div>
          <dt>Status</dt>
          <dd>
            <Badge value={wo.status} />
          </dd>
        </div>
        <div>
          <dt>Raised for</dt>
          <dd>{salesLink(wo, wo.source)}</dd>
        </div>
        {wo.outputLot && (
          <div>
            <dt>Output</dt>
            <dd>
              {fmtQty(wo.qtyGood ?? 0, wo.uom)} as{' '}
              <Link to={`/trace?q=${wo.outputLot}`}>{wo.outputLot}</Link>
            </dd>
          </div>
        )}
        {Boolean(wo.qtyScrap) && (
          <div>
            <dt>Scrap</dt>
            <dd>{fmtQty(wo.qtyScrap!, wo.uom)}</dd>
          </div>
        )}
      </dl>
      <Panel title="Components">
        <DataTable
          caption="Component requirements"
          rows={wo.components}
          rowKey={(c) => c.sku}
          columns={[
            { header: 'Component', cell: (c) => c.sku },
            { header: 'Name', cell: (c) => c.name },
            { header: 'Required', numeric: true, cell: (c) => fmtQty(c.required, c.uom) },
            { header: 'Available now', numeric: true, cell: (c) => fmtQty(c.available, c.uom) },
            {
              header: 'Check',
              cell: (c) =>
                !open ? (
                  'Closed'
                ) : c.available >= c.required ? (
                  <Badge value="enough" tone="ok" />
                ) : (
                  <Badge value="short" tone="bad" />
                ),
            },
          ]}
        />
      </Panel>
    </Page>
  );
}

function NewRequisition({ onClose }: { onClose: () => void }) {
  const items = useItems();
  if (!items.data) return null;
  return (
    <FormDialog
      title="New requisition"
      fields={[
        itemField(items.data.rows.filter((i) => i.isActive)),
        { name: 'qty', label: 'Quantity', type: 'number' },
        { name: 'dueDate', label: 'Needed by', type: 'date', initial: isoDay(7) },
        { name: 'supplier', label: 'Preferred supplier' },
      ]}
      schema={requisitionCreateSchema}
      submitLabel="Raise requisition"
      success="Requisition raised"
      submit={(body) => api('/requisitions', { body })}
      onClose={onClose}
    />
  );
}

function RequisitionActions({ pr }: { pr: Requisition }) {
  const canOrder = useCan('procurement:order');
  const canReceive = useCan('procurement:receive');
  const base = `/requisitions/${pr.id}`;
  return (
    <div className="actions">
      {canOrder && pr.status === 'open' && (
        <DialogButton
          label="Order"
          small
          dialog={(close) => (
            <FormDialog
              title={`Order ${pr.prNo}`}
              fields={[{ name: 'supplier', label: 'Supplier', initial: pr.supplier }]}
              schema={requisitionOrderSchema}
              submitLabel="Mark as ordered"
              success="Marked as ordered"
              submit={(body) => api(`${base}/order`, { body })}
              onClose={close}
            />
          )}
        />
      )}
      {canReceive && pr.status === 'ordered' && (
        <DialogButton
          label="Receive"
          small
          dialog={(close) => (
            <FormDialog
              title={`Receive ${pr.prNo}`}
              fields={[
                {
                  name: 'qtyReceived',
                  label: `Quantity received (${pr.uom})`,
                  type: 'number',
                  initial: pr.qty,
                },
                {
                  name: 'supplierLot',
                  label: 'Supplier lot',
                  hint: 'From the delivery note; used for recalls',
                },
                {
                  name: 'expiresOn',
                  label: 'Expires on',
                  type: 'date',
                  nullable: true,
                  hint: 'Empty uses the item shelf life',
                },
              ]}
              schema={requisitionReceiveSchema}
              submitLabel="Post receipt"
              success="Goods received"
              submit={(body) => api(`${base}/receive`, { body })}
              onClose={close}
            />
          )}
        />
      )}
      {canOrder && (pr.status === 'open' || pr.status === 'ordered') && (
        <ConfirmButton
          label="Cancel"
          danger
          question={`Cancel ${pr.prNo}?`}
          confirmLabel="Cancel requisition"
          success="Requisition cancelled"
          run={() => api(`${base}/cancel`, { method: 'POST' })}
        />
      )}
    </div>
  );
}

export function Purchasing() {
  const { q, status, page } = useListParams();
  const canOrder = useCan('procurement:order');
  const list = useQuery({
    queryKey: ['requisitions', q, status, page],
    queryFn: () => api<Paged<Requisition>>(`/requisitions${query({ q, status, page })}`),
    placeholderData: (previous) => previous,
  });
  return (
    <Page
      title="Purchasing"
      actions={
        canOrder && (
          <DialogButton
            label="New requisition"
            primary
            dialog={(c) => <NewRequisition onClose={c} />}
          />
        )
      }
    >
      <Toolbar
        search="Search requisitions"
        placeholder="Number, item or supplier"
        statuses={REQUISITION_STATUSES}
      />
      {list.error ? (
        <ErrorState error={list.error} />
      ) : !list.data ? (
        <Loading />
      ) : (
        <>
          <DataTable
            caption="Purchase requisitions"
            rows={list.data.rows}
            rowKey={(p) => p.id}
            empty="No requisitions match."
            columns={[
              { header: 'Requisition', cell: (p) => p.prNo },
              { header: 'Item', cell: (p) => <Link to={`/inventory/${p.itemId}`}>{p.sku}</Link> },
              { header: 'Quantity', numeric: true, cell: (p) => fmtQty(p.qty, p.uom) },
              { header: 'Needed by', cell: (p) => fmtDate(p.dueDate) },
              { header: 'Supplier', cell: (p) => p.supplier },
              { header: 'For', cell: (p) => salesLink(p, p.source) },
              { header: 'Status', cell: (p) => <Badge value={p.status} /> },
              { header: 'Actions', cell: (p) => <RequisitionActions pr={p} /> },
            ]}
          />
          <Pagination {...list.data} />
        </>
      )}
    </Page>
  );
}

export function Planning() {
  const canRun = useCan('planning:run');
  const preview = useQuery({
    queryKey: ['planning'],
    queryFn: () => api<PlanningSuggestion[]>('/planning/preview'),
    enabled: canRun,
  });
  const jobs = useQuery({
    queryKey: ['jobs'],
    queryFn: () => api<JobRun[]>('/jobs'),
    enabled: canRun,
  });
  if (!canRun) return <ErrorState error={new Error('Your role cannot run planning.')} />;
  return (
    <Page
      title="Planning"
      description="Material requirements planning: what to make and buy to stay above reorder points"
      actions={
        Boolean(preview.data?.length) && (
          <ConfirmButton
            label="Create all"
            primary
            question={`Create ${preview.data!.length} work orders and requisitions?`}
            confirmLabel="Create all"
            success="Planning run complete"
            run={() => api('/planning/run', { method: 'POST' })}
          />
        )
      }
    >
      <Panel title="Proposed">
        {preview.error ? (
          <ErrorState error={preview.error} />
        ) : !preview.data ? (
          <Loading />
        ) : (
          <DataTable
            caption="Proposed supply"
            rows={preview.data}
            rowKey={(s) => s.itemId}
            empty="Stock and open supply cover all demand. Nothing to create."
            columns={[
              { header: 'Item', cell: (s) => <Link to={`/inventory/${s.itemId}`}>{s.sku}</Link> },
              { header: 'Action', cell: (s) => (s.kind === 'production' ? 'Make' : 'Buy') },
              { header: 'Quantity', numeric: true, cell: (s) => fmtQty(s.qty, s.uom) },
              { header: 'Projected now', numeric: true, cell: (s) => fmtQty(s.projected) },
              { header: 'Reorder point', numeric: true, cell: (s) => fmtQty(s.reorderPoint) },
              { header: 'Due', cell: (s) => fmtDate(s.dueDate) },
            ]}
          />
        )}
      </Panel>
      <Panel title="Recent background jobs">
        <DataTable
          caption="Job runs"
          rows={jobs.data ?? []}
          rowKey={(j) => j.id}
          empty="No job has done any work yet."
          columns={[
            { header: 'Job', cell: (j) => humanise(j.job.replace('-', '_')) },
            { header: 'Finished', cell: (j) => fmtDateTime(j.finishedAt) },
            {
              header: 'Result',
              cell: (j) => (
                <Badge value={j.ok ? 'succeeded' : 'failed'} tone={j.ok ? 'ok' : 'bad'} />
              ),
            },
            {
              header: 'Detail',
              cell: (j) =>
                Object.entries(j.summary)
                  .map(([k, v]) => `${k}: ${String(v)}`)
                  .join(', '),
            },
          ]}
        />
      </Panel>
    </Page>
  );
}
