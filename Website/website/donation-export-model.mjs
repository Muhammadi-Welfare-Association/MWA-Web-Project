export const REPORT_SCOPE =
  'Sandbox records only. Confirmed gross one-off amounts exclude recurring collections, refunds, Stripe fees and payouts. This is not a complete bank reconciliation.';
export const money = (n) =>
  (n / 100).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' });
export const status = (s) =>
  s === 'canceled' ? 'Cancelled' : (s || 'Pending').replaceAll('_', ' ');
export const date = (n) =>
  n
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Australia/Sydney',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date(n))
    : '';
export const time = (n) =>
  n
    ? new Intl.DateTimeFormat('en-AU', {
        timeZone: 'Australia/Sydney',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      }).format(new Date(n))
    : '';
export function allocation(d) {
  return [
    d.niaz
      ? d.niaz.scope === 'event'
        ? 'Niaz: ' + d.niaz.title + ' / ' + d.niaz.date
        : 'General Niaz'
      : '',
    d.khums ? d.khums.marja + ' / ' + d.khums.type : '',
    d.fitra ? 'Fitra: ' + d.fitra.category : ''
  ]
    .filter(Boolean)
    .join('; ');
}
export function filterDescription(f) {
  return [
    ['Search', f.search || 'All donors'],
    ['Received from', f.from || 'Any date'],
    ['Received to', f.to || 'Any date'],
    ['Fund', f.fund || 'All funds'],
    ['Arrangement', f.recurringMode || 'All arrangements'],
    ['Payment status', f.status || 'All statuses']
  ];
}
export function totals(rows) {
  return rows.reduce(
    (t, r) => {
      t.count++;
      if (r.status === 'paid') {
        t.paidCount++;
        t.paid += r.amount;
      } else t.unpaid += r.amount;
      if (r.recurring) t.recurringCount++;
      return t;
    },
    { count: 0, paidCount: 0, paid: 0, unpaid: 0, recurringCount: 0 }
  );
}
export async function collectExport(
  api,
  filters,
  { asOf = Date.now(), cancelled = () => false, progress = () => {} } = {}
) {
  const rows = [],
    seen = new Set(),
    cursors = new Set();
  let after = '';
  do {
    if (cancelled()) throw Error('Export cancelled.');
    const page = await api(
      'admin?' + new URLSearchParams({ ...filters, asOf: String(asOf), after })
    );
    for (const row of page.items) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        rows.push(row);
      }
    }
    if (rows.length > 20000)
      throw Error(
        'More than 20,000 matching records. Narrow the date range; no partial file was exported.'
      );
    progress(rows.length);
    after = page.next || '';
    if (after && cursors.has(after))
      throw Error('Pagination changed. Please refresh and export again.');
    cursors.add(after);
  } while (after);
  if (cancelled()) throw Error('Export cancelled.');
  return rows;
}
