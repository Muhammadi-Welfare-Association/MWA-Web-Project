import React, { useState } from 'react';
import { portalApi } from './community-auth.js';
/** Lets an applicant withdraw before the Executive Committee decides (D19). */
export default function MembershipWithdraw({ applicationId, onWithdrawn, api = portalApi }) {
  const [open, setOpen] = useState(false),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function withdraw(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/application/withdraw', { applicationId, reason });
      onWithdrawn();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  if (!open)
    return (
      <div className="membership-actions">
        <button type="button" onClick={() => setOpen(true)}>
          Withdraw my application
        </button>
      </div>
    );
  return (
    <form className="membership-withdraw" onSubmit={withdraw}>
      <h4>Withdraw your application?</h4>
      <p>
        Your application will stop and will not go to the Executive Committee. Your My MWA account
        stays open, and you can apply again later.
      </p>
      <label>
        Reason (optional, seen only by MWA officers)
        <textarea
          maxLength={500}
          value={reason}
          disabled={busy}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="membership-actions">
        <button disabled={busy}>Yes, withdraw my application</button>
        <button type="button" disabled={busy} onClick={() => setOpen(false)}>
          Keep my application
        </button>
      </div>
    </form>
  );
}
