import React, { useEffect, useRef, useState } from 'react';
import { savePdf } from './save-pdf.js';
const money = (c) =>
    new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(c / 100),
  day = (value) =>
    new Intl.DateTimeFormat('en-AU', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC'
    }).format(new Date(value + 'T00:00:00Z'));
const RESULTS = {
    spoke: 'Spoke to them',
    'no-answer': 'No answer',
    'will-pay': 'Will pay',
    'wrong-number': 'Wrong number',
    'do-not-call': 'Asked not to be called'
  },
  EMAIL = {
    ok: 'Email works',
    'no-email': 'No email on record',
    'shared-email': 'Email is also on another person’s record',
    undeliverable: 'Last email could not be delivered',
    'verified-account-required': 'My MWA account needs review',
    'identity-review-required': 'Identity needs review'
  },
  CALL = {
    'before-due': 'Call before 30 June',
    grace: 'July call due',
    final: 'Final call due',
    done: 'Called for this period',
    none: 'No call due now',
    'wrong-number': 'Needs a correct number',
    'do-not-call': 'Asked not to be called'
  },
  DUE = ['before-due', 'grace', 'final'],
  HANDLED = {
    printed: 'Printed and given or posted',
    phoned: 'Told by phone',
    checked: 'Checked: it was delivered'
  },
  TOLD = {
    phoned: 'Told by phone',
    posted: 'Sent by post',
    'in-person': 'Told in person',
    checked: 'Checked: the email was delivered',
    'not-reached': 'Could not be reached'
  },
  NOT_EMAILED = {
    ...EMAIL,
    attention: 'Not certain the email was sent. Check the sent mail first',
    'too-late': 'The email was held too long to send'
  },
  HOW = { 'in-person': 'In person', phone: 'By phone', writing: 'In writing' },
  RETURN_STATE = {
    awaiting_dues_assessment: 'Waiting for the Treasurer to confirm the amount',
    awaiting_payment: 'Waiting for payment',
    awaiting_office_approval: 'Paid. Waiting for final approval'
  },
  LINK = {
    pending: 'The payment link has not been emailed yet.',
    sending: 'The payment link is being emailed.',
    retry: 'The payment link email will be tried again.',
    sent: 'The payment link was emailed.',
    undeliverable: 'The payment link email could not be delivered. Please phone them.',
    attention: 'Not certain the payment link was emailed. Check the sent mail, then phone them.',
    'not-sent': 'No payment link was emailed. Please phone them about paying another way.'
  };
function print(html) {
  const frame = document.createElement('iframe');
  frame.title = 'Receipt to print';
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0';
  frame.onload = () => {
    frame.contentWindow.onafterprint = () => frame.remove();
    frame.contentWindow.focus();
    frame.contentWindow.print();
  };
  frame.srcdoc = html;
  document.body.append(frame);
}
// Also used by the invitations phone list.
export { day };
export function CallForm({ results = RESULTS, today, busy, onSave, onCancel }) {
  const [calledOn, setCalledOn] = useState(today),
    [result, setResult] = useState('');
  return (
    <form
      className="membership-follow-up-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ calledOn, result });
      }}
    >
      <label>
        Date of call
        <input
          type="date"
          required
          max={today}
          value={calledOn}
          onChange={(e) => setCalledOn(e.target.value)}
        />
      </label>
      <label>
        Result
        <select required value={result} onChange={(e) => setResult(e.target.value)}>
          <option value="">Choose a result</option>
          {Object.entries(results).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <div className="membership-actions">
        <button disabled={busy}>Save call</button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
function ReturnForm({ request, today, onSaved, onCancel }) {
  const [member, setMember] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    heading = useRef(null);
  useEffect(() => {
    if (member) heading.current?.focus();
  }, [member]);
  async function send(event, work) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await work(form);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const cancel = (
    <button type="button" disabled={busy} onClick={onCancel}>
      Cancel
    </button>
  );
  return (
    <article>
      {error && <p role="alert">{error}</p>}
      {!member ? (
        <form
          className="membership-follow-up-form"
          onSubmit={(e) =>
            send(e, async (form) =>
              setMember(
                await request('/fee-follow-up/return-find', {
                  membershipNumber: form.get('membershipNumber')
                })
              )
            )
          }
        >
          <label>
            Membership number
            <input name="membershipNumber" required maxLength={60} autoComplete="off" />
          </label>
          <div className="membership-actions">
            <button disabled={busy}>Find member</button>
            {cancel}
          </div>
        </form>
      ) : (
        <form
          onSubmit={(e) =>
            send(e, async (form) => {
              await request('/fee-follow-up/return-start', {
                membershipId: member.membershipId,
                explanation: form.get('explanation'),
                how: form.get('how'),
                receivedOn: form.get('receivedOn'),
                identityConfirmed: form.get('identity') === 'on'
              });
              onSaved();
            })
          }
        >
          <h4 ref={heading} tabIndex={-1}>
            {member.name} · {member.membershipNumber}
          </h4>
          <p>Membership ended {day(member.endedOn)}. This member has no My MWA account.</p>
          <label>
            Why the membership lapsed and why they want to return, in the member’s words
            <textarea name="explanation" required maxLength={2400} />
          </label>
          <div className="membership-follow-up-form">
            <label>
              How it was given
              <select name="how" required defaultValue="">
                <option value="">Choose one</option>
                {Object.entries(HOW).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Date given
              <input
                type="date"
                name="receivedOn"
                required
                min={member.endedOn}
                max={today}
                defaultValue={today}
              />
            </label>
          </div>
          <label>
            <span>
              <input type="checkbox" name="identity" required /> I confirmed that this person is the
              member.
            </span>
          </label>
          <div className="membership-actions">
            <button disabled={busy}>Start return</button>
            {cancel}
          </div>
        </form>
      )}
    </article>
  );
}
export function StandingNotices({ items, canUpdate, busy, onHandled }) {
  return (
    <>
      <h3>Tell them about a suspension or ending ({items.length})</h3>
      <p>Members who could not be emailed when their membership was suspended or ended.</p>
      {!items.length && <p>Nobody is waiting to be told.</p>}
      {items.map((i) => (
        <article key={i.noticeId}>
          <h4>
            {i.name} · {i.membershipNumber}
          </h4>
          <p>
            <span className="membership-badge">
              {i.kind === 'ended' ? 'Ended' : 'Suspended'} {day(i.effectiveDate)}
            </span>{' '}
            {money(i.totalCents)} was owing for {i.period} on {day(i.asOf)}.{' '}
            {NOT_EMAILED[i.reason] || 'Not emailed'}.
          </p>
          <p>
            {i.mobile ? (
              <a href={'tel:' + i.mobile.replace(/[^\d+]/g, '')}>{i.mobile}</a>
            ) : (
              'No phone number on record'
            )}
          </p>
          {canUpdate && (
            <form
              className="membership-follow-up-form"
              onSubmit={(e) => {
                e.preventDefault();
                onHandled(i, new FormData(e.currentTarget).get('how'));
              }}
            >
              <label>
                How were they told?
                <select name="how" required defaultValue="">
                  <option value="">Choose one</option>
                  {Object.entries(TOLD).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <button disabled={busy}>Mark as done</button>
            </form>
          )}
        </article>
      ))}
    </>
  );
}
function Receipt({ item, canUpdate, busy, onPrint, onPdf, onHandled }) {
  const [how, setHow] = useState('');
  return (
    <article>
      <h4>
        {item.name} · {item.number}
      </h4>
      <p>
        {item.test && <strong>Test payment. </strong>}
        {money(item.amountCents)} paid {day(item.paidOn)}.
      </p>
      <ul>
        {item.copies.map((c) => (
          <li key={c.copy}>
            {c.copy === 'payer' ? 'Payer’s copy: ' : 'Member’s copy: '}
            {c.state === 'attention'
              ? 'not certain it was sent. Check the sent mail before giving another copy.'
              : (EMAIL[c.reason] || 'not emailed') + '.'}{' '}
            {canUpdate && (
              <button type="button" disabled={busy} onClick={() => onPrint(item, c.copy)}>
                Print this copy
              </button>
            )}{' '}
            {canUpdate && (
              <button type="button" disabled={busy} onClick={() => onPdf(item, c.copy)}>
                Download PDF
              </button>
            )}
          </li>
        ))}
      </ul>
      {canUpdate && (
        <form
          className="membership-follow-up-form"
          onSubmit={(e) => {
            e.preventDefault();
            onHandled(item, how);
          }}
        >
          <label>
            How was it given?
            <select required value={how} onChange={(e) => setHow(e.target.value)}>
              <option value="">Choose one</option>
              {Object.entries(HANDLED).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button disabled={busy}>Mark as done</button>
        </form>
      )}
    </article>
  );
}
export default function MembershipFeeFollowUp({ request }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [open, setOpen] = useState(''),
    [noAccount, setNoAccount] = useState(false),
    [reload, setReload] = useState(0),
    epoch = useRef(0),
    retry = useRef(null);
  useEffect(() => {
    const n = ++epoch.current,
      abort = new AbortController();
    request('/fee-follow-up', null, abort.signal)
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
  async function act(fn, message) {
    const n = epoch.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
      if (n !== epoch.current) return;
      if (message) {
        setNotice(message);
        setOpen('');
        setReload((v) => v + 1);
      }
    } catch (e) {
      if (n === epoch.current) setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  function saveCall(value) {
    // The same answer sent again after a lost connection is recorded once.
    const key = JSON.stringify(value);
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
    return act(async () => {
      await request('/fee-follow-up/call', { ...value, requestId: retry.current.id });
      retry.current = null;
    }, 'Call recorded.');
  }
  const phone = (data?.items || [])
      .filter((i) => i.onPhoneList)
      .sort((a, b) => DUE.includes(b.callState) - DUE.includes(a.callState)),
    all = (data?.items || []).filter((i) => !noAccount || !i.hasAccount);
  return (
    <section className="membership-follow-up" aria-label="Fee follow-up">
      <h2>Fee follow-up</h2>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p>Loading unpaid fees…</p>}
      {data && (
        <>
          {!data.canUpdate && (
            <p>You can view this page. Only the Membership Secretary can update it.</p>
          )}
          <h3>Phone list ({phone.length})</h3>
          <p>
            Members with a fee due who cannot be emailed. Never take card details by phone. Confirm
            who the person is before adding a new email to their record.
          </p>
          {!phone.length && <p>Nobody needs a phone call.</p>}
          {phone.map((i) => (
            <article key={i.periodId}>
              <h4>
                {i.name} · {i.membershipNumber}
              </h4>
              <p>
                <span className="membership-badge">{CALL[i.callState]}</span> {money(i.totalCents)}{' '}
                due for {i.period}. {EMAIL[i.emailState]}.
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
              {data.canUpdate &&
                (open === i.periodId ? (
                  <CallForm
                    today={data.today}
                    busy={busy}
                    onSave={(value) => saveCall({ periodId: i.periodId, ...value })}
                    onCancel={() => setOpen('')}
                  />
                ) : (
                  <button type="button" disabled={busy} onClick={() => setOpen(i.periodId)}>
                    Record a call
                  </button>
                ))}
            </article>
          ))}
          <StandingNotices
            items={data.standing || []}
            canUpdate={data.canUpdate}
            busy={busy}
            onHandled={(item, how) =>
              act(
                () => request('/fee-follow-up/standing-handled', { noticeId: item.noticeId, how }),
                'Marked as done.'
              )
            }
          />
          <h3>Returning members ({data.returns.length})</h3>
          <p>
            For a member whose membership ended over unpaid fees and who has no My MWA account. The
            Treasurer confirms the amount, the member pays, then an office-bearer gives final
            approval under Reinstatements.
          </p>
          {data.canUpdate &&
            (!data.returnsEnabled ? (
              <p>Returns are not switched on yet.</p>
            ) : open === 'return' ? (
              <ReturnForm
                request={request}
                today={data.today}
                onCancel={() => setOpen('')}
                onSaved={() => act(async () => {}, 'Return started.')}
              />
            ) : (
              <button type="button" disabled={busy} onClick={() => setOpen('return')}>
                Start a return
              </button>
            ))}
          {!data.returns.length && <p>No returns in progress.</p>}
          {data.returns.map((r) => (
            <article key={r.requestId}>
              <h4>
                {r.name} · {r.membershipNumber}
              </h4>
              <p>
                <span className="membership-badge">{RETURN_STATE[r.state]}</span>{' '}
                {r.totalCents !== null && money(r.totalCents) + '. '}
                {r.assisted
                  ? `Explanation given ${HOW[r.assisted.how].toLowerCase()} on ${day(r.assisted.receivedOn)}.`
                  : 'Requested in My MWA.'}
              </p>
              {r.link && <p>{LINK[r.link.state]}</p>}
              {r.mobile !== null && (
                <p>
                  {r.mobile ? (
                    <a href={'tel:' + r.mobile.replace(/[^\d+]/g, '')}>{r.mobile}</a>
                  ) : (
                    'No phone number on record'
                  )}
                </p>
              )}
            </article>
          ))}
          <h3>Receipts not emailed ({data.receipts.length})</h3>
          {!data.receipts.length && <p>Every receipt was emailed.</p>}
          {data.receipts.map((r) => (
            <Receipt
              key={r.receiptId}
              item={r}
              canUpdate={data.canUpdate}
              busy={busy}
              onPrint={(item, copy) =>
                act(async () =>
                  print(
                    (await request('/fee-follow-up/receipt', { receiptId: item.receiptId, copy }))
                      .html
                  )
                )
              }
              onPdf={(item, copy) =>
                act(async () =>
                  savePdf(
                    await request('/fee-follow-up/receipt-pdf', { receiptId: item.receiptId, copy })
                  )
                )
              }
              onHandled={(item, how) =>
                act(
                  () =>
                    request('/fee-follow-up/receipt-handled', { receiptId: item.receiptId, how }),
                  'Receipt marked as done.'
                )
              }
            />
          ))}
          <h3>All unpaid fees ({all.length})</h3>
          <label className="membership-follow-up-filter">
            <input
              type="checkbox"
              checked={noAccount}
              onChange={(e) => setNoAccount(e.target.checked)}
            />{' '}
            Only members without a My MWA account
          </label>
          {!all.length ? (
            <p>No unpaid fees to show.</p>
          ) : (
            <div className="membership-table">
              <table>
                <caption>Unpaid membership fees</caption>
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Amount due</th>
                    <th>My MWA</th>
                    <th>Last reminder</th>
                    <th>Last call</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {all.map((i) => (
                    <tr key={i.periodId}>
                      <td>
                        {i.name}
                        <small> {i.membershipNumber}</small>
                      </td>
                      <td>
                        {money(i.totalCents)}
                        <small> {i.period}</small>
                      </td>
                      <td>{i.hasAccount ? 'Has an account' : 'No account'}</td>
                      <td>
                        {i.lastReminder
                          ? day(i.lastReminder.on) +
                            (i.lastReminder.state === 'attention' ? ' (check sent mail)' : '')
                          : 'None sent'}
                        <small>
                          {' '}
                          {i.remindersDeclined ? 'Declined reminders' : EMAIL[i.emailState]}
                        </small>
                      </td>
                      <td>
                        {i.calls[0]
                          ? day(i.calls[0].calledOn) + ': ' + RESULTS[i.calls[0].result]
                          : '—'}
                      </td>
                      <td>
                        {i.reviewRequired
                          ? 'Needs officer review'
                          : i.paymentOpen === 'processing'
                            ? 'Payment processing'
                            : i.paymentOpen === 'open'
                              ? 'Payment started'
                              : i.status === 'suspended'
                                ? 'Suspended, unpaid'
                                : 'Unpaid'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
