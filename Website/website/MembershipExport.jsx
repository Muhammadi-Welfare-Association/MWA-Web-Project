import React, { useState } from 'react';
export default function MembershipExport({ request }) {
  const [scope, setScope] = useState('register'),
    [status, setStatus] = useState(''),
    [from, setFrom] = useState(''),
    [to, setTo] = useState(''),
    [purpose, setPurpose] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  async function download(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const data = await request('/exports', {
        scope,
        purpose,
        confirmed,
        ...(scope === 'register' ? { status, from, to } : {})
      });
      const bytes = Uint8Array.from(atob(data.base64), (c) => c.charCodeAt(0)),
        url = URL.createObjectURL(new Blob([bytes], { type: data.mimeType })),
        a = document.createElement('a');
      a.href = url;
      a.download = data.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(
        'Export generated as of ' + data.asOf + '. Store the downloaded personal data securely.'
      );
      setConfirmed(false);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h2>Membership exports</h2>
      <p>
        Downloads contain personal data. Complete export includes every status and historical
        membership periods. This workbook is separate from a disaster-recovery backup of Auth, rules
        and files.
      </p>
      <p>
        Complete export requires explicit community, register, approval, finance, recruitment,
        donation and export access. Generated files remain in memory only; no server download link
        is retained.
      </p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <form onSubmit={download}>
        <fieldset disabled={busy}>
          <legend>Authorised workbook download</legend>
          <label>
            Export scope
            <select
              value={scope}
              onChange={(e) => {
                setScope(e.target.value);
                setConfirmed(false);
              }}
            >
              <option value="register">Membership Register Export Template</option>
              <option value="directory">Community Directory</option>
              <option value="outreach">Consenting recruitment outreach</option>
              <option value="complete">Complete Export — all statuses</option>
            </select>
          </label>
          {scope === 'register' && (
            <>
              <label>
                Membership status
                <select
                  value={status}
                  onChange={(e) => {
                    setStatus(e.target.value);
                    setConfirmed(false);
                  }}
                >
                  <option value="">All statuses</option>
                  {['active', 'approved', 'suspended', 'ceased', 'former', 'review-required'].map(
                    (v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    )
                  )}
                </select>
              </label>
              <label>
                Joined from (optional)
                <input
                  type="date"
                  value={from}
                  onChange={(e) => {
                    setFrom(e.target.value);
                    setConfirmed(false);
                  }}
                />
              </label>
              <label>
                Joined to (optional)
                <input
                  type="date"
                  value={to}
                  onChange={(e) => {
                    setTo(e.target.value);
                    setConfirmed(false);
                  }}
                />
              </label>
            </>
          )}
          <label>
            Purpose of export
            <input
              required
              maxLength={300}
              value={purpose}
              onChange={(e) => {
                setPurpose(e.target.value);
                setConfirmed(false);
              }}
            />
          </label>
          <label>
            <span>
              <input
                type="checkbox"
                required
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              I confirm this sensitive-data export is authorised and necessary for the stated
              purpose.
            </span>
          </label>
          <button disabled={!confirmed}>
            {busy ? 'Generating workbook…' : 'Generate and download workbook'}
          </button>
        </fieldset>
      </form>
    </section>
  );
}
