import React, { useEffect, useRef, useState } from 'react';
import { communityAuth, portalApi, verifyMembershipCard } from './community-auth.js';
const available = () => import.meta.env?.VITE_MWA_MEMBERSHIP_CARD_ENABLED === 'true';
export function MembershipCard({ uid, enabled = available() }) {
  const [card, setCard] = useState(null),
    [qr, setQr] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, [uid]);
  useEffect(() => {
    if (!card) return;
    const check = () => {
      if (Date.now() >= card.expiresAt) {
        setCard(null);
        setQr('');
      }
    };
    const timer = setInterval(check, 1000);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [card]);
  if (!enabled) return null;
  async function generate() {
    setBusy(true);
    setError('');
    setCard(null);
    setQr('');
    try {
      if (communityAuth.currentUser?.uid !== uid)
        throw Error('Your session changed. Sign in again.');
      const value = await portalApi('/card', { accountUid: uid });
      if (!live.current || communityAuth.currentUser?.uid !== uid || value.accountUid !== uid)
        return;
      const url = new URL('/my-mwa', window.location.origin);
      url.hash = 'verify-card=' + value.token;
      const QR = await import('qrcode'),
        image = await QR.toDataURL(url.toString(), {
          errorCorrectionLevel: 'M',
          margin: 4,
          width: 256,
          color: { dark: '#000000', light: '#ffffff' }
        });
      if (live.current && communityAuth.currentUser?.uid === uid && value.expiresAt > Date.now()) {
        setCard({ ...value, url: url.toString() });
        setQr(image);
      }
    } catch (e) {
      if (live.current) setError(e.message || 'The card could not be issued.');
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <section>
      <h3>Your digital membership card</h3>
      <p>
        Show a fresh card when requested. The QR code verifies current status for five minutes and
        reveals no personal details to the scanner.
      </p>
      <button type="button" disabled={busy} onClick={generate}>
        {busy ? 'Preparing card…' : 'Show fresh membership card'}
      </button>
      {error && <p role="alert">{error}</p>}
      {card && (
        <article
          aria-label="Your digital membership card"
          className="membership-eligibility membership-card"
        >
          <h4>Muhammadi Welfare Association</h4>
          <p>{card.name}</p>
          <p>Membership number: {card.membershipNumber}</p>
          <img
            src={qr}
            alt="Scan to verify this membership status"
            width="256"
            height="256"
            style={{ maxWidth: '100%', height: 'auto' }}
          />
          <p>
            Expires{' '}
            {new Date(card.expiresAt).toLocaleTimeString('en-AU', { timeZone: 'Australia/Sydney' })}{' '}
            Sydney time.
          </p>
          <a href={card.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
            Open status verification
          </a>
          <p>Voting, office eligibility and service discounts are assessed separately.</p>
        </article>
      )}
    </section>
  );
}
export function MembershipCardVerification({ token, enabled = available() }) {
  const [result, setResult] = useState(null),
    [error, setError] = useState('');
  useEffect(() => {
    if (!enabled) return;
    setResult(null);
    setError('');
    let live = true;
    const controller = new AbortController();
    verifyMembershipCard(token, controller.signal)
      .then((value) => {
        if (live) setResult(value);
      })
      .catch(() => {
        if (live) setError('Verification is unavailable. Ask the member to refresh their card.');
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [token, enabled]);
  useEffect(() => {
    if (!result?.valid) return;
    const check = () => {
      if (Date.now() >= result.expiresAt) setResult(null);
    };
    const timer = setInterval(check, 1000);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [result]);
  return (
    <main id="my-mwa-main" className="membership-admin">
      <h1>Membership status verification</h1>
      {!enabled ? (
        <p>Card verification is not available yet.</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : !result ? (
        <p role="status">Refresh the member's card to verify current status.</p>
      ) : (
        <>
          <p role="status">
            {result.valid
              ? 'Current financial membership confirmed.'
              : 'Membership could not be confirmed. Ask the member to refresh their card or contact MWA.'}
          </p>
          <p>
            Checked{' '}
            {new Date(result.checkedAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}
          </p>
          <p>
            This confirms status at the check time. It does not establish the bearer's identity,
            voting rights or service discounts.
          </p>
        </>
      )}
      <a href="/my-mwa">Open My MWA</a>
    </main>
  );
}
