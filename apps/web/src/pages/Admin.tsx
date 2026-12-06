import {
  OUTBOX_STATUSES,
  passwordChangeSchema,
  ROLES,
  userCreateSchema,
  userUpdateSchema,
  type HistoryEntry,
  type OutboxEvent,
  type Page as Paged,
  type User,
} from '@plantline/shared';
import { useQuery } from '@tanstack/react-query';
import { api, query } from '../api';
import { useCan, useUser } from '../auth';
import { fmtDateTime, humanise } from '../format';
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
} from '../ui';

const roleOptions = ROLES.map((r) => ({ value: r, label: humanise(r) }));

/** Screens are hidden from the menu too; this covers someone typing the address. */
const Denied = () => (
  <ErrorState error={new Error('Your role does not have access to this page.')} />
);

export function Integration() {
  const allowed = useCan('integration:manage');
  const { q, status, page } = useListParams();
  const list = useQuery({
    queryKey: ['outbox', q, status, page],
    queryFn: () => api<Paged<OutboxEvent>>(`/integration/events${query({ q, status, page })}`),
    enabled: allowed,
    refetchInterval: 10_000,
  });
  if (!allowed) return <Denied />;
  return (
    <Page
      title="ERP integration"
      description="Every business event is queued with the change that caused it, then delivered in order"
      actions={
        <ConfirmButton
          label="Send now"
          primary
          question="Deliver all due messages to the ERP now?"
          confirmLabel="Send now"
          success="Dispatch finished"
          run={() => api('/integration/dispatch', { method: 'POST' })}
        />
      }
    >
      <Toolbar
        search="Search messages"
        placeholder="Event or ERP document"
        statuses={OUTBOX_STATUSES}
      />
      {list.error ? (
        <ErrorState error={list.error} />
      ) : !list.data ? (
        <Loading />
      ) : (
        <>
          <DataTable
            caption="ERP outbox"
            rows={list.data.rows}
            rowKey={(e) => e.seq}
            empty="No messages match."
            columns={[
              { header: 'No.', numeric: true, cell: (e) => e.seq },
              { header: 'Event', cell: (e) => humanise(e.eventType) },
              { header: 'Queued', cell: (e) => fmtDateTime(e.createdAt) },
              { header: 'Status', cell: (e) => <Badge value={e.status} /> },
              { header: 'Attempts', numeric: true, cell: (e) => e.attempts },
              { header: 'ERP document or error', cell: (e) => e.erpReference ?? e.lastError },
              {
                header: 'Actions',
                cell: (e) =>
                  e.status !== 'sent' && (
                    <ConfirmButton
                      label="Retry"
                      question="Queue this message for immediate delivery?"
                      confirmLabel="Retry"
                      success="Message requeued"
                      run={() => api(`/integration/events/${e.seq}/retry`, { method: 'POST' })}
                    />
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

export function Users() {
  const allowed = useCan('users:manage');
  const me = useUser();
  const list = useQuery({
    queryKey: ['users'],
    queryFn: () => api<User[]>('/users'),
    enabled: allowed,
  });
  if (!allowed) return <Denied />;
  return (
    <Page
      title="Users"
      actions={
        <DialogButton
          label="New user"
          primary
          dialog={(close) => (
            <FormDialog
              title="New user"
              fields={[
                { name: 'name', label: 'Name' },
                { name: 'email', label: 'Email', type: 'email' },
                { name: 'role', label: 'Role', type: 'select', options: roleOptions },
                { name: 'password', label: 'Temporary password', type: 'password', required: true },
              ]}
              schema={userCreateSchema}
              submitLabel="Create user"
              success="User created"
              submit={(body) => api('/users', { body })}
              onClose={close}
            />
          )}
        />
      }
    >
      {list.error ? (
        <ErrorState error={list.error} />
      ) : !list.data ? (
        <Loading />
      ) : (
        <DataTable
          caption="Users"
          rows={list.data}
          rowKey={(u) => u.id}
          columns={[
            { header: 'Name', cell: (u) => u.name },
            { header: 'Email', cell: (u) => u.email },
            { header: 'Role', cell: (u) => humanise(u.role) },
            {
              header: 'Access',
              cell: (u) => (
                <Badge
                  value={u.isActive ? 'active' : 'disabled'}
                  tone={u.isActive ? 'ok' : 'neutral'}
                />
              ),
            },
            {
              header: 'Actions',
              cell: (u) =>
                u.id !== me.id && (
                  <DialogButton
                    label="Edit"
                    small
                    dialog={(close) => (
                      <FormDialog
                        title={`Edit ${u.name}`}
                        fields={[
                          { name: 'name', label: 'Name', initial: u.name },
                          {
                            name: 'role',
                            label: 'Role',
                            type: 'select',
                            options: roleOptions,
                            initial: u.role,
                          },
                          {
                            name: 'password',
                            label: 'New password',
                            type: 'password',
                            hint: 'Empty keeps the current one',
                          },
                          {
                            name: 'isActive',
                            label: 'Can sign in',
                            type: 'checkbox',
                            initial: u.isActive,
                          },
                        ]}
                        schema={userUpdateSchema}
                        submitLabel="Save user"
                        success="User saved"
                        submit={(body) => api(`/users/${u.id}`, { method: 'PATCH', body })}
                        onClose={close}
                      />
                    )}
                  />
                ),
            },
          ]}
        />
      )}
    </Page>
  );
}

export function Audit() {
  const allowed = useCan('audit:read');
  const { q, page } = useListParams();
  const list = useQuery({
    queryKey: ['audit', q, page],
    queryFn: () => api<Paged<HistoryEntry>>(`/audit${query({ q, page })}`),
    enabled: allowed,
    placeholderData: (previous) => previous,
  });
  if (!allowed) return <Denied />;
  return (
    <Page
      title="Audit trail"
      description="Who changed what, and when. Entries cannot be edited or deleted."
    >
      <Toolbar search="Search the audit trail" placeholder="Action, record type or person" />
      {list.error ? (
        <ErrorState error={list.error} />
      ) : !list.data ? (
        <Loading />
      ) : (
        <>
          <DataTable
            caption="Audit entries"
            rows={list.data.rows}
            rowKey={(a) => a.id}
            empty="No entries match."
            columns={[
              { header: 'When', cell: (a) => fmtDateTime(a.createdAt) },
              { header: 'Who', cell: (a) => a.userName ?? 'System' },
              { header: 'Action', cell: (a) => humanise(a.action) },
              { header: 'Record', cell: (a) => `${humanise(a.entityType)} ${a.entityId ?? ''}` },
              {
                header: 'Details',
                cell: (a) => <code className="details">{JSON.stringify(a.details)}</code>,
              },
            ]}
          />
          <Pagination {...list.data} />
        </>
      )}
    </Page>
  );
}

export function Account() {
  const user = useUser();
  return (
    <Page title="Your account">
      <Panel title={user.name}>
        <p>
          {user.email}, signed in as {humanise(user.role).toLowerCase()}.
        </p>
        <DialogButton
          label="Change password"
          dialog={(close) => (
            <FormDialog
              title="Change password"
              intro={<p>Your other sessions will be signed out.</p>}
              fields={[
                {
                  name: 'currentPassword',
                  label: 'Current password',
                  type: 'password',
                  required: true,
                },
                { name: 'newPassword', label: 'New password', type: 'password', required: true },
              ]}
              schema={passwordChangeSchema}
              submitLabel="Change password"
              success="Password changed"
              submit={(body) => api('/auth/password', { body })}
              onClose={close}
            />
          )}
        />
      </Panel>
    </Page>
  );
}
