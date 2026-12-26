import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Search, ShieldCheck, Trash2, Undo2, X } from 'lucide-react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import { auth } from '@calendar/firebase/firebase.js';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import './resources-library.css';
import './test-data.css';
// Delete test data (#458). The server checks everything again; this page only asks.
async function call(path, body) {
  const user = auth.currentUser;
  if (!user) throw Error('Sign in again.');
  const response = await fetch('/api/test-data' + path, {
    cache: 'no-store',
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + (await user.getIdToken()),
      ...(body && { 'Content-Type': 'application/json' })
    },
    ...(body && { body: JSON.stringify(body) })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(result.error || 'This page could not be reached. Try again.');
  return result;
}
const PAGE = 50;
export const day = (value, withTime) =>
  value
    ? new Date(value).toLocaleString('en-AU', {
        timeZone: 'Australia/Sydney',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        ...(withTime && { hour: 'numeric', minute: '2-digit' })
      })
    : 'No date';
const plural = (count, name) =>
  `${count} ${count === 1 ? name : name.replace(/^link to/, 'links to').replace(/^entry/, 'entries') + (/^(link to|entry)/.test(name) ? '' : 's')}`;
export const includedText = (includes) =>
  includes.map(({ name, count }) => plural(count, name)).join(', ');

export function RecordList({ items, chosen, max, busy, onToggle, onGroup }) {
  return (
    <ul className="test-data-list">
      {items.map((row) => {
        const others = row.group
          ? items.filter(
              (other) => other.group === row.group && other.id !== row.id && !chosen.has(other.id)
            )
          : [];
        return (
          <li key={row.id} className={chosen.has(row.id) ? 'is-chosen' : ''}>
            <label>
              <input
                type="checkbox"
                checked={chosen.has(row.id)}
                disabled={busy || (!chosen.has(row.id) && chosen.size >= max)}
                onChange={() => onToggle(row.id)}
              />
              <span>
                <strong>{row.name || row.reference || 'No name'}</strong>
                <span>{row.detail}</span>
                <small>{[row.reference, day(row.date, true)].filter(Boolean).join(' · ')}</small>
              </span>
            </label>
            {chosen.has(row.id) && others.length > 0 && (
              <button
                className="btn alt"
                type="button"
                disabled={busy || chosen.size + others.length > max}
                onClick={() => onGroup(others.map((other) => other.id))}
              >
                Also tick {others.length} more from {row.groupName}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
/** The last step: everything that will go, a reason, and the word DELETE. */
export function ConfirmDelete({ items, days, busy, error, onDelete, onClose }) {
  const dialog = useRef(null),
    [reason, setReason] = useState(''),
    [word, setWord] = useState('');
  useEffect(() => {
    const box = dialog.current;
    if (!box.open) box.showModal();
    return () => box.close();
  }, []);
  const ready = items.filter((item) => !item.blockers.length),
    kept = items.filter((item) => item.blockers.length);
  return (
    <dialog
      ref={dialog}
      className="test-data-dialog"
      aria-labelledby="test-data-confirm"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form
        className="resource-form"
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          onDelete(ready, reason);
        }}
      >
        <div className="test-data-dialog-top">
          <h3 id="test-data-confirm">
            {ready.length
              ? `Delete ${ready.length} test ${ready.length === 1 ? 'record' : 'records'}?`
              : 'These records are kept'}
          </h3>
          <button type="button" aria-label="Close" disabled={busy} onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        {ready.length > 0 && (
          <>
            <p>
              Check that each one is a test. They leave their module now and wait in the bin for{' '}
              {days} days, where you can restore them.
            </p>
            <ul className="test-data-check">
              {ready.map((item) => (
                <li key={item.id}>
                  <strong>{item.name || item.reference || 'No name'}</strong>
                  <span>{[item.detail, item.reference].filter(Boolean).join(' · ')}</span>
                  {item.includes.length > 0 && (
                    <small>Also goes: {includedText(item.includes)}</small>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {kept.length > 0 && (
          <>
            <p>
              <strong>Not deleted:</strong>
            </p>
            <ul className="test-data-check is-kept">
              {kept.map((item) => (
                <li key={item.id}>
                  <strong>{item.name || item.reference || 'No name'}</strong>
                  {item.blockers.map((text) => (
                    <span key={text}>{text}</span>
                  ))}
                </li>
              ))}
            </ul>
          </>
        )}
        {ready.length > 0 && (
          <>
            <label>
              <span>Reason (kept in the history, so leave out names)</span>
              <input
                value={reason}
                maxLength={200}
                disabled={busy}
                placeholder="For example: testing the school form"
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
            <label>
              <span>Type DELETE to confirm</span>
              <input
                value={word}
                autoComplete="off"
                autoCapitalize="characters"
                disabled={busy}
                onChange={(event) => setWord(event.target.value)}
              />
            </label>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="resource-actions">
          {ready.length > 0 && (
            <button
              className="btn test-data-danger"
              disabled={busy || word.trim() !== 'DELETE' || reason.trim().length < 3}
            >
              {busy ? 'Deleting…' : 'Delete'}
            </button>
          )}
          <button className="btn alt" type="button" disabled={busy} onClick={onClose}>
            {ready.length ? 'Cancel' : 'Close'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
export function BinList({ items, busy, onRestore }) {
  if (!items.length) return <p>The bin is empty.</p>;
  return (
    <ul className="test-data-list">
      {items.map((item) => (
        <li key={item.id}>
          <div className="test-data-bin-item">
            <strong>{item.name || item.reference || 'No name'}</strong>
            <span>{[item.module, item.detail].filter(Boolean).join(' · ')}</span>
            <small>{[item.reference, `Reason: ${item.reason}`].filter(Boolean).join(' · ')}</small>
            <small>
              Deleted {day(item.deletedAt, true)}. Removed for good after {day(item.purgeAt)}.
            </small>
          </div>
          <button className="btn alt" type="button" disabled={busy} onClick={() => onRestore(item)}>
            <Undo2 aria-hidden="true" />
            Restore
          </button>
        </li>
      ))}
    </ul>
  );
}
export function GoLive({ liveAt, busy, onLive }) {
  const [word, setWord] = useState('');
  if (liveAt)
    return (
      <p className="test-data-live" role="note">
        <ShieldCheck aria-hidden="true" />
        <span>
          <strong>The website went live on {day(liveAt, true)}.</strong> Nothing received since then
          can be deleted here.
        </span>
      </p>
    );
  return (
    <details className="resource-removed">
      <summary>When the website goes live</summary>
      <form
        className="resource-form"
        onSubmit={(event) => {
          event.preventDefault();
          onLive(word.trim());
        }}
      >
        <p>
          Do this on launch day. From that moment, nothing new can be deleted on this page. Test
          records from before can still be cleared. <strong>This cannot be undone.</strong>
        </p>
        <label>
          <span>Type WE ARE LIVE to confirm</span>
          <input
            value={word}
            autoComplete="off"
            disabled={busy}
            onChange={(event) => setWord(event.target.value)}
          />
        </label>
        <div className="resource-actions">
          <button className="btn" disabled={busy || word.trim() !== 'WE ARE LIVE'}>
            We are live
          </button>
        </div>
      </form>
    </details>
  );
}
export default function TestDataAdmin() {
  const { isOwner } = useAuth(),
    [state, setState] = useState(null),
    [view, setView] = useState('records'),
    [query, setQuery] = useState({ module: 'responses', search: '', from: '', to: '' }),
    [shown, setShown] = useState(''),
    [list, setList] = useState(null),
    [page, setPage] = useState(1),
    [chosen, setChosen] = useState(new Set()),
    [checking, setChecking] = useState(null),
    [bin, setBin] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const run = useCallback(async (work) => {
    setBusy(true);
    setError('');
    try {
      return await work();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    if (isOwner) run(async () => setState(await call('')));
  }, [isOwner, run]);
  if (!isOwner)
    return (
      <section className="admin-console resource-admin">
        <AdminBackButton />
        <p role="alert">Only the MWA Super Admin can use this page.</p>
      </section>
    );
  const find = (keepNotice) =>
    run(async () => {
      if (!keepNotice) setNotice('');
      setChosen(new Set());
      setList(await call('/records', query));
      setShown(query.module);
      setPage(1);
    });
  const openBin = () => run(async () => setBin((await call('/bin')).items));
  const add = (ids) => setChosen((now) => new Set([...now, ...ids]));
  const pages = list ? Math.max(1, Math.ceil(list.items.length / PAGE)) : 1;
  return (
    <section className="admin-console resource-admin test-data" aria-labelledby="test-data-title">
      <AdminBackButton />
      <div className="admin-console-intro">
        <div className="eyebrow">SUPER ADMIN ONLY</div>
        <h1 id="test-data-title">Delete test data.</h1>
        <p>
          Clear your test records before the website goes live. The website cannot tell a test from
          a real record, so nothing is ticked for you.
        </p>
      </div>
      {state && (
        <>
          <GoLive
            liveAt={state.liveAt}
            busy={busy}
            onLive={(confirm) =>
              run(async () => {
                const { liveAt } = await call('/go-live', { confirm });
                setState((now) => ({ ...now, liveAt }));
              })
            }
          />
          <div className="resource-filter" role="group" aria-label="What to show">
            <button
              type="button"
              aria-pressed={view === 'records'}
              onClick={() => setView('records')}
            >
              Find test records
            </button>
            <button
              type="button"
              aria-pressed={view === 'bin'}
              onClick={() => {
                setView('bin');
                openBin();
              }}
            >
              Bin
            </button>
          </div>
        </>
      )}
      {error && !checking && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {state && view === 'records' && (
        <>
          <form
            className="resource-form"
            onSubmit={(event) => {
              event.preventDefault();
              find();
            }}
          >
            <label>
              <span>Module</span>
              <select
                value={query.module}
                disabled={busy}
                onChange={(event) => setQuery({ ...query, module: event.target.value })}
              >
                {state.modules.map((module) => (
                  <option key={module.id} value={module.id}>
                    {module.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Name or reference (optional)</span>
              <input
                type="search"
                value={query.search}
                maxLength={100}
                disabled={busy}
                onChange={(event) => setQuery({ ...query, search: event.target.value })}
              />
            </label>
            <div className="resource-fields">
              {[
                ['from', 'From'],
                ['to', 'To']
              ].map(([key, label]) => (
                <label key={key}>
                  <span>
                    {label} ({query.module === 'bookings' ? 'booking date' : 'date received'})
                  </span>
                  <input
                    type="date"
                    value={query[key]}
                    disabled={busy}
                    onChange={(event) => setQuery({ ...query, [key]: event.target.value })}
                  />
                </label>
              ))}
            </div>
            <div className="resource-actions">
              <button className="btn" disabled={busy}>
                <Search aria-hidden="true" />
                {busy ? 'Working…' : 'Show records'}
              </button>
            </div>
          </form>
          {list && (
            <>
              <p role="status">
                {list.items.length
                  ? `${list.items.length} ${list.items.length === 1 ? 'record' : 'records'}, newest first. Tick up to ${state.maxPick} at a time.`
                  : 'No records match.'}
                {list.more && ' There are more: choose dates to narrow the list.'}
              </p>
              <RecordList
                items={list.items.slice((page - 1) * PAGE, page * PAGE)}
                chosen={chosen}
                max={state.maxPick}
                busy={busy}
                onToggle={(id) =>
                  setChosen((now) => {
                    const next = new Set(now);
                    if (!next.delete(id)) next.add(id);
                    return next;
                  })
                }
                onGroup={add}
              />
              {pages > 1 && (
                <div className="resource-actions test-data-pages">
                  <button
                    className="btn alt"
                    type="button"
                    disabled={page === 1}
                    onClick={() => setPage(page - 1)}
                  >
                    Previous
                  </button>
                  <span>
                    Page {page} of {pages}
                  </span>
                  <button
                    className="btn alt"
                    type="button"
                    disabled={page === pages}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
              {chosen.size > 0 && (
                <div className="test-data-bar">
                  <span>{chosen.size} ticked</span>
                  <button
                    className="btn alt"
                    type="button"
                    disabled={busy}
                    onClick={() => setChosen(new Set())}
                  >
                    Clear
                  </button>
                  <button
                    className="btn test-data-danger"
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const { items } = await call('/preview', {
                          module: shown,
                          ids: [...chosen]
                        });
                        setChecking(items);
                      })
                    }
                  >
                    <Trash2 aria-hidden="true" />
                    Check and delete
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
      {state && view === 'bin' && bin && (
        <BinList
          items={bin}
          busy={busy}
          onRestore={(item) =>
            run(async () => {
              await call('/restore', { id: item.id });
              setNotice(`Restored: ${item.name || item.reference}. No emails were sent.`);
              setList(null);
              setChosen(new Set());
              setBin((await call('/bin')).items);
            })
          }
        />
      )}
      {checking && (
        <ConfirmDelete
          items={checking}
          days={state.days}
          busy={busy}
          error={error}
          onClose={() => {
            setChecking(null);
            setError('');
          }}
          onDelete={async (items, reason) => {
            const result = await run(() =>
              call('/delete', {
                module: shown,
                ids: items.map((item) => item.id),
                digests: Object.fromEntries(items.map((item) => [item.id, item.digest])),
                reason,
                confirm: 'DELETE'
              })
            );
            if (!result) return;
            setChecking(null);
            const failed = result.results.filter((row) => !row.ok),
              done = result.results.length - failed.length;
            setNotice(
              [
                done && `${done} moved to the bin.`,
                failed.length &&
                  `${failed.length} not deleted: ${[...new Set(failed.map((row) => row.error))].join(' ')}`
              ]
                .filter(Boolean)
                .join(' ')
            );
            await find(true);
          }}
        />
      )}
    </section>
  );
}
