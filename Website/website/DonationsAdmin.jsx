import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import { collectExport } from './donation-export-model.mjs';
import { auth } from '@calendar/firebase/firebase.js';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
const funds = [
  'General Donation',
  '313 Contribution',
  'Niaz Contribution',
  'Youth Fund',
  'Khums Contribution',
  'Donation for MWA School',
  'Fitra'
];
const initial = { search: '', from: '', to: '', fund: '', recurringMode: '', status: '' };
const money = (n) => (n / 100).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' });
const label = (s) => (s === 'canceled' ? 'Cancelled' : s?.replaceAll('_', ' ') || 'Pending');
export default function DonationsAdmin() {
  const session = useAuth(),
    allowed = session.isAdmin && session.canAccess('donations');
  const [items, setItems] = useState([]),
    [next, setNext] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [selected, setSelected] = useState(null),
    [draft, setDraft] = useState(initial),
    [filters, setFilters] = useState(initial),
    [pages, setPages] = useState(['']),
    [notice, setNotice] = useState('');
  const [exporting, setExporting] = useState(false);
  const exportStop = useRef(false);
  const dialog = useRef(null),
    request = useRef(0);
  const cursor = pages.at(-1);
  async function api(path, options = {}) {
    const user = auth.currentUser;
    if (!user) throw Error('Sign in again.');
    const response = await fetch('/api/donations/' + path, {
      ...options,
      headers: {
        Authorization: 'Bearer ' + (await user.getIdToken()),
        'Content-Type': 'application/json'
      }
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Request failed.');
    return data;
  }
  async function load() {
    const version = ++request.current;
    setBusy(true);
    setError('');
    setItems([]);
    setNext(null);
    try {
      const params = new URLSearchParams({ ...filters, after: cursor });
      const d = await api('admin?' + params);
      if (version !== request.current || !auth.currentUser) return;
      setItems(d.items);
      setNext(d.next);
    } catch (e) {
      if (version === request.current) setError(e.message);
    } finally {
      if (version === request.current) setBusy(false);
    }
  }
  useEffect(() => {
    if (allowed) load();
    else {
      request.current++;
      exportStop.current = true;
      setItems([]);
      setSelected(null);
    }
    return () => {
      request.current++;
    };
  }, [allowed, session.user?.uid, filters, cursor]);
  useEffect(() => {
    if (selected && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [selected]);
  async function cancel() {
    if (!selected || !allowed) return;
    setBusy(true);
    setError('');
    try {
      await api('admin-cancel', {
        method: 'POST',
        body: JSON.stringify({ id: selected.id, confirm: true })
      });
      setSelected(null);
      setNotice('Recurring donation cancelled. A confirmation email will follow.');
      await load();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  async function exportData(format) {
    const userId = auth.currentUser?.uid;
    if (!allowed || !userId) return;
    setExporting(true);
    setBusy(true);
    setError('');
    exportStop.current = false;
    const asOf = Date.now(),
      active = { ...filters };
    const cancelled = () => exportStop.current || auth.currentUser?.uid !== userId;
    try {
      const rows = await collectExport(api, active, {
        asOf,
        cancelled,
        progress: (n) => setNotice('Preparing export: ' + n + ' matching records…')
      });
      const report = await import('./donation-exports.mjs');
      const blob = await (format === 'xlsx' ? report.excelReport : report.pdfReport)(
        rows,
        active,
        asOf,
        report.exportColour(),
        {
          cancelled,
          progress: (page, total) => setNotice('Preparing PDF page ' + page + ' of ' + total + '…')
        }
      );
      if (cancelled()) throw Error('Export cancelled.');
      await api('admin-export', {
        method: 'POST',
        body: JSON.stringify({ format, count: rows.length })
      });
      if (cancelled()) throw Error('Export cancelled.');
      report.downloadReport(blob, format, asOf);
      setNotice(format.toUpperCase() + ' download prepared: ' + rows.length + ' matching records.');
    } catch (e) {
      setError(e.message);
      setNotice('');
    } finally {
      setExporting(false);
      setBusy(false);
    }
  }
  if (session.loading) return <p>Checking your admin access…</p>;
  if (!allowed)
    return (
      <section className="admin-console">
        <AdminBackButton />
        <h1>Donation Administration</h1>
        <p>Your account does not have access to this module.</p>
      </section>
    );
  const field = (key, value) => setDraft((d) => ({ ...d, [key]: value }));
  return (
    <section className="admin-console donations-admin">
      <AdminBackButton />
      <div className="eyebrow">MWA · SANDBOX</div>
      <h1>Donation Administration</h1>
      <p>
        Find donations using an email, mobile number, name prefix or donation reference. Combine
        with date and fund filters. No real money moves.
      </p>
      <form
        className="donation-filters"
        onSubmit={(e) => {
          e.preventDefault();
          setSelected(null);
          setPages(['']);
          setFilters({ ...draft });
        }}
      >
        <label className="donation-search">
          Find donor or reference
          <input
            value={draft.search}
            onChange={(e) => field('search', e.target.value)}
            placeholder="Email, mobile, name or MWA reference"
            maxLength="254"
          />
        </label>
        <label>
          Received from
          <input
            type="date"
            value={draft.from}
            onChange={(e) => field('from', e.target.value)}
            max={draft.to || undefined}
          />
        </label>
        <label>
          Received to
          <input
            type="date"
            value={draft.to}
            onChange={(e) => field('to', e.target.value)}
            min={draft.from || undefined}
          />
        </label>
        <label>
          Donation type
          <select value={draft.fund} onChange={(e) => field('fund', e.target.value)}>
            <option value="">All funds</option>
            {funds.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
        <label>
          Arrangement
          <select
            value={draft.recurringMode}
            onChange={(e) => field('recurringMode', e.target.value)}
          >
            <option value="">All donations</option>
            <option value="once">One-off only</option>
            <option value="recurring">Includes recurring</option>
          </select>
        </label>
        <label>
          Payment / setup status
          <select value={draft.status} onChange={(e) => field('status', e.target.value)}>
            <option value="">All statuses</option>
            <option value="paid">Paid</option>
            <option value="awaiting_payment">Awaiting payment</option>
            <option value="expired">Expired</option>
            <option value="awaiting_setup">Awaiting authorisation</option>
            <option value="setup_authorised">Authorised / processing</option>
            <option value="setup_complete">Recurring setup complete</option>
            <option value="setup_needs_attention">Setup needs attention</option>
          </select>
        </label>
        <div className="donation-filter-actions mwa-module-menu">
          <button type="submit" className="btn" disabled={busy}>
            Search
          </button>
          <button
            type="button"
            className="btn alt"
            disabled={busy}
            onClick={() => {
              setDraft(initial);
              setFilters({ ...initial });
              setPages(['']);
            }}
          >
            Clear
          </button>
          <button
            type="button"
            className="btn alt"
            disabled={busy}
            onClick={() => {
              setDraft({ ...filters });
            }}
          >
            Cancel
          </button>
          <button type="button" className="btn alt" disabled={busy} onClick={load}>
            Refresh
          </button>
        </div>
      </form>
      <p className="tiny">
        Email and mobile searches use the complete value; Australian 04 and +61 formats match. Names
        match from the beginning. Received date is when the donation checkout was submitted
        (Sydney). Contact details are clues, not proof of identity: verify multiple details before
        cancelling. Older records may lack name/mobile.
      </p>
      {notice && <p role="status">{notice}</p>}
      {error && !selected && <p role="alert">{error}</p>}
      <div className="donation-export-actions mwa-module-menu">
        <button
          type="button"
          className="btn"
          disabled={busy || JSON.stringify(draft) !== JSON.stringify(filters)}
          onClick={() => exportData('xlsx')}
        >
          Export Excel
        </button>
        <button
          type="button"
          className="btn alt"
          disabled={busy || JSON.stringify(draft) !== JSON.stringify(filters)}
          onClick={() => exportData('pdf')}
        >
          Export PDF
        </button>
        {exporting && (
          <button
            type="button"
            className="btn alt"
            onClick={() => {
              exportStop.current = true;
              setNotice('Cancelling export…');
            }}
          >
            Cancel export
          </button>
        )}
        <p className="tiny">
          Exports include all matching pages. Apply changed filters with Search first. Confirmed
          one-off totals exclude recurring collections, refunds, fees and payouts. Up to 20,000
          records per export; narrow dates for larger reports.
        </p>
      </div>
      <div className="donation-table-wrap" tabIndex="0" aria-label="Donation records">
        <table className="donation-table">
          <thead>
            <tr>
              <th>Received / reference</th>
              <th>Donor</th>
              <th>Notes</th>
              <th>Fund / allocation</th>
              <th>One-off</th>
              <th>Recurring</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {items.map((d) => (
              <tr key={d.id}>
                <td>
                  {new Date(d.createdAt).toLocaleDateString('en-AU', {
                    timeZone: 'Australia/Sydney'
                  })}
                  <details>
                    <summary>Donation reference</summary>
                    <small>{d.reference}</small>
                  </details>
                </td>
                <td>
                  <strong>{d.name || 'Name not recorded'}</strong>
                  <small>{d.email}</small>
                  <small>{d.mobile || 'Mobile not recorded'}</small>
                  {d.originalEmail && d.originalEmail !== d.email && (
                    <small>Original: {d.originalEmail}</small>
                  )}
                </td>
                <td className="donation-note-cell">
                  {d.notes ? (
                    <>
                      <p>{d.notes.length > 160 ? d.notes.slice(0, 160) + '…' : d.notes}</p>
                      {d.notes.length > 160 && (
                        <details>
                          <summary>Read full note</summary>
                          <p>{d.notes}</p>
                        </details>
                      )}
                    </>
                  ) : (
                    <span className="tiny">No note provided</span>
                  )}
                </td>
                <td>
                  {d.fund}
                  {d.donationMode === 'recurring_only' && <small>Recurring only</small>}
                  {d.niaz && (
                    <small>
                      {d.niaz.scope === 'event'
                        ? d.niaz.title + ' · ' + d.niaz.date
                        : 'General Niaz'}
                    </small>
                  )}
                  {d.khums && (
                    <small>
                      {d.khums.marja}
                      <br />
                      {d.khums.type}
                    </small>
                  )}
                  {d.fitra && <small>Fitra: {d.fitra.category}</small>}
                </td>
                <td>
                  {d.donationMode === 'recurring_only' ? 'Not requested' : money(d.amount)}
                  <small>{label(d.status)}</small>
                </td>
                <td>
                  {d.recurring ? (
                    <>
                      {money(d.recurring.amount)} {d.recurring.frequency}
                      <small>From {d.recurring.firstDate}</small>
                      <small>{label(d.recurringStatus)}</small>
                    </>
                  ) : (
                    'One-off only'
                  )}
                </td>
                <td>
                  {d.canCancel ? (
                    <button
                      type="button"
                      className="btn alt"
                      disabled={busy}
                      onClick={() => {
                        setError('');
                        setSelected(d);
                      }}
                    >
                      Cancel recurring
                    </button>
                  ) : (
                    <span>{d.recurring ? 'No active cancellation action' : '—'}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {busy && <p role="status">Loading…</p>}
      {!busy && !items.length && <p>No donations match these filters.</p>}
      <div className="donation-pagination">
        <button
          type="button"
          className="btn alt"
          disabled={busy || pages.length === 1}
          onClick={() => setPages((p) => p.slice(0, -1))}
        >
          Previous
        </button>
        <span>Page {pages.length} · up to 50 records</span>
        <button
          type="button"
          className="btn alt"
          disabled={busy || !next}
          onClick={() => setPages((p) => [...p, next])}
        >
          Next
        </button>
      </div>
      {selected && (
        <dialog
          ref={dialog}
          className="donation-result-dialog"
          aria-labelledby="admin-cancel-title"
          onCancel={(e) => {
            e.preventDefault();
            if (!busy) setSelected(null);
          }}
        >
          <h2 id="admin-cancel-title">Cancel recurring donation?</h2>
          <p>
            <strong>{selected.name || 'Name not recorded'}</strong>
            <br />
            {selected.email}
            <br />
            {selected.mobile}
          </p>
          <p>
            {selected.fund} · {money(selected.recurring.amount)} {selected.recurring.frequency}
          </p>
          <details>
            <summary>Donation reference</summary>
            <p className="tiny">{selected.reference}</p>
          </details>
          <p>
            Verify this is the correct donor and arrangement. This stops future instalments and does
            not refund or reverse completed or in-progress payments.
          </p>
          {error && <p role="alert">{error}</p>}
          <div className="donation-result-actions">
            <button type="button" className="btn" disabled={busy} onClick={cancel}>
              {busy ? 'Cancelling…' : 'Confirm cancellation'}
            </button>
            <button
              type="button"
              className="btn alt"
              disabled={busy}
              onClick={() => setSelected(null)}
            >
              Keep recurring donation
            </button>
          </div>
        </dialog>
      )}
    </section>
  );
}
