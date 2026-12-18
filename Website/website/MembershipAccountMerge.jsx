import React, { useCallback, useEffect, useRef, useState } from 'react';

const STATUS = {
  waiting: 'Waiting for Super Admin',
  approved: 'Merged',
  rejected: 'Rejected',
  returned: 'Sent back to the Secretary',
  withdrawn: 'Withdrawn',
  expired: 'Expired',
  undone: 'Undone'
};
const UNDO = {
  waiting: 'Undo waiting for Super Admin',
  rejected: 'Undo rejected',
  returned: 'Undo could not be done',
  withdrawn: 'Undo withdrawn'
};
const ACTIVITY = {
  'niaz-sponsor': 'Niaz sponsorship',
  'niaz-eoi': 'Niaz expression of interest',
  'sandbox-donation': 'Test donation',
  'event-contact': 'Event or booking',
  'education-enquiry': 'Education enquiry',
  enquiry: 'Enquiry',
  'registration-response': 'Form response',
  'form-insights-respondent': 'Form response',
  'form-insights': 'Form response'
};
const day = (value) =>
  value
    ? new Date(value).toLocaleDateString('en-AU', {
        timeZone: 'Australia/Sydney',
        day: 'numeric',
        month: 'short',
        year: 'numeric'
      })
    : '';
const standing = (value) => (value ? value[0].toUpperCase() + value.slice(1) : 'Not recorded');

export function RecordCard({ record, children }) {
  const a = record.account,
    m = record.membership;
  return (
    <article className="membership-merge-record">
      <h4>
        {record.name}
        {'stays' in record && (
          <span className="membership-badge">
            {record.stays ? 'Record stays' : 'Joins the other record'}
          </span>
        )}
      </h4>
      <dl>
        <dt>Profile</dt>
        <dd>
          {[record.email, record.mobile, record.suburb].filter(Boolean).join(' · ') ||
            'No contact details'}
        </dd>
        <dt>My MWA account</dt>
        <dd>
          {a ? (
            <>
              {[a.email, a.mobile].filter(Boolean).join(' · ')}
              {a.google ? ' (Google sign-in)' : ''}
              <br />
              Last signed in: {a.lastSignIn ? day(a.lastSignIn) : 'never'}
              {'kept' in a && (
                <>
                  <br />
                  <strong>{a.kept ? 'Kept, with no changes' : 'Will be closed'}</strong>
                </>
              )}
            </>
          ) : (
            'None'
          )}
        </dd>
        <dt>Membership</dt>
        <dd>
          {m
            ? `${m.number || 'No number'} · ${standing(m.standing)}${m.joinedOn ? ' · joined ' + day(m.joinedOn) : ''}`
            : 'None'}
        </dd>
        <dt>Linked activities</dt>
        <dd>{record.activity}</dd>
        <dt>Person ID</dt>
        <dd>{record.personId}</dd>
      </dl>
      {children}
    </article>
  );
}

export function Changes({ view }) {
  const other = view.records.find((r) => r.personId === view.otherId),
    stays = view.records.find((r) => r.personId === view.survivorId),
    kept = view.records.find((r) => r.account?.kept),
    closed = view.records.find((r) => r.account && !r.account.kept);
  return (
    <ul>
      <li>
        {other.name}’s second record ({other.personId}) will lead to the record that stays (
        {stays.personId}).
      </li>
      {stays.membership && <li>The membership number, join date and standing do not change.</li>}
      {kept && (
        <li>
          The person keeps signing in with {kept.account.email || kept.account.mobile}. Nothing
          about that sign-in changes.
        </li>
      )}
      {kept && kept.personId !== stays.personId && (
        <li>The record that stays will show the email and mobile of that account.</li>
      )}
      {closed && (
        <li>
          The account {closed.account.email || closed.account.mobile} will be closed and signed out
          everywhere. It is not deleted. Its email and mobile can be added to the kept account by
          the person in My MWA.
        </li>
      )}
      {closed && <li>A short notice goes to the verified email of both accounts.</li>}
      <li>
        {view.activityMoving} linked{' '}
        {view.activityMoving === 1 ? 'activity moves' : 'activities move'} to the record that stays.
      </li>
    </ul>
  );
}

export function MergeRequest({ item, role, enabled, busy, onAct, onUndoCheck }) {
  const [reason, setReason] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [undoing, setUndoing] = useState(null);
  const undo = item.undo,
    undoWaiting = undo?.status === 'waiting',
    deciding = role === 'super-admin' && (item.status === 'waiting' || undoWaiting),
    path = undoWaiting ? 'undo-decide' : 'decide',
    short = reason.trim().length < 12;
  return (
    <li className="membership-review-item">
      <p>
        <strong>{[...new Set(item.view.records.map((r) => r.name))].join(' and ')}</strong>
        <span className="membership-badge">
          {undo && UNDO[undo.status] ? UNDO[undo.status] : STATUS[item.status]}
        </span>
      </p>
      <p>
        Sent by {item.requestedBy} on {day(item.requestedAt)}.
        {item.status === 'waiting' && <> Expires {day(item.expiresAt)}.</>}
        {item.decidedBy && (
          <>
            {' '}
            Decided by {item.decidedBy} on {day(item.decidedAt)}.
          </>
        )}
      </p>
      <p>
        Person identified{' '}
        {item.method === 'in-person' ? 'face to face' : 'using a recorded contact'}. Reason:{' '}
        {item.reason}
      </p>
      {item.decisionReason && <p>Decision note: {item.decisionReason}</p>}
      {undo && (
        <p>
          Undo asked by {undo.requestedBy}: {undo.reason}
          {undo.decisionReason && <> Decision note: {undo.decisionReason}</>}
        </p>
      )}
      <details open={deciding}>
        <summary>Both records and what changes</summary>
        <div className="membership-merge-pair">
          {item.view.records.map((r) => (
            <RecordCard key={r.personId} record={r} />
          ))}
        </div>
        <Changes view={item.view} />
      </details>
      {item.accountPending && role !== 'viewer' && (
        <div className="membership-actions">
          <p role="alert">
            The decision is saved, but the sign-in account still needs updating. Try again now.
          </p>
          <button type="button" disabled={busy} onClick={() => onAct(item, 'finish', {})}>
            Finish the account step
          </button>
        </div>
      )}
      {deciding && (
        <>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(e) => setConfirmed(e.target.checked)}
            />{' '}
            {undoWaiting
              ? 'I have checked this and want to put both records back'
              : 'I have checked both records and what changes'}
          </label>
          <div className="membership-actions">
            <button
              type="button"
              disabled={busy || !enabled || !confirmed}
              onClick={() => onAct(item, path, { decision: 'approve', confirmed: true })}
            >
              {undoWaiting ? 'Approve undo' : 'Approve merge'}
            </button>
          </div>
          <label>
            Reason, if you reject it
            <textarea
              maxLength={1200}
              value={reason}
              disabled={busy}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="membership-actions">
            <button
              type="button"
              disabled={busy || !enabled || short}
              onClick={() => onAct(item, path, { decision: 'reject', reason })}
            >
              Reject
            </button>
          </div>
        </>
      )}
      {role === 'secretary' && (item.status === 'waiting' || undoWaiting) && (
        <div className="membership-actions">
          <button type="button" disabled={busy} onClick={() => onAct(item, 'withdraw', {})}>
            {undoWaiting ? 'Withdraw undo' : 'Withdraw request'}
          </button>
        </div>
      )}
      {role === 'secretary' && item.canUndo && !undoing && (
        <div className="membership-actions">
          <button
            type="button"
            disabled={busy || !enabled}
            onClick={async () => setUndoing((await onUndoCheck(item)) || null)}
          >
            Undo this merge
          </button>
          <span>Possible until {day(item.undoUntil)}</span>
        </div>
      )}
      {undoing && item.canUndo && (
        <section aria-label="Ask to undo">
          <p>
            Both records
            {item.view.both ? ', and the closed account,' : ''} will go back to how they were.
          </p>
          {undoing.newActivity.length > 0 && (
            <>
              <p>Recorded since the merge. These stay with the kept record:</p>
              <ul>
                {undoing.newActivity.map((a, i) => (
                  <li key={i}>
                    {ACTIVITY[a.type] || 'Activity'}
                    {a.recordedAt && <> · {day(a.recordedAt)}</>}
                  </li>
                ))}
              </ul>
            </>
          )}
          <label>
            Why should this be undone?
            <textarea
              maxLength={1200}
              value={reason}
              disabled={busy}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="membership-actions">
            <button
              type="button"
              disabled={busy || short}
              onClick={() => onAct(item, 'undo-request', { reason, confirmed: true })}
            >
              Send undo for approval
            </button>
            <button type="button" disabled={busy} onClick={() => setUndoing(null)}>
              Cancel
            </button>
          </div>
        </section>
      )}
    </li>
  );
}

const EMPTY = {
  method: '',
  contactType: 'email',
  contact: '',
  reason: '',
  checked: false,
  confirmed: false
};
export default function MembershipAccountMerge({ request, initialPair = null }) {
  const [data, setData] = useState(null),
    [personA, setA] = useState(initialPair?.sourceId || ''),
    [personB, setB] = useState(initialPair?.targetId || ''),
    [preview, setPreview] = useState(null),
    [form, setForm] = useState(EMPTY),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const live = useRef(true),
    operation = useRef('');
  const load = useCallback(async () => {
    try {
      const v = await request('/duplicates/accounts');
      if (live.current) setData(v);
    } catch (e) {
      if (live.current) setError(e.message);
    }
  }, [request]);
  useEffect(() => {
    live.current = true;
    load();
    return () => {
      live.current = false;
    };
  }, [load]);
  async function run(fn) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      return await fn();
    } catch (e) {
      if (live.current) setError(e.message);
      return null;
    } finally {
      if (live.current) setBusy(false);
    }
  }
  const pair = { personA: personA.trim(), personB: personB.trim() };
  function reset() {
    setPreview(null);
    setForm(EMPTY);
    setError('');
    setNotice('');
  }
  async function check(keepPersonId) {
    const v = await run(() =>
      request('/duplicates/accounts/preview', { ...pair, ...(keepPersonId && { keepPersonId }) })
    );
    if (!v) return;
    operation.current = crypto.randomUUID();
    setForm(EMPTY);
    setPreview(v);
  }
  async function send() {
    const v = await run(() =>
      request('/duplicates/accounts/request', {
        ...pair,
        keepPersonId: preview.keepPersonId,
        reviewToken: preview.reviewToken,
        operationId: operation.current,
        identityChecked: form.checked,
        method: form.method,
        ...(form.method === 'existing-contact' && {
          contactType: form.contactType,
          contact: form.contact
        }),
        reason: form.reason,
        confirmed: form.confirmed
      })
    );
    if (!v) return;
    reset();
    setNotice('Sent to the Super Admin for approval. Nothing has changed yet.');
    load();
  }
  async function act(item, action, value) {
    const v = await run(() =>
      request('/duplicates/accounts/' + action, {
        requestId: item.requestId,
        revision: item.revision,
        ...value
      })
    );
    if (v)
      setNotice(
        v.reason && /returned$/.test(v.status)
          ? 'This could not be approved, so it went back to the Secretary: ' + v.reason
          : v.accountPending
            ? 'Saved, but the sign-in account still needs updating. Use “Finish the account step”.'
            : 'Saved.'
      );
    load();
  }
  const set = (value) => setForm((f) => ({ ...f, ...value })),
    role = data?.role,
    complete =
      form.checked &&
      form.confirmed &&
      form.reason.trim().length >= 12 &&
      (form.method === 'in-person' || (form.method === 'existing-contact' && form.contact.trim()));
  return (
    <section
      className="membership-follow-up membership-review"
      aria-label="Duplicates with an account or membership"
    >
      <h2>Duplicates with an account or membership</h2>
      <p>
        Use this when one person has two records and at least one has a My MWA account or a
        membership. The Membership Secretary prepares it and a Super Admin approves it. Nothing
        changes before then.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p>Loading merge requests…</p>}
      {data && !data.enabled && <p>This is switched off. Records can be checked but not merged.</p>}
      {role === 'secretary' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            check();
          }}
        >
          <div className="membership-fields">
            <label>
              First person ID
              <input
                required
                maxLength={128}
                disabled={busy}
                value={personA}
                onChange={(e) => {
                  reset();
                  setA(e.target.value);
                }}
              />
            </label>
            <label>
              Second person ID
              <input
                required
                maxLength={128}
                disabled={busy}
                value={personB}
                onChange={(e) => {
                  reset();
                  setB(e.target.value);
                }}
              />
            </label>
          </div>
          <button disabled={busy}>Check both records</button>
        </form>
      )}
      {preview && (
        <section aria-label="Both records">
          <h3>
            {preview.choose ? 'Which account does the person want to keep?' : 'Check the merge'}
          </h3>
          {preview.choose && (
            <p>
              Ask the person. They must have signed in to the account they keep in the last 30 days.
            </p>
          )}
          <div className="membership-merge-pair">
            {preview.records.map((r) => (
              <RecordCard key={r.personId} record={r}>
                {(preview.choose || (preview.both && !r.account.kept)) && (
                  <button type="button" disabled={busy} onClick={() => check(r.personId)}>
                    Keep this account
                  </button>
                )}
              </RecordCard>
            ))}
          </div>
          {!preview.choose && (
            <>
              <h3>What will change</h3>
              <Changes view={preview} />
              <div className="membership-fields">
                <label>
                  How did you identify the person?
                  <select
                    value={form.method}
                    disabled={busy}
                    onChange={(e) => set({ method: e.target.value })}
                  >
                    <option value="">Choose one</option>
                    <option value="in-person">Face to face</option>
                    <option value="existing-contact">Using a contact already recorded</option>
                  </select>
                </label>
                {form.method === 'existing-contact' && (
                  <>
                    <label>
                      Contact type
                      <select
                        value={form.contactType}
                        disabled={busy}
                        onChange={(e) => set({ contactType: e.target.value })}
                      >
                        <option value="email">Email</option>
                        <option value="mobile">Mobile</option>
                      </select>
                    </label>
                    <label>
                      Contact used (not one of the account being kept)
                      <input
                        maxLength={254}
                        value={form.contact}
                        disabled={busy}
                        onChange={(e) => set({ contact: e.target.value })}
                      />
                    </label>
                  </>
                )}
              </div>
              <label>
                Reason and what you checked
                <textarea
                  minLength={12}
                  maxLength={1200}
                  value={form.reason}
                  disabled={busy}
                  onChange={(e) => set({ reason: e.target.value })}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={form.checked}
                  disabled={busy}
                  onChange={(e) => set({ checked: e.target.checked })}
                />{' '}
                I confirmed that both records are the same person
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={form.confirmed}
                  disabled={busy}
                  onChange={(e) => set({ confirmed: e.target.checked })}
                />{' '}
                I have checked what will change
              </label>
              <div className="membership-actions">
                <button
                  type="button"
                  disabled={busy || !preview.enabled || !complete}
                  onClick={send}
                >
                  Send for approval
                </button>
                <button type="button" disabled={busy} onClick={reset}>
                  Cancel
                </button>
              </div>
            </>
          )}
        </section>
      )}
      {data && (
        <>
          <h3>Merge requests</h3>
          {data.items.length === 0 ? (
            <p>There are no merge requests.</p>
          ) : (
            <ul className="membership-review-list">
              {data.items.map((item) => (
                <MergeRequest
                  key={item.requestId + ':' + item.revision}
                  item={item}
                  role={role}
                  enabled={data.enabled}
                  busy={busy}
                  onAct={act}
                  onUndoCheck={(i) =>
                    run(() =>
                      request('/duplicates/accounts/undo-preview', {
                        requestId: i.requestId,
                        revision: i.revision
                      })
                    )
                  }
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
