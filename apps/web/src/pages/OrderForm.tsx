import {
  orderCreateSchema,
  round2,
  type Customer,
  type ItemPosition,
  type OrderDetail,
  type Page as Paged,
} from '@plantline/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api, ApiError } from '../api';
import { fmtMoney, fmtQty, isoDay, randomKey } from '../format';
import { ErrorState, Loading, Page, Panel, useAction } from '../ui';

interface Line {
  key: string;
  itemId: string;
  qty: string;
  unitPrice: string;
}
const emptyLine = (): Line => ({ key: randomKey(), itemId: '', qty: '', unitPrice: '' });

export function OrderForm() {
  const { id } = useParams();
  const customers = useQuery({
    queryKey: ['customers', 'all'],
    queryFn: () => api<Paged<Customer>>('/customers?pageSize=500'),
  });
  const items = useQuery({
    queryKey: ['items', 'all'],
    queryFn: () => api<Paged<ItemPosition>>('/items?pageSize=500'),
  });
  const existing = useQuery({
    queryKey: ['order', id],
    queryFn: () => api<OrderDetail>(`/orders/${id}`),
    enabled: Boolean(id),
  });
  const error = customers.error ?? items.error ?? existing.error;
  if (error) return <ErrorState error={error} />;
  if (!customers.data || !items.data || (id && !existing.data)) return <Loading />;
  return (
    <Editor
      key={id ?? 'new'}
      order={existing.data}
      customers={customers.data.rows.filter((c) => c.isActive)}
      items={items.data.rows.filter((i) => i.isActive && i.type !== 'raw')}
    />
  );
}

function Editor(props: { order?: OrderDetail; customers: Customer[]; items: ItemPosition[] }) {
  const { order, customers, items } = props;
  const navigate = useNavigate();
  // The version the user started editing. A background refresh must not move it forward, or
  // saving would silently overwrite a colleague's change instead of reporting a conflict.
  const [version] = useState(order?.version);
  const [customerId, setCustomerId] = useState(String(order?.customerId ?? ''));
  const [requestedDate, setRequestedDate] = useState(order?.requestedDate ?? isoDay(7));
  const [customerRef, setCustomerRef] = useState(order?.customerRef ?? '');
  const [notes, setNotes] = useState(order?.notes ?? '');
  const [lines, setLines] = useState<Line[]>(
    order?.lines.map((l) => ({
      key: String(l.id),
      itemId: String(l.itemId),
      qty: String(l.qty),
      unitPrice: String(l.unitPrice),
    })) ?? [emptyLine()],
  );
  const [problems, setProblems] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  // One key per form: a double click or a retry after a lost response creates only one order.
  const idempotencyKey = useRef(randomKey());

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const save = useAction(
    (body: unknown) =>
      order
        ? api<OrderDetail>(`/orders/${order.id}`, {
            method: 'PUT',
            body: { ...(body as object), version },
          })
        : api<OrderDetail>('/orders', {
            body,
            headers: { 'idempotency-key': idempotencyKey.current },
          }),
    {
      success: order ? 'Changes saved' : 'Draft order created',
      quietErrors: true,
      onSuccess: (saved) => {
        setDirty(false);
        void navigate(`/orders/${saved.id}`);
      },
    },
  );

  const customer = customers.find((c) => c.id === Number(customerId));
  const item = (line: Line) => items.find((i) => i.id === Number(line.itemId));
  const total = round2(
    lines.reduce((sum, l) => sum + round2((Number(l.qty) || 0) * (Number(l.unitPrice) || 0)), 0),
  );
  const credit = customer ? round2(customer.creditLimit - customer.exposure) : null;

  const change = (key: string, patch: Partial<Line>) =>
    setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = orderCreateSchema.safeParse({
      customerId: Number(customerId),
      requestedDate,
      customerRef,
      notes,
      lines: lines.map((l) => ({
        itemId: Number(l.itemId),
        qty: Number(l.qty),
        ...(l.unitPrice === '' ? {} : { unitPrice: Number(l.unitPrice) }),
      })),
    });
    if (!parsed.success) {
      setProblems(
        parsed.error.issues.map((issue) => {
          const [field, index, sub] = issue.path;
          if (field === 'customerId') return 'Choose a customer.';
          if (field === 'lines' && typeof index === 'number') {
            const what = sub === 'itemId' ? 'choose an item' : `${String(sub)}: ${issue.message}`;
            return `Line ${index + 1}: ${what}`;
          }
          return `${String(field)}: ${issue.message}`;
        }),
      );
      return;
    }
    setProblems([]);
    save.mutate(parsed.data);
  }

  const serverProblems =
    save.error instanceof ApiError && save.error.details?.fields
      ? save.error.details.fields.map((f) => `${f.path}: ${f.message}`)
      : save.error
        ? [save.error.message]
        : [];

  return (
    <Page
      title={order ? `Edit ${order.orderNo}` : 'New order'}
      back={{
        to: order ? `/orders/${order.id}` : '/orders',
        label: order?.orderNo ?? 'sales orders',
      }}
    >
      <form onSubmit={submit} onChange={() => setDirty(true)} noValidate>
        {[...problems, ...serverProblems].length > 0 && (
          <div className="notice notice-error" role="alert">
            {[...problems, ...serverProblems].map((p) => (
              <p key={p}>{p}</p>
            ))}
          </div>
        )}
        <Panel title="Customer and delivery">
          <div className="form-grid">
            <div className="field">
              <label htmlFor="customer">Customer</label>
              <select
                id="customer"
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
              >
                <option value="">Select…</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              {credit !== null && (
                <small className={total > credit ? 'error' : 'muted'}>
                  {total > credit
                    ? `This order exceeds the ${fmtMoney(credit)} of credit left and cannot be confirmed.`
                    : `${fmtMoney(credit)} of credit left`}
                </small>
              )}
            </div>
            <div className="field">
              <label htmlFor="date">Requested delivery date</label>
              <input
                id="date"
                type="date"
                min={isoDay()}
                value={requestedDate}
                onChange={(e) => setRequestedDate(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="ref">Customer reference</label>
              <input
                id="ref"
                value={customerRef}
                maxLength={60}
                onChange={(e) => setCustomerRef(e.target.value)}
              />
              <small className="muted">Their purchase order number</small>
            </div>
            <div className="field span">
              <label htmlFor="notes">Notes</label>
              <textarea
                id="notes"
                rows={2}
                maxLength={1000}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </div>
        </Panel>
        <Panel title="Lines" actions={<strong aria-live="polite">Total {fmtMoney(total)}</strong>}>
          {lines.map((line, index) => {
            const selected = item(line);
            const short = selected && Number(line.qty) > selected.available;
            return (
              <fieldset className="line" key={line.key}>
                <legend className="visually-hidden">Line {index + 1}</legend>
                <div className="field">
                  <label htmlFor={`item-${line.key}`}>Item</label>
                  <select
                    id={`item-${line.key}`}
                    value={line.itemId}
                    onChange={(e) => {
                      const chosen = items.find((i) => i.id === Number(e.target.value));
                      change(line.key, {
                        itemId: e.target.value,
                        unitPrice: chosen ? String(chosen.listPrice) : '',
                      });
                    }}
                  >
                    <option value="">Select…</option>
                    {items.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.sku}: {i.name}
                      </option>
                    ))}
                  </select>
                  {selected && (
                    <small className={short ? 'warning' : 'muted'}>
                      {fmtQty(selected.available, selected.uom)} available
                      {short && '. The shortfall will be produced or purchased.'}
                    </small>
                  )}
                </div>
                <div className="field">
                  <label htmlFor={`qty-${line.key}`}>Quantity</label>
                  <input
                    id={`qty-${line.key}`}
                    type="number"
                    min="0"
                    step="any"
                    value={line.qty}
                    onChange={(e) => change(line.key, { qty: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor={`price-${line.key}`}>Unit price</label>
                  <input
                    id={`price-${line.key}`}
                    type="number"
                    min="0"
                    step="0.01"
                    value={line.unitPrice}
                    onChange={(e) => change(line.key, { unitPrice: e.target.value })}
                  />
                </div>
                <button
                  type="button"
                  className="button button-small"
                  disabled={lines.length === 1}
                  onClick={() => setLines((all) => all.filter((l) => l.key !== line.key))}
                >
                  Remove<span className="visually-hidden"> line {index + 1}</span>
                </button>
              </fieldset>
            );
          })}
          <button
            type="button"
            className="button"
            onClick={() => setLines((a) => [...a, emptyLine()])}
          >
            Add line
          </button>
        </Panel>
        <div className="actions end">
          <button type="button" className="button" onClick={() => void navigate(-1)}>
            Discard
          </button>
          <button className="button button-primary" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : order ? 'Save changes' : 'Create draft'}
          </button>
        </div>
      </form>
    </Page>
  );
}
