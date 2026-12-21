import React, { useState } from 'react';
import { getToken } from 'firebase/app-check';
import { appCheck, auth } from '@calendar/firebase/firebase.js';

export default function CompetitionMyCertificates({ competitionId, formId, entryId }) {
  const [open, setOpen] = useState(false),
    [items, setItems] = useState([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function load() {
    setOpen(true);
    setBusy(true);
    setError('');
    try {
      if (!auth.currentUser || !appCheck)
        throw Error('Verify your entry contact and refresh the MWA security check.');
      const token = await getToken(appCheck),
        response = await fetch(
          '/api/competitions/certificates/mine?' +
            new URLSearchParams({ id: competitionId, formId, entryId }),
          {
            cache: 'no-store',
            headers: {
              Authorization: 'Bearer ' + (await auth.currentUser.getIdToken()),
              'X-Firebase-AppCheck': token.token
            }
          }
        ),
        data = await response.json();
      if (!response.ok) throw Error(data.error || 'Certificates could not be loaded.');
      setItems(data.items);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function download(item) {
    setBusy(true);
    setError('');
    try {
      const { downloadCompetitionCertificate } = await import('./competition-certificate-pdf.mjs');
      await downloadCompetitionCertificate(item);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="competition-my-certificates">
      <button type="button" className="btn alt" disabled={busy} onClick={() => void load()}>
        {open ? 'Refresh certificates' : 'View certificates'}
      </button>
      {error && (
        <p role="alert" className="competition-error">
          {error}
        </p>
      )}
      {open && !busy && !items.length && <p>No certificates have been issued for this entry.</p>}
      {items.map((item) => (
        <p key={item.reference}>
          <strong>{item.kind.replaceAll('-', ' ')}</strong> · {item.status} · {item.reference}{' '}
          {item.status === 'valid' && (
            <button
              type="button"
              className="btn alt"
              disabled={busy}
              onClick={() => void download(item)}
            >
              Download PDF
            </button>
          )}
        </p>
      ))}
      {busy && <p role="status">Checking certificates…</p>}
    </section>
  );
}
