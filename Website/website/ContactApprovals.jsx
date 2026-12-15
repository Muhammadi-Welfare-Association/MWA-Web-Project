import React, { useState } from 'react';
export const TYPES = {
  'account-claim': 'New account matches a record',
  'membership-claim': 'Existing membership claim',
  'email-link': 'Email belongs to another record',
  'mobile-link': 'Mobile belongs to another record',
  'native-contact-conflict': 'Mobile used by another account',
  'contact-waiver': 'Change a contact without the 7-day wait',
  'contact-recovery': 'Recover an account (lost phone and email)'
};
export const isApproval = (row) => ['contact-waiver', 'contact-recovery'].includes(row.type);
const when = (value) =>
  new Intl.DateTimeFormat('en-AU', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Australia/Sydney'
  }).format(new Date(value));
export function PersonSearch({ request, label, onChoose }) {
  const [q, setQ] = useState(''),
    [people, setPeople] = useState(null),
    [error, setError] = useState('');
  async function search(event) {
    event.preventDefault();
    setError('');
    try {
      const data = await request('/people?q=' + encodeURIComponent(q.trim()));
      setPeople(data.items.filter((p) => !p.mergedInto));
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <form onSubmit={search}>
      <label>
        {label}
        <input
          required
          maxLength={160}
          placeholder="Name, email or mobile"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </label>
      <button>Search</button>
      {error && <p role="alert">{error}</p>}
      {people && !people.length && <p>No one found.</p>}
      {people?.length > 0 && (
        <ul>
          {people.map((p) => (
            <li key={p.personId}>
              <button type="button" onClick={() => onChoose(p)}>
                {[p.profile.firstName, p.profile.lastName].join(' ')} ·{' '}
                {p.profile.email || 'no email'} · {p.profile.mobile || 'no mobile'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
/** The server decides who may act; `office` only chooses which controls are worth showing. */
export default function ContactApprovals({ request, office, items, onChange }) {
  const [person, setPerson] = useState(null),
    [kind, setKind] = useState('email'),
    [checked, setChecked] = useState(false),
    [notes, setNotes] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [issued, setIssued] = useState(null),
    secretary = office === 'secretary',
    approver = ['president', 'treasurer'].includes(office);
  async function act(fn) {
    setBusy(true);
    setError('');
    setIssued(null);
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const submit = (event) => {
    event.preventDefault();
    act(async () => {
      const recover = kind === 'recover',
        result = await request('/contact-approval/request', {
          personId: person.personId,
          kind: recover ? 'recover' : 'waive',
          ...(recover ? {} : { field: kind }),
          identityChecked: checked,
          notes
        });
      onChange(result.reviewId, {
        status: result.status,
        type: recover ? 'contact-recovery' : 'contact-waiver',
        field: recover ? 'email' : kind,
        name: [person.profile.firstName, person.profile.lastName].join(' '),
        notes,
        expiresAt: Date.now() + 24 * 60 * 60000
      });
      setPerson(null);
      setChecked(false);
      setNotes('');
    });
  };
  const decide = (row, action) =>
    act(async () => {
      const result = await request('/contact-approval/decision', { reviewId: row.id, action });
      onChange(row.id, { status: result.status, expiresAt: Date.now() + 24 * 60 * 60000 });
    });
  const issue = (row) =>
    act(async () =>
      setIssued({
        name: row.name,
        ...(await request('/contact-approval/code', { reviewId: row.id }))
      })
    );
  const current = items.filter(
    (row) => ['awaiting-approval', 'approved'].includes(row.status) && row.expiresAt > Date.now()
  );
  return (
    <section aria-label="Contact approvals">
      <h3>Contact approvals</h3>
      <p>
        The Secretary identifies the person face to face, then the President or Treasurer approves.
        Each request and each approval lasts 24 hours.
      </p>
      {error && <p role="alert">{error}</p>}
      {issued && (
        <div role="status">
          <p>
            Recovery code for {issued.name}:{' '}
            <strong style={{ whiteSpace: 'nowrap' }}>{issued.code}</strong>
          </p>
          <p>
            Hand it over in person now. It is shown only once, works once and expires{' '}
            {when(issued.expiresAt)}. They enter it under My MWA, Having trouble signing in.
          </p>
        </div>
      )}
      {!current.length && <p>No open contact approvals.</p>}
      <ul>
        {current.map((row) => (
          <li key={row.id}>
            <p>
              <strong>{row.name}</strong>: {TYPES[row.type]}
              {row.type === 'contact-waiver' && ` (${row.field})`}.{' '}
              {row.status === 'approved' ? 'Approved' : 'Waiting for a second officer'}, until{' '}
              {when(row.expiresAt)}.
            </p>
            <p>Secretary&apos;s check: {row.notes}</p>
            <div className="membership-actions">
              {approver && row.status === 'awaiting-approval' && (
                <>
                  <button type="button" disabled={busy} onClick={() => decide(row, 'approve')}>
                    Approve
                  </button>
                  <button type="button" disabled={busy} onClick={() => decide(row, 'decline')}>
                    Decline
                  </button>
                </>
              )}
              {secretary && row.status === 'approved' && row.type === 'contact-recovery' && (
                <button type="button" disabled={busy} onClick={() => issue(row)}>
                  Show a one-time recovery code
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {secretary && (
        <details>
          <summary>New request</summary>
          <PersonSearch request={request} label="Find the person" onChoose={setPerson} />
          {person && (
            <form onSubmit={submit}>
              <p>
                For {[person.profile.firstName, person.profile.lastName].join(' ')} ·{' '}
                {person.profile.email || 'no email'} · {person.profile.mobile || 'no mobile'}
              </p>
              <label>
                What do they need?
                <select value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="email">Change email without the 7-day wait</option>
                  <option value="mobile">Change mobile without the 7-day wait</option>
                  <option value="recover">Recover the account: lost phone and email</option>
                </select>
              </label>
              <label>
                How you checked their identity (no document numbers)
                <textarea
                  required
                  minLength={12}
                  maxLength={1200}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </label>
              <label>
                <span>
                  <input
                    type="checkbox"
                    required
                    checked={checked}
                    onChange={(e) => setChecked(e.target.checked)}
                  />{' '}
                  I identified this person face to face.
                </span>
              </label>
              <button disabled={busy || !checked || notes.trim().length < 12}>
                Ask for a second officer&apos;s approval
              </button>
            </form>
          )}
        </details>
      )}
    </section>
  );
}
