import React, { useEffect, useState } from 'react';
const money = (c) =>
    new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(c / 100),
  time = (value) =>
    new Date(value).toLocaleString('en-AU', {
      timeZone: 'Australia/Sydney',
      dateStyle: 'medium',
      timeStyle: 'short'
    }),
  day = (value) =>
    new Intl.DateTimeFormat('en-AU', { dateStyle: 'long', timeZone: 'UTC' }).format(
      new Date(value + 'T00:00:00Z')
    );
const LINES = {
  'needs-referees': 'Applications that need referees',
  'secretary-checks': 'Applications waiting for the Secretary’s checks',
  'ec-decision': 'Applications ready for the Executive Committee decision',
  'approved-unpaid': 'Approved applicants who have not paid',
  'unpaid-fees': 'Unpaid yearly fees to follow up',
  'standing-calls': 'Members to phone about a suspension or ending',
  'payments-on-hold': 'Payments on hold',
  'identity-requests': 'Identity requests',
  'community-review': 'Community review items',
  'merges-treasurer': 'Merges waiting for the Treasurer',
  'merges-admin': 'Merges waiting for the Super Admin'
};
const CANNOT = 'Could not be counted';
function Figure({ label, children }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
export function DashboardView({ data, onOpen }) {
  const { actions, membership, fees } = data,
    counted = actions.filter((a) => !a.unavailable),
    waiting = counted.filter((a) => a.count > 0),
    failed = actions.filter((a) => a.unavailable),
    m = membership?.value,
    f = fees?.value;
  return (
    <>
      <p role="status">Counted {time(data.asOf)}.</p>
      {actions.length > 0 && (
        <section aria-labelledby="dashboard-actions">
          <h3 id="dashboard-actions">Needs action</h3>
          {!waiting.length && !failed.length && <p>Nothing is waiting for you.</p>}
          <ul className="membership-dashboard-actions">
            {[...waiting, ...failed].map((a) => (
              <li key={a.id}>
                <button type="button" onClick={() => onOpen(a.page, a.id)}>
                  <span>{LINES[a.id]}</span>
                  {a.unavailable ? <em>{CANNOT}</em> : <strong>{a.count}</strong>}
                </button>
              </li>
            ))}
          </ul>
          {waiting.length > 0 && counted.length > waiting.length && (
            <p>
              Nothing waiting:{' '}
              {counted
                .filter((a) => !a.count)
                .map((a) => LINES[a.id][0].toLowerCase() + LINES[a.id].slice(1))
                .join('; ')}
              .
            </p>
          )}
        </section>
      )}
      {(membership || fees) && (
        <section aria-labelledby="dashboard-today">
          <h3 id="dashboard-today">Membership today</h3>
          {membership?.unavailable && (
            <p role="alert">{CANNOT}: members. No partial number is shown.</p>
          )}
          {m && (
            <>
              <dl className="membership-dashboard-figures">
                <Figure label="Total members">{m.total}</Figure>
                <Figure label="Paid for this year">{m.paid}</Figure>
                <Figure label="Not paid">{m.notPaid}</Figure>
                <Figure label="Suspended">{m.suspended}</Figure>
                {m.noFee > 0 && <Figure label="Honorary, no fee">{m.noFee}</Figure>}
              </dl>
              <p>
                Ended memberships, not in the total: {m.ended}.
                {m.needsChecking > 0 &&
                  ` Records that need checking, also not in the total: ${m.needsChecking}.`}
              </p>
            </>
          )}
          {fees?.unavailable && <p role="alert">{CANNOT}: fees. No partial amount is shown.</p>}
          {f && (
            <>
              <dl className="membership-dashboard-figures">
                <Figure label={'Fees received since ' + day(f.since)}>
                  {money(f.receivedCents)}
                </Figure>
                <Figure label="Yearly fees still owing">{money(f.owingCents)}</Figure>
              </dl>
              <p>
                Test payments and late fees still owing are not included.
                {f.paymentsNotIncluded > 0 &&
                  ` Payments left out because they were refunded or need checking: ${f.paymentsNotIncluded}.`}
                {f.feesNotIncluded > 0 &&
                  ` Fees left out because they need checking: ${f.feesNotIncluded}.`}
              </p>
            </>
          )}
        </section>
      )}
    </>
  );
}
export default function MembershipDashboard({ request, onOpen }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0);
  useEffect(() => {
    const control = new AbortController();
    setData(null);
    setError('');
    request('/dashboard', null, control.signal)
      .then((v) => {
        if (!control.signal.aborted) setData(v);
      })
      .catch((e) => {
        if (!control.signal.aborted) setError(e.message);
      });
    return () => control.abort();
  }, [request, reload]);
  return (
    <section className="membership-dashboard">
      <h2>Dashboard</h2>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">Counting…</p>}
      {data && <DashboardView data={data} onOpen={onOpen} />}
      <button type="button" disabled={!data && !error} onClick={() => setReload((n) => n + 1)}>
        Count again
      </button>
    </section>
  );
}
