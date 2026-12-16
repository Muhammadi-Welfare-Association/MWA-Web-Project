import React, { useEffect, useRef, useState } from 'react';
import { portalApi } from './community-auth.js';
export default function MembershipPayment({
  methods,
  onUpdated,
  namespace = '/payment',
  reinstatement = false,
  renewal = false
}) {
  const live = useRef(true),
    controller = useRef(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      controller.current?.abort();
    };
  }, []);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  async function act(action) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      controller.current = new AbortController();
      const result = await portalApi(namespace + '/' + action, {}, controller.current.signal);
      if (!live.current) return;
      if (result.url) {
        const url = new URL(result.url);
        if (url.protocol !== 'https:' || url.hostname !== 'checkout.stripe.com')
          throw Error('Payment link could not be verified.');
        window.location.assign(url.href);
      } else {
        setNotice(
          result.status === 'payment-verification-refresh-required'
            ? 'A payment is already recorded. Refresh or contact MWA before paying again.'
            : result.paymentVerified && !result.activated && renewal
              ? 'Your renewal payment is verified for the recorded period. Early renewal takes effect from 1 July.'
              : result.paymentVerified && !result.activated
                ? 'Your dues payment is verified. Office-bearer approval is still required.'
                : result.activated
                  ? 'Payment verified. Your membership is active.'
                  : result.status === 'payment-review-required'
                    ? 'MWA needs to review the payment evidence. Please contact the Treasurer.'
                    : 'Payment has not yet been verified.'
        );
        onUpdated?.();
      }
    } catch (e) {
      if (live.current && e.name !== 'AbortError')
        setError(e.message || 'Payment is temporarily unavailable.');
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <section aria-label="Membership payment">
      <p>
        {renewal
          ? 'Your payment covers the issued annual renewal. Early payment leaves the current period unchanged.'
          : reinstatement
            ? 'This payment clears the reviewed reinstatement dues. Office-bearer approval is required afterward.'
            : 'Your payment covers the approved membership period shown above.'}{' '}
        It does not create a recurring subscription.
      </p>
      {methods?.stripe ? (
        <div className="membership-actions">
          <button type="button" disabled={busy} onClick={() => act('checkout')}>
            Pay securely with Stripe
          </button>
          <button type="button" disabled={busy} onClick={() => act('reconcile')}>
            Check Stripe payment status
          </button>
        </div>
      ) : (
        <p>Online payment is not enabled yet.</p>
      )}
      {methods?.manual && (
        <p>
          Alternatively, arrange payment by bank transfer, cash or EFTPOS with MWA.{' '}
          {renewal
            ? 'The President, Secretary or Treasurer must verify the receipt. The renewed period starts from its recorded 1 July date.'
            : 'The President, Secretary or Treasurer must verify the receipt and activate your membership.'}
        </p>
      )}
      <p>If you already paid, check its status or contact MWA before paying again.</p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
