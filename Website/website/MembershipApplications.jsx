import React, { useEffect, useRef, useState } from 'react';
function SecretaryMeeting({ app, busy, onSave, canVerify }) {
  const [action, setAction] = useState('record');
  return (
    <section>
      <h4>Secretary in-person meeting</h4>
      <p>
        {app.inPersonReviewComplete
          ? `Recorded meeting: ${app.secretaryMeeting.meetingDate} · Secretary ${app.secretaryMeeting.recordedBy}`
          : 'The applicant must come to MWA personally. The Secretary must meet and get to know the applicant before organising or verifying referees.'}
      </p>
      {canVerify && !['approved', 'approved_pending_payment', 'rejected'].includes(app.state) && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            onSave('/application/meeting', {
              applicationId: app.applicationId,
              revision: app.revision,
              action,
              meetingDate: f.get('meetingDate'),
              notes: f.get('notes'),
              attested: f.get('attested') === 'on'
            });
          }}
        >
          <p>
            Recording or correcting the meeting resets existing referee verifications. Their
            previous evidence remains in the application history.
          </p>
          <label>
            Meeting action
            <select value={action} onChange={(e) => setAction(e.target.value)}>
              <option value="record">Record completed in-person meeting</option>
              <option value="invalidate">Invalidate meeting evidence / require a new review</option>
            </select>
          </label>
          {action === 'record' && (
            <>
              <label>
                In-person meeting date
                <input
                  name="meetingDate"
                  type="date"
                  required
                  defaultValue={app.secretaryMeeting?.meetingDate || ''}
                />
              </label>
              <label>
                <span>
                  <input type="checkbox" name="attested" required /> I met this applicant personally
                  at MWA and got to know them before arranging their referees.
                </span>
              </label>
            </>
          )}
          <label>
            Meeting or correction notes
            <textarea name="notes" required maxLength={1200} />
          </label>
          <p>
            Record a short meeting summary, without sensitive personal details or identity document
            numbers.
          </p>
          <button disabled={busy}>
            {action === 'record' ? 'Record Secretary meeting' : 'Invalidate meeting evidence'}
          </button>
        </form>
      )}
    </section>
  );
}
function RefereeReview({ app, referral: r, busy, request, onSave, canVerify }) {
  const [query, setQuery] = useState(''),
    [results, setResults] = useState([]),
    [error, setError] = useState(''),
    [searching, setSearching] = useState(false),
    [choice, setChoice] = useState({
      membershipId: r.referrerMembershipId || '',
      label: r.referrerNameSnapshot || ''
    }),
    [status, setStatus] = useState(r.referrerMembershipId ? 'pending' : 'assistance_requested');
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function search(e) {
    e.preventDefault();
    setError('');
    setSearching(true);
    setResults([]);
    try {
      const result = await request('/application/referrer-search', {
        applicationId: app.applicationId,
        query
      });
      if (live.current) setResults(result.items);
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setSearching(false);
    }
  }
  return (
    <section>
      <h4>
        Referee {r.slot}: {r.referrerNameSnapshot || 'Not yet entered'}
      </h4>
      {r.referrerMembershipNumber && <p>Membership number: {r.referrerMembershipNumber}</p>}
      <p>Verification: {r.verificationStatus.replaceAll('_', ' ')}</p>
      {canVerify &&
        app.inPersonReviewComplete &&
        !['approved', 'approved_pending_payment', 'rejected'].includes(app.state) && (
          <>
            {error && <p role="alert">{error}</p>}
            <form className="membership-actions" onSubmit={search}>
              <label>
                Find referee {r.slot} by name or membership number
                <input
                  required
                  minLength={3}
                  maxLength={100}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <button disabled={busy || searching}>Find referee {r.slot}</button>
            </form>
            <ul>
              {results.map((row) => (
                <li key={row.membershipId}>
                  {row.label}{' '}
                  <button
                    type="button"
                    disabled={busy || searching}
                    onClick={() => {
                      setChoice(row);
                      setStatus('pending');
                      setResults([]);
                    }}
                  >
                    Choose for referee {r.slot}
                  </button>
                </li>
              ))}
            </ul>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                onSave('/application/referral', {
                  applicationId: app.applicationId,
                  revision: app.revision,
                  slot: r.slot,
                  referrerMembershipId: choice.membershipId || null,
                  status,
                  notes: f.get('notes'),
                  eligibilityAttested: f.get('attested') === 'on'
                });
              }}
            >
              <p>Selected referee: {choice.label || 'None'}</p>
              <label>
                Review action
                <select value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="pending" disabled={!choice.membershipId}>
                    Save nominee / reset verification
                  </option>
                  <option
                    value="verified"
                    disabled={
                      !choice.membershipId || choice.membershipId !== r.referrerMembershipId
                    }
                  >
                    Verify existing nominee
                  </option>
                  <option value="not_verified" disabled={!choice.membershipId}>
                    Not verified
                  </option>
                  <option value="assistance_requested" disabled={!!choice.membershipId}>
                    Request assistance
                  </option>
                </select>
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setChoice({ membershipId: '', label: '' });
                  setStatus('assistance_requested');
                }}
              >
                Remove selected referee {r.slot}
              </button>
              <label>
                Verification or change notes
                <input name="notes" required maxLength={1200} />
              </label>
              <label>
                <span>
                  <input type="checkbox" name="attested" /> I checked that this referee meets MWA’s
                  constitutional eligibility rules.
                </span>
              </label>
              <button disabled={busy || searching}>Save referee {r.slot} review</button>
            </form>
          </>
        )}
    </section>
  );
}
export default function MembershipApplications({ request, session }) {
  const [items, setItems] = useState([]),
    [next, setNext] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [reload, setReload] = useState(0),
    [secretaryAllowed, setSecretaryAllowed] = useState(false);
  const active = useRef(true),
    epoch = useRef(0),
    canAdmin = session.canAccess('membership-admin'),
    canVerify = canAdmin && secretaryAllowed,
    canApprove = session.canAccess('membership-approval');
  useEffect(() => {
    active.current = true;
    const stamp = ++epoch.current;
    setBusy(true);
    setItems([]);
    setSecretaryAllowed(false);
    setError('');
    request('/applications')
      .then((data) => {
        if (active.current && stamp === epoch.current) {
          setItems(data.items);
          setSecretaryAllowed(data.secretaryActionsAllowed === true);
          setNext(data.next);
        }
      })
      .catch((e) => {
        if (active.current && stamp === epoch.current) setError(e.message);
      })
      .finally(() => {
        if (active.current && stamp === epoch.current) setBusy(false);
      });
    return () => {
      active.current = false;
      epoch.current++;
    };
  }, [session.user?.uid, canAdmin, canApprove, reload]);
  async function save(path, body) {
    const stamp = epoch.current;
    setBusy(true);
    setError('');
    try {
      await request(path, body);
      if (active.current && stamp === epoch.current) setReload((n) => n + 1);
    } catch (e) {
      if (active.current && stamp === epoch.current) {
        setError(e.message);
        if (e.status === 403) setSecretaryAllowed(false);
      }
    } finally {
      if (active.current && stamp === epoch.current) setBusy(false);
    }
  }
  async function more() {
    const stamp = epoch.current;
    setBusy(true);
    try {
      const data = await request('/applications?after=' + encodeURIComponent(next));
      if (active.current && stamp === epoch.current) {
        setSecretaryAllowed(data.secretaryActionsAllowed === true);
        setItems((old) => [...old, ...data.items]);
        setNext(data.next);
      }
    } catch (e) {
      if (active.current && stamp === epoch.current) setError(e.message);
    } finally {
      if (active.current && stamp === epoch.current) setBusy(false);
    }
  }
  return (
    <section>
      <h2>Membership applications</h2>
      <p>
        New applicants must meet the Secretary personally at MWA. The Secretary manually organises,
        enters and verifies two distinct referees. Approval waits until both named referees are
        verified. Final approval is a separate assigned permission and does not establish financial
        eligibility.
      </p>
      <p>
        Meeting and referee changes require the assigned Secretary office or Super Admin. Final
        approval stays separate.
      </p>
      <button type="button" disabled={busy} onClick={() => setReload((n) => n + 1)}>
        Refresh applications
      </button>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Working…</p>}
      {!busy && !items.length && <p>No applications yet.</p>}
      {items.map((app) => (
        <article key={app.applicationId + ':' + app.revision} className="membership-application">
          <h3>{app.name}</h3>
          <p>
            {app.state.replaceAll('_', ' ')} · {app.applicationId}
          </p>
          {canAdmin && (
            <p>
              {app.email} {app.mobile}
            </p>
          )}
          <SecretaryMeeting app={app} busy={busy} onSave={save} canVerify={canVerify} />
          {app.referrals.map((r) => (
            <RefereeReview
              key={r.slot}
              app={app}
              referral={r}
              busy={busy}
              request={request}
              onSave={save}
              canVerify={canVerify}
            />
          ))}
          {canApprove &&
            !['approved', 'approved_pending_payment', 'rejected'].includes(app.state) && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const fields = new FormData(e.currentTarget);
                  save('/application/decision', {
                    applicationId: app.applicationId,
                    revision: app.revision,
                    decision: fields.get('decision'),
                    membershipNumber: fields.get('number'),
                    reason: fields.get('reason')
                  });
                }}
              >
                <h4>Authorised decision</h4>
                <div className="membership-fields">
                  <label>
                    Decision
                    <select name="decision" required defaultValue="">
                      <option value="" disabled>
                        Select a decision
                      </option>
                      <option value="reject">Reject</option>
                      <option
                        value="approve"
                        disabled={app.state !== 'ready_for_approval' || !app.inPersonReviewComplete}
                      >
                        Approve after in-person review and two verified referees
                      </option>
                    </select>
                  </label>
                  <label>
                    Membership number (required for approval)
                    <input name="number" maxLength={80} />
                  </label>
                  <label>
                    Decision reason
                    <input name="reason" required maxLength={1200} />
                  </label>
                </div>
                <p>
                  Approval reserves the membership record and amount due on the existing
                  person/account. Activation and member benefits wait for verified payment.
                </p>
                <button disabled={busy}>Record membership decision</button>
              </form>
            )}
        </article>
      ))}
      {next && (
        <button type="button" disabled={busy} onClick={more}>
          Load more applications
        </button>
      )}
    </section>
  );
}
