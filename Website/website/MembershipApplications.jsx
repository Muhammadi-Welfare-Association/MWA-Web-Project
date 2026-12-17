import React, { useEffect, useRef, useState } from 'react';
export function ApplicantForm({ form, privacy }) {
  if (!form) return <p>This application was submitted before the full online form existed.</p>;
  const { address } = form,
    years = [form.previousFromYear, form.previousToYear].map((y) => y || 'unknown').join(' to '),
    rows = [
      ['Address', `${address.street}, ${address.suburb} ${address.state} ${address.postcode}`],
      ['Home phone', form.homePhone || 'Not given'],
      ['Alternate email', form.alternateEmail || 'Not given'],
      ['Age when applying', form.age],
      ['Living in NSW since', form.nswResidentSince],
      [
        'Previous MWA member',
        form.previousMember ? `Yes, ${years}. Reason it lapsed: ${form.lapseReason}` : 'No'
      ],
      [
        'Expelled in the last 10 years',
        form.expelled ? `Yes. Reason: ${form.expulsionReason}` : 'No'
      ],
      [
        'Other organisations',
        form.organisations
          .map((o) => [o.name, o.membershipNumber, o.joined, o.period].filter(Boolean).join(', '))
          .join('; ') || 'None listed'
      ],
      ['Declarations', `All ${form.declarations.length} confirmed`],
      ['Signed', `${form.signedName}, ${form.signedDate}`],
      [
        'Privacy notice',
        privacy
          ? `Version ${privacy.version} accepted ${new Date(privacy.acceptedAt).toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney' })}`
          : 'Not recorded'
      ]
    ];
  return (
    <>
      {(form.previousMember || form.expelled) && (
        <p className="membership-application-flag">
          <strong>Check before the EC decision:</strong>{' '}
          {[
            form.expelled && 'the applicant reports an expulsion',
            form.previousMember && 'the applicant reports earlier MWA membership'
          ]
            .filter(Boolean)
            .join(', and ')}
          .
        </p>
      )}
      <details>
        <summary>Application form answers</summary>
        <dl className="membership-application-answers">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </>
  );
}
export function SecretaryMeeting({ app, busy, onSave, canVerify }) {
  const [action, setAction] = useState('record');
  if (!app.meetingRequired && !app.secretaryMeeting)
    return (
      <p>
        No in-person meeting is needed: the applicant named two existing members. A meeting becomes
        required if either referee is refused, removed or replaced.
      </p>
    );
  return (
    <section>
      <h4>In-person meeting</h4>
      <p>
        {app.inPersonReviewComplete
          ? `Recorded meeting: ${app.secretaryMeeting.meetingDate} · ${app.secretaryMeeting.recordedAuthority} ${app.secretaryMeeting.recordedBy}`
          : 'A personal meeting at MWA is required because the applicant does not have two accepted referees. Meet the applicant before arranging or verifying referees.'}
      </p>
      {canVerify &&
        !['approved', 'approved_pending_payment', 'rejected', 'withdrawn'].includes(app.state) && (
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
                <option value="invalidate">
                  Invalidate meeting evidence / require a new review
                </option>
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
                    <input type="checkbox" name="attested" required /> I met this applicant
                    personally at MWA and got to know them before arranging their referees.
                  </span>
                </label>
              </>
            )}
            <label>
              Meeting or correction notes
              <textarea name="notes" required maxLength={1200} />
            </label>
            <p>
              Record a short meeting summary, without sensitive personal details or identity
              document numbers.
            </p>
            <button disabled={busy}>
              {action === 'record' ? 'Record in-person meeting' : 'Invalidate meeting evidence'}
            </button>
          </form>
        )}
    </section>
  );
}
export function RefereeReview({ app, referral: r, busy, request, onSave, canVerify }) {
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
        (app.inPersonReviewComplete || !app.meetingRequired) &&
        !['approved', 'approved_pending_payment', 'rejected', 'withdrawn'].includes(app.state) && (
          <>
            {error && <p role="alert">{error}</p>}
            {app.inPersonReviewComplete && (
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
            )}
            {!app.inPersonReviewComplete && (
              <p>
                If you refuse or remove this referee, an in-person meeting is required before the
                application can continue, even if you verify the same referee later.
              </p>
            )}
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
const EMAILS = {
    received: 'Application received',
    referee: 'Referee could not be confirmed',
    contact: 'Missed call about referees',
    approved: 'Approved and ready to pay',
    rejected: 'Not approved',
    withdrawn: 'Withdrawal confirmed'
  },
  EMAIL_REASONS = {
    'application-moved-on': 'the application had already moved on',
    'application-missing': 'the application was not found',
    'fee-review-required': 'the fee needs review for the new year',
    'switched-off': 'this email is switched off in Notifications',
    'identity-review-required': 'the applicant’s account needs review',
    'verified-account-required': 'the applicant’s sign-in email needs review',
    'no-email': 'there is no verified email',
    undeliverable: 'the email was returned'
  },
  // These mean nothing is wrong, so the applicant does not need a call.
  NO_ACTION = ['application-moved-on', 'switched-off'];
const day = (at) =>
  new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeZone: 'Australia/Sydney' }).format(
    new Date(at)
  );
export function RefereesNeeded({ app, busy, canVerify, emailsOn, onSave }) {
  const [asking, setAsking] = useState(false);
  if (!app.refereesNeeded) return null;
  const emailed = (app.emails || []).some(
    (e) => e.kind === 'contact' && day(e.at) === day(Date.now())
  );
  return (
    <section aria-label="Referees needed">
      <p>
        <strong>{app.refereesNeeded > 1 ? 'Needs 2 referees' : 'Needs 1 more referee'}</strong>
        {app.submittedAt && ` · Applied ${day(app.submittedAt)}`}
      </p>
      {canVerify &&
        (emailed ? (
          <p>An email about a missed call was requested today.</p>
        ) : !emailsOn ? (
          <p>Emails are switched off, so please keep trying by phone.</p>
        ) : asking ? (
          <>
            <p>
              This emails {app.name || 'the applicant'} to say MWA tried to call, and asks them to
              reply with a good time or come to the centre.
            </p>
            <div className="membership-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  onSave('/application/contact-email', { applicationId: app.applicationId })
                }
              >
                Send email
              </button>
              <button type="button" disabled={busy} onClick={() => setAsking(false)}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <button type="button" disabled={busy} onClick={() => setAsking(true)}>
            No answer? Send an email
          </button>
        ))}
    </section>
  );
}
export function ApplicantEmails({ emails }) {
  if (!emails?.length) return null;
  return (
    <section>
      <h4>Emails to the applicant</h4>
      <ul>
        {emails.map((e) => (
          <li key={e.kind + e.at}>
            {EMAILS[e.kind] || 'Application update'}:{' '}
            {e.state === 'sent' ? (
              `sent ${day(e.at)}`
            ) : e.state === 'waiting' ? (
              'waiting to be sent'
            ) : e.state === 'attention' ? (
              <strong>
                may not have been sent. Check the MWA mailbox, or phone the applicant.
              </strong>
            ) : NO_ACTION.includes(e.reason) ? (
              `not sent, because ${EMAIL_REASONS[e.reason]}`
            ) : (
              <strong>
                not delivered, because {EMAIL_REASONS[e.reason] || 'it needs review'}. Please phone
                the applicant.
              </strong>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
export function EcDecision({ app, busy, onSave }) {
  const [decision, setDecision] = useState('');
  if (['approved', 'approved_pending_payment', 'rejected', 'withdrawn'].includes(app.state))
    return null;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        onSave('/application/decision', {
          applicationId: app.applicationId,
          revision: app.revision,
          decision,
          membershipNumber: fields.get('number') || '',
          ecResolutionDate: fields.get('ecResolutionDate'),
          ecResolutionReference: fields.get('ecResolutionReference'),
          reason: fields.get('reason')
        });
      }}
    >
      <h4>Executive Committee decision</h4>
      <p>
        The Executive Committee approves or rejects each application. Record its resolution here;
        this form does not replace it.
      </p>
      <div className="membership-fields">
        <label>
          EC decision
          <select required value={decision} onChange={(e) => setDecision(e.target.value)}>
            <option value="" disabled>
              Select the EC decision
            </option>
            <option value="reject">Rejected by the EC</option>
            <option value="approve" disabled={app.state !== 'ready_for_approval'}>
              Approved by the EC (needs two verified referees)
            </option>
          </select>
        </label>
        <label>
          EC resolution date
          <input name="ecResolutionDate" type="date" required />
        </label>
        <label>
          EC resolution reference
          <input
            name="ecResolutionReference"
            required
            maxLength={120}
            placeholder="For example, EC minutes item 4"
          />
        </label>
        {decision === 'approve' && (
          <label>
            Membership number
            <input name="number" required maxLength={80} />
          </label>
        )}
        <label>
          Internal note (not shown to the applicant)
          <input name="reason" required maxLength={1200} />
        </label>
      </div>
      <p>
        Approval reserves the membership record and amount due on the existing person/account.
        Activation and member benefits wait for verified payment.
      </p>
      <button disabled={busy}>Record EC decision</button>
    </form>
  );
}
export default function MembershipApplications({ request, session }) {
  const [items, setItems] = useState([]),
    [next, setNext] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [reload, setReload] = useState(0),
    [show, setShow] = useState(''),
    [emailsOn, setEmailsOn] = useState(false),
    [secretaryAllowed, setSecretaryAllowed] = useState(false);
  const active = useRef(true),
    epoch = useRef(0),
    canAdmin = session.canAccess('membership-admin'),
    canVerify = canAdmin && secretaryAllowed;
  useEffect(() => {
    active.current = true;
    const stamp = ++epoch.current;
    setBusy(true);
    setItems([]);
    setSecretaryAllowed(false);
    setError('');
    request('/applications' + (show ? '?show=' + show : ''))
      .then((data) => {
        if (active.current && stamp === epoch.current) {
          setItems(data.items);
          setEmailsOn(data.emailsOn === true);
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
  }, [session.user?.uid, canAdmin, reload, show]);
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
        Check that both named referees are existing eligible members. When both are verified, the
        application goes to the Executive Committee. An in-person meeting is required only when the
        applicant does not have two accepted referees.
      </p>
      <p>
        Only the Secretary, President, Treasurer or Super Admin can record meetings, verify referees
        and record the Executive Committee decision. Officers also need Membership Admin access.
      </p>
      <label>
        Show
        <select value={show} disabled={busy} onChange={(e) => setShow(e.target.value)}>
          <option value="">All applications</option>
          <option value="needs-referees">Needs referees, longest waiting first</option>
        </select>
      </label>
      <button type="button" disabled={busy} onClick={() => setReload((n) => n + 1)}>
        Refresh applications
      </button>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Working…</p>}
      {!busy && !error && !items.length && (
        <p>{show ? 'Nobody needs referees at the moment.' : 'No applications yet.'}</p>
      )}
      {items.map((app) => (
        <article key={app.applicationId + ':' + app.revision} className="membership-application">
          <h3>{app.name}</h3>
          <p>
            {app.state === 'withdrawn'
              ? 'Withdrawn by the applicant'
              : app.state.replaceAll('_', ' ')}{' '}
            · {app.applicationId}
          </p>
          {app.withdrawnAt && (
            <p>
              Withdrawn {day(app.withdrawnAt)}
              {canAdmin && app.withdrawalReason ? ` · Reason: ${app.withdrawalReason}` : ''}
            </p>
          )}
          {app.earlier?.length > 0 && (
            <p>
              Earlier applications:{' '}
              {app.earlier
                .map(
                  (e) =>
                    (e.state === 'withdrawn'
                      ? 'withdrawn'
                      : e.state === 'rejected'
                        ? 'not approved'
                        : e.state.replaceAll('_', ' ')) + (e.at ? ' ' + day(e.at) : '')
                )
                .join('; ')}
            </p>
          )}
          {canAdmin && (
            <p>
              {app.email}{' '}
              {app.mobile && <a href={'tel:' + app.mobile.replace(/[^+\d]/g, '')}>{app.mobile}</a>}
            </p>
          )}
          <RefereesNeeded
            app={app}
            busy={busy}
            canVerify={canVerify}
            emailsOn={emailsOn}
            onSave={save}
          />
          {canAdmin && <ApplicantForm form={app.applicationForm} privacy={app.privacy} />}
          <ApplicantEmails emails={app.emails} />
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
          {canVerify && <EcDecision app={app} busy={busy} onSave={save} />}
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
