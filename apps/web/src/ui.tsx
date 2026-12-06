// The component kit. Every screen is built from these so behaviour and accessibility stay uniform.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import type { z } from 'zod';
import { ApiError } from './api';
import { humanise } from './format';

// ---- toasts ----------------------------------------------------------------
type Toast = { id: number; text: string; tone: 'ok' | 'error' };
const ToastContext = createContext<(text: string, tone?: Toast['tone']) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function Toasts({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(0);
  const dismiss = (id: number) => setToasts((all) => all.filter((t) => t.id !== id));
  const push = useCallback((text: string, tone: Toast['tone'] = 'ok') => {
    const id = ++next.current;
    setToasts((all) => [...all.slice(-3), { id, text, tone }]);
    setTimeout(() => dismiss(id), tone === 'error' ? 9000 : 4500);
  }, []);
  return (
    <ToastContext value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            <span>{t.text}</span>
            <button className="icon-button" onClick={() => dismiss(t.id)} aria-label="Dismiss">
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext>
  );
}

/** A write to the server: refreshes cached data on success and reports the outcome. */
export function useAction<A, R>(
  fn: (args: A) => Promise<R>,
  options: { success?: string; onSuccess?: (result: R) => void; quietErrors?: boolean } = {},
) {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (result) => {
      // Almost every write moves stock, orders or KPIs, so refresh everything but the session.
      await client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
      if (options.success) toast(options.success);
      options.onSuccess?.(result);
    },
    onError: (error) => {
      if (!options.quietErrors) toast(error.message, 'error');
      // A stale-version error means the screen is out of date.
      if (error instanceof ApiError && error.status === 409) void client.invalidateQueries();
    },
  });
}

// ---- page frame and states ---------------------------------------------------
export function Page(props: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  back?: { to: string; label: string };
  children: ReactNode;
}) {
  useEffect(() => {
    document.title = `${props.title} · Plantline`;
  }, [props.title]);
  return (
    <>
      {props.back && (
        <Link className="back" to={props.back.to}>
          Back to {props.back.label}
        </Link>
      )}
      <header className="page-header">
        <div>
          <h1>{props.title}</h1>
          {props.description && <p className="muted">{props.description}</p>}
        </div>
        {props.actions && <div className="actions">{props.actions}</div>}
      </header>
      {props.children}
    </>
  );
}

export function Panel(props: { title: string; actions?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="panel" aria-labelledby={id}>
      <header>
        <h2 id={id}>{props.title}</h2>
        {props.actions}
      </header>
      {props.children}
    </section>
  );
}

export const Loading = ({ label = 'Loading' }: { label?: string }) => (
  <div className="loading" role="status">
    <span className="visually-hidden">{label}</span>
    <i />
    <i />
    <i />
  </div>
);

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div className="notice notice-error" role="alert">
      <p>{error instanceof Error ? error.message : 'Something went wrong.'}</p>
      {onRetry && (
        <button className="button" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => (
  <div className="empty">{children}</div>
);

type Tone = 'neutral' | 'info' | 'ok' | 'warn' | 'bad';
const TONES: Record<string, Tone> = {
  confirmed: 'warn',
  allocated: 'info',
  shipped: 'info',
  delivered: 'ok',
  cancelled: 'neutral',
  planned: 'neutral',
  released: 'info',
  completed: 'ok',
  open: 'warn',
  ordered: 'info',
  received: 'ok',
  pending: 'warn',
  sent: 'ok',
  dead: 'bad',
};
export const Badge = ({ value, tone }: { value: string; tone?: Tone }) => (
  <span className={`badge badge-${tone ?? TONES[value] ?? 'neutral'}`}>{humanise(value)}</span>
);

// ---- tables -----------------------------------------------------------------
export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  numeric?: boolean;
}

/** A real table on wide screens; each row becomes a labelled block on phones. */
export function DataTable<T>(props: {
  caption: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  empty?: ReactNode;
}) {
  if (!props.rows.length) return <Empty>{props.empty ?? 'Nothing to show yet.'}</Empty>;
  return (
    <div className="table-wrap">
      <table>
        <caption className="visually-hidden">{props.caption}</caption>
        <thead>
          <tr>
            {props.columns.map((c) => (
              <th key={c.header} scope="col" className={c.numeric ? 'num' : undefined}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row) => (
            <tr key={props.rowKey(row)}>
              {props.columns.map((c) => (
                <td key={c.header} data-label={c.header} className={c.numeric ? 'num' : undefined}>
                  <div>{c.cell(row)}</div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** List state lives in the URL, so filtered views can be bookmarked and Back works. */
export function useListParams() {
  const [params, setParams] = useSearchParams();
  const set = useCallback(
    (changes: Record<string, string>) =>
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (!('page' in changes)) next.delete('page');
          for (const [k, v] of Object.entries(changes)) {
            if (v) next.set(k, v);
            else next.delete(k);
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  return {
    q: params.get('q') ?? '',
    status: params.get('status') ?? '',
    page: Math.max(1, Number(params.get('page')) || 1),
    set,
  };
}

export function Toolbar(props: {
  search: string;
  placeholder: string;
  statuses?: readonly string[];
  /** Wording for the unfiltered choice. */
  allLabel?: string;
  optionLabel?: (value: string) => string;
}) {
  const { q, status, set } = useListParams();
  const [text, setText] = useState(q);
  const [seen, setSeen] = useState(q);
  if (seen !== q) {
    setSeen(q);
    setText(q);
  }
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (text === q) return;
    const timer = setTimeout(() => set({ q: text }), 250);
    return () => clearTimeout(timer);
  }, [text, q, set]);
  useEffect(() => {
    // "/" jumps to search, as long as the user is not already typing somewhere.
    const focus = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest('input, textarea, select, dialog');
      if (e.key === '/' && !typing) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', focus);
    return () => window.removeEventListener('keydown', focus);
  }, []);
  return (
    <div className="toolbar" role="search">
      <input
        ref={input}
        type="search"
        aria-label={props.search}
        placeholder={props.placeholder}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {props.statuses && (
        <select
          aria-label="Filter by status"
          value={status}
          onChange={(e) => set({ status: e.target.value })}
        >
          <option value="">{props.allLabel ?? 'All statuses'}</option>
          {props.statuses.map((s) => (
            <option key={s} value={s}>
              {(props.optionLabel ?? humanise)(s)}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export function Pagination(props: { page: number; pageSize: number; total: number }) {
  const { set } = useListParams();
  const pages = Math.max(1, Math.ceil(props.total / props.pageSize));
  if (props.total <= props.pageSize) return null;
  return (
    <nav className="pagination" aria-label="Pagination">
      <button
        className="button"
        disabled={props.page <= 1}
        onClick={() => set({ page: String(props.page - 1) })}
      >
        Previous
      </button>
      <span>
        Page {props.page} of {pages} ({props.total} records)
      </span>
      <button
        className="button"
        disabled={props.page >= pages}
        onClick={() => set({ page: String(props.page + 1) })}
      >
        Next
      </button>
    </nav>
  );
}

// ---- dialogs and forms --------------------------------------------------------
export function Dialog(props: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    // showModal gives focus trapping, Escape and an inert page without any library.
    if (dialog && !dialog.open) dialog.showModal?.();
    return () => dialog?.close?.();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={props.onClose}>
      <header>
        <h2 id={id}>{props.title}</h2>
        <button type="button" className="icon-button" onClick={props.onClose} aria-label="Close">
          ×
        </button>
      </header>
      {props.children}
    </dialog>
  );
}

export interface Field {
  name: string;
  label: string;
  type?: 'text' | 'email' | 'password' | 'number' | 'date' | 'select' | 'checkbox';
  options?: { value: string | number; label: string }[];
  /** Initial value; checkboxes take a boolean. */
  initial?: string | number | boolean | null;
  hint?: string;
  required?: boolean;
  /** Send null instead of omitting the value when left empty. */
  nullable?: boolean;
  /** Convert a select value to a number. */
  numeric?: boolean;
}

export function readValues(fields: Field[], raw: Record<string, string | boolean>) {
  const values: Record<string, unknown> = {};
  for (const f of fields) {
    const v = raw[f.name];
    if (f.type === 'checkbox') values[f.name] = Boolean(v);
    else if (v === '' || v === undefined) {
      if (f.nullable) values[f.name] = null;
      else if (f.type !== 'number' && !f.numeric) values[f.name] = '';
    } else values[f.name] = f.type === 'number' || f.numeric ? Number(v) : v;
  }
  return values;
}

/** A modal form validated with the same zod schema the API uses. */
export function FormDialog<T>(props: {
  title: string;
  intro?: ReactNode;
  fields: Field[];
  schema: z.ZodType<T>;
  submitLabel: string;
  success: string;
  submit: (values: T) => Promise<unknown>;
  onClose: () => void;
}) {
  const [raw, setRaw] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(
      props.fields.map((f) => [
        f.name,
        f.type === 'checkbox' ? Boolean(f.initial) : String(f.initial ?? ''),
      ]),
    ),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const action = useAction(props.submit, {
    success: props.success,
    onSuccess: props.onClose,
    quietErrors: true,
  });
  const prefix = useId();

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    // Empty optional passwords mean "leave unchanged".
    const values = readValues(props.fields, raw);
    for (const f of props.fields) {
      if (f.type === 'password' && !f.required && values[f.name] === '') delete values[f.name];
    }
    const parsed = props.schema.safeParse(values);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    action.mutate(parsed.data);
  }

  const serverFields = Object.fromEntries(
    (action.error instanceof ApiError ? (action.error.details?.fields ?? []) : []).map((f) => [
      f.path,
      f.message,
    ]),
  );

  return (
    <Dialog title={props.title} onClose={props.onClose}>
      <form onSubmit={onSubmit} noValidate>
        {props.intro}
        {action.error && (
          <p className="notice notice-error" role="alert">
            {action.error.message}
          </p>
        )}
        {props.fields.map((f) => {
          const id = `${prefix}-${f.name}`;
          const error = errors[f.name] ?? serverFields[f.name];
          const shared = {
            id,
            name: f.name,
            'aria-invalid': error ? true : undefined,
            'aria-describedby': error || f.hint ? `${id}-note` : undefined,
          };
          const change = (value: string | boolean) => setRaw((r) => ({ ...r, [f.name]: value }));
          return (
            <div key={f.name} className={f.type === 'checkbox' ? 'field field-check' : 'field'}>
              <label htmlFor={id}>{f.label}</label>
              {f.type === 'select' ? (
                <select
                  {...shared}
                  value={raw[f.name] as string}
                  onChange={(e) => change(e.target.value)}
                >
                  <option value="">Select…</option>
                  {f.options?.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : f.type === 'checkbox' ? (
                <input
                  {...shared}
                  type="checkbox"
                  checked={raw[f.name] as boolean}
                  onChange={(e) => change(e.target.checked)}
                />
              ) : (
                <input
                  {...shared}
                  type={f.type ?? 'text'}
                  step={f.type === 'number' ? 'any' : undefined}
                  autoComplete={f.type === 'password' ? 'new-password' : 'off'}
                  value={raw[f.name] as string}
                  onChange={(e) => change(e.target.value)}
                />
              )}
              {(error || f.hint) && (
                <small id={`${id}-note`} className={error ? 'error' : 'muted'}>
                  {error ?? f.hint}
                </small>
              )}
            </div>
          );
        })}
        <div className="dialog-actions">
          <button type="button" className="button" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="button button-primary" disabled={action.isPending}>
            {action.isPending ? 'Saving…' : props.submitLabel}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** A button that asks before doing something hard to undo. */
export function ConfirmButton(props: {
  label: string;
  question: string;
  confirmLabel: string;
  success: string;
  danger?: boolean;
  primary?: boolean;
  run: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const action = useAction(props.run, { success: props.success, onSuccess: () => setOpen(false) });
  const tone = props.danger ? 'button-danger' : props.primary ? 'button-primary' : '';
  return (
    <>
      <button className={`button ${tone}`} onClick={() => setOpen(true)}>
        {props.label}
      </button>
      {open && (
        <Dialog title={props.label} onClose={() => setOpen(false)}>
          <p>{props.question}</p>
          {action.error && (
            <p className="notice notice-error" role="alert">
              {action.error.message}
            </p>
          )}
          <div className="dialog-actions">
            <button className="button" onClick={() => setOpen(false)}>
              Go back
            </button>
            <button
              className={`button ${props.danger ? 'button-danger' : 'button-primary'}`}
              disabled={action.isPending}
              onClick={() => action.mutate(undefined)}
            >
              {action.isPending ? 'Working…' : props.confirmLabel}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** A button that opens a dialog rendered on demand. */
export function DialogButton(props: {
  label: string;
  primary?: boolean;
  small?: boolean;
  dialog: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className={`button ${props.primary ? 'button-primary' : ''} ${props.small ? 'button-small' : ''}`}
        onClick={() => setOpen(true)}
      >
        {props.label}
      </button>
      {open && props.dialog(() => setOpen(false))}
    </>
  );
}
