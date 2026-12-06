import { customerSchema, type Customer, type Page as Paged } from '@plantline/shared';
import { useQuery } from '@tanstack/react-query';
import { api, query } from '../api';
import { useCan } from '../auth';
import { fmtMoney } from '../format';
import {
  Badge,
  DataTable,
  DialogButton,
  ErrorState,
  FormDialog,
  Loading,
  Page,
  Pagination,
  Toolbar,
  useListParams,
} from '../ui';

function CustomerForm({ customer, onClose }: { customer?: Customer; onClose: () => void }) {
  return (
    <FormDialog
      title={customer ? `Edit ${customer.code}` : 'New customer'}
      fields={[
        { name: 'code', label: 'Code', initial: customer?.code, required: true },
        { name: 'name', label: 'Name', initial: customer?.name, required: true },
        { name: 'city', label: 'City', initial: customer?.city },
        { name: 'country', label: 'Country', initial: customer?.country ?? 'India' },
        {
          name: 'creditLimit',
          label: 'Credit limit (INR)',
          type: 'number',
          initial: customer?.creditLimit ?? 0,
        },
        {
          name: 'isActive',
          label: 'Active',
          type: 'checkbox',
          initial: customer?.isActive ?? true,
        },
      ]}
      schema={customerSchema}
      submitLabel="Save customer"
      success="Customer saved"
      submit={(body) =>
        customer
          ? api(`/customers/${customer.id}`, { method: 'PUT', body })
          : api('/customers', { body })
      }
      onClose={onClose}
    />
  );
}

export function Customers() {
  const { q, page } = useListParams();
  const canWrite = useCan('customers:write');
  const list = useQuery({
    queryKey: ['customers', q, page],
    queryFn: () => api<Paged<Customer>>(`/customers${query({ q, page })}`),
    placeholderData: (previous) => previous,
  });
  return (
    <Page
      title="Customers"
      actions={
        canWrite && (
          <DialogButton label="New customer" primary dialog={(c) => <CustomerForm onClose={c} />} />
        )
      }
    >
      <Toolbar search="Search customers" placeholder="Name, code or city" />
      {list.error ? (
        <ErrorState error={list.error} />
      ) : !list.data ? (
        <Loading />
      ) : (
        <>
          <DataTable
            caption="Customers"
            rows={list.data.rows}
            rowKey={(c) => c.id}
            empty="No customers match."
            columns={[
              { header: 'Code', cell: (c) => c.code },
              {
                header: 'Name',
                cell: (c) => (
                  <>
                    {c.name} {!c.isActive && <Badge value="inactive" />}
                  </>
                ),
              },
              { header: 'City', cell: (c) => c.city },
              { header: 'Credit limit', numeric: true, cell: (c) => fmtMoney(c.creditLimit) },
              { header: 'Open orders', numeric: true, cell: (c) => fmtMoney(c.exposure) },
              {
                header: 'Actions',
                cell: (c) =>
                  canWrite && (
                    <DialogButton
                      label="Edit"
                      small
                      dialog={(close) => <CustomerForm customer={c} onClose={close} />}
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
