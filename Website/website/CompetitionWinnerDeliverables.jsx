import React, { useEffect, useState } from 'react';
import { getToken } from 'firebase/app-check';
import { appCheck, auth } from '@calendar/firebase/firebase.js';

const supported = new Set(['png', 'jpg', 'jpeg', 'pdf', 'svg', 'ai', 'eps', 'ico']);
export default function CompetitionWinnerDeliverables({ competitionId, entryId }) {
  const [data, setData] = useState(null),
    [files, setFiles] = useState({}),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  async function request(path, body) {
    const user = auth.currentUser;
    if (!user || !appCheck)
      throw Error('Verify your winning entry contact and refresh the MWA security check.');
    const token = await getToken(appCheck),
      response = await fetch('/api/competitions/deliverables/' + path, {
        method: body ? 'POST' : 'GET',
        cache: 'no-store',
        headers: {
          Authorization: 'Bearer ' + (await user.getIdToken()),
          'X-Firebase-AppCheck': token.token,
          ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'The deliverable could not be processed.');
    return result;
  }
  async function load() {
    setBusy(true);
    setError('');
    try {
      setData(await request('mine?' + new URLSearchParams({ id: competitionId, entryId })));
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, [competitionId, entryId]);
  async function upload(item) {
    const file = files[item.id];
    if (!file) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (file.size > 15 * 1024 * 1024) throw Error('Choose a file up to 15 MB.');
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(Error('The file could not be read.'));
        reader.readAsDataURL(file);
      });
      await request('upload', {
        id: competitionId,
        entryId,
        deliverableId: item.id,
        file: { name: file.name, type: file.type, data }
      });
      setFiles((current) => ({ ...current, [item.id]: null }));
      setNotice(item.name + ' was submitted privately for review.');
      await load();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="competition-winner-deliverables">
      <h3>Winner deliverables</h3>
      <p>
        Only the verified contact for this winning entry can upload its required files. A
        coordinator reviews each file before prize release.
      </p>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {data?.allRequiredApproved && (
        <p role="status">
          All required files are approved. MWA will confirm the remaining prize conditions
          separately.
        </p>
      )}
      {data && !data.canUpload && (
        <p>File submissions are closed. Your review history remains visible.</p>
      )}
      {data?.items?.map((item) => {
        const formats = item.formats.filter((format) => supported.has(format));
        return (
          <article key={item.id} className="competition-public-card">
            <strong>
              {item.name}
              {item.required ? ' *' : ''}
            </strong>
            <p>{item.description}</p>
            <p>
              Status: {item.status.replaceAll('-', ' ')}
              {item.fileName ? ' · ' + item.fileName : ''}
              {item.reviewNote ? ' · ' + item.reviewNote : ''}
            </p>
            {data.canUpload &&
              item.status !== 'approved' &&
              item.version < 5 &&
              formats.length > 0 && (
                <div>
                  <p>Accepted here: {formats.join(', ')} · up to 15 MB</p>
                  <input
                    type="file"
                    aria-label={'Upload ' + item.name}
                    accept={formats.map((format) => '.' + format).join(',')}
                    onChange={(event) =>
                      setFiles((current) => ({
                        ...current,
                        [item.id]: event.target.files?.[0] || null
                      }))
                    }
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || !files[item.id]}
                    onClick={() => void upload(item)}
                  >
                    {item.version ? 'Submit revised file' : 'Submit file'}
                  </button>
                </div>
              )}
            {formats.length === 0 && (
              <p>
                This file format is not available through the online uploader yet. Contact the
                competition coordinator.
              </p>
            )}
          </article>
        );
      })}
      {busy && <p role="status">Checking winner deliverables…</p>}
    </section>
  );
}
