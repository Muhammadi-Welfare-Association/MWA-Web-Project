import React, { useEffect, useState } from 'react';

const kinds = [
  ['participation', 'Participation'],
  ['appreciation', 'Appreciation'],
  ['achievement', 'Achievement (winner)'],
  ['winner', 'Winner']
];
export default function CompetitionCertificatesAdmin({ competitionId, formId, entry, api }) {
  const [items, setItems] = useState([]),
    [name, setName] = useState(''),
    [kind, setKind] = useState('participation'),
    [reason, setReason] = useState(''),
    [revokeKind, setRevokeKind] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  async function load() {
    if (!entry?.id) return;
    setBusy(true);
    setError('');
    try {
      const result = await api(
        '/certificates?' + new URLSearchParams({ id: competitionId, formId, entryId: entry.id })
      );
      setItems(result.items);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    setItems([]);
    setName(String(entry?.answers?.fullName || entry?.answers?.name || ''));
    setRevokeKind('');
    void load();
  }, [competitionId, formId, entry?.id]);
  async function issue(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api('/certificates/issue', {
        method: 'POST',
        body: JSON.stringify({
          competitionId,
          formId,
          entryId: entry.id,
          kind,
          recipientName: name
        })
      });
      setNotice('Certificate issued. The verified participant can now download it.');
      await load();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function revoke() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api('/certificates/revoke', {
        method: 'POST',
        body: JSON.stringify({ competitionId, entryId: entry.id, kind: revokeKind, reason })
      });
      setNotice('Certificate revoked. Its public reference now shows Revoked.');
      setRevokeKind('');
      setReason('');
      await load();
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
    <section className="competition-entry-review-decision">
      <h4>Certificates</h4>
      <p>
        Issue only after checking the recipient’s name and eligibility. Winner certificates require
        an approved winning result.
      </p>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {items.map((item) => (
        <div key={item.reference} className="competition-public-card">
          <strong>
            {item.kind.replaceAll('-', ' ')} · {item.status}
          </strong>
          <p>
            {item.recipientName} · {item.reference}
          </p>
          <a href={'/competitions/certificate/' + item.reference} target="_blank" rel="noreferrer">
            Verify reference
          </a>
          {item.status === 'valid' && (
            <>
              <button type="button" disabled={busy} onClick={() => void download(item)}>
                Download PDF
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setRevokeKind(item.kind);
                  setReason('');
                }}
              >
                Revoke
              </button>
            </>
          )}
        </div>
      ))}
      <form onSubmit={issue}>
        <label className="competition-field">
          Recipient name
          <input
            required
            maxLength={160}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="competition-field">
          Certificate type
          <select value={kind} onChange={(event) => setKind(event.target.value)}>
            {kinds.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className="registration-actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setName('');
              setKind('participation');
            }}
          >
            Clear
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setName(String(entry?.answers?.fullName || entry?.answers?.name || ''));
              setKind('participation');
            }}
          >
            Cancel
          </button>
          <button type="submit" disabled={busy || !name.trim()}>
            Issue certificate
          </button>
        </div>
      </form>
      {revokeKind && (
        <div>
          <label className="competition-field">
            Reason for revoking {revokeKind}
            <textarea
              required
              maxLength={1000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="registration-actions">
            <button type="button" disabled={busy} onClick={() => setReason('')}>
              Clear
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setRevokeKind('');
                setReason('');
              }}
            >
              Cancel
            </button>
            <button type="button" disabled={busy || !reason.trim()} onClick={() => void revoke()}>
              Confirm revocation
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
