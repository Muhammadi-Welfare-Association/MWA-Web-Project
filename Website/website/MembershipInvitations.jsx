import React, { useEffect, useRef, useState } from 'react';
import { CallForm, day } from './MembershipFeeFollowUp.jsx';
const RESULTS = {
    spoke: 'Spoke to them',
    'no-answer': 'No answer',
    'will-register': 'Will register',
    declined: 'Does not want to use My MWA',
    'wrong-number': 'Wrong number',
    'do-not-call': 'Asked not to be called'
  },
  EMAIL = {
    'no-email': 'No email on record',
    'shared-email': 'Email is also on another person’s record',
    undeliverable: 'Last email could not be delivered',
    'identity-review-required': 'Identity needs review'
  },
  MOBILE = {
    'no-mobile': 'No mobile on record',
    'shared-mobile': 'Mobile is also on another person’s record'
  },
  STATE = {
    ready: 'Not invited yet',
    sending: 'Email waiting to go',
    invited: 'Invited',
    'reminder-due': 'Reminder due',
    'no-response': 'No response',
    'cannot-email': 'Cannot be emailed',
    declined: 'Does not want My MWA',
    joined: 'Connected to My MWA'
  },
  people = (n) => n + (n === 1 ? ' person' : ' people');
export function Send({ kind, items, limit, busy, onSend }) {
  const [chosen, setChosen] = useState([]),
    [checked, setChecked] = useState(false),
    pilot = kind === 'pilot',
    going = pilot ? items.filter((i) => chosen.includes(i.membershipId)) : items.slice(0, limit);
  function choose(id, on) {
    // A different group needs a fresh confirmation.
    setChecked(false);
    setChosen((old) => (on ? [...old, id] : old.filter((x) => x !== id)));
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSend(
          kind,
          going.map((i) => i.membershipId)
        );
      }}
    >
      {pilot ? (
        <fieldset disabled={busy}>
          <legend>Choose about 10 people for the pilot ({limit} at most)</legend>
          <div className="membership-invite-names">
            {items.map((i) => (
              <label key={i.membershipId}>
                <span>
                  <input
                    type="checkbox"
                    checked={chosen.includes(i.membershipId)}
                    disabled={chosen.length >= limit && !chosen.includes(i.membershipId)}
                    onChange={(e) => choose(i.membershipId, e.target.checked)}
                  />{' '}
                  {i.name} · {i.membershipNumber}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <details>
          <summary>See who will be emailed</summary>
          <ul>
            {going.map((i) => (
              <li key={i.membershipId}>
                {i.name} · {i.membershipNumber}
              </li>
            ))}
          </ul>
        </details>
      )}
      {going.length > 0 && (
        <>
          <label>
            <span>
              <input
                type="checkbox"
                required
                checked={checked}
                disabled={busy}
                onChange={(e) => setChecked(e.target.checked)}
              />{' '}
              I checked the list. Email {people(going.length)}.
            </span>
          </label>
          <div className="membership-actions">
            <button disabled={busy || !checked}>
              {kind === 'reminder' ? 'Send reminder to ' : 'Send invitation to '}
              {people(going.length)}
            </button>
          </div>
        </>
      )}
    </form>
  );
}
export default function MembershipInvitations({ request }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [open, setOpen] = useState(''),
    [reload, setReload] = useState(0),
    epoch = useRef(0),
    retry = useRef(null);
  useEffect(() => {
    const n = ++epoch.current,
      abort = new AbortController();
    request('/invitations', null, abort.signal)
      .then((v) => {
        if (n === epoch.current) setData(v);
      })
      .catch((e) => {
        if (n === epoch.current && e.name !== 'AbortError') {
          setData(null);
          setError(e.message);
        }
      });
    return () => {
      epoch.current++;
      abort.abort();
    };
  }, [request, reload]);
  async function save(path, value, message) {
    // The same answer sent again after a lost connection is recorded once.
    const key = JSON.stringify([path, value]),
      n = epoch.current;
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await request(path, { ...value, requestId: retry.current.id });
      retry.current = null;
      if (n !== epoch.current) return;
      setNotice(message);
      setOpen('');
      setReload((v) => v + 1);
    } catch (e) {
      if (n === epoch.current) setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const send = (kind, membershipIds) =>
      save(
        '/invitations/send',
        { kind, membershipIds, count: membershipIds.length, confirmed: true },
        `Confirmed for ${people(membershipIds.length)}. The emails will go out in small groups.`
      ),
    items = data?.items || [],
    is = (state) => items.filter((i) => i.state === state),
    outside = items.filter((i) => i.state !== 'joined'),
    issues = outside.filter((i) => i.emailIssue || i.mobileIssue || i.sameName),
    phone = items.filter((i) => i.phone),
    ready = is('ready'),
    due = is('reminder-due'),
    uncertain = outside.filter((i) => i.uncertain),
    sendable = data?.enabled && data.canSend;
  return (
    <section className="membership-follow-up" aria-label="Invitations to My MWA">
      <h2>Invitations to My MWA</h2>
      <p>
        Invite existing members to register and connect their membership. Nothing is emailed until
        the Secretary or President confirms who will receive it.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p>Checking the member list…</p>}
      {data && (
        <>
          {!data.enabled && (
            <p>Sending is not switched on yet. You can check the list in the meantime.</p>
          )}
          {!data.canSend && (
            <p>You can view this page. Only the Secretary or President can send invitations.</p>
          )}
          <h3>Progress</h3>
          <ul>
            <li>Current members: {items.length}</li>
            {Object.entries(STATE).map(([state, label]) => (
              <li key={state}>
                {label}: {is(state).length}
              </li>
            ))}
          </ul>
          <h3>1. Check the list ({issues.length} to check)</h3>
          <p>
            Correct what you can before inviting anyone. Members who cannot be emailed are left out
            and go on the phone list. Members with a missing or shared mobile, or the same name as
            another member, can still be invited, but the Secretary may need to connect them.
          </p>
          {!issues.length ? (
            <p>Nothing to check.</p>
          ) : (
            <div className="membership-table">
              <table>
                <caption>Members to check</caption>
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Email</th>
                    <th>Mobile</th>
                    <th>Name</th>
                  </tr>
                </thead>
                <tbody>
                  {issues.map((i) => (
                    <tr key={i.membershipId}>
                      <td>
                        {i.name}
                        <small> {i.membershipNumber}</small>
                      </td>
                      <td>{EMAIL[i.emailIssue] || 'OK'}</td>
                      <td>{MOBILE[i.mobileIssue] || 'OK'}</td>
                      <td>{i.sameName ? 'Another member has this name' : 'OK'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h3>
            2. {data.pilotDone ? 'Invite everyone else' : 'Invite a pilot group'} ({ready.length}{' '}
            not invited yet)
          </h3>
          {!ready.length && <p>Nobody is waiting for an invitation.</p>}
          {ready.length > 0 && sendable && (
            <Send
              key={'invite' + reload}
              kind={data.pilotDone ? 'invite' : 'pilot'}
              items={ready}
              limit={data.pilotDone ? data.sendLimit : data.pilotLimit}
              busy={busy}
              onSend={send}
            />
          )}
          <h3>3. Reminders ({due.length} due)</h3>
          <p>
            Up to two reminders, two weeks apart, only for members who have not connected their
            membership.
          </p>
          {due.length > 0 && sendable && (
            <Send
              key={'reminder' + reload}
              kind="reminder"
              items={due}
              limit={data.sendLimit}
              busy={busy}
              onSend={send}
            />
          )}
          {uncertain.length > 0 && (
            <p role="note">
              Not certain an email was sent to: {uncertain.map((i) => i.name).join(', ')}. Check the
              sent mail. It will not be sent again automatically.
            </p>
          )}
          <h3>4. Phone list ({phone.length})</h3>
          <p>
            Members who cannot be emailed, or who have not connected two weeks after the second
            reminder. Never ask for a password, verification code or card details by phone. Confirm
            who the person is before changing their record.
          </p>
          {!phone.length && <p>Nobody needs a phone call.</p>}
          {phone.map((i) => (
            <article key={i.membershipId}>
              <h4>
                {i.name} · {i.membershipNumber}
              </h4>
              <p>
                <span className="membership-badge">{STATE[i.state]}</span>{' '}
                {i.emailIssue && EMAIL[i.emailIssue] + '.'}
              </p>
              <p>
                {i.mobile ? (
                  <a href={'tel:' + i.mobile.replace(/[^\d+]/g, '')}>{i.mobile}</a>
                ) : (
                  'No phone number on record'
                )}
              </p>
              {i.calls.length > 0 && (
                <ul aria-label={'Calls to ' + i.name}>
                  {i.calls.map((c, n) => (
                    <li key={n}>
                      {day(c.calledOn)}: {RESULTS[c.result]}
                    </li>
                  ))}
                </ul>
              )}
              {data.canCall &&
                (open === i.membershipId ? (
                  <CallForm
                    results={RESULTS}
                    today={data.today}
                    busy={busy}
                    onSave={(value) =>
                      save(
                        '/invitations/call',
                        { membershipId: i.membershipId, ...value },
                        'Call recorded.'
                      )
                    }
                    onCancel={() => setOpen('')}
                  />
                ) : (
                  <button type="button" disabled={busy} onClick={() => setOpen(i.membershipId)}>
                    Record a call
                  </button>
                ))}
            </article>
          ))}
        </>
      )}
    </section>
  );
}
