import React, { useRef, useState } from 'react';
import { savePdf } from './save-pdf.js';
// Profile sections shown under a member in the register (B3). Dates and outcomes only.
const CHANGE = {
    'approved-awaiting-fee': 'Approved by the Executive Committee, joining fee due',
    joined: 'Joined (joining fee paid)',
    renewed: 'Yearly fee paid',
    returned: 'Returned as a member',
    'suspension-lifted': 'Suspension lifted after payment',
    'fee-cleared': 'Fee cleared',
    imported: 'Added from old records',
    'honorary-awarded': 'Made an Honorary Member',
    'merged-payment': 'Yearly fee counted from a merged duplicate membership',
    approved: 'Membership approved',
    suspended: 'Suspended',
    ceased: 'Membership ended',
    'fee-paid': 'Yearly fee payment received',
    'fee-part-paid': 'Part payment received',
    'fee-issued': 'Yearly fee issued',
    'late-fee-waived': 'Late fee waived',
    'contact-corrected': 'Details corrected by an officer',
    'email-changed': 'Sign-in email changed',
    updated: 'Membership record updated'
  },
  EMAIL = {
    receipt: 'Receipt',
    'receipt-payer': 'Receipt (payer copy)',
    reminder: 'Fee reminder',
    'standing-suspended': 'Membership suspended',
    'standing-ended': 'Membership ended',
    invitation: 'Invitation to My MWA'
  },
  OUTCOME = {
    sent: 'sent',
    waiting: 'waiting to send',
    'not-sent': 'not sent',
    attention: 'needs checking',
    retry: 'waiting to send',
    failed: 'failed',
    spoke: 'spoke',
    'no-answer': 'no answer',
    'will-pay': 'will pay',
    'wrong-number': 'wrong number',
    'do-not-call': 'asked not to be called'
  },
  FIELD = { email: 'email', mobile: 'mobile', firstName: 'name', lastName: 'name' },
  money = (c) =>
    new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(c / 100),
  day = (value) =>
    value
      ? new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeZone: 'UTC' }).format(
          new Date(value.slice(0, 10) + 'T00:00:00Z')
        )
      : 'Date not recorded',
  emailLabel = (k) =>
    EMAIL[k] ||
    (k.startsWith('application-') ? 'Application update (' + k.slice(12) + ')' : 'Email'),
  fields = (list) => [...new Set((list || []).map((f) => FIELD[f] || 'details'))].join(', ');
function Joining({ j }) {
  return (
    <>
      <h3>Joining</h3>
      {j.imported ? (
        <p>Added from old records{j.importedJoinDate && `, joined ${day(j.importedJoinDate)}`}.</p>
      ) : (
        <dl className="membership-application-answers">
          <div>
            <dt>Applied</dt>
            <dd>{j.applicationDate ? day(j.applicationDate) : 'Not recorded'}</dd>
          </div>
          <div>
            <dt>Referees</dt>
            <dd>{j.referees.join(', ') || 'Not recorded'}</dd>
          </div>
          <div>
            <dt>Executive Committee decision</dt>
            <dd>
              {j.ecDate ? day(j.ecDate) : 'Not recorded'}
              {j.ecReference && `, reference ${j.ecReference}`}
            </dd>
          </div>
        </dl>
      )}
    </>
  );
}
export function Receipts({ item, request, save = savePdf }) {
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  async function download(receiptId) {
    setBusy(receiptId);
    setError('');
    try {
      save(
        await request('/memberships/receipt-pdf', { membershipId: item.membershipId, receiptId })
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }
  return (
    <>
      <h3>Receipts</h3>
      {error && <p role="alert">{error}</p>}
      {!item.receipts.length ? (
        <p>No receipts.</p>
      ) : (
        <ul>
          {item.receipts.map((r) => (
            <li key={r.receiptId}>
              {r.number}, {day(r.paidOn)}, {money(r.amountCents)}
              {!r.valid && ' (cancelled)'}
              {r.test && ' (test)'}{' '}
              <button type="button" disabled={!!busy} onClick={() => download(r.receiptId)}>
                {busy === r.receiptId ? 'Preparing…' : 'Download PDF'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
function Notes({ item, request, onAdded }) {
  const [text, setText] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    requestId = useRef(null);
  async function add(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    requestId.current ||= crypto.randomUUID();
    try {
      await request('/memberships/notes', {
        membershipId: item.membershipId,
        text,
        requestId: requestId.current
      });
      requestId.current = null;
      setText('');
      await onAdded();
    } catch (e2) {
      setError(e2.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h3>Notes</h3>
      {!item.notes.length && <p>No notes.</p>}
      {item.notes.length > 0 && (
        <ul className="membership-notes">
          {item.notes.map((n) => (
            <li key={n.noteId}>
              <p>{n.text}</p>
              <small>
                {n.byName}, {day(n.at)}
              </small>
            </li>
          ))}
        </ul>
      )}
      {item.canWriteNotes && (
        <form onSubmit={add}>
          <label>
            Add a note
            <textarea
              required
              maxLength={1000}
              rows={3}
              value={text}
              onChange={(e) => {
                requestId.current = null;
                setText(e.target.value);
              }}
            />
          </label>
          <p className="membership-hint">
            Notes are not shared with the member, but the member could ask to see them under privacy
            law, so keep them factual. Notes cannot be changed or deleted.
          </p>
          {error && <p role="alert">{error}</p>}
          <button disabled={busy || !text.trim()}>{busy ? 'Saving…' : 'Save note'}</button>
        </form>
      )}
    </>
  );
}
export default function MembershipMemberProfile({ item, request, onChanged, save = savePdf }) {
  return (
    <div className="membership-member-profile">
      {item.joining && <Joining j={item.joining} />}
      {item.receipts && <Receipts item={item} request={request} save={save} />}
      <h3>Contact history</h3>
      {!item.emails.length && !item.calls.length && <p>No emails or calls recorded.</p>}
      {item.emails.length > 0 && (
        <ul>
          {item.emails.map((e, n) => (
            <li key={n}>
              {day(e.on)}: {emailLabel(e.kind)}
              {e.reference && ` ${e.reference}`}, {OUTCOME[e.outcome] || e.outcome}
            </li>
          ))}
        </ul>
      )}
      {item.calls.length > 0 && (
        <ul>
          {item.calls.map((c, n) => (
            <li key={n}>
              {day(c.on)}: {c.kind === 'fee' ? 'Fee call' : 'Invitation call'},{' '}
              {OUTCOME[c.outcome] || c.outcome}
            </li>
          ))}
        </ul>
      )}
      <h3>Changes</h3>
      {!item.timeline.length ? (
        <p>No changes recorded.</p>
      ) : (
        <ol className="membership-timeline">
          {item.timeline.map((t, n) => (
            <li key={n}>
              {day(t.on)}: {CHANGE[t.kind] || CHANGE.updated}
              {t.fields?.length > 0 && ` (${fields(t.fields)})`}
            </li>
          ))}
        </ol>
      )}
      <Notes item={item} request={request} onAdded={onChanged} />
    </div>
  );
}
