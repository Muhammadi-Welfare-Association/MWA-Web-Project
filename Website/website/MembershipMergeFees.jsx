import React, { useCallback, useEffect, useRef, useState } from 'react';

export const money = (cents) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100);
const day = (value) =>
  value
    ? new Date(value.length === 10 ? value + 'T12:00:00Z' : value).toLocaleDateString('en-AU', {
        timeZone: 'Australia/Sydney',
        day: 'numeric',
        month: 'short',
        year: 'numeric'
      })
    : '';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });
const STATUS = {
  waiting: 'Waiting for Super Admin',
  approved: 'Merged',
  rejected: 'Rejected',
  returned: 'Sent back to the Secretary',
  withdrawn: 'Withdrawn',
  expired: 'Expired',
  undone: 'Undone'
};
const CHOICE = { keep: 'MWA keeps it', return: 'Return it to the payer' },
  DECIDED = { keep: 'MWA keeps it', return: 'return it to the payer' };

/** One year paid on the duplicate, in plain words. Shared by every screen that shows a merge. */
export function FeeLine({ line, memberships: m, choice }) {
  return (
    <>
      <strong>{line.year}</strong>: {money(line.paidCents)} was paid on {m.duplicateNumber}
      {line.receipts.length > 0 && ` (receipt ${line.receipts.join(', ')})`}.
      {line.outcome === 'counted' &&
        ` ${money(line.countedCents)} counts once for ${m.keptNumber}, using the same receipt.`}
      {line.outcome === 'recorded' &&
        ` ${m.keptNumber} has no bill for that year, so this stays as history only.`}
      {line.extraCents > 0 && (
        <>
          {' '}
          {line.outcome === 'extra'
            ? `It is not needed for ${m.keptNumber}.`
            : `${money(line.extraCents)} is not needed.`}{' '}
          {choice ? `Treasurer’s decision: ${DECIDED[choice]}.` : 'The Treasurer decides.'}
        </>
      )}
    </>
  );
}

export function FeeRequest({ item, canAct, enabled, busy, onDecide, onReturned }) {
  const [choices, setChoices] = useState({}),
    [note, setNote] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [back, setBack] = useState({ returnedOn: '', reference: '', confirmed: false });
  const m = item.memberships,
    extra = m.lines.filter((l) => l.extraCents > 0),
    todo = item.status === 'waiting' && item.feesStatus === 'waiting',
    short = note.trim().length < 12,
    ready = confirmed && extra.every((l) => choices[l.periodId]) && (!extra.length || !short);
  return (
    <li className="membership-review-item">
      <p>
        <strong>{item.names.join(' and ')}</strong>
        <span className="membership-badge">
          {todo ? 'Waiting for the Treasurer' : STATUS[item.status]}
        </span>
      </p>
      <p>
        {m.duplicateNumber} joins {m.keptNumber}. Sent by {item.requestedBy} on{' '}
        {day(item.requestedAt)}.{item.status === 'waiting' && <> Expires {day(item.expiresAt)}.</>}
      </p>
      <ul>
        {m.lines.map((line) => (
          <li key={line.periodId}>
            <FeeLine line={line} memberships={m} choice={item.choices[line.periodId]} />
          </li>
        ))}
      </ul>
      {m.closedBills.length > 0 && (
        <p>
          Unpaid bills on {m.duplicateNumber} will be closed: {m.closedBills.join(', ')}.
        </p>
      )}
      {item.note && <p>Treasurer’s note: {item.note}</p>}
      {item.returned && (
        <p>
          Extra payment returned on {day(item.returned.returnedOn)}, reference{' '}
          {item.returned.reference}.
        </p>
      )}
      {todo && canAct && (
        <>
          {extra.map((line) => (
            <label key={line.periodId}>
              Extra {money(line.extraCents)} for {line.year}
              <select
                value={choices[line.periodId] || ''}
                disabled={busy}
                onChange={(e) => setChoices((c) => ({ ...c, [line.periodId]: e.target.value }))}
              >
                <option value="">Choose one</option>
                {Object.entries(CHOICE).map(([id, text]) => (
                  <option key={id} value={id}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label>
            {extra.length ? 'Why, or what is wrong' : 'Note (needed only to send it back)'}
            <textarea
              maxLength={1200}
              value={note}
              disabled={busy}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(e) => setConfirmed(e.target.checked)}
            />{' '}
            I checked these payments against MWA’s records
          </label>
          <div className="membership-actions">
            <button
              type="button"
              disabled={busy || !enabled || !ready}
              onClick={() =>
                onDecide(item, { decision: 'confirm', confirmed: true, choices, note })
              }
            >
              Confirm fees
            </button>
            <button
              type="button"
              disabled={busy || !enabled || short}
              onClick={() => onDecide(item, { decision: 'send-back', note })}
            >
              Send back to the Secretary
            </button>
          </div>
        </>
      )}
      {item.returnDue && (
        <p>The extra payment still has to be returned. This page does not send money.</p>
      )}
      {item.returnDue && canAct && (
        <>
          <div className="membership-fields">
            <label>
              Date returned
              <input
                type="date"
                max={today()}
                value={back.returnedOn}
                disabled={busy}
                onChange={(e) => setBack((b) => ({ ...b, returnedOn: e.target.value }))}
              />
            </label>
            <label>
              Reference (no bank or card numbers)
              <input
                maxLength={160}
                value={back.reference}
                disabled={busy}
                onChange={(e) => setBack((b) => ({ ...b, reference: e.target.value }))}
              />
            </label>
          </div>
          <label>
            <input
              type="checkbox"
              checked={back.confirmed}
              disabled={busy}
              onChange={(e) => setBack((b) => ({ ...b, confirmed: e.target.checked }))}
            />{' '}
            The money was returned to the person who paid
          </label>
          <div className="membership-actions">
            <button
              type="button"
              disabled={
                busy ||
                !enabled ||
                !back.confirmed ||
                !back.returnedOn ||
                back.reference.trim().length < 3
              }
              onClick={() => onReturned(item, back)}
            >
              Record the return
            </button>
          </div>
        </>
      )}
    </li>
  );
}

export default function MembershipMergeFees({ request }) {
  const [data, setData] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    live = useRef(true);
  const load = useCallback(async () => {
    try {
      const v = await request('/duplicates/fees');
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
  async function act(item, action, value) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const v = await request('/duplicates/fees/' + action, {
        requestId: item.requestId,
        revision: item.revision,
        ...value
      });
      if (!live.current) return;
      setNotice(
        {
          'fees-confirmed': 'Confirmed. The Super Admin can now approve or reject the merge.',
          returned: 'Sent back to the Secretary: ' + v.reason
        }[v.status] || 'Saved.'
      );
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
    load();
  }
  return (
    <section
      className="membership-follow-up membership-review"
      aria-label="Fees in membership merges"
    >
      <h2>Fees in membership merges</h2>
      <p>
        When one person has two memberships and paid a fee on the one that closes, the Treasurer
        checks it here before a Super Admin decides. Fees are never added together, and nothing is
        refunded automatically.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p>Loading…</p>}
      {data && !data.enabled && <p>This is switched off.</p>}
      {data && !data.canAct && <p>Only the Treasurer can confirm these. You can look.</p>}
      {data &&
        (data.items.length === 0 ? (
          <p>There are no fees to check.</p>
        ) : (
          <ul className="membership-review-list">
            {data.items.map((item) => (
              <FeeRequest
                key={item.requestId + ':' + item.revision}
                item={item}
                canAct={data.canAct}
                enabled={data.enabled}
                busy={busy}
                onDecide={(i, v) => act(i, 'decide', v)}
                onReturned={(i, v) => act(i, 'returned', v)}
              />
            ))}
          </ul>
        ))}
    </section>
  );
}
