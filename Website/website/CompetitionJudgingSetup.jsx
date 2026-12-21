import React, { useEffect, useState } from 'react';
import { auth } from '@calendar/firebase/firebase.js';

const show = (value) =>
  value == null
    ? '—'
    : typeof value === 'object'
      ? value.name || JSON.stringify(value)
      : String(value);
export default function CompetitionJudgingSetup({ competitionId, api }) {
  const [judges, setJudges] = useState([]),
    [email, setEmail] = useState(''),
    [forms, setForms] = useState([]),
    [formId, setFormId] = useState(''),
    [entries, setEntries] = useState([]),
    [next, setNext] = useState(null),
    [selected, setSelected] = useState(null),
    [packets, setPackets] = useState([]),
    [title, setTitle] = useState(''),
    [description, setDescription] = useState(''),
    [imageFieldId, setImageFieldId] = useState(''),
    [approved, setApproved] = useState(false),
    [identityChecked, setIdentityChecked] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  async function loadSetup() {
    if (!competitionId) return;
    setBusy(true);
    setError('');
    try {
      const [roster, packetList, linked] = await Promise.all([
        api('/judges?id=' + encodeURIComponent(competitionId)),
        api('/judging-packets?id=' + encodeURIComponent(competitionId)),
        api('/forms?id=' + encodeURIComponent(competitionId))
      ]);
      setJudges(roster.items);
      setPackets(packetList.items);
      setForms(linked.items);
      setFormId((current) =>
        linked.items.some((row) => row.id === current) ? current : linked.items[0]?.id || ''
      );
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    loadSetup();
  }, [competitionId]);
  async function loadEntries(id = formId, after = '') {
    if (!id) return;
    setBusy(true);
    setError('');
    try {
      const data = await api(
        '/entries?' +
          new URLSearchParams({ id: competitionId, formId: id, ...(after ? { after } : {}) })
      );
      setEntries((current) => (after ? [...current, ...data.items] : data.items));
      setNext(data.next);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    setEntries([]);
    setSelected(null);
    if (formId) loadEntries(formId);
  }, [formId]);
  async function openEntry(entryId) {
    setBusy(true);
    setError('');
    try {
      const data = await api(
        '/entry?' + new URLSearchParams({ id: competitionId, formId, entryId })
      );
      const packet = packets.find((row) => row.id === entryId);
      setSelected(data.entry);
      setTitle(packet?.title || '');
      setDescription(packet?.description || '');
      setImageFieldId(packet?.imageFieldId || '');
      setApproved(packet?.approved || false);
      setIdentityChecked(false);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function saveJudge(value, active, revision) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const data = await api('/judge', {
        method: 'POST',
        body: JSON.stringify({ id: competitionId, email: value, active, revision })
      });
      setJudges((current) =>
        [...current.filter((row) => row.id !== data.judge.id), data.judge].sort((a, b) =>
          a.email.localeCompare(b.email)
        )
      );
      setEmail('');
      setNotice(
        active
          ? data.judge.inviteDelivery === 'sent'
            ? 'Invitation email sent. The judge must sign in and declare any conflict.'
            : 'Judge assigned, but the invitation email needs attention. Check the connected admin mailbox.'
          : 'Judge access revoked.'
      );
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function savePacket() {
    if (!selected) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const previous = packets.find((row) => row.id === selected.id);
      const data = await api('/judging-packet', {
        method: 'POST',
        body: JSON.stringify({
          id: competitionId,
          formId,
          responseId: selected.id,
          title,
          description,
          imageFieldId,
          approved,
          identityChecked,
          revision: previous?.revision || 0
        })
      });
      setPackets((current) => [...current.filter((row) => row.id !== selected.id), data.packet]);
      setIdentityChecked(false);
      setNotice(
        approved
          ? 'Reviewed packet approved for judges during a judging stage.'
          : 'Judging packet saved without approval.'
      );
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  async function download(field) {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const user = auth.currentUser;
      if (!user) throw Error('Sign in again.');
      const query = new URLSearchParams({
          id: competitionId,
          formId,
          entryId: selected.id,
          fieldId: field.id
        }),
        response = await fetch('/api/competitions/entry-file?' + query, {
          headers: { Authorization: 'Bearer ' + (await user.getIdToken()) },
          cache: 'no-store'
        });
      if (!response.ok) {
        const body = await response.json();
        throw Error(body.error || 'Image unavailable.');
      }
      const url = URL.createObjectURL(await response.blob()),
        link = document.createElement('a');
      link.href = url;
      link.download = selected.reference + '-' + field.id;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  if (!competitionId)
    return (
      <section className="competition-detail">
        <h3>Judging setup</h3>
        <p>Save the competition draft first.</p>
      </section>
    );
  return (
    <section className="competition-detail competition-judging-setup">
      <h3>Judging setup</h3>
      <p>
        Assign judges and prepare a reviewed packet for each eligible entry. Accepted judges can
        assess approved packets during a judging stage.
      </p>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <div className="competition-judging-grid">
        <section>
          <h4>Assigned judges</h4>
          <p>
            Enter the judge's email. MWA emails a registration link. The judge must sign in with
            that address and declare any conflict before judging access is considered.
          </p>
          <label className="competition-field">
            Judge email
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="judge@example.org"
            />
          </label>
          <div className="registration-actions">
            <button
              type="button"
              disabled={busy || !email.trim()}
              onClick={() => saveJudge(email, true, 0)}
            >
              Invite judge
            </button>
            <button type="button" onClick={() => setEmail('')}>
              Clear
            </button>
            <button type="button" disabled={busy} onClick={loadSetup}>
              Refresh
            </button>
          </div>
          <div className="competition-judge-roster">
            {judges.map((row) => (
              <div key={row.id}>
                <span>
                  <strong>{row.email}</strong>
                  <small>
                    {row.active
                      ? row.status === 'accepted'
                        ? 'Registered'
                        : row.status === 'conflict-review'
                          ? 'Conflict review'
                          : row.inviteDelivery === 'needs-attention'
                            ? 'Email needs attention'
                            : row.inviteExpiresAt && row.inviteExpiresAt < Date.now()
                              ? 'Invitation expired'
                              : 'Invited'
                      : 'Revoked'}
                  </small>
                </span>
                {row.status === 'conflict-review' && row.conflictDetails && (
                  <details>
                    <summary>Read declared conflict</summary>
                    <p>{row.conflictDetails}</p>
                    <p>
                      Judging access remains on hold. Revoke the appointment if the conflict cannot
                      be managed.
                    </p>
                  </details>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    saveJudge(
                      row.email,
                      row.active && row.status === 'invited' && row.inviteExpiresAt < Date.now()
                        ? true
                        : !row.active,
                      row.revision
                    )
                  }
                >
                  {row.active
                    ? row.status === 'invited' && row.inviteExpiresAt < Date.now()
                      ? 'Reinvite'
                      : 'Revoke'
                    : 'Restore'}
                </button>
              </div>
            ))}
            {!judges.length && <p>No judges assigned.</p>}
          </div>
        </section>
        <section>
          <h4>Reviewed entry packets</h4>
          <p>
            Only eligible entries can be prepared. Inspect the original privately and write a
            summary without identifying details.
          </p>
          {forms.length ? (
            <label className="competition-field">
              Linked form
              <select value={formId} onChange={(event) => setFormId(event.target.value)}>
                {forms.map((form) => (
                  <option key={form.id} value={form.id}>
                    {form.title}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>No form linked yet.</p>
          )}
          <div className="competition-judge-entry-list">
            {entries
              .filter((row) => row.review.status === 'eligible')
              .map((row) => (
                <button
                  type="button"
                  key={row.id}
                  className={selected?.id === row.id ? 'is-selected' : ''}
                  onClick={() => openEntry(row.id)}
                >
                  {row.reference} ·{' '}
                  {packets.find((packet) => packet.id === row.id)?.approved
                    ? 'Packet approved'
                    : 'Needs packet'}
                </button>
              ))}
            {!entries.some((row) => row.review.status === 'eligible') && (
              <p>No eligible entries on this page.</p>
            )}
            {next && (
              <button type="button" disabled={busy} onClick={() => loadEntries(formId, next)}>
                Load more
              </button>
            )}
          </div>
        </section>
      </div>
      {selected && (
        <section className="competition-judge-packet">
          <h4>Packet for {selected.reference}</h4>
          <p>
            Private submission details below are for the coordinator. They are never copied
            automatically to a judge packet.
          </p>
          <dl>
            {selected.fields.map((field) => (
              <React.Fragment key={field.id}>
                <dt>{field.label}</dt>
                <dd>
                  {show(selected.answers[field.id])}
                  {['image', 'document'].includes(field.type) &&
                    selected.answers[field.id]?.fileId && (
                      <button type="button" disabled={busy} onClick={() => download(field)}>
                        Download to inspect
                      </button>
                    )}
                </dd>
              </React.Fragment>
            ))}
          </dl>
          <label className="competition-field">
            Judge-facing title
            <input
              maxLength={180}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="competition-field">
            Judge-facing summary
            <textarea
              maxLength={2000}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <label className="competition-field">
            Reviewed image
            <select value={imageFieldId} onChange={(event) => setImageFieldId(event.target.value)}>
              <option value="">No image</option>
              {selected.fields
                .filter((field) => field.type === 'image' && selected.answers[field.id]?.fileId)
                .map((field) => (
                  <option key={field.id} value={field.id}>
                    {field.label}
                  </option>
                ))}
            </select>
          </label>
          <label className="competition-judge-check">
            <input
              type="checkbox"
              checked={identityChecked}
              onChange={(event) => setIdentityChecked(event.target.checked)}
            />{' '}
            I checked the title, summary and image for identifying details and conflicts.
          </label>
          <label className="competition-judge-check">
            <input
              type="checkbox"
              checked={approved}
              onChange={(event) => setApproved(event.target.checked)}
            />{' '}
            Approve this packet for the judging stage
          </label>
          <div className="registration-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setTitle('');
                setDescription('');
                setImageFieldId('');
                setApproved(false);
                setIdentityChecked(false);
              }}
            >
              Clear
            </button>
            <button type="button" onClick={() => setSelected(null)}>
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || (approved && !identityChecked)}
              onClick={savePacket}
            >
              Save packet
            </button>
          </div>
        </section>
      )}
      {busy && <p role="status">Loading…</p>}
    </section>
  );
}
