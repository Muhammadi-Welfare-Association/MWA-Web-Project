import { useEffect, useRef, useState } from 'react';
import { getAuditEntries } from '../services/auditService.js';
const MODULES = [
  ['enquiries', 'Contact & Enquiries'],
  ['events-bookings', 'Events & Bookings'],
  ['calendar-management', 'Calendar Management'],
  ['tools-automation', 'Tools & Automation'],
  ['website-cms', 'Website CMS'],
  ['form-builder', 'Form Builder'],
  ['form-insights', 'Form Insights'],
  ['gallery', 'Gallery'],
  ['competitions', 'Competitions'],
  ['islamic-events', 'Key Islamic Events'],
  ['website', 'Website'],
  ['niaz', 'Niaz'],
  ['volunteers', 'Volunteers'],
  ['members', 'Members'],
  ['maintenance', 'Maintenance'],
  ['expenses', 'Expenses'],
  ['donations', 'Donations'],
  ['social-media', 'Social Media'],
  ['speakers-reciters', 'Speakers & Reciters'],
  ['aalim-board', 'Aalim Q&A Board']
];
const blank = { user: '', from: '', to: '', module: '', activity: 'changes' };
const activityLabel = (action) =>
  ({
    events_merged: 'Programmes merged',
    'admin.signin': 'Admin signed in',
    'module.opened': 'Module opened',
    'khadim.enabled': 'MWA Khadim turned on',
    'khadim.disabled': 'MWA Khadim turned off',
    'khadim.voice_enabled': 'MWA Khadim voice turned on',
    'khadim.voice_disabled': 'MWA Khadim voice turned off',
    'khadim.openai_voice_enabled': 'MWA Khadim OpenAI voice turned on',
    'khadim.openai_voice_disabled': 'MWA Khadim OpenAI voice turned off',
    'khadim.google_voice_enabled': 'MWA Khadim Google voice turned on',
    'khadim.google_voice_disabled': 'MWA Khadim Google voice turned off',
    'khadim.aalim_board_enabled': 'Aalim Q&A Board turned on',
    'khadim.aalim_board_disabled': 'Aalim Q&A Board turned off',
    'aalim_board.published': 'Answer published',
    'aalim_board.edited': 'Answer changed',
    'aalim_board.taken_off': 'Answer taken off the board',
    'aalim_board.discarded': 'Question discarded',
    'khadim.sistani_enabled': 'MWA Khadim answers from Sistani.org turned on',
    'khadim.sistani_disabled': 'MWA Khadim answers from Sistani.org turned off',
    'khadim.questions_enabled': 'MWA Khadim started keeping questions',
    'khadim.questions_disabled': 'MWA Khadim stopped keeping questions',
    'khadim.question_deleted': 'MWA Khadim question deleted'
  })[action] || action;
const activityNote = (row) =>
  row.note ||
  (row.action === 'events_merged'
    ? `Combined programme: ${row.diff?.title || '—'}. The other booking was removed.`
    : '');
export default function AuditLog() {
  const [draft, setDraft] = useState(blank),
    [filters, setFilters] = useState(blank),
    [rows, setRows] = useState([]),
    [cursor, setCursor] = useState(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState('');
  const generation = useRef(0);
  async function load(nextFilters, nextCursor = null, append = false) {
    const request = ++generation.current;
    setBusy(true);
    setError('');
    try {
      const result = await getAuditEntries({ ...nextFilters, cursor: nextCursor });
      if (request !== generation.current) return;
      setRows((previous) => (append ? [...previous, ...result.entries] : result.entries));
      setCursor(result.cursor);
    } catch (e) {
      if (request === generation.current) setError(e.message || 'Could not load the activity log.');
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }
  useEffect(() => {
    load(blank);
    return () => {
      generation.current++;
    };
  }, []);
  const field = (key, value) => setDraft((state) => ({ ...state, [key]: value }));
  function apply(e) {
    e.preventDefault();
    setFilters(draft);
    setRows([]);
    setCursor(null);
    load(draft);
  }
  return (
    <section className="audit-log">
      <h2>Activity audit log</h2>
      <p className="muted">
        Showing changes and decisions first. Choose Access activity or All activity to review
        sign-ins and page openings. Dates and times use Australia/Sydney; load older entries when
        needed.
      </p>
      <form className="audit-filters" onSubmit={apply}>
        <div>
          <label htmlFor="audit-user">User email or ID</label>
          <input
            id="audit-user"
            value={draft.user}
            onChange={(e) => field('user', e.target.value)}
            placeholder="All users"
          />
        </div>
        <div>
          <label htmlFor="audit-from">From date</label>
          <input
            id="audit-from"
            type="date"
            value={draft.from}
            onChange={(e) => field('from', e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="audit-to">To date</label>
          <input
            id="audit-to"
            type="date"
            min={draft.from || undefined}
            value={draft.to}
            onChange={(e) => field('to', e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="audit-module">Module</label>
          <select
            id="audit-module"
            value={draft.module}
            onChange={(e) => field('module', e.target.value)}
          >
            <option value="">All modules</option>
            {MODULES.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="audit-activity">Activity</label>
          <select
            id="audit-activity"
            value={draft.activity}
            onChange={(e) => field('activity', e.target.value)}
          >
            <option value="changes">Changes and decisions</option>
            <option value="access">Sign-ins and navigation</option>
            <option value="all">All activity</option>
          </select>
        </div>
        <button className="btn pri" disabled={busy}>
          Apply filters
        </button>
        <button
          className="btn"
          type="button"
          disabled={busy}
          onClick={() => {
            setDraft(blank);
            setFilters(blank);
            load(blank);
          }}
        >
          Clear
        </button>
        <button
          type="button"
          className="btn alt"
          disabled={busy}
          onClick={() => {
            setDraft({ ...filters });
          }}
        >
          Cancel
        </button>
      </form>
      {error && (
        <p className="err" role="alert">
          {error}{' '}
          <button className="btn" disabled={busy} onClick={() => load(filters)}>
            Retry
          </button>
        </p>
      )}
      <p className="muted" aria-live="polite">
        {busy ? 'Loading activity…' : `${rows.length} matching entries loaded`}
      </p>
      <div className="wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>User</th>
              <th>Module</th>
              <th>Activity</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  {row.timestamp
                    ? new Date(row.timestamp).toLocaleString('en-AU', {
                        timeZone: 'Australia/Sydney',
                        dateStyle: 'medium',
                        timeStyle: 'short'
                      })
                    : '—'}
                </td>
                <td>{row.userEmail || row.userId || 'System / public'}</td>
                <td>{MODULES.find(([id]) => id === row.module)?.[1] || row.module}</td>
                <td>
                  {activityLabel(row.action)}
                  <small className="audit-entity">
                    {row.entityType} · {row.entityId}
                  </small>
                </td>
                <td>
                  {activityNote(row)}
                  {row.diff && (
                    <details>
                      <summary>View changes</summary>
                      <pre>{JSON.stringify(row.diff, null, 2)}</pre>
                    </details>
                  )}
                </td>
              </tr>
            ))}
            {!busy && !rows.length && (
              <tr>
                <td colSpan={5}>
                  {cursor
                    ? 'No matches in this batch. Load more to search older activity.'
                    : 'No activity matches these filters.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="audit-pagination">
        <button className="btn" disabled={busy} onClick={() => load(filters)}>
          Refresh
        </button>
        {cursor && (
          <button className="btn pri" disabled={busy} onClick={() => load(filters, cursor, true)}>
            Load older activity
          </button>
        )}
      </div>
    </section>
  );
}
