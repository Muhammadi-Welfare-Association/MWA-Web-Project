import React from 'react';
const titles = {
    suspension: 'Suspended',
    cessation: 'Membership ceased',
    restoration: 'Membership restored',
    'suspension-lifted': 'Suspension lifted'
  },
  reasons = {
    'annual-fee-nonpayment': 'Unpaid annual fee',
    'other-suspension': 'Other suspension — review source record',
    'other-cessation': 'Other cessation — review source record',
    'approved-restoration': 'Approved restoration',
    'verified-renewal-payment': 'Verified renewal payment',
    'annual-principal-received': 'Annual fee received; other dues may remain'
  };
export default function MembershipHistory({ data }) {
  return (
    <section aria-label="Membership standing history">
      <h3>Suspension and membership history</h3>
      <p>
        {data?.notice || 'Recorded history must be checked against original membership records.'}
      </p>
      {data?.reviewRequired && (
        <p role="status">
          History needs review. An open or incomplete event must be resolved before clearing
          eligibility.
        </p>
      )}
      {data?.events?.length ? (
        <div className="membership-table">
          <table>
            <caption>Recorded standing events</caption>
            <thead>
              <tr>
                <th>Date</th>
                <th>Event</th>
                <th>Reason</th>
                <th>Suspension ended</th>
              </tr>
            </thead>
            <tbody>
              {data.events.map((e) => (
                <tr key={e.eventId}>
                  <td>{e.date || 'Needs review'}</td>
                  <td>{titles[e.type] || 'Needs review'}</td>
                  <td>{reasons[e.reasonCode] || 'Needs review'}</td>
                  <td>{e.type === 'suspension' ? e.endedOn || 'Not recorded' : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>
          No standing events are recorded. This does not certify complete historical eligibility.
        </p>
      )}
    </section>
  );
}
