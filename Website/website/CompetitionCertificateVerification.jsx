import React, { useEffect, useState } from 'react';
import { getToken } from 'firebase/app-check';
import { appCheck } from '@calendar/firebase/firebase.js';

export default function CompetitionCertificateVerification({ reference }) {
  const [record, setRecord] = useState(null),
    [name, setName] = useState(''),
    [matches, setMatches] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    fetch('/api/competitions/certificate/verify?' + new URLSearchParams({ reference }), {
      cache: 'no-store'
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw Error(data.error || 'Certificate unavailable.');
        return data;
      })
      .then((data) => {
        if (active) setRecord(data);
      })
      .catch((problem) => {
        if (active) setError(problem.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [reference]);
  async function checkName(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMatches(null);
    try {
      if (!appCheck) throw Error('Refresh the page to complete the MWA security check.');
      const token = await getToken(appCheck),
        response = await fetch('/api/competitions/certificate/check-name', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Firebase-AppCheck': token.token },
          body: JSON.stringify({ reference, name })
        }),
        data = await response.json();
      if (!response.ok) throw Error(data.error || 'Name verification failed.');
      setMatches(data.nameMatches);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="competition-public wrap">
      <div className="eyebrow">MWA CERTIFICATE VERIFICATION</div>
      <h1>Verify a certificate</h1>
      {busy && <p role="status">Checking the reference…</p>}
      {error && (
        <p role="alert" className="competition-error">
          {error}
        </p>
      )}
      {record && (
        <article className="competition-public-card">
          <h2>{record.status === 'valid' ? 'Valid MWA certificate' : 'Certificate revoked'}</h2>
          <dl>
            <dt>Reference</dt>
            <dd>{record.reference}</dd>
            <dt>Competition</dt>
            <dd>{record.competitionName}</dd>
            <dt>Certificate</dt>
            <dd>{record.kind.replaceAll('-', ' ')}</dd>
            <dt>Issued</dt>
            <dd>
              {new Date(record.issuedAt).toLocaleDateString('en-AU', {
                timeZone: 'Australia/Sydney'
              })}
            </dd>
          </dl>
          <p>
            The recipient’s name and contact details are not published here. To check the name
            printed on a presented certificate, enter it below.
          </p>
          {record.status === 'valid' && (
            <form onSubmit={checkName}>
              <label>
                Recipient name on certificate
                <input
                  required
                  maxLength={160}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <div className="registration-actions">
                <button
                  type="button"
                  onClick={() => {
                    setName('');
                    setMatches(null);
                  }}
                >
                  Clear
                </button>
                <button type="submit" disabled={busy || !name.trim()}>
                  Check name
                </button>
              </div>
            </form>
          )}
          {matches !== null && (
            <p role="status">
              {matches
                ? 'The name matches this certificate.'
                : 'The name does not match this certificate.'}
            </p>
          )}
        </article>
      )}
    </main>
  );
}
