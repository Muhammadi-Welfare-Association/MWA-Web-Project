import React, { useEffect, useRef, useState } from 'react';
import { portalApi } from './community-auth.js';
import MembershipPayment from './MembershipPayment.jsx';
const money = (c) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(c / 100);
export default function MembershipReinstatement({ data, onUpdated }) {
  const [explanation, setExplanation] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await portalApi('/reinstatement', { explanation });
      if (live.current) onUpdated?.();
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <section>
      <h3>Request membership reinstatement</h3>
      <p>
        Your existing account and membership history will be retained. You do not need a new
        membership application or referee checks.
      </p>
      <p>
        Provide an explanation, clear the reviewed outstanding membership dues plus the current
        annual fee, then wait for approval by an authorised office bearer. Payment alone does not
        reinstate membership.
      </p>
      {error && <p role="alert">{error}</p>}
      {data.state === 'explanation_required' ? (
        <form onSubmit={submit}>
          <label>
            Explanation for reinstatement
            <textarea
              required
              maxLength={2400}
              value={explanation}
              onChange={(e) => setExplanation(e.target.value)}
              disabled={busy || !data.enabled}
            />
          </label>
          <p>
            Explain the lapse briefly. Do not include identity document numbers or other sensitive
            information.
          </p>
          {!data.enabled && (
            <p>Reinstatement requests are not enabled yet. Please contact the Secretary.</p>
          )}
          <button disabled={busy || !data.enabled || !explanation.trim()}>
            Submit reinstatement explanation
          </button>
        </form>
      ) : (
        <>
          <p>Request status: {data.state.replaceAll('_', ' ')}</p>
          {data.state === 'awaiting_dues_assessment' && (
            <p>
              An authorised financial officer will check recorded outstanding charges and the
              current annual fee before issuing your itemised dues.
            </p>
          )}
          {data.dues?.lines && (
            <div
              className="membership-table"
              tabIndex="0"
              aria-label="Membership dues table; scroll horizontally to see all amounts"
            >
              <table>
                <caption>Your reviewed membership dues</caption>
                <thead>
                  <tr>
                    <th>Period</th>
                    <th>Recorded fee</th>
                    <th>Previously paid</th>
                    <th>Assessed balance</th>
                  </tr>
                </thead>
                <tbody>
                  {data.dues.lines.map((line) => (
                    <tr key={line.period}>
                      <td>{line.period}</td>
                      <td>{money(line.expectedCents)}</td>
                      <td>{money(line.verifiedPaidCents)}</td>
                      <td>{money(line.outstandingCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.dues && (
            <p>
              Membership dues: {money(data.dues.membershipFeeCents)}. Late fee:{' '}
              {money(data.dues.lateFeeCents - data.dues.waivedLateFeeCents)}. Total assessed:{' '}
              {money(data.dues.totalCents)}. Membership fees cannot be waived.
            </p>
          )}
          {data.paymentReviewRequired ? (
            <p>Payment evidence needs financial review. Please contact MWA before paying again.</p>
          ) : (
            data.state === 'awaiting_payment' &&
            data.enabled &&
            (data.periodCurrent ? (
              <MembershipPayment
                methods={data.paymentMethods}
                namespace="/reinstatement/payment"
                reinstatement
                onUpdated={onUpdated}
              />
            ) : (
              <p>
                Your dues statement needs review for the current financial year. Contact MWA before
                paying.
              </p>
            ))
          )}
          {data.state === 'awaiting_office_approval' && (
            <p>
              Your dues payment is verified. Membership remains inactive until an authorised office
              bearer reviews your explanation and approves reinstatement.
            </p>
          )}
        </>
      )}
      <p>
        Member-only details and benefits remain unavailable until reinstatement and any applicable
        eligibility checks are complete.
      </p>
    </section>
  );
}
