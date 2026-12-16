import React, { useEffect, useRef, useState } from 'react';
export default function MembershipImportReviewDownload({ jobId, expiresAt, request, canExport }) {
  const [purpose, setPurpose] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    live = useRef(true),
    allowed = useRef(canExport),
    urls = useRef(new Set()),
    currentJob = useRef(jobId),
    epoch = useRef(0);
  currentJob.current = jobId;
  allowed.current = canExport;
  useEffect(() => {
    live.current = true;
    const activeEpoch = ++epoch.current;
    setBusy(false);
    setPurpose('');
    setConfirmed(false);
    setError('');
    setNotice('');
    const ownedUrls = urls.current;
    return () => {
      live.current = false;
      epoch.current = activeEpoch + 1;
      for (const url of ownedUrls) URL.revokeObjectURL(url);
      ownedUrls.clear();
    };
  }, [jobId, canExport]);
  if (!canExport) return null;
  async function download(event) {
    event.preventDefault();
    const ticket = epoch.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await request('/import-staging/error-workbook', { jobId, purpose, confirmed });
      if (
        !live.current ||
        !allowed.current ||
        currentJob.current !== jobId ||
        ticket !== epoch.current
      )
        return;
      const expires = Date.parse(result.expiresAt),
        expected = Date.parse(expiresAt);
      if (
        !Number.isFinite(expires) ||
        !Number.isFinite(expected) ||
        expires !== expected ||
        Date.now() >= expires
      )
        throw Error('The staged review expired. Upload and review a fresh workbook.');
      if (
        result.schema !== 'mwa-import-review-v1' ||
        !/^[A-Za-z0-9-]+\.xlsx$/.test(result.fileName) ||
        typeof result.base64 !== 'string' ||
        result.base64.length > 3000000
      )
        throw Error('The review workbook response needs assistance.');
      const bytes = Uint8Array.from(atob(result.base64), (c) => c.charCodeAt(0)),
        url = URL.createObjectURL(
          new Blob([bytes], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          })
        ),
        link = document.createElement('a');
      urls.current.add(url);
      try {
        link.href = url;
        link.download = result.fileName;
        document.body.appendChild(link);
        link.click();
      } finally {
        link.remove();
        setTimeout(() => {
          URL.revokeObjectURL(url);
          urls.current.delete(url);
        }, 1000);
      }
      setConfirmed(false);
      setNotice(
        'Review workbook downloaded. Correct/review the original import template; this report does not import or approve records.'
      );
    } catch (e) {
      if (live.current && ticket === epoch.current)
        setError(e.message || 'The review workbook could not be downloaded.');
    } finally {
      if (live.current && ticket === epoch.current) setBusy(false);
    }
  }
  return (
    <details>
      <summary>Download private row review workbook</summary>
      <p>
        Includes worksheet row, field/review group, validation/conflict reason and proposed action.
        Original names, contacts, notes and payment values are excluded. Only your current unexpired
        staged upload can be reviewed.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form onSubmit={download}>
        <label>
          Review download purpose
          <input
            required
            maxLength={500}
            value={purpose}
            onChange={(e) => {
              setPurpose(e.target.value);
              setConfirmed(false);
            }}
            disabled={busy}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            disabled={busy}
          />{' '}
          I confirm this private review-only download.
        </label>
        <button disabled={busy || !confirmed || !purpose.trim()}>Download row issues XLSX</button>
      </form>
    </details>
  );
}
