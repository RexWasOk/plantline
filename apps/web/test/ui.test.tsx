import { customerSchema } from '@plantline/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Pipeline, Progress } from '../src/flow';
import { toCsv } from '../src/format';
import { DataTable, FormDialog, readValues } from '../src/ui';

afterEach(cleanup);

const wrap = (node: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );

describe('FormDialog', () => {
  const setup = (submit = vi.fn().mockResolvedValue({})) => {
    const onClose = vi.fn();
    wrap(
      <FormDialog
        title="New customer"
        fields={[
          { name: 'code', label: 'Code' },
          { name: 'name', label: 'Name' },
          { name: 'creditLimit', label: 'Credit limit', type: 'number', initial: 0 },
        ]}
        schema={customerSchema}
        submitLabel="Save customer"
        success="Saved"
        submit={submit}
        onClose={onClose}
      />,
    );
    return { submit, onClose, user: userEvent.setup() };
  };

  it('shows the shared validation messages and does not submit', async () => {
    const { submit, user } = setup();
    await user.click(screen.getByRole('button', { name: 'Save customer', hidden: true }));
    expect(screen.getByText('Required')).toBeTruthy();
    expect(screen.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true');
    expect(submit).not.toHaveBeenCalled();
  });

  it('submits parsed values and closes', async () => {
    const { submit, onClose, user } = setup();
    await user.type(screen.getByLabelText('Code'), 'acme');
    await user.type(screen.getByLabelText('Name'), 'Acme');
    await user.click(screen.getByRole('button', { name: 'Save customer', hidden: true }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(submit.mock.calls[0]![0]).toMatchObject({ code: 'ACME', creditLimit: 0 });
  });
});

describe('form values', () => {
  it('converts numbers and keeps empty optional values meaningful', () => {
    const fields = [
      { name: 'qty', label: '', type: 'number' as const },
      { name: 'expiresOn', label: '', type: 'date' as const, nullable: true },
      { name: 'note', label: '' },
    ];
    expect(readValues(fields, { qty: '2.5', expiresOn: '', note: '' })).toEqual({
      qty: 2.5,
      expiresOn: null,
      note: '',
    });
    expect(readValues(fields, { qty: '' })).not.toHaveProperty('qty');
  });
});

describe('CSV export', () => {
  it('quotes separators and defuses spreadsheet formulas, but leaves negative numbers', () => {
    expect(toCsv(['a', 'b', 'c'], [['=HYPERLINK("x")', 'x,y', -5]])).toBe(
      'a,b,c\r\n"\'=HYPERLINK(""x"")","x,y",-5',
    );
  });
});

describe('pipeline', () => {
  it('links each stage to the filtered list', () => {
    wrap(<Pipeline counts={[{ status: 'shipped', count: 3 }]} />);
    expect(screen.getByRole('link', { name: /3\s*Shipped/ }).getAttribute('href')).toBe(
      '/orders?status=shipped',
    );
  });

  it('marks the current step for assistive technology', () => {
    wrap(<Progress status="allocated" />);
    expect(screen.getByText('Allocated').closest('li')!.getAttribute('aria-current')).toBe('step');
  });
});

describe('DataTable', () => {
  it('explains an empty result', () => {
    wrap(<DataTable caption="x" columns={[]} rows={[]} rowKey={() => 1} empty="No orders yet." />);
    expect(screen.getByText('No orders yet.')).toBeTruthy();
  });
});
