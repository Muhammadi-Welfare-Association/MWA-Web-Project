import React, { useEffect, useRef, useState } from 'react';
import {
  Inbox,
  Mail,
  Search,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  MessageSquare,
  CheckCircle,
  AlertTriangle
} from 'lucide-react';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import { auth } from '@calendar/firebase/firebase.js';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import EnquiryTeamMailboxes from './EnquiryTeamMailboxes.jsx';
import './enquiries.css';

export function safeMailtoHref(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim();
  if (!/^[^\s<>@"'\\?#]+@[^\s<>@"'\\?#]+\.[^\s<>@"'\\?#]+$/.test(cleaned)) return '';
  return 'mailto:' + cleaned;
}

const labels = {
  new: 'New',
  in_progress: 'In progress',
  awaiting_visitor: 'Awaiting visitor',
  resolved: 'Resolved',
  spam: 'Spam'
};
const date = (value) =>
  value
    ? new Date(value).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })
    : 'Not yet';
async function api(path = '', method = 'GET', body) {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw Error('Sign in with an approved admin account.');
  const response = await fetch('/api/enquiries' + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Please try again.');
  return data;
}
export default function EnquiriesPage() {
  const session = useAuth(),
    [entries, setEntries] = useState([]),
    [cursor, setCursor] = useState(null),
    [selected, setSelected] = useState(
      () => new URLSearchParams(location.search).get('thread') || ''
    ),
    [detail, setDetail] = useState(null),
    [mailbox, setMailbox] = useState(null),
    [tab, setTab] = useState(() =>
      new URLSearchParams(location.search).has('mailbox') ? 'mailbox' : 'inbox'
    ),
    [filter, setFilter] = useState(() =>
      new URLSearchParams(location.search).has('thread') ? 'all' : 'active'
    ),
    [search, setSearch] = useState(''),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [body, setBody] = useState(''),
    [kind, setKind] = useState('reply');
  const allowed = session.canAccess('enquiries');
  const selectedRef = useRef(selected),
    request = useRef({ signature: '', id: '' }),
    sequence = useRef(0),
    pendingLink = useRef(selected),
    filteredDrafts = useRef(new Map());
  selectedRef.current = selected;
  useEffect(() => {
    window.mwaPageReady?.();
  }, []);
  async function refresh(more = false) {
    try {
      const data = await api(more && cursor ? '?cursor=' + encodeURIComponent(cursor) : '');
      setEntries((old) => {
        if (more) return [...old, ...data.entries.filter((e) => !old.some((o) => o.id === e.id))];
        const pinned = old.find((e) => e.id === selectedRef.current);
        return pinned && !data.entries.some((e) => e.id === pinned.id)
          ? [...data.entries, pinned]
          : data.entries;
      });
      setCursor(data.cursor);
      setMailbox(await api('/mailbox'));
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }
  async function open(id, older = false) {
    if (!/^[a-f0-9]{32}$/.test(id)) return;
    const seq = ++sequence.current;
    try {
      const data = await api(
        '/' + id + (older && detail?.cursor ? '?before=' + encodeURIComponent(detail.cursor) : '')
      );
      if (seq !== sequence.current || selectedRef.current !== id) return;
      setDetail((old) =>
        older && old?.thread.id === id
          ? { ...data, messages: [...data.messages, ...old.messages] }
          : data
      );
      setEntries((rows) =>
        rows.some((r) => r.id === id)
          ? rows.map((r) => (r.id === id ? { ...r, ...data.thread, unread: false } : r))
          : [...rows, { ...data.thread, unread: false }]
      );
      pendingLink.current = '';
      await api('/' + id + '/read', 'POST', { readAt: data.thread.lastIncomingAt });
    } catch (e) {
      if (seq === sequence.current) {
        pendingLink.current = '';
        setError(e.message);
      }
    }
  }
  useEffect(() => {
    if (session.loading || !allowed) return;
    refresh();
    api('/activity', 'POST', {}).catch(() => {});
    const timer = setInterval(() => {
      refresh();
      if (selectedRef.current) open(selectedRef.current);
    }, 30000);
    return () => clearInterval(timer);
  }, [session.loading, allowed]);
  useEffect(() => {
    setDetail(null);
    if (!session.loading && allowed && selected) open(selected);
  }, [selected, session.loading, allowed]);
  useEffect(() => {
    const update = () => {
      const id = new URLSearchParams(location.search).get('thread') || '';
      pendingLink.current = id;
      selectedRef.current = id;
      setSelected(id);
      setBody('');
      if (id) {
        setFilter('all');
        setSearch('');
      }
    };
    addEventListener('popstate', update);
    return () => removeEventListener('popstate', update);
  }, []);
  function choose(id) {
    if (id === selected) return;
    if (body.trim() && !confirm('Discard your unsent draft and open another enquiry?')) return;
    const draft = filteredDrafts.current.get(id);
    setBody(draft?.body || '');
    setKind(draft?.kind || 'reply');
    filteredDrafts.current.delete(id);
    setError('');
    setNotice('');
    pendingLink.current = '';
    sequence.current++;
    selectedRef.current = id;
    setSelected(id);
    setDetail(null);
    history.pushState({}, '', id ? '/enquiries/?thread=' + id : '/enquiries/');
  }
  async function action(fn) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
      await refresh();
      if (selectedRef.current) await open(selectedRef.current);
    } catch (e) {
      setError(e.message);
      if (selectedRef.current) await open(selectedRef.current);
    } finally {
      setBusy(false);
    }
  }
  const visible = entries.filter(
    (e) =>
      (filter === 'all' || filter === 'active'
        ? !['resolved', 'spam'].includes(e.status) || filter === 'all'
        : filter === 'mine'
          ? e.assignee?.uid === session.user?.uid
          : e.status === filter) &&
      [e.reference, e.name, e.email, e.topic, e.lastMessagePreview]
        .join(' ')
        .toLowerCase()
        .includes(search.toLowerCase())
  );
  const visibleSelection = visible.some((e) => e.id === selected) ? selected : '';
  useEffect(() => {
    if (loading || !selected || visibleSelection || (pendingLink.current === selected && !detail))
      return;
    if (body.trim()) filteredDrafts.current.set(selected, { body, kind });
    sequence.current++;
    pendingLink.current = '';
    selectedRef.current = '';
    setSelected('');
    setDetail(null);
    setBody('');
    request.current = { signature: '', id: '' };
    history.replaceState({}, '', '/enquiries/');
  }, [loading, selected, visibleSelection, detail, body, kind, error]);
  const thread = detail?.thread?.id === visibleSelection ? detail.thread : null;
  async function send(event) {
    event.preventDefault();
    const signature = JSON.stringify([selected, kind, body]);
    if (request.current.signature !== signature)
      request.current = { signature, id: crypto.randomUUID() };
    await action(async () => {
      await api('/' + selected + '/messages', 'POST', {
        kind,
        body,
        version: thread.version,
        requestId: request.current.id
      });
      setBody('');
      request.current = { signature: '', id: '' };
      setNotice(
        kind === 'note'
          ? 'Internal note saved.'
          : 'Reply queued. Delivery status will update after the mailbox processes it.'
      );
    });
  }
  const changeStatus = (status) =>
    action(() =>
      api('/' + selected, 'PATCH', { action: 'status', status, version: thread.version })
    );
  if (session.loading)
    return (
      <section className="enquiries">
        <p>Checking your admin session…</p>
      </section>
    );
  if (!allowed)
    return (
      <section className="enquiries eq-gate">
        <AdminBackButton />
        <ShieldCheck size={40} />
        <h1>Contact &amp; Enquiries</h1>
        <p>
          This workspace requires Contact &amp; Enquiries access. Ask the MWA Super Admin if access
          is not assigned or has expired.
        </p>
        {!session.isAdmin && (
          <a
            className="btn"
            href={
              '/admin-login?returnTo=' +
              encodeURIComponent(
                '/enquiries/' +
                  (selected
                    ? '?thread=' + selected
                    : new URLSearchParams(location.search).has('mailbox')
                      ? '?mailbox=setup'
                      : '')
              )
            }
          >
            Admin sign in
          </a>
        )}
      </section>
    );

  return (
    <section className="enquiries" aria-labelledby="eq-title">
      <AdminBackButton
        disabled={busy}
        onBack={
          selected
            ? () => choose('')
            : tab !== 'inbox'
              ? () => setTab('inbox')
              : body.trim()
                ? () => {
                    if (confirm('Discard your unsent draft and leave enquiries?'))
                      window.location.assign('/admin-login');
                  }
                : undefined
        }
      />
      <header className="eq-heading">
        <div>
          <div className="eyebrow">COMMUNITY · CONVERSATIONS</div>
          <h1 id="eq-title">Contact &amp; Enquiries</h1>
          <p>A shared inbox for the MWA Admin Team.</p>
        </div>
        <button className="btn alt" disabled={busy} onClick={() => action(async () => {})}>
          <RefreshCw size={16} /> Refresh
        </button>
      </header>
      <div className="eq-tabs">
        <button aria-pressed={tab === 'inbox'} onClick={() => setTab('inbox')}>
          <Inbox size={18} /> Enquiries
        </button>
        <button aria-pressed={tab === 'mailbox'} onClick={() => setTab('mailbox')}>
          <Settings size={18} /> Mailbox connection
        </button>
      </div>
      {error && (
        <div role="alert" className="eq-alert">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="eq-notice">
          {notice}
        </div>
      )}
      {mailbox && !mailbox.connected && (
        <div className="eq-alert">
          <Mail size={18} />
          <span>
            Mailbox not connected. Enquiries and replies are saved, but email delivery is waiting
            for Gmail OAuth secrets in Google Cloud Secret Manager.
          </span>
        </div>
      )}
      {mailbox?.lastError && <div className="eq-alert">{mailbox.lastError}</div>}
      {tab === 'mailbox' ? (
        <Mailbox mailbox={mailbox} busy={busy} action={action} />
      ) : (
        <div className={'eq-workspace' + (visibleSelection ? ' has-thread' : '')}>
          <aside className="eq-list">
            <div className="eq-filters">
              <label>
                <span className="sr-only">Search loaded enquiries</span>
                <Search size={17} />
                <input
                  type="search"
                  disabled={busy}
                  placeholder="Search loaded enquiries"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <select
                disabled={busy}
                aria-label="Filter enquiries"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="active">Active enquiries</option>
                <option value="all">All enquiries</option>
                <option value="mine">Assigned to me</option>
                {Object.entries(labels).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div className="eq-results">
              {loading ? (
                <p className="eq-empty">Loading enquiries…</p>
              ) : !visible.length ? (
                <p className="eq-empty">No enquiries match this view.</p>
              ) : (
                visible.map((e) => (
                  <button
                    key={e.id}
                    className={'eq-row' + (selected === e.id ? ' selected' : '')}
                    onClick={() => choose(e.id)}
                  >
                    <span className="eq-row-top">
                      <strong>
                        {e.unread && <span className="eq-unread" aria-label="Unread" />}
                        {e.name}
                      </strong>
                      <small>{labels[e.status]}</small>
                    </span>
                    <span>{e.topic}</span>
                    <p>{e.lastMessagePreview}</p>
                    <small>
                      {e.reference} · {date(e.updatedAt)}
                    </small>
                    {e.emailIssue && (
                      <small className="eq-delivery-error">Email needs attention</small>
                    )}
                  </button>
                ))
              )}
            </div>
            {cursor && (
              <button className="btn alt" onClick={() => refresh(true)}>
                Load older enquiries
              </button>
            )}
          </aside>
          <article className="eq-conversation">
            {!visibleSelection ? (
              <div className="eq-empty">
                <MessageSquare size={36} />
                <h2>
                  {loading
                    ? 'Loading enquiries…'
                    : visible.length
                      ? 'Select an enquiry'
                      : 'No enquiries match this view.'}
                </h2>
                <p>
                  {loading
                    ? 'Please wait while the inbox loads.'
                    : visible.length
                      ? 'Select a conversation to read, respond or add a private note.'
                      : 'Change the filter or search to find an enquiry.'}
                </p>
              </div>
            ) : !thread ? (
              <p className="eq-empty">Loading conversation…</p>
            ) : (
              <>
                <div className="eq-thread-heading">
                  <div className="eq-reference">
                    {thread.reference} · {labels[thread.status]}
                  </div>
                  <h2>{thread.topic}</h2>
                  <p>
                    {thread.name} ·{' '}
                    {safeMailtoHref(thread.email) ? (
                      <a href={safeMailtoHref(thread.email)}>{thread.email}</a>
                    ) : (
                      <span>{thread.email}</span>
                    )}
                  </p>
                  <div className="eq-actions">
                    <label>
                      Status{' '}
                      <select
                        disabled={busy}
                        value={thread.status}
                        onChange={(e) => changeStatus(e.target.value)}
                      >
                        {Object.entries(labels).map(([k, l]) => (
                          <option key={k} value={k}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      disabled={busy}
                      onClick={() =>
                        action(() =>
                          api('/' + selected, 'PATCH', {
                            action: 'assign',
                            assignToMe: thread.assignee?.uid !== session.user?.uid,
                            version: thread.version
                          })
                        )
                      }
                    >
                      {thread.assignee?.uid === session.user?.uid ? 'Unassign me' : 'Assign to me'}
                    </button>
                    <span>
                      {thread.assignee ? 'Assigned: ' + thread.assignee.email : 'Unassigned'}
                    </span>
                  </div>
                  {thread.needsReview && (
                    <p className="eq-alert">
                      An email needs sender review. Messages from a different sender or with failed
                      authentication are kept here without sending notifications.
                    </p>
                  )}
                </div>
                <div className="eq-messages" aria-label="Conversation messages">
                  {detail.cursor && (
                    <button className="btn alt" onClick={() => open(selected, true)}>
                      Load earlier messages
                    </button>
                  )}
                  {detail.messages.map((m) => (
                    <div key={m.id} className={'eq-message ' + m.kind}>
                      <div className="eq-message-meta">
                        <strong>
                          {m.kind === 'note' && m.teamEmail
                            ? 'Internal team email · '
                            : m.kind === 'note'
                              ? 'Internal note · '
                              : m.kind === 'team'
                                ? 'Team reply by email · '
                                : m.kind === 'review'
                                  ? 'Sender review · '
                                  : ''}
                          {m.authorName || m.authorEmail}
                        </strong>
                        <time>{date(m.createdAt)}</time>
                      </div>
                      <div className="eq-message-body">{m.body}</div>
                      {m.originalText && m.originalText !== m.body && (
                        <details>
                          <summary>Original email text</summary>
                          <pre>{m.originalText}</pre>
                        </details>
                      )}
                      {m.attachments?.length > 0 && (
                        <p className="eq-attachments">
                          Attachments retained in the service mailbox: {m.attachments.join(', ')}
                        </p>
                      )}
                      {m.suppressed && <small>Spam reply — notification suppressed.</small>}
                      {m.delivery && (
                        <div className="eq-delivery">
                          Email: {m.delivery}
                          {m.deliveryError && ' · ' + m.deliveryError}
                          {['failed', 'uncertain'].includes(m.delivery) && (
                            <button
                              disabled={busy}
                              onClick={() =>
                                action(() =>
                                  api('/' + selected + '/retry', 'POST', { messageId: m.id })
                                )
                              }
                            >
                              Check and retry
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <form className="eq-composer" onSubmit={send}>
                  <label htmlFor="eq-kind">Message type</label>
                  <select id="eq-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                    <option value="reply">Email reply to {thread.name}</option>
                    <option value="note">Internal note — admins only</option>
                  </select>
                  <label htmlFor="eq-body">
                    {kind === 'note' ? 'Private team note' : 'Your response'}
                  </label>
                  <textarea
                    id="eq-body"
                    required
                    maxLength={10000}
                    rows={5}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder={
                      kind === 'note'
                        ? 'Add context for the Admin Team…'
                        : 'Write a helpful response…'
                    }
                  />
                  <div className="eq-compose-footer">
                    <button
                      type="button"
                      className="btn alt"
                      disabled={busy}
                      onClick={() => {
                        setBody('');
                      }}
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      className="btn alt"
                      disabled={busy}
                      onClick={() => {
                        setBody('');
                        setDetail(null);
                        setSelected('');
                      }}
                    >
                      Cancel
                    </button>
                    <small>
                      {kind === 'note'
                        ? 'This note will not be emailed.'
                        : `Sent from ${mailbox?.sender || 'admin@muhammadiwelfare.org.au'}. Customer replies return to this thread.`}
                    </small>
                    <button
                      className="btn"
                      disabled={
                        busy ||
                        !body.trim() ||
                        (kind === 'reply' && (thread.status === 'spam' || !!thread.pendingReplyId))
                      }
                    >
                      <Send size={16} />
                      {busy ? 'Saving…' : kind === 'note' ? 'Save note' : 'Queue email reply'}
                    </button>
                  </div>
                  {kind === 'reply' && thread.pendingReplyId && (
                    <p>
                      An earlier reply is awaiting delivery. Check its status above before sending
                      another.
                    </p>
                  )}
                  {thread.status === 'spam' && (
                    <p>Restore this enquiry before emailing the visitor.</p>
                  )}
                </form>
              </>
            )}
          </article>
        </div>
      )}
    </section>
  );
}
function Mailbox({ mailbox, busy, action }) {
  if (!mailbox) return <p>Loading mailbox connection…</p>;
  return (
    <div className="eq-mailbox">
      <ShieldCheck size={32} />
      <h2>Google Workspace connection</h2>
      <p>
        Service mailbox: <strong>{mailbox.sender}</strong>
        <br />
        Team notifications: <strong>by topic (see Team mailboxes below)</strong>
      </p>
      <dl>
        <dt>Connection</dt>
        <dd>{mailbox.connected ? 'Connected' : 'Not connected'}</dd>
        <dt>Credential storage</dt>
        <dd>Google Cloud Secret Manager (server-only)</dd>
        <dt>Last incoming sync</dt>
        <dd>{date(mailbox.lastSyncedAt)}</dd>
        <dt>Processing frequency</dt>
        <dd>{mailbox.syncInterval}</dd>
        <dt>Queued emails</dt>
        <dd>{mailbox.queued}</dd>
        <dt>Failed / uncertain emails</dt>
        <dd>{mailbox.failed || 0}</dd>
      </dl>
      {mailbox.owner ? (
        <>
          {mailbox.failed > 0 && (
            <div className="eq-actions">
              <button
                className="btn alt"
                disabled={busy}
                onClick={() =>
                  action(() => api('/mailbox', 'POST', { action: 'retry-notifications' }))
                }
              >
                Retry failed team notifications
              </button>
            </div>
          )}
          <h3>Secret Manager credential management</h3>
          <p>
            OAuth credentials (<code>GMAIL_OAUTH_CLIENT_ID</code>,{' '}
            <code>GMAIL_OAUTH_CLIENT_SECRET</code>, and <code>GMAIL_OAUTH_REFRESH_TOKEN</code>) are
            managed exclusively in Google Cloud Secret Manager and bound only to background mail
            workers. Browser JSON uploads and in-app OAuth callbacks are disabled.
          </p>
          <p>
            To connect or rotate the dedicated service mailbox (<strong>{mailbox.sender}</strong>),
            follow the CLI runbook in <code>Website/ENQUIRIES.md</code> using{' '}
            <code>firebase functions:secrets:set</code>.
          </p>
        </>
      ) : (
        <p>
          The Super Admin manages the mailbox connection in Google Cloud Secret Manager. Listed
          admins can read and respond to enquiries.
        </p>
      )}
      <EnquiryTeamMailboxes
        mailboxes={mailbox.teamMailboxes || []}
        owner={!!mailbox.owner}
        sender={mailbox.sender}
      />
      <div className="eq-mailbox-notes">
        <h3>How it works</h3>
        <p>
          New enquiries and visitor replies alert the team mailbox for the topic. Team members can
          answer from the dashboard or by replying to the alert email. Dashboard replies are sent by
          the dedicated service mailbox (<strong>{mailbox.sender}</strong>). Resolved enquiries
          reopen when a visitor replies; Spam suppresses further notifications. Incoming emails are
          checked approximately every two minutes.
        </p>
        <p>
          Attachments remain in Gmail; filenames appear in the thread. Delivery is queued and
          retried, so this is not an instant messaging service. Google Workspace access policies and
          Gmail sending limits still apply.
        </p>
      </div>
    </div>
  );
}
