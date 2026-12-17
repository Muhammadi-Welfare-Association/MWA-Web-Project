import React, { useState } from 'react';
const STATUS = {
    active: 'Active',
    'active-fee-due': 'Active, fee due (July)',
    suspended: 'Suspended',
    lapsed: 'Lapsed',
    'review-required': 'Needs review'
  },
  FLAG = {
    'paid-april-to-june': 'Paid April to June: check which year it was for',
    'details-differ': 'Details differ between old records: latest used',
    'email-left-off': 'Shared email kept by another person',
    'mobile-left-off': 'Shared mobile kept by another person'
  },
  MATCH = { name: 'name', email: 'email', mobile: 'mobile' },
  day = (value) =>
    value
      ? new Date(value + 'T00:00:00Z').toLocaleDateString('en-AU', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          timeZone: 'UTC'
        })
      : 'Not given';
function Correct({ person, busy, onSave }) {
  const [open, setOpen] = useState(false),
    [form, setForm] = useState({ kind: 'date', lastFeePaid: '', status: '', reason: '' });
  if (!open)
    return (
      <button type="button" disabled={busy} onClick={() => setOpen(true)}>
        Correct
      </button>
    );
  return (
    <form
      className="membership-follow-up-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          personKey: person.key,
          reason: form.reason,
          ...(form.kind === 'date' ? { lastFeePaid: form.lastFeePaid } : { status: form.status })
        }).then((ok) => ok && setOpen(false));
      }}
    >
      <label>
        Change
        <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
          <option value="date">Last fee paid date</option>
          <option value="status">Status</option>
        </select>
      </label>
      {form.kind === 'date' ? (
        <label>
          Last fee paid date (blank if unknown)
          <input
            type="date"
            value={form.lastFeePaid}
            onChange={(e) => setForm({ ...form, lastFeePaid: e.target.value })}
          />
        </label>
      ) : (
        <label>
          Status
          <select
            required
            value={form.status}
            onChange={(e) => setForm({ ...form, status: e.target.value })}
          >
            <option value="">Choose one</option>
            {Object.entries(STATUS).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Reason (recorded)
        <input
          required
          minLength={5}
          maxLength={500}
          value={form.reason}
          onChange={(e) => setForm({ ...form, reason: e.target.value })}
        />
      </label>
      <button disabled={busy}>Save correction</button>
      <button type="button" disabled={busy} onClick={() => setOpen(false)}>
        Cancel
      </button>
    </form>
  );
}
/** Old member records grouped into people (#260): decide conflicts, correct, confirm numbers. */
export default function MembershipImportPeople({ job, request, onChanged }) {
  const plan = job.preview,
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [confirm, setConfirm] = useState(false);
  async function run(path, body) {
    setBusy(true);
    setError('');
    try {
      await request(path, { jobId: job.jobId, ...body });
      await onChanged();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const c = plan.counts;
  return (
    <section aria-label="Old member records">
      <h4>Old member records</h4>
      <p>
        {c.rows} rows make {c.people} people. {c.merged} people have more than one old record.{' '}
        {c.undecided} of {c.conflicts} conflicts still need a decision. {c.shared} shared contacts
        still need an owner. {c.errors} rows have problems.
      </p>
      {error && <p role="alert">{error}</p>}
      {plan.errors.length > 0 && (
        <>
          <h5>Rows to fix in the spreadsheet, then upload again</h5>
          <ul>
            {plan.errors.map((e) => (
              <li key={e.worksheetRow}>
                Row {e.worksheetRow}
                {e.oldId ? ` (${e.oldId})` : ''}: {e.issues.join(' ')}
              </li>
            ))}
          </ul>
        </>
      )}
      {plan.conflicts.length > 0 && (
        <>
          <h5>Possible same person</h5>
          <p>
            These old records share some details but not all three of name, email and mobile. Decide
            whether each pair is the same person.
          </p>
          <ul className="membership-import-conflicts">
            {plan.conflicts.map((x) => (
              <li key={x.id}>
                Old IDs {x.oldIds.join(' and ')}: same{' '}
                {x.matches.map((m) => MATCH[m]).join(' and ')}.{' '}
                {x.decision ? (
                  <strong>
                    {x.decision === 'merge' ? 'Same person' : 'Different people'}
                    {x.decidedBy && ` (${x.decidedBy.name})`}.{' '}
                  </strong>
                ) : (
                  <strong>Not decided. </strong>
                )}
                {!plan.finalised && (
                  <>
                    <button
                      type="button"
                      disabled={busy || x.decision === 'merge'}
                      onClick={() =>
                        run('/import-staging/people-decide', {
                          conflictId: x.id,
                          decision: 'merge'
                        })
                      }
                    >
                      Same person: merge
                    </button>{' '}
                    <button
                      type="button"
                      disabled={busy || x.decision === 'separate'}
                      onClick={() =>
                        run('/import-staging/people-decide', {
                          conflictId: x.id,
                          decision: 'separate'
                        })
                      }
                    >
                      Different people: keep separate
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {plan.shared.length > 0 && (
        <>
          <h5>Shared email or mobile</h5>
          <p>
            Two people cannot share a sign-in email or mobile. Choose who keeps each one; the others
            are imported without it and can add their own later.
          </p>
          <ul className="membership-import-conflicts">
            {plan.shared.map((x) => (
              <li key={x.id}>
                {x.field === 'email' ? 'Email' : 'Mobile'} {x.value}:{' '}
                {x.people.map((p) => (
                  <React.Fragment key={p.oldId}>
                    <button
                      type="button"
                      disabled={busy || !!plan.finalised || x.keeper === p.oldId}
                      aria-pressed={x.keeper === p.oldId}
                      onClick={() =>
                        run('/import-staging/people-keep', { sharedId: x.id, keeper: p.oldId })
                      }
                    >
                      {x.keeper === p.oldId ? 'Kept by ' : 'Give to '}
                      {p.name} ({p.oldId})
                    </button>{' '}
                  </React.Fragment>
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="membership-table">
        <table>
          <caption>People in numbering order (first joined first)</caption>
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Name</th>
              <th scope="col">Old IDs</th>
              <th scope="col">First joined</th>
              <th scope="col">Last fee paid</th>
              <th scope="col">Status</th>
              <th scope="col">To check</th>
              {!plan.finalised && <th scope="col">Correct</th>}
            </tr>
          </thead>
          <tbody>
            {plan.people.map((p, i) => (
              <tr key={p.key}>
                <td>{i + 1}</td>
                <td>
                  {p.firstName} {p.lastName}
                </td>
                <td>{p.legacyIds.join(', ')}</td>
                <td>{day(p.firstJoined)}</td>
                <td>{day(p.lastFeePaid)}</td>
                <td>
                  {STATUS[p.status]}
                  {p.corrected && ` (corrected: ${p.corrected.reason})`}
                </td>
                <td>{p.flags.map((f) => FLAG[f]).join('; ') || '—'}</td>
                {!plan.finalised && (
                  <td>
                    <Correct
                      person={p}
                      busy={busy}
                      onSave={(body) => run('/import-staging/people-correct', body)}
                    />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {plan.finalised ? (
        <p role="status">
          Member numbers {plan.finalised.first} to {plan.finalised.last} were confirmed by{' '}
          {plan.finalised.byName}. Import the people below.
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run('/import-staging/people-confirm', { confirmed: true, count: plan.people.length });
          }}
        >
          <label>
            <input
              type="checkbox"
              checked={confirm}
              disabled={!plan.ready}
              onChange={(e) => setConfirm(e.target.checked)}
            />{' '}
            I have checked these {plan.people.length} people. Give them the next{' '}
            {plan.people.length} member numbers in this order. Numbers cannot be changed or reused.
          </label>
          <button disabled={busy || !plan.ready || !confirm}>Confirm member numbers</button>
          {!plan.ready && (
            <p>
              Fix every row problem, decide every conflict and give each shared contact an owner
              first.
            </p>
          )}
        </form>
      )}
    </section>
  );
}
