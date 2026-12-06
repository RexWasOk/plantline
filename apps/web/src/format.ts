const money = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});
const number = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
const day = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
const moment = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

export const fmtMoney = (n: number) => money.format(n);
/** Short form for chart labels, in thousands and lakhs as Indian businesses write them. */
export const fmtShort = (n: number) =>
  n >= 100_000
    ? `${(n / 100_000).toFixed(1)}L`
    : n >= 1000
      ? `${Math.round(n / 1000)}k`
      : String(n);
export const fmtQty = (n: number, uom?: string) => `${number.format(n)}${uom ? ` ${uom}` : ''}`;
/** A calendar date ('YYYY-MM-DD'), parsed as local so it never shifts by a day. */
export const fmtDate = (d: string | null) =>
  // Non-breaking spaces keep a date on one line in narrow table columns.
  d ? day.format(new Date(`${d}T00:00:00`)).replaceAll(' ', '\u00a0') : 'None';
export const fmtDateTime = (iso: string) => moment.format(new Date(iso));

/** Today (or an offset from it) in the browser's calendar, for date inputs. */
export function isoDay(offset = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "order.confirmed" or "purchase_receipt" as words. */
export const humanise = (code: string) => {
  const text = code.replace(/[._]/g, ' ').replace(/\berp\b/gi, 'ERP');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Serialise rows to CSV, neutralising cells a spreadsheet would execute as formulas. */
export function toCsv(header: string[], rows: (string | number)[][]): string {
  const cell = (value: string | number) => {
    let text = String(value);
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}

export function download(filename: string, content: string, type = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  URL.revokeObjectURL(url);
}

/** Random token that also works on plain-HTTP origins, where randomUUID is unavailable. */
export const randomKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
