import React, { useEffect, useRef, useState } from 'react';
const money = (c) =>
    new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(c / 100),
  when = (value) =>
    new Intl.DateTimeFormat('en-AU', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'Australia/Sydney'
    }).format(new Date(value));
const TARGET = { first: 'First payment', renewal: 'Annual fee', return: 'Returning member' },
  OUTCOME = { accept: 'Accept the payment', returned: 'The money went back' },
  HELP = {
    accept:
      'Stripe and the member’s record are checked again. It counts only if everything matches.',
    returned: 'Only after Stripe confirms a full refund or a lost dispute. The fee becomes unpaid.'
  },
  REASON = {
    'provider-evidence-mismatch': 'Stripe’s details do not match the fee that was due.',
    'refunded-or-disputed': 'Stripe shows a refund or a dispute.',
    'test-payment-cannot-activate-here': 'A test payment was used where it is not allowed.',
    'test-payment-cannot-verify-here': 'A test payment was used where it is not allowed.',
    'activation-evidence-needs-review': 'The member’s record did not match the payment.',
    'renewal-evidence-needs-review': 'The member’s record did not match the payment.',
    'dues-evidence-needs-review': 'The fees owed did not match the payment.'
  };
function ReasonForm({ label, button, busy, onSave, onCancel, children }) {
  const [reason, setReason] = useState('');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(reason);
      }}
    >
      {children}
      <label>
        {label}
        <textarea
          required
          maxLength={1200}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <p>Do not write card or bank details.</p>
      <div className="membership-actions">
        <button disabled={busy}>{button}</button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
export function Hold({ item, canPropose, canDecide, busy, open, setOpen, send }) {
  const [outcome, setOutcome] = useState(''),
    p = item.proposal,
    mode = open.startsWith(item.holdId + ':') ? open.split(':')[1] : '',
    start = (next, label) => (
      <button type="button" disabled={busy} onClick={() => setOpen(item.holdId + ':' + next)}>
        {label}
      </button>
    ),
    close = () => setOpen('');
  return (
    <article>
      <h4>
        {item.name || 'Name not available'}
        {item.membershipNumber && ' · ' + item.membershipNumber}
      </h4>
      <p>
        {item.test && <strong>Test payment. </strong>}
        {TARGET[item.target]}
        {item.amountCents !== null && ', ' + money(item.amountCents)}
        {item.since && '. On hold since ' + when(item.since)}.
      </p>
      <p>
        <strong>Why:</strong> {REASON[item.reason] || 'This payment needs review.'} {item.detail}
      </p>
      <p>
        {item.counted
          ? 'This payment was already counted.'
          : 'This payment has not been counted yet.'}
      </p>
      {item.latestNote && (
        <p>
          <strong>Latest note:</strong> {item.latestNote.text} ({item.latestNote.name},{' '}
          {when(item.latestNote.at)})
        </p>
      )}
      {p && (
        <p>
          <span className="membership-badge">Waiting for approval</span> {p.name} proposed “
          {OUTCOME[p.outcome]}” on {when(p.at)}: {p.reason}
        </p>
      )}
      {mode === 'propose' && (
        <ReasonForm
          label="What did you check?"
          button="Send for approval"
          busy={busy}
          onCancel={close}
          onSave={(reason) =>
            send('hold-propose', { holdId: item.holdId, outcome, reason }, 'Sent for approval.')
          }
        >
          <fieldset>
            <legend>What should happen?</legend>
            {Object.entries(OUTCOME).map(([id, label]) => (
              <label key={id}>
                <input
                  type="radio"
                  name={'outcome-' + item.holdId}
                  required
                  checked={outcome === id}
                  onChange={() => setOutcome(id)}
                />
                <span>
                  <strong>{label}.</strong> {HELP[id]}
                </span>
              </label>
            ))}
          </fieldset>
        </ReasonForm>
      )}
      {mode === 'note' && (
        <ReasonForm
          label="Why is it staying on hold?"
          button="Save note"
          busy={busy}
          onCancel={close}
          onSave={(reason) => send('hold-note', { holdId: item.holdId, reason }, 'Note saved.')}
        />
      )}
      {p && ['approve', 'refuse'].includes(mode) && (
        <ReasonForm
          key={mode}
          label={mode === 'approve' ? 'Why do you approve?' : 'Why do you not approve?'}
          button={mode === 'approve' ? 'Approve: ' + OUTCOME[p.outcome] : 'Do not approve'}
          busy={busy}
          onCancel={close}
          onSave={(reason) =>
            send(
              'hold-decide',
              { holdId: item.holdId, proposalId: p.proposalId, decision: mode, reason },
              mode === 'approve' ? 'Approved.' : 'Not approved. The payment stays on hold.'
            )
          }
        >
          {mode === 'approve' && <p>{HELP[p.outcome]}</p>}
        </ReasonForm>
      )}
      {!mode && (canPropose || canDecide) && (
        <div className="membership-actions">
          {canPropose && start('propose', p ? 'Change proposal' : 'Propose what to do')}
          {canDecide && p && start('approve', 'Approve')}
          {canDecide && p && start('refuse', 'Do not approve')}
          {start('note', 'Keep on hold with a note')}
        </div>
      )}
    </article>
  );
}
export default function MembershipPaymentHolds({ request }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [open, setOpen] = useState(''),
    [reload, setReload] = useState(0),
    epoch = useRef(0);
  useEffect(() => {
    const n = ++epoch.current,
      abort = new AbortController();
    request('/payments/holds', null, abort.signal)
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
  async function send(action, value, message) {
    const n = epoch.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await request('/payments/' + action, value);
      if (n !== epoch.current) return;
      if (result?.stillHeld) setError('Still on hold. What needs fixing: ' + result.reason);
      else setNotice(message);
      setOpen('');
      setReload((v) => v + 1);
    } catch (e) {
      if (n === epoch.current) setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const shared = { busy, open, setOpen, send };
  return (
    <section className="membership-follow-up" aria-label="Payments on hold">
      <h2>Payments on hold</h2>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p>Loading payments on hold…</p>}
      {data && (
        <>
          <p>
            Card payments that could not be confirmed. The Treasurer proposes what to do, then the
            President or Secretary approves. A payment that does not match cannot be forced through.
          </p>
          {!data.canPropose && !data.canDecide && <p>You can view this page but not change it.</p>}
          <h3>On hold ({data.items.length})</h3>
          {!data.items.length && <p>No payments are on hold.</p>}
          {data.items.map((item) => (
            <Hold
              key={item.holdId}
              item={item}
              canPropose={data.canPropose}
              canDecide={data.canDecide}
              {...shared}
            />
          ))}
          <h3>Money returned: please phone ({data.returned.length})</h3>
          <p>No email is sent. The Secretary phones to explain and to ask how they want to pay.</p>
          {!data.returned.length && <p>Nobody needs a phone call.</p>}
          {data.returned.map((r) => (
            <article key={r.holdId}>
              <h4>
                {r.name || 'Name not available'}
                {r.membershipNumber && ' · ' + r.membershipNumber}
              </h4>
              <p>
                {TARGET[r.target]}. Returned {when(r.decidedAt)}.
                {r.phonedAt && ' Phoned ' + when(r.phonedAt) + '; still unpaid.'}
              </p>
              <p>
                {r.mobile ? (
                  <a href={'tel:' + r.mobile.replace(/[^\d+]/g, '')}>{r.mobile}</a>
                ) : (
                  'No phone number on record'
                )}
              </p>
              {open === r.holdId + ':end' ? (
                <ReasonForm
                  label="Why should this membership end?"
                  button="Let the membership end"
                  busy={busy}
                  onCancel={() => setOpen('')}
                  onSave={(reason) =>
                    send(
                      'hold-end',
                      { holdId: r.holdId, reason },
                      'Recorded. The membership ends at the next daily check unless it is paid.'
                    )
                  }
                />
              ) : (
                data.canDecide && (
                  <div className="membership-actions">
                    {!r.phonedAt && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => send('hold-phoned', { holdId: r.holdId }, 'Call recorded.')}
                      >
                        I have phoned them
                      </button>
                    )}
                    {r.canEnd && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setOpen(r.holdId + ':end')}
                      >
                        Let the membership end
                      </button>
                    )}
                  </div>
                )
              )}
            </article>
          ))}
        </>
      )}
    </section>
  );
}
