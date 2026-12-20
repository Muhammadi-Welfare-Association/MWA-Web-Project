import React, { useEffect, useState } from 'react';
import { auth } from '@calendar/firebase/firebase.js';

export default function CompetitionJudgeWork({ competitionId }) {
  const [work, setWork] = useState(null),
    [selected, setSelected] = useState(''),
    [values, setValues] = useState({}),
    [imageUrl, setImageUrl] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  async function call(path, body) {
    const user = auth.currentUser;
    if (!user) throw Error('Sign in with your invited email.');
    const response = await fetch('/api/competitions/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + (await user.getIdToken()),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store'
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Judging work is unavailable.');
    return data;
  }
  async function refresh() {
    setBusy(true);
    setError('');
    try {
      const data = await call('judge-work?id=' + encodeURIComponent(competitionId));
      setWork(data);
      setSelected((current) =>
        data.entries.some((row) => row.id === current) ? current : data.entries[0]?.id || ''
      );
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (competitionId) void refresh();
  }, [competitionId]);
  const entry = work?.entries.find((row) => row.id === selected);
  useEffect(() => {
    setValues(
      entry?.assessment || { criteria: {}, score: null, pass: null, comment: '', revision: 0 }
    );
  }, [selected, entry?.assessment?.revision]);
  useEffect(() => {
    if (!entry?.hasImage) {
      setImageUrl('');
      return;
    }
    let active = true,
      url = '';
    (async () => {
      try {
        const user = auth.currentUser;
        if (!user) return;
        const response = await fetch(
          '/api/competitions/judge-image?' +
            new URLSearchParams({ id: competitionId, entryId: entry.id }),
          { headers: { Authorization: 'Bearer ' + (await user.getIdToken()) }, cache: 'no-store' }
        );
        if (!response.ok) throw Error('Reviewed image could not be loaded.');
        url = URL.createObjectURL(await response.blob());
        if (active) setImageUrl(url);
      } catch (problem) {
        if (active) setError(problem.message);
      }
    })();
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
      setImageUrl('');
    };
  }, [competitionId, selected, entry?.hasImage]);
  async function save(final) {
    if (!entry) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await call('judge-score', {
        id: competitionId,
        entryId: entry.id,
        revision: values.revision || 0,
        criteria: values.criteria || {},
        score: values.score,
        pass: values.pass,
        comment: values.comment || '',
        final
      });
      setWork((current) => ({
        ...current,
        entries: current.entries.map((row) =>
          row.id === entry.id ? { ...row, assessment: result.assessment } : row
        )
      }));
      setNotice(final ? 'Final assessment submitted and locked.' : 'Draft assessment saved.');
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="competition-judge-work">
      <div className="competition-judge-work-head">
        <div>
          <h2>Judging workspace</h2>
          <p>
            Review only MWA-approved anonymous entry details. Scores remain private until results
            are authorised.
          </p>
        </div>
        <button type="button" className="btn alt" disabled={busy} onClick={refresh}>
          Refresh
        </button>
      </div>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {busy && !work && <p role="status">Loading judging work…</p>}
      {work && (
        <>
          <p>
            <strong>{work.competitionName}</strong> · {work.entries.length} reviewed{' '}
            {work.entries.length === 1 ? 'entry' : 'entries'}
          </p>
          {work.entries.length ? (
            <div className="competition-judge-work-grid">
              <div className="competition-judge-work-list" aria-label="Reviewed entries">
                {work.entries.map((row) => (
                  <button
                    type="button"
                    key={row.id}
                    className={selected === row.id ? 'active' : ''}
                    onClick={() => setSelected(row.id)}
                  >
                    <strong>{row.reference}</strong>
                    <small>
                      {row.assessment?.final
                        ? 'Final score submitted'
                        : row.assessment
                          ? 'Draft saved'
                          : 'Awaiting assessment'}
                    </small>
                  </button>
                ))}
              </div>
              {entry && (
                <article className="competition-judge-work-entry">
                  <h3>{entry.title}</h3>
                  <p>{entry.description}</p>
                  {entry.hasImage &&
                    (imageUrl ? (
                      <img
                        className="competition-judge-preview"
                        src={imageUrl}
                        alt={'Reviewed entry ' + entry.reference}
                      />
                    ) : (
                      <p role="status">Loading reviewed image…</p>
                    ))}
                  {values.final ? (
                    <p role="status">
                      Your final assessment is locked. Contact the coordinator if an audited
                      correction is required.
                    </p>
                  ) : (
                    <>
                      <div className="competition-judge-work-scores">
                        {['weighted', 'combined'].includes(work.method) ? (
                          work.criteria.map((item) => (
                            <label key={item.id}>
                              {item.name} · {item.weight}%
                              <input
                                type="number"
                                min="0"
                                max="100"
                                step="1"
                                value={values.criteria?.[item.id] ?? ''}
                                onChange={(event) =>
                                  setValues((current) => ({
                                    ...current,
                                    criteria: {
                                      ...current.criteria,
                                      [item.id]:
                                        event.target.value === ''
                                          ? null
                                          : Number(event.target.value)
                                    }
                                  }))
                                }
                              />
                            </label>
                          ))
                        ) : work.method === 'pass-fail' ? (
                          <fieldset>
                            <legend>Decision</legend>
                            <label>
                              <input
                                type="radio"
                                name="pass"
                                checked={values.pass === true}
                                onChange={() =>
                                  setValues((current) => ({ ...current, pass: true }))
                                }
                              />{' '}
                              Pass
                            </label>
                            <label>
                              <input
                                type="radio"
                                name="pass"
                                checked={values.pass === false}
                                onChange={() =>
                                  setValues((current) => ({ ...current, pass: false }))
                                }
                              />{' '}
                              Fail
                            </label>
                          </fieldset>
                        ) : (
                          <label>
                            Score out of 100
                            <input
                              type="number"
                              min="0"
                              max="100"
                              value={values.score ?? ''}
                              onChange={(event) =>
                                setValues((current) => ({
                                  ...current,
                                  score:
                                    event.target.value === '' ? null : Number(event.target.value)
                                }))
                              }
                            />
                          </label>
                        )}
                      </div>
                      <label>
                        Private judging comments
                        <textarea
                          maxLength={2000}
                          value={values.comment || ''}
                          onChange={(event) =>
                            setValues((current) => ({ ...current, comment: event.target.value }))
                          }
                        />
                      </label>
                      <div className="registration-actions">
                        <button
                          type="button"
                          className="btn alt"
                          disabled={busy || (entry.hasImage && !imageUrl)}
                          onClick={() => save(false)}
                        >
                          Save draft
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={busy || (entry.hasImage && !imageUrl)}
                          onClick={() => {
                            if (window.confirm('Submit this final assessment? It will be locked.'))
                              void save(true);
                          }}
                        >
                          Submit final assessment
                        </button>
                      </div>
                    </>
                  )}
                </article>
              )}
            </div>
          ) : (
            <p>No approved entries are available for judging yet.</p>
          )}
        </>
      )}
    </section>
  );
}
