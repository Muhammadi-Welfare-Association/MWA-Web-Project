import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, FolderOpen, MessageCircle, Plus } from 'lucide-react';
import { auth } from '@calendar/firebase/firebase.js';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import { CATEGORY_ICONS } from './ResourcesPage.jsx';
import { day, facts, fileSize } from './resource-format.mjs';
import './help-centre.css';
import './resources-library.css';
// Resources Library (#411). Website CMS editors keep the documents; Tools & Automation officers
// approve the wording MWA Khadim may answer from.
const KHADIM = {
  answers: 'Khadim answers from it',
  waiting: 'Khadim: text waiting for approval',
  link: 'Khadim: link only'
};
async function call(path = '', options = {}) {
  const user = auth.currentUser;
  if (!user) throw Error('Sign in again.');
  const response = await fetch('/api/resources/admin' + path, {
    cache: 'no-store',
    ...options,
    headers: { Authorization: 'Bearer ' + (await user.getIdToken()), ...options.headers }
  });
  if (options.file && response.ok) return response.blob();
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(result.error || 'The Resources Library could not be reached.');
  return result;
}
const post = (body) =>
  call('', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
const send = (details, file) =>
  call('/upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Resource-Details': encodeURIComponent(JSON.stringify({ ...details, fileName: file.name }))
    },
    body: file
  });
export function fileProblem(file, limit) {
  if (!file) return 'Choose a PDF file.';
  if (!/\.pdf$/i.test(file.name)) return 'Choose a PDF file. Save a Word document as a PDF first.';
  if (file.size > limit) return `Choose a PDF of ${fileSize(limit)} or less.`;
  return '';
}
function PublishTick({ value, onChange, busy }) {
  return (
    <>
      <p className="resource-public">
        <strong>Everything here is public.</strong> Anyone can open these documents, so never add
        one with private, member or bank details.
      </p>
      <label className="resource-tick">
        <input
          type="checkbox"
          checked={value}
          disabled={busy}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>MWA may publish this document, and it has nothing private in it.</span>
      </label>
    </>
  );
}
function Details({ value, set, categories, busy, full }) {
  return (
    <>
      <label>
        <span>Title</span>
        <input
          value={value.title}
          maxLength={120}
          disabled={busy}
          required
          onChange={(e) => set({ title: e.target.value })}
        />
      </label>
      <label>
        <span>Short description</span>
        <textarea
          rows={2}
          value={value.description}
          maxLength={300}
          disabled={busy}
          required
          onChange={(e) => set({ description: e.target.value })}
        />
      </label>
      <div className="resource-fields">
        <label>
          <span>Category</span>
          <select
            value={value.category}
            disabled={busy}
            onChange={(e) => set({ category: e.target.value })}
          >
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Document date (optional)</span>
          <input
            type="date"
            value={value.date}
            disabled={busy}
            onChange={(e) => set({ date: e.target.value })}
          />
        </label>
      </div>
      <label className="resource-tick">
        <input
          type="checkbox"
          checked={value.featured}
          disabled={busy || full}
          onChange={(e) => set({ featured: e.target.checked })}
        />
        <span>
          Show on the home page
          {full && ' (four are already shown; take one off first)'}
        </span>
      </label>
    </>
  );
}
export function DocumentForm({ mode, doc, categories, limits, busy, homeFull, onSave, onCancel }) {
  const [value, setValue] = useState({
      title: doc?.title || '',
      description: doc?.description || '',
      category: doc?.category || categories[0],
      date: doc?.date || '',
      featured: doc?.featured || false
    }),
    [file, setFile] = useState(null),
    [mayPublish, setMayPublish] = useState(false),
    [problem, setProblem] = useState('');
  const heading = useRef(null);
  useEffect(() => heading.current?.focus(), []);
  const needsFile = mode !== 'details';
  return (
    <form
      className="resource-form"
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        const wrong = needsFile
          ? fileProblem(file, limits.bytes) ||
            (!mayPublish ? 'Tick the box to confirm MWA may publish this document.' : '')
          : '';
        setProblem(wrong);
        if (!wrong) onSave({ ...(mode !== 'replace' && value), mayPublish }, file);
      }}
    >
      <h3 ref={heading} tabIndex={-1}>
        {mode === 'add'
          ? 'Add a document'
          : mode === 'replace'
            ? `Replace “${doc.title}”`
            : `Edit “${doc.title}”`}
      </h3>
      {mode === 'replace' && (
        <p>
          The web link stays the same and the current file is kept privately, so you can go back to
          it. Khadim stops answering from this document until its new text is approved.
        </p>
      )}
      {mode !== 'replace' && (
        <Details
          value={value}
          set={(change) => setValue((v) => ({ ...v, ...change }))}
          categories={categories}
          busy={busy}
          full={homeFull && !doc?.featured}
        />
      )}
      {needsFile && (
        <>
          <label>
            <span>PDF file (up to {fileSize(limits.bytes)})</span>
            <input
              type="file"
              accept="application/pdf,.pdf"
              disabled={busy}
              onChange={(e) => {
                setFile(e.target.files[0] || null);
                setProblem('');
              }}
            />
          </label>
          <PublishTick value={mayPublish} onChange={setMayPublish} busy={busy} />
        </>
      )}
      {problem && <p role="alert">{problem}</p>}
      <div className="resource-actions">
        <button className="btn" disabled={busy}>
          {busy ? 'Saving…' : mode === 'details' ? 'Save details' : 'Publish document'}
        </button>
        <button className="btn alt" type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
export function TextReview({ text, busy, limit, onSave, onStop, onCancel, answering }) {
  const [draft, setDraft] = useState(text.text);
  const heading = useRef(null);
  useEffect(() => heading.current?.focus(), []);
  const sections = (draft.match(/^#\s+\S/gm) || []).length,
    tooLong = draft.length > limit;
  return (
    <form
      className="resource-form"
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        onSave(draft, true);
      }}
    >
      <h3 ref={heading} tabIndex={-1}>
        What Khadim may use from “{text.title}”
      </h3>
      {!text.text ? (
        <p>
          No words could be read from this PDF, probably because it is a scan. Khadim offers the
          link. You can type or paste the words here if you want him to answer from it.
        </p>
      ) : (
        <p>
          {text.prepared
            ? 'This text was prepared from the document for you to check.'
            : 'This text was read from the PDF by computer, so please check it.'}{' '}
          Compare it with the document and correct anything that is wrong. A line starting with{' '}
          <code>#</code> names a section, such as <code># 45 VOTING</code>.
        </p>
      )}
      {text.cut && (
        <p role="note">
          This document is very long, so only the first part was read. Khadim cannot answer from it.
        </p>
      )}
      <label>
        <span>Text Khadim answers from</span>
        <textarea
          className="resource-text"
          rows={18}
          value={draft}
          disabled={busy}
          spellCheck="true"
          dir="auto"
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      <p role={tooLong ? 'alert' : undefined}>
        {sections} {sections === 1 ? 'section' : 'sections'}, {draft.length.toLocaleString('en-AU')}{' '}
        characters.
        {tooLong && ' This is too long for Khadim to answer from. He will offer the link instead.'}
      </p>
      <div className="resource-actions">
        <button className="btn" disabled={busy || !draft.trim() || tooLong}>
          Approve for Khadim
        </button>
        <button
          className="btn alt"
          type="button"
          disabled={busy || !draft.trim()}
          onClick={() => onSave(draft, false)}
        >
          Save without approving
        </button>
        {answering && (
          <button className="btn alt" type="button" disabled={busy} onClick={onStop}>
            Stop answering from it
          </button>
        )}
        <button className="btn alt" type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
export function DocumentCard({ doc, access, busy, open, run, view }) {
  const Icon = CATEGORY_ICONS[doc.category] || FileText,
    change = { id: doc.id, revision: doc.revision };
  const state =
    doc.state === 'removed'
      ? 'Removed'
      : doc.state === 'hidden'
        ? 'Hidden'
        : doc.featured
          ? 'On the home page'
          : 'On the website';
  return (
    <article className={'resource-item is-' + doc.state}>
      <span className="resource-item-icon" aria-hidden="true">
        <Icon />
      </span>
      <div className="resource-item-text">
        <h3>{doc.title}</h3>
        <p>{doc.description}</p>
        <p className="resource-facts">
          {doc.category} · {facts(doc)} · Version {doc.version}
        </p>
        <p className="resource-states">
          <span className={doc.state === 'visible' ? 'is-on' : ''}>{state}</span>
          {doc.state === 'visible' && (
            <span className={doc.khadim === 'answers' ? 'is-on' : ''}>{KHADIM[doc.khadim]}</span>
          )}
        </p>
        <div className="resource-actions">
          <button
            className="btn alt"
            type="button"
            disabled={busy}
            onClick={() => view(doc, doc.version)}
          >
            Open
          </button>
          {access.edit && doc.state !== 'removed' && (
            <>
              <button
                className="btn alt"
                type="button"
                disabled={busy}
                onClick={() => open('details', doc)}
              >
                Edit details
              </button>
              <button
                className="btn alt"
                type="button"
                disabled={busy}
                onClick={() => open('replace', doc)}
              >
                Replace file
              </button>
            </>
          )}
          {access.approve && doc.state !== 'removed' && (
            <button
              className="btn alt"
              type="button"
              disabled={busy}
              onClick={() => open('text', doc)}
            >
              Khadim’s text
            </button>
          )}
          {access.edit && (
            <>
              {doc.state === 'visible' ? (
                <button
                  className="btn alt"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    run({ action: 'state', state: 'hidden', ...change }, 'Hidden from the website.')
                  }
                >
                  Hide
                </button>
              ) : (
                <button
                  className="btn alt"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    run({ action: 'state', state: 'visible', ...change }, 'Shown on the website.')
                  }
                >
                  {doc.state === 'removed' ? 'Bring back' : 'Show'}
                </button>
              )}
              {doc.state !== 'removed' && (
                <button
                  className="btn alt"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    window.confirm(
                      `Remove “${doc.title}” from the website? You can bring it back later.`
                    ) &&
                    run(
                      { action: 'state', state: 'removed', ...change },
                      'Removed from the website.'
                    )
                  }
                >
                  Remove
                </button>
              )}
            </>
          )}
        </div>
        {doc.versions.length > 0 && (
          <details className="resource-versions">
            <summary>Earlier versions ({doc.versions.length})</summary>
            <ul>
              {doc.versions.map((v) => (
                <li key={v.version}>
                  <span>
                    Version {v.version}, {v.fileName}, added {day(v.uploadedAt)}
                  </span>
                  <span className="resource-actions">
                    <button
                      className="btn alt"
                      type="button"
                      disabled={busy}
                      onClick={() => view(doc, v.version)}
                    >
                      Open
                    </button>
                    {access.edit && doc.state !== 'removed' && (
                      <button
                        className="btn alt"
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          window.confirm(
                            `Put version ${v.version} of “${doc.title}” back on the website?`
                          ) &&
                          run(
                            { action: 'version', version: v.version, ...change },
                            `Version ${v.version} is on the website again. Khadim’s text needs approval.`
                          )
                        }
                      >
                        Use this version
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </article>
  );
}
export function LibraryView({ library, busy, editor, open, run, view, form }) {
  const { access, documents, starters } = library,
    current = documents.filter((d) => d.state !== 'removed'),
    removed = documents.filter((d) => d.state === 'removed');
  const list = (docs) =>
    docs.map((doc) => (
      <React.Fragment key={doc.id}>
        <DocumentCard {...{ doc, access, busy, open, run, view }} />
        {editor?.doc?.id === doc.id && form}
      </React.Fragment>
    ));
  return (
    <>
      {access.edit && (
        <div className="resource-actions resource-top">
          <button className="btn" type="button" disabled={busy} onClick={() => open('add')}>
            <Plus aria-hidden="true" /> Add a document
          </button>
          <a className="btn alt" href="/resources/" target="_blank" rel="noopener">
            See the public page
          </a>
        </div>
      )}
      {editor?.mode === 'add' && form}
      {!documents.length &&
        (access.edit ? (
          <section className="resource-form resource-start">
            <h3>Start with MWA’s current documents</h3>
            <p>
              This copies the four documents already linked on the home page into the library:{' '}
              {starters.join(', ')}. Khadim offers their links until you approve his text.
            </p>
            <div className="resource-actions">
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={() =>
                  run({ action: 'starters' }, 'The four documents are in the library.')
                }
              >
                Bring in the four documents
              </button>
            </div>
          </section>
        ) : (
          <p className="help-note">There are no documents yet. A Website CMS editor adds them.</p>
        ))}
      <div className="resource-list">{list(current)}</div>
      {removed.length > 0 && (
        <details className="resource-removed">
          <summary>Removed documents ({removed.length})</summary>
          <div className="resource-list">{list(removed)}</div>
        </details>
      )}
    </>
  );
}
export default function ResourcesAdmin() {
  const [library, setLibrary] = useState(null),
    [editor, setEditor] = useState(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const work = useCallback(async (job, done = '') => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await job();
      if (result?.documents) setLibrary(result);
      setMessage(done);
      return result;
    } catch (e) {
      setError(e.message || 'Please try again.');
      return null;
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    work(() => call()).finally(() => window.mwaPageReady?.());
  }, [work]);
  const saved = async (job, done) => {
    if (await work(job, done)) setEditor(null);
  };
  async function open(mode, doc = null) {
    setMessage('');
    setError('');
    if (mode !== 'text') return setEditor({ mode, doc });
    const text = await work(() => call('/text?id=' + doc.id));
    if (text) setEditor({ mode, doc, text });
  }
  const run = (body, done) => saved(() => post(body), done);
  // Hidden and earlier files are private, so they are fetched with the officer's sign-in.
  async function view(doc, version) {
    const tab = window.open('', '_blank');
    const file = await work(() => call(`/file?id=${doc.id}&version=${version}`, { file: true }));
    if (!file) return tab?.close();
    const url = URL.createObjectURL(file);
    if (tab) tab.location = url;
    else window.location.assign(url);
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  let form = null;
  if (editor?.mode === 'text')
    form = (
      <TextReview
        key={editor.doc.id + editor.text.revision}
        text={editor.text}
        busy={busy}
        limit={library.limits.khadim}
        answering={editor.doc.khadim === 'answers'}
        onCancel={() => setEditor(null)}
        onStop={() =>
          run(
            { action: 'stop', id: editor.doc.id, revision: editor.text.revision },
            'Khadim now offers the link only.'
          )
        }
        onSave={(text, approve) =>
          run(
            {
              action: 'text',
              id: editor.doc.id,
              revision: editor.text.revision,
              version: editor.text.version,
              text,
              approve
            },
            approve
              ? 'Approved. Khadim answers from this document from the next question.'
              : 'Saved without approving. Khadim offers the link only.'
          )
        }
      />
    );
  else if (editor)
    form = (
      <DocumentForm
        key={editor.mode + (editor.doc?.id || '')}
        mode={editor.mode}
        doc={editor.doc}
        categories={library.categories}
        limits={library.limits}
        busy={busy}
        homeFull={
          library.documents.filter((d) => d.featured && d.state === 'visible').length >=
          library.limits.featured
        }
        onCancel={() => setEditor(null)}
        onSave={(details, file) => {
          const about = editor.doc
            ? { ...details, id: editor.doc.id, revision: editor.doc.revision }
            : details;
          return editor.mode === 'details'
            ? run({ action: 'details', ...about }, 'Details saved.')
            : saved(
                () => send(about, file),
                editor.mode === 'add'
                  ? 'Published. Khadim offers the link until his text is approved.'
                  : 'Replaced. Khadim offers the link until the new text is approved.'
              );
        }}
      />
    );
  return (
    <section className="admin-console resource-admin" aria-labelledby="resource-title">
      <AdminBackButton />
      <div className="admin-console-intro">
        <div className="eyebrow">MWA · ADMINISTRATION</div>
        <h1 id="resource-title">Resources Library</h1>
        <p>Keep MWA’s public documents up to date, and choose what Khadim may answer from.</p>
      </div>
      <ul className="resource-roles">
        <li>
          <FolderOpen aria-hidden="true" />
          <span>
            <strong>Website CMS access</strong> adds, replaces, hides and removes documents.
          </span>
        </li>
        <li>
          <MessageCircle aria-hidden="true" />
          <span>
            <strong>Tools &amp; Automation access</strong> approves the text Khadim answers from.
          </span>
        </li>
      </ul>
      {error && (
        <p className="help-note" role="alert">
          {error}{' '}
          <button
            className="btn alt"
            type="button"
            disabled={busy}
            onClick={() => work(() => call())}
          >
            Reload
          </button>
        </p>
      )}
      <p className={message ? 'help-note' : 'sr-only'} role="status">
        {busy && !message ? 'Working…' : message}
      </p>
      {library && <LibraryView {...{ library, busy, editor, open, run, view, form }} />}
    </section>
  );
}
