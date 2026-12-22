import React, { useEffect, useRef, useState } from 'react';
import {
  Users,
  CalendarDays,
  ClipboardList,
  Inbox,
  Repeat2,
  Bell,
  Settings,
  Download,
  ExternalLink,
  ShieldCheck,
  Info,
  Search,
  Plus,
  FileSpreadsheet,
  Filter,
  ArrowUpDown,
  AlertCircle,
  ListChecks
} from 'lucide-react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import { goAdminBack } from '@calendar/utils/adminNavigation.mjs';
import {
  niazApi,
  importColumns,
  importMapping,
  mapImportRows,
  importTemplate,
  readImport,
  workbook,
  download
} from './niaz-client.js';
import './registrations.css';
import './niaz.css';
import NiazEventEditor from './NiazEventEditor.jsx';
import NiazAssignmentWorkspace from './NiazAssignmentWorkspace.jsx';
import NiazMonthPicker from './NiazMonthPicker.jsx';
import { getHijriSettings } from '@calendar/services/calendarSettingsService.js';
import { currentMonthKey, gregorianMonthsForHijri, monthKey } from './niaz-months.mjs';
const dayKey = (value) =>
  value
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Australia/Sydney',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date(value))
    : '';
const empty = () => ({
  name: '',
  email: '',
  phone: '',
  publicConsent: false,
  active: true,
  notes: '',
  revision: 0
});
const description = {
  eois: 'Sponsorship Requests',
  dashboard: 'Monthly Programme Dashboard',
  workspace: 'Assign Sponsors',
  assignments: 'Sponsorship History',
  sponsors: 'Sponsor Directory',
  notifications: 'Notification delivery status'
};
const sectionIcons = {
  sponsors: Users,
  dashboard: CalendarDays,
  workspace: ListChecks,
  assignments: ClipboardList,
  eois: Inbox,
  programmes: Repeat2,
  notifications: Bell
};
const sectionHelp = {
  sponsors: 'Manage sponsor contacts, consent and import records.',
  dashboard: 'Review monthly sponsorship and arrangement coverage.',
  workspace: 'Match one or more public MWA programmes with active sponsors.',
  assignments:
    'Read-only records of event sponsorships and changes. Use the monthly dashboard to edit current arrangements.',
  eois: 'Review verified-contact offers independently for each programme.',
  programmes:
    'Manage yearly programme commitments. Review next-year occurrences before confirming them.',
  notifications: 'Review queued notices and attention records. Acknowledgment is not resolution.'
};
const recordStatus = (row) =>
  row.proposal
    ? 'Pending review'
    : row.state ||
      row.status ||
      (row.events?.some((event) => event.status === 'pending')
        ? 'Pending'
        : row.events?.every((event) => event.status === 'approved')
          ? 'Approved'
          : 'Programme');
export default function NiazAdmin() {
  const notificationTools = new URLSearchParams(location.search).get('tools') === 'notifications';
  const requestedTab = new URLSearchParams(location.search).get('tab');
  const initialTab = notificationTools
    ? 'notifications'
    : ['eois', 'dashboard', 'workspace', 'assignments', 'sponsors'].includes(requestedTab)
      ? requestedTab
      : 'eois';
  const session = useAuth(),
    allowed =
      session.isAdmin &&
      (!notificationTools || session.canAccess('tools-automation')) &&
      ['niaz', 'niaz-read', 'niaz-finance'].some((id) => session.canAccess(id));
  const [permissions, setPermissions] = useState(null),
    [tab, setTab] = useState(initialTab),
    [rows, setRows] = useState([]),
    [next, setNext] = useState(null),
    [draft, setDraft] = useState(null),
    [pageDirty, setDirty] = useState(false),
    [editorDirty, setEditorDirty] = useState({}),
    [query, setQuery] = useState(''),
    [status, setStatus] = useState(''),
    [year, setYear] = useState('');
  const importFile = useRef(null);
  const [from, setFrom] = useState(''),
    [to, setTo] = useState(''),
    [filtersOpen, setFiltersOpen] = useState(false),
    [sort, setSort] = useState({ key: 'name', direction: 1 });
  const dirty = pageDirty || Object.values(editorDirty).some(Boolean);
  function markEditor(key, value) {
    setEditorDirty((current) => ({ ...current, [key]: value }));
  }
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [date, setDate] = useState(''),
    [events, setEvents] = useState([]),
    [detail, setDetail] = useState(null),
    [assignDraft, setAssignDraft] = useState({
      sponsorId: '',
      type: 'one_time',
      role: 'joint',
      seriesId: '',
      inKind: '',
      notes: '',
      revision: 0
    });
  const [importData, setImportData] = useState(null),
    [mapping, setMapping] = useState({}),
    [preview, setPreview] = useState(null),
    [offset, setOffset] = useState(0);
  const [expandedId, setExpandedId] = useState(null);
  const [settings, setSettings] = useState({
    notificationEnabled: false,
    threeDayFollowup: false,
    coordinatorEmails: []
  });
  const [month, setMonth] = useState(() => currentMonthKey('gregorian')),
    [monthMode, setMonthMode] = useState('gregorian'),
    [monthOverrides, setMonthOverrides] = useState([]);
  const generation = useRef(0),
    active = useRef(false),
    dataUid = useRef(null);
  active.current = allowed;
  async function run(action) {
    const ticket = generation.current,
      uid = session.user?.uid;
    setBusy(true);
    setError('');
    try {
      const result = await action();
      if (ticket !== generation.current || !active.current || session.user?.uid !== uid) return;
      return result;
    } catch (problem) {
      if (ticket === generation.current && active.current) setError(problem.message);
    } finally {
      if (ticket === generation.current && active.current) setBusy(false);
    }
  }
  async function dashboardRows() {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { items: [], next: null };
    const months = monthMode === 'hijri' ? gregorianMonthsForHijri(month, monthOverrides) : [month];
    const pages = await Promise.all(months.map((value) => niazApi('/dashboard?month=' + value)));
    const items = pages.flatMap((page) => page.items);
    return {
      items:
        monthMode === 'hijri'
          ? items.filter((row) => monthKey(row.startAt, 'hijri', monthOverrides) === month)
          : items,
      next: null
    };
  }
  async function load(which = tab, after = '') {
    const ticket = generation.current,
      result =
        which === 'dashboard'
          ? await dashboardRows()
          : await niazApi('/' + which + (after ? '?after=' + encodeURIComponent(after) : ''));
    if (!active.current || ticket !== generation.current) return;
    if (['sponsors', 'assignments', 'programmes', 'eois'].includes(which) && !after) {
      let cursor = result.next;
      while (cursor) {
        const page = await niazApi('/' + which + '?after=' + encodeURIComponent(cursor));
        result.items.push(...page.items);
        cursor = page.next;
        if (result.items.length >= 10000 && cursor)
          throw Error('This view exceeds 10,000 records; request a scoped server report.');
      }
      result.next = null;
      if (!active.current || ticket !== generation.current) return;
    }
    if (which === 'eois' && !after) {
      let cursor = '',
        all = [];
      do {
        const page = await niazApi(
          '/proposals' + (cursor ? '?after=' + encodeURIComponent(cursor) : '')
        );
        all.push(...page.items.map((row) => ({ ...row, proposal: true })));
        cursor = page.next;
        if (all.length >= 10000 && cursor) throw Error('Proposal review exceeds 10,000 records.');
      } while (cursor);
      result.items.push(...all);
      if (!active.current || ticket !== generation.current) return;
    }
    setRows((current) => (after ? [...current, ...result.items] : result.items));
    setNext(result.next);
  }
  useEffect(() => {
    setEditorDirty({});
    generation.current++;
    dataUid.current = session.user?.uid;
    setRows([]);
    setPermissions(null);
    setDraft(null);
    setDetail(null);
    setPreview(null);
    setImportData(null);
    setError('');
    setNotice('');
    setBusy(false);
    setDirty(false);
    setTab(initialTab);
    setQuery('');
    setYear('');
    setStatus('');
    setEvents([]);
    setDate('');
    setMonthMode('gregorian');
    setMonth(currentMonthKey('gregorian'));
    setMonthOverrides([]);
    setSettings({ notificationEnabled: false, threeDayFollowup: false, coordinatorEmails: [] });
    setAssignDraft({
      sponsorId: '',
      type: 'one_time',
      role: 'joint',
      seriesId: '',
      inKind: '',
      notes: '',
      revision: 0
    });
    if (allowed)
      run(async () => {
        const p = await niazApi('/session');
        if (!active.current) return;
        setPermissions(p);
        if (initialTab !== 'workspace') await load(initialTab);
      });
    return () => {
      generation.current++;
    };
  }, [allowed, session.user?.uid]);
  useEffect(() => {
    window.mwaPageReady?.();
  }, []);
  useEffect(() => {
    const warn = (event) => {
      if (dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  function leave() {
    if (dirty && !confirm('Leave this editor? Unsaved changes will be lost.')) return false;
    setDirty(false);
    setEditorDirty({});
    setDraft(null);
    setDetail(null);
    setImportData(null);
    setPreview(null);
    return true;
  }
  function changeTab(value) {
    if (!leave()) return;
    setExpandedId(null);
    setQuery('');
    setYear('');
    setStatus('');
    setFrom('');
    setTo('');
    generation.current++;
    setTab(value);
    setRows([]);
    setNext(null);
    setNotice('');
    if (value !== 'workspace') run(() => load(value));
  }
  async function openEvent(eventId) {
    const ticket = generation.current;
    const value = await niazApi('/event?eventId=' + encodeURIComponent(eventId));
    if (active.current && ticket === generation.current) setDetail(value);
  }
  async function exportRows() {
    const sheets = {};
    for (const key of Object.keys(description).filter((key) => key !== 'workspace')) {
      const all = [];
      let after = '';
      for (let page = 0; page < 100; page++) {
        const value =
          key === 'dashboard'
            ? await dashboardRows()
            : await niazApi('/' + key + (after ? '?after=' + encodeURIComponent(after) : ''));
        all.push(...value.items);
        after = value.next;
        if (!after) break;
        if (page === 99) throw Error('Export exceeds 10,000 records. Narrow the report.');
      }
      sheets[description[key]] = all;
    }
    if (permissions?.finance) {
      const all = [];
      let after = '';
      for (let page = 0; page < 100; page++) {
        const value = await niazApi(
          '/sandbox-ledger' + (after ? '?after=' + encodeURIComponent(after) : '')
        );
        all.push(...value.items);
        after = value.next;
        if (!after) break;
        if (page === 99)
          throw Error('TEST finance export exceeds 10,000 records. Request a scoped report.');
      }
      sheets['TEST contributions - NOT live'] = all;
    }
    await niazApi('/export-audit', { reports: Object.keys(sheets) });
    if (active.current) download(await workbook(sheets), 'MWA Niaz Register.xlsx');
  }
  if (session.loading || (allowed && dataUid.current !== session.user?.uid))
    return (
      <section className="admin-console niaz-page">
        <AdminBackButton />
        <p className="niaz-message" role="status">
          Checking Niaz access...
        </p>
      </section>
    );
  if (!allowed)
    return (
      <section className="admin-console niaz-page">
        <AdminBackButton />
        <div className="niaz-empty">
          <ShieldCheck size={32} aria-hidden="true" />
          <h1>Niaz Administration</h1>
          <p role="alert">Niaz access is not assigned. Sign in with an authorised account.</p>
        </div>
      </section>
    );
  const filtered = rows
    .filter(
      (row) =>
        (!query || JSON.stringify(row).toLowerCase().includes(query.toLowerCase())) &&
        (!year || String(row.year) === year) &&
        (!from || dayKey(row.eventStartAt || row.createdAt) >= from) &&
        (!to || dayKey(row.eventStartAt || row.createdAt) <= to) &&
        (!status ||
          (tab === 'sponsors'
            ? status === 'active'
              ? row.active === true
              : row.active !== true
            : row.status === status) ||
          row.eventLifecycle === status ||
          row.events?.some((e) => e.status === status))
    )
    .sort((a, b) =>
      tab === 'sponsors'
        ? String(
            sort.key === 'active' ? (a.active ? 'Active' : 'Inactive') : a[sort.key] || ''
          ).localeCompare(
            String(sort.key === 'active' ? (b.active ? 'Active' : 'Inactive') : b[sort.key] || ''),
            undefined,
            { numeric: true, sensitivity: 'base' }
          ) * sort.direction
        : 0
    );
  return (
    <section className="admin-console niaz-page niaz-admin" aria-labelledby="niaz-admin-title">
      <AdminBackButton
        disabled={busy}
        onBack={
          draft || detail || importData
            ? leave
            : notificationTools
              ? () => {
                  if (leave()) location.assign('/tools-automation/?tab=notifications');
                }
              : dirty
                ? () => {
                    if (leave()) goAdminBack();
                  }
                : undefined
        }
      />
      <header className="niaz-heading">
        <div>
          <div className="eyebrow">MWA ADMINISTRATION</div>
          <h1 id="niaz-admin-title">
            {notificationTools ? 'Niaz Notification Tools' : 'Niaz Administration'}
          </h1>
          <p>
            {notificationTools
              ? 'Tools & Automation · Delivery controls and technical status'
              : 'Coordinate sponsorships, programme coverage and arrangements in one place.'}
          </p>
        </div>
        <div className="niaz-access" aria-label="Current Niaz access">
          <ShieldCheck size={16} aria-hidden="true" />
          {permissions
            ? permissions.manage
              ? 'Coordinator management'
              : 'Read-only access'
            : 'Checking permissions'}
          {permissions?.finance && <span>Finance reports</span>}
          {session.isOwner && <span>Super Admin</span>}
        </div>
      </header>
      <nav className="niaz-tabs" aria-label="Niaz sections">
        {Object.entries(description)
          .filter(([key]) =>
            notificationTools ? key === 'notifications' : key !== 'notifications'
          )
          .map(([key, label]) => {
            const Icon = sectionIcons[key];
            return (
              <button
                key={key}
                type="button"
                disabled={busy}
                aria-pressed={tab === key}
                onClick={() => changeTab(key)}
              >
                <Icon size={18} aria-hidden="true" />
                {label}
              </button>
            );
          })}
        {notificationTools && (
          <button
            type="button"
            disabled={busy}
            aria-pressed={tab === 'settings'}
            onClick={() => {
              if (!leave()) return;
              setTab('settings');
              setRows([]);
              run(async () => setSettings(await niazApi('/settings')));
            }}
          >
            <Settings size={18} aria-hidden="true" />
            Notification settings
          </button>
        )}
      </nav>
      {!notificationTools && (
        <div className="registration-actions niaz-toolbar mwa-module-menu">
          <button className="btn alt" disabled={busy} onClick={() => run(exportRows)}>
            <Download size={16} aria-hidden="true" />
            Export register
          </button>
          <a className="text-link" href="/niaz/">
            Sponsor EOI / own history
            <ExternalLink size={15} aria-hidden="true" />
          </a>
        </div>
      )}
      {error && (
        <p className="niaz-message niaz-error" role="alert">
          <AlertCircle size={18} aria-hidden="true" />
          {error}
        </p>
      )}
      {notice && (
        <p className="niaz-message" role="status">
          {notice}
        </p>
      )}
      {!draft && !detail && !importData && (
        <div className="niaz-section-heading">
          <div>
            <h2>{tab === 'settings' ? 'Notification settings' : description[tab]}</h2>
            <p>
              {tab === 'settings'
                ? 'Only the Super Admin can change delivery settings. Saving is not a delivery test.'
                : sectionHelp[tab]}
            </p>
          </div>
          {!['settings', 'workspace'].includes(tab) && (
            <span className="niaz-badge">
              {filtered.length} loaded record{filtered.length === 1 ? '' : 's'}
            </span>
          )}
        </div>
      )}
      {tab === 'workspace' && !detail && (
        <NiazAssignmentWorkspace
          manage={permissions?.manage}
          onEditEvent={(eventId) => run(() => openEvent(eventId))}
          onDirty={(value) => markEditor('assignment-workspace', value)}
        />
      )}
      {tab === 'settings' && (
        <form
          className="registration-editor"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              setSettings(await niazApi('/settings', settings));
              setDirty(false);
              setNotice('Notification settings saved. Activation does not prove email delivery.');
            });
          }}
        >
          <fieldset disabled={!session.isOwner || busy}>
            <legend>Super Admin email delivery setup</legend>
            <p>
              Individual notification switches, timing and frequency are in{' '}
              <a href="/tools-automation/?tab=notifications" target="_top">
                Tools & Automation · Notification Settings
              </a>
              . This setup controls the module delivery prerequisite and authorised coordinator
              recipients.
            </p>
            <label>
              Coordinator emails (one per line; active Niaz permission required)
              <textarea
                value={settings.coordinatorEmails?.join('\n') || ''}
                onChange={(e) => {
                  setSettings({
                    ...settings,
                    coordinatorEmails: e.target.value
                      .split('\n')
                      .map((value) => value.trim())
                      .filter(Boolean)
                  });
                  setDirty(true);
                }}
              />
            </label>
            {[['notificationEnabled', 'Enable the Niaz email delivery setup']].map(
              ([key, label]) => (
                <label className="registration-check" key={key}>
                  <input
                    type="checkbox"
                    checked={settings[key] === true}
                    onChange={(e) => {
                      setSettings({ ...settings, [key]: e.target.checked });
                      setDirty(true);
                    }}
                  />
                  {label}
                </label>
              )
            )}
            <div className="registration-actions">
              <button
                type="button"
                className="btn alt"
                onClick={() => {
                  setSettings({ ...settings, coordinatorEmails: [], notificationEnabled: false });
                  setDirty(true);
                }}
              >
                Clear
              </button>
              <button type="button" className="btn alt" onClick={() => changeTab('eois')}>
                Cancel
              </button>
              <button className="btn">Save notification settings</button>
            </div>
          </fieldset>
          <p>
            Delivery uses the existing connected Gmail mailbox. No SMS sender or additional payment
            processor is introduced.
          </p>
        </form>
      )}
      {!['settings', 'workspace'].includes(tab) && !draft && !detail && !importData && (
        <>
          {tab === 'dashboard' && (
            <form
              className="registration-editor"
              onSubmit={(e) => {
                e.preventDefault();
                run(() => load('dashboard'));
              }}
            >
              <NiazMonthPicker
                mode={monthMode}
                value={month}
                onModeChange={(value) =>
                  run(async () => {
                    const overrides =
                      value === 'hijri' ? (await getHijriSettings()).overrides || [] : [];
                    setMonthOverrides(overrides);
                    setMonthMode(value);
                    setMonth(currentMonthKey(value, overrides));
                    setRows([]);
                  })
                }
                onChange={(value) => {
                  setMonth(value);
                  setRows([]);
                }}
              />
              <div className="registration-actions">
                <button
                  type="button"
                  className="btn alt"
                  onClick={() => {
                    setMonth(currentMonthKey(monthMode, monthOverrides));
                    setRows([]);
                  }}
                >
                  Clear
                </button>
                <button type="button" className="btn alt" onClick={() => changeTab('eois')}>
                  Cancel
                </button>
                <button className="btn alt" disabled={busy}>
                  Refresh monthly dashboard
                </button>
              </div>
              {monthMode === 'hijri' && (
                <p className="niaz-hint">
                  Hijri months follow Calendar Management settings and may change after moon
                  sighting.
                </p>
              )}
              <p>
                Use search for compatible badges such as No sponsor, EOI pending, MWA arranged or
                Arrangement confirmed.
              </p>
            </form>
          )}
          <div className="registration-actions niaz-directory-tools">
            {tab === 'assignments' && (
              <button
                className="btn alt"
                onClick={() =>
                  run(async () => {
                    await niazApi('/export-audit', { reports: ['Filtered sponsorship history'] });
                    download(
                      await workbook({ 'Sponsorship History': filtered }),
                      'MWA Sponsorship History.xlsx'
                    );
                  })
                }
              >
                <Download size={16} />
                Export filtered history
              </button>
            )}
            <button
              className="btn alt"
              type="button"
              aria-label="Filter records"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen(!filtersOpen)}
            >
              <Filter size={17} />
              Filters
            </button>
            {tab === 'sponsors' && (
              <>
                {permissions?.manage && (
                  <>
                    <button className="btn" onClick={() => setDraft(empty())}>
                      <Plus size={16} />
                      Create
                    </button>
                    <button
                      className="btn alt"
                      onClick={() =>
                        run(async () =>
                          download(await importTemplate(), 'mwa-niaz-import-template.xlsx')
                        )
                      }
                    >
                      <FileSpreadsheet size={16} />
                      Download Import Template
                    </button>
                    <button className="btn alt" onClick={() => importFile.current?.click()}>
                      Import
                    </button>
                    <input
                      ref={importFile}
                      hidden
                      type="file"
                      accept=".xlsx,.csv"
                      onChange={(e) => {
                        const file = e.target.files[0];
                        e.target.value = '';
                        if (file)
                          run(async () => {
                            const value = await readImport(file);
                            setImportData(value);
                            setMapping(importMapping(value.headers));
                          });
                      }}
                    />
                  </>
                )}
                <button
                  className="btn alt"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await niazApi('/export-audit', { reports: ['Filtered sponsor directory'] });
                      download(await workbook({ Sponsors: filtered }), 'MWA Niaz Sponsors.xlsx');
                    })
                  }
                >
                  <Download size={16} />
                  Export sponsors
                </button>
              </>
            )}
          </div>
          {filtersOpen && (
            <div className="niaz-filters">
              <label>
                Search
                <input
                  placeholder="Name, email, mobile or event"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  type="search"
                />
              </label>
              {tab !== 'sponsors' && (
                <label>
                  Year
                  <input
                    value={year}
                    onChange={(e) => setYear(e.target.value)}
                    placeholder="All years"
                  />
                </label>
              )}
              {tab === 'assignments' && (
                <>
                  <label>
                    From date
                    <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                  </label>
                  <label>
                    To date
                    <input
                      type="date"
                      min={from}
                      value={to}
                      onChange={(e) => setTo(e.target.value)}
                    />
                  </label>
                </>
              )}
              <label>
                Status
                <select
                  aria-label="Status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                >
                  <option value="">All statuses</option>
                  {(tab === 'sponsors'
                    ? ['active', 'inactive']
                    : [
                        'pending',
                        'approved',
                        'rejected',
                        'withdrawn',
                        'proposed',
                        'paused',
                        'cancelled',
                        'fulfilled'
                      ]
                  ).map((value) => (
                    <option value={value} key={value}>
                      {value[0].toUpperCase() + value.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="btn alt"
                onClick={() => {
                  setQuery('');
                  setYear('');
                  setStatus('');
                  setFrom('');
                  setTo('');
                }}
              >
                Clear filters
              </button>
            </div>
          )}
          {tab === 'sponsors' && filtered.length > 0 && (
            <div className="niaz-table-wrap">
              <table className="niaz-directory">
                <caption className="sr-only">Sponsor Directory</caption>
                <thead>
                  <tr>
                    {[
                      ['name', 'Name'],
                      ['email', 'Email'],
                      ['phone', 'Phone'],
                      ['active', 'Status']
                    ].map(([key, label]) => (
                      <th
                        key={key}
                        aria-sort={
                          sort.key === key
                            ? sort.direction === 1
                              ? 'ascending'
                              : 'descending'
                            : 'none'
                        }
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setSort({ key, direction: sort.key === key ? -sort.direction : 1 })
                          }
                        >
                          {label}
                          <ArrowUpDown size={14} />
                        </button>
                      </th>
                    ))}
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((row) => (
                    <tr key={row.id}>
                      <td>{row.name}</td>
                      <td>{row.email || '—'}</td>
                      <td>{row.phone || '—'}</td>
                      <td>
                        <span className="niaz-badge">{row.active ? 'Active' : 'Inactive'}</span>
                      </td>
                      <td>
                        {permissions?.manage && (
                          <button
                            className="btn alt"
                            onClick={() => {
                              setDraft(row);
                              setDirty(false);
                            }}
                          >
                            Edit
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {tab === 'dashboard' && filtered.length > 0 && (
            <div className="niaz-table-wrap">
              <table className="niaz-directory">
                <caption className="sr-only">Monthly Programme Dashboard</caption>
                <thead>
                  <tr>
                    <th>Programme</th>
                    <th>Date</th>
                    <th>Sponsorship status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <strong>{row.title}</strong>
                      </td>
                      <td>
                        {new Date(row.startAt).toLocaleDateString('en-AU', {
                          timeZone: 'Australia/Sydney',
                          weekday: 'short',
                          day: 'numeric',
                          month: 'long'
                        })}
                      </td>
                      <td>{row.badges.join(' · ')}</td>
                      <td>
                        <button
                          type="button"
                          className="btn alt"
                          onClick={() => run(() => openEvent(row.eventId))}
                        >
                          View arrangements
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!filtered.length && !busy && !error && (
            <div className="niaz-empty">
              <Search size={28} aria-hidden="true" />
              <h3>{rows.length ? 'No matching records' : 'No records yet.'}</h3>
              <p>
                {rows.length
                  ? 'Change the search, year or status to see other loaded records.'
                  : tab === 'sponsors'
                    ? 'Create a sponsor or preview an import to get started.'
                    : sectionHelp[tab]}
              </p>
            </div>
          )}
          {!['sponsors', 'dashboard'].includes(tab) && filtered.length > 0 && (
            <div className="niaz-table-wrap">
              <table className="niaz-directory">
                <caption className="sr-only">{description[tab]}</caption>
                <thead>
                  <tr>
                    <th>Sponsor</th>
                    <th>Programme</th>
                    <th>Date</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((row) => (
                    <React.Fragment key={row.id}>
                      <tr>
                        <td>{row.name || row.applicantName || '—'}</td>
                        <td>
                          {row.eventTitle ||
                            row.events
                              ?.map((event) => event.eventTitle)
                              .filter(Boolean)
                              .join(' · ') ||
                            '—'}
                        </td>
                        <td>
                          {row.eventStartAt || row.createdAt
                            ? new Date(row.eventStartAt || row.createdAt).toLocaleDateString(
                                'en-AU',
                                { timeZone: 'Australia/Sydney' }
                              )
                            : '—'}
                        </td>
                        <td>
                          <span className="niaz-badge">{recordStatus(row)}</span>
                        </td>
                        <td>
                          <button
                            className="btn alt"
                            type="button"
                            aria-expanded={expandedId === row.id}
                            onClick={() => setExpandedId(expandedId === row.id ? null : row.id)}
                          >
                            Details
                          </button>
                        </td>
                      </tr>
                      {expandedId === row.id && (
                        <tr className="niaz-expanded-row">
                          <td colSpan="5">
                            <article className="niaz-record">
                              <div className="niaz-record-heading">
                                <h2>
                                  {row.name ||
                                    row.applicantName ||
                                    row.title ||
                                    (tab === 'notifications'
                                      ? 'Notification review'
                                      : tab === 'eois'
                                        ? 'Sponsorship request'
                                        : tab === 'programmes'
                                          ? 'Permanent commitment'
                                          : 'Programme sponsorship')}
                                </h2>
                                <span className="niaz-badge">
                                  {tab === 'sponsors'
                                    ? row.active
                                      ? 'Active'
                                      : 'Inactive'
                                    : tab === 'eois'
                                      ? row.proposal
                                        ? 'Pending review'
                                        : row.events?.some((e) => e.status === 'pending')
                                          ? 'Pending'
                                          : row.events?.every((e) => e.status === 'approved')
                                            ? 'Approved'
                                            : row.status
                                      : row.state || row.status || 'Programme'}
                                </span>
                              </div>
                              {tab === 'eois' && (
                                <p className="niaz-request-events">
                                  {row.proposal
                                    ? row.eventTitle
                                    : row.events
                                        ?.map(
                                          (event) => event.eventTitle || 'Programme unavailable'
                                        )
                                        .join(' · ')}
                                </p>
                              )}
                              <details className="niaz-record-details">
                                <summary>
                                  View details{permissions?.manage ? ' / review' : ''}
                                </summary>
                                <small className="niaz-reference">
                                  {row.createdAt
                                    ? 'Recorded ' +
                                      new Date(row.createdAt).toLocaleDateString('en-AU', {
                                        timeZone: 'Australia/Sydney'
                                      })
                                    : sectionHelp[tab]}
                                </small>
                                {row.eventReviewRequired && (
                                  <p role="status">
                                    Event {row.eventLifecycle || 'changed'} - coordinator review
                                    required.
                                  </p>
                                )}
                                {row.nameReviewRequired && (
                                  <p role="status">
                                    An applicant supplied a different name. Review the EOI; the
                                    directory name and contacts were preserved.
                                  </p>
                                )}
                                {tab === 'notifications' ? (
                                  <>
                                    <p>
                                      {row.kind} · {row.state} · Attempts: {row.attempts || 0}
                                    </p>
                                    {row.lastError && <p role="status">{row.lastError}</p>}
                                    <p>
                                      {row.completedAt
                                        ? 'Completed: ' + row.completedAt
                                        : 'Next attempt: ' +
                                          (row.nextAttempt
                                            ? new Date(row.nextAttempt).toLocaleString('en-AU', {
                                                timeZone: 'Australia/Sydney'
                                              })
                                            : 'Scheduled')}
                                      . Delivery status is not proof of mailbox receipt.
                                    </p>
                                    {row.state === 'attention' && (
                                      <>
                                        <p>
                                          Acknowledgment only records that this was reviewed. It
                                          does not resolve the conflict, resend a notice or retry
                                          delivery.
                                        </p>
                                        {row.acknowledgment ? (
                                          <p>
                                            Review acknowledged:{' '}
                                            {new Date(row.acknowledgment.at).toLocaleString(
                                              'en-AU',
                                              { timeZone: 'Australia/Sydney' }
                                            )}
                                            . Attention remains outstanding.
                                          </p>
                                        ) : (
                                          permissions?.manage && (
                                            <button
                                              className="btn alt"
                                              disabled={busy}
                                              onClick={() =>
                                                run(async () => {
                                                  await niazApi('/attention-acknowledge', {
                                                    id: row.id
                                                  });
                                                  await load();
                                                  setNotice(
                                                    'Review acknowledged only. Attention remains outstanding; no delivery or retry was triggered.'
                                                  );
                                                })
                                              }
                                            >
                                              Acknowledge review only
                                            </button>
                                          )
                                        )}
                                      </>
                                    )}
                                  </>
                                ) : tab === 'sponsors' ? (
                                  <>
                                    <p>
                                      {row.email} {row.phone}
                                    </p>
                                    <p>
                                      {row.active ? 'Active' : 'Inactive'} ·{' '}
                                      {row.publicConsent
                                        ? 'Public name consented'
                                        : 'Private sponsor'}{' '}
                                      · {row.verification}
                                    </p>
                                    {permissions?.manage && (
                                      <button
                                        className="btn alt"
                                        onClick={() => {
                                          setDraft(row);
                                          setDirty(false);
                                        }}
                                      >
                                        Edit sponsor
                                      </button>
                                    )}
                                  </>
                                ) : (
                                  <>
                                    <p>
                                      {tab === 'dashboard'
                                        ? row.badges?.join(' · ')
                                        : 'Type: ' +
                                          (row.type || 'permanent') +
                                          ' · Status: ' +
                                          row.status +
                                          ' · Year: ' +
                                          (row.year || 'series commitment')}
                                    </p>
                                    {row.eventTitle && (
                                      <p>
                                        {row.eventTitle}
                                        {row.eventStartAt
                                          ? ' · ' +
                                            new Date(row.eventStartAt).toLocaleDateString('en-AU', {
                                              timeZone: 'Australia/Sydney'
                                            })
                                          : ''}
                                      </p>
                                    )}
                                    {row.eventId && (
                                      <button
                                        className="btn alt"
                                        onClick={() => run(() => openEvent(row.eventId))}
                                      >
                                        Event sponsorship detail
                                      </button>
                                    )}
                                    {tab === 'eois' &&
                                      row.events?.map((event) => (
                                        <div className="niaz-event-review" key={event.eventId}>
                                          <p>
                                            {event.eventTitle || 'Programme details unavailable'} ·{' '}
                                            {event.eventStartAt
                                              ? new Date(event.eventStartAt).toLocaleString(
                                                  'en-AU',
                                                  { timeZone: 'Australia/Sydney' }
                                                )
                                              : 'Date unavailable'}
                                            : {event.status}
                                          </p>
                                          {event.status === 'pending' && permissions?.manage && (
                                            <NiazDecision
                                              row={row}
                                              event={event}
                                              busy={busy}
                                              onDirty={(value) =>
                                                markEditor(
                                                  'decision:' + row.id + ':' + event.eventId,
                                                  value
                                                )
                                              }
                                              onSave={(body) =>
                                                run(async () => {
                                                  await niazApi('/decision', body);
                                                  markEditor(
                                                    'decision:' + row.id + ':' + event.eventId,
                                                    false
                                                  );
                                                  await load();
                                                })
                                              }
                                            />
                                          )}
                                        </div>
                                      ))}
                                    {tab === 'eois' && (
                                      <>
                                        <p>
                                          Applicant: {row.applicantName || 'Name not available'}.
                                          Contact verified for EOI submission; this is not
                                          membership verification.
                                        </p>
                                        <p>Offer details: {row.notes || 'Not provided'}</p>
                                        <p>
                                          Additional Offers / Requests:{' '}
                                          {row.inKind || 'Not provided'}
                                        </p>
                                        {row.alternatives?.map((event, index) => (
                                          <p key={index}>
                                            Alternative proposal:{' '}
                                            {event.title || 'Programme details unavailable'} ·{' '}
                                            {event.status} · {event.reason}
                                          </p>
                                        ))}
                                      </>
                                    )}
                                    {['eois', 'programmes'].includes(tab) &&
                                      permissions?.manage && (
                                        <NiazActions
                                          row={row}
                                          section={row.proposal ? 'assignments' : tab}
                                          busy={busy}
                                          onDirty={(value) => markEditor('action:' + row.id, value)}
                                          onSave={(path, body) =>
                                            run(async () => {
                                              const result = await niazApi(path, body);
                                              if (path === '/annual-propose')
                                                setNotice(
                                                  result.proposed +
                                                    ' proposals created. Nothing has been approved or published.'
                                                );
                                              if (path === '/eoi-alternative')
                                                setNotice(
                                                  'Alternative proposed only. Applicant must accept through a new EOI; no assignment has been moved.'
                                                );
                                              markEditor('action:' + row.id, false);
                                              await load();
                                              return true;
                                            })
                                          }
                                        />
                                      )}
                                  </>
                                )}
                              </details>
                            </article>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {next && (
            <button className="btn alt" disabled={busy} onClick={() => run(() => load(tab, next))}>
              Load more
            </button>
          )}
        </>
      )}
      {draft && (
        <form
          className="registration-editor"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              const data = await niazApi('/sponsor', draft);
              setDraft(null);
              setDirty(false);
              setNotice('Sponsor saved.');
              await load('sponsors');
            });
          }}
        >
          <fieldset disabled={busy}>
            <legend>Sponsor details</legend>
            {[
              ['name', 'Name'],
              ['email', 'Email'],
              ['phone', 'Mobile']
            ].map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  type={key === 'email' ? 'email' : 'text'}
                  required={key === 'name'}
                  value={draft[key]}
                  onChange={(e) => {
                    setDraft({ ...draft, [key]: e.target.value });
                    setDirty(true);
                  }}
                />
              </label>
            ))}
            <label>
              Internal notes
              <textarea
                value={draft.notes}
                onChange={(e) => {
                  setDraft({ ...draft, notes: e.target.value });
                  setDirty(true);
                }}
              />
            </label>
            {['publicConsent', 'active'].map((key) => (
              <label className="registration-check" key={key}>
                <input
                  type="checkbox"
                  disabled={key === 'publicConsent' && !!draft.ownerKey}
                  checked={draft[key]}
                  onChange={(e) => {
                    setDraft({ ...draft, [key]: e.target.checked });
                    setDirty(true);
                  }}
                />
                {key === 'publicConsent'
                  ? 'Explicit consent to show name publicly'
                  : 'Active sponsor (uncheck to make inactive)'}
              </label>
            ))}
            {draft.ownerKey && (
              <p>
                Verified sponsors manage their own public-name consent. Saving does not clear a
                pending name-review flag.
              </p>
            )}
            <div className="registration-actions">
              <button
                type="button"
                className="btn alt"
                onClick={() => {
                  setDraft({ ...draft, name: '', email: '', phone: '', notes: '' });
                  setDirty(true);
                }}
              >
                Clear
              </button>
              <button type="button" className="btn alt" onClick={leave}>
                Cancel
              </button>
              <button className="btn">Save sponsor</button>
            </div>
          </fieldset>
        </form>
      )}
      {tab === 'dashboard' && !detail && !draft && !importData && (
        <form
          className="registration-editor"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              const result = await niazApi('/events?date=' + date);
              setEvents(result.items);
            });
          }}
        >
          <label>
            Programme date
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <div className="registration-actions">
            <button
              type="button"
              className="btn alt"
              onClick={() => {
                setDate('');
                setEvents([]);
              }}
            >
              Clear
            </button>
            <button type="button" className="btn alt" onClick={() => changeTab('eois')}>
              Cancel
            </button>
            <button className="btn alt" disabled={busy}>
              Find programmes
            </button>
          </div>
          {events.map((event) => (
            <button
              key={event.id}
              type="button"
              className="registration-list-item"
              onClick={() => run(() => openEvent(event.id))}
            >
              {event.title} · {event.alreadySponsored ? 'Already sponsored' : 'No sponsor'}
            </button>
          ))}
        </form>
      )}
      {detail && (
        <NiazEventEditor
          key={detail.event.id + ':' + (detail.coverage.revision || 0)}
          detail={detail}
          finance={permissions?.finance}
          manage={permissions?.manage && tab !== 'assignments'}
          busy={busy}
          onDirty={setDirty}
          onCancel={leave}
          onSave={(body) =>
            run(async () => {
              await niazApi('/event-plan', body);
              await openEvent(detail.event.id);
              setDirty(false);
              setNotice('Event arrangements saved.');
              return true;
            }).then((value) => value === true)
          }
        />
      )}
      {importData && (
        <article className="registration-card">
          <h2>Import sponsor contacts</h2>
          <p>
            Only Name is required. Existing email or mobile contacts are skipped for review. No
            event assignment, donation or email is created.
          </p>
          {!preview && (
            <>
              {importColumns.map((key) => (
                <label key={key}>
                  {key}
                  <select
                    value={mapping[key]}
                    onChange={(e) => setMapping({ ...mapping, [key]: Number(e.target.value) })}
                  >
                    <option value="-1">Not provided</option>
                    {importData.headers.map((header, index) => (
                      <option key={index} value={index}>
                        {header}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <button
                className="btn"
                disabled={busy}
                onClick={() => {
                  if (mapping.name < 0) {
                    setError('Map the Name column before previewing.');
                    return;
                  }
                  setPreview({
                    rows: mapImportRows(importData, mapping).map((value, index) => ({
                      row: index + 1,
                      value,
                      error: value.name ? '' : 'Name is required.'
                    }))
                  });
                  setOffset(0);
                }}
              >
                Preview contacts
              </button>
            </>
          )}
          {preview && (
            <>
              <p>
                {preview.rows.length} contacts · {preview.rows.filter((row) => row.error).length}{' '}
                errors · {preview.rows.filter((row) => row.status === 'duplicate').length}{' '}
                duplicates skipped
              </p>
              <button
                className="btn alt"
                onClick={() =>
                  run(async () =>
                    download(
                      await workbook({
                        'Import review': preview.rows.map((row) => ({
                          row: row.row,
                          outcome: row.error || row.status || 'Ready',
                          ...row.value
                        }))
                      }),
                      'MWA Niaz Contact Import Review.xlsx'
                    )
                  )
                }
              >
                Export review/errors
              </button>
              <div className="niaz-table">
                <table>
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Sponsor</th>
                      <th>Email</th>
                      <th>Mobile</th>
                      <th>Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((row) => (
                      <tr key={row.row}>
                        <td>{row.row}</td>
                        <td>{row.value?.name}</td>
                        <td>{row.value?.email || '—'}</td>
                        <td>{row.value?.phone || '—'}</td>
                        <td className={row.error ? 'niaz-import-error' : ''}>
                          {row.error || row.status || 'Ready'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>
                Progress: {offset}/{preview.rows.length}
              </p>
              <button
                className="btn"
                disabled={busy || offset >= preview.rows.length}
                onClick={() =>
                  run(async () => {
                    const batch = preview.rows.slice(offset, offset + 40);
                    const valid = batch.filter((row) => !row.error);
                    const result = valid.length
                      ? await niazApi('/contacts-import', { rows: valid.map((row) => row.value) })
                      : { rows: [] };
                    let index = 0;
                    setPreview((current) => ({
                      ...current,
                      rows: current.rows.map((row) =>
                        row.row > offset && row.row <= offset + 40 && !row.error
                          ? { ...row, ...result.rows[index++], row: row.row }
                          : row
                      )
                    }));
                    const nextOffset = Math.min(offset + 40, preview.rows.length);
                    setOffset(nextOffset);
                    setNotice(
                      nextOffset === preview.rows.length
                        ? 'Contact import complete. Review any errors or duplicates above.'
                        : 'Batch saved. Continue the next batch.'
                    );
                    await load('sponsors');
                  })
                }
              >
                Import next batch (up to 40 contacts)
              </button>
            </>
          )}
        </article>
      )}
      {busy && <p role="status">Working...</p>}
    </section>
  );
}
function SponsorChoice({ busy, value, onChange }) {
  const [items, setItems] = useState([]),
    [next, setNext] = useState(''),
    [search, setSearch] = useState(''),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false),
    live = useRef(false);
  async function load(after = '') {
    setLoading(true);
    setError('');
    try {
      const result = await niazApi(
        '/sponsors' + (after ? '?after=' + encodeURIComponent(after) : '')
      );
      if (live.current) {
        setItems((current) => (after ? [...current, ...result.items] : result.items));
        setNext(result.next || '');
      }
    } catch (problem) {
      if (live.current) setError(problem.message);
    } finally {
      if (live.current) setLoading(false);
    }
  }
  useEffect(() => {
    live.current = true;
    load();
    return () => {
      live.current = false;
    };
  }, []);
  return (
    <>
      <label>
        Find sponsor by name or contact
        <input
          type="search"
          value={search}
          disabled={busy}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      <label>
        Sponsor
        <select
          required
          disabled={busy || loading}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">Choose an active sponsor</option>
          {items
            .filter(
              (item) =>
                item.active &&
                (item.id === value ||
                  (item.name + ' ' + item.email + ' ' + item.phone)
                    .toLowerCase()
                    .includes(search.toLowerCase()))
            )
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} — {item.email || item.phone || 'Contact not recorded'}
              </option>
            ))}
        </select>
      </label>
      {next && (
        <button
          type="button"
          className="btn alt"
          disabled={busy || loading}
          onClick={() => load(next)}
        >
          Load more sponsors
        </button>
      )}
      {loading && <p role="status">Loading sponsor choices...</p>}
      {error && (
        <>
          <p role="alert">{error}</p>
          <button
            type="button"
            className="btn alt"
            disabled={busy || loading}
            onClick={() => load()}
          >
            Retry sponsor choices
          </button>
        </>
      )}
    </>
  );
}
function NiazActions({ row, section, busy, onDirty, onSave }) {
  const [edited, setEdited] = useState(false);
  const [action, setAction] = useState(''),
    [reason, setReason] = useState(''),
    [date, setDate] = useState(''),
    [year, setYear] = useState(new Date().getFullYear() + 1),
    [events, setEvents] = useState([]),
    [eventId, setEventId] = useState(''),
    [sponsors, setSponsors] = useState([]),
    [sponsorId, setSponsorId] = useState(''),
    [search, setSearch] = useState(''),
    [next, setNext] = useState(''),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const actions =
    section === 'eois'
      ? ['Propose alternative programme']
      : section === 'assignments'
        ? ['approved', 'declined', 'paused', 'cancelled', 'fulfilled']
        : ['Propose annual review', 'active', 'paused', 'cancelled', 'Transfer future commitment'];
  async function loadSponsors(after = '') {
    setLoading(true);
    setError('');
    try {
      const data = await niazApi(
        '/sponsors' + (after ? '?after=' + encodeURIComponent(after) : '')
      );
      if (live.current) {
        setSponsors((current) => (after ? [...current, ...data.items] : data.items));
        setNext(data.next || '');
      }
    } catch (problem) {
      if (live.current) setError(problem.message);
    } finally {
      if (live.current) setLoading(false);
    }
  }
  function close() {
    if (edited && !confirm('Discard this unsaved Niaz action?')) return;
    setAction('');
    setReason('');
    setEventId('');
    setSponsorId('');
    setDate('');
    setSearch('');
    setYear(String(new Date().getFullYear() + 1));
    setEdited(false);
    onDirty(false);
  }
  const transfer = action === 'Transfer future commitment',
    alternative = action === 'Propose alternative programme',
    annual = action === 'Propose annual review';
  return (
    <div className="registration-actions">
      {!action ? (
        actions.map((value) => (
          <button
            key={value}
            type="button"
            className="btn alt"
            disabled={busy}
            onClick={() => {
              setAction(value);
              setError('');
              if (value === 'Transfer future commitment') loadSponsors();
            }}
          >
            {value}
          </button>
        ))
      ) : (
        <form
          className="registration-editor"
          onChange={() => {
            setEdited(true);
            onDirty(true);
          }}
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              transfer &&
              !confirm(
                'Transfer the future permanent commitment? Existing occurrence assignments remain unchanged for separate review.'
              )
            )
              return;
            const path = alternative
              ? '/eoi-alternative'
              : transfer
                ? '/programme-transfer'
                : annual
                  ? '/annual-propose'
                  : section === 'assignments'
                    ? '/assignment-review'
                    : '/programme';
            const body = {
              id: row.id,
              revision: row.revision,
              ...(alternative
                ? { eventId, reason }
                : transfer
                  ? { newSponsorId: sponsorId, reason, confirm: true }
                  : annual
                    ? { year: Number(year) }
                    : section === 'assignments'
                      ? { status: action, reason }
                      : {
                          seriesId: row.seriesId,
                          sponsorId: row.sponsorId,
                          status: action,
                          reason
                        })
            };
            if (await onSave(path, body)) {
              setAction('');
              setReason('');
              setEventId('');
              setSponsorId('');
              setEdited(false);
            }
          }}
        >
          <fieldset disabled={busy || loading}>
            <legend>{action}</legend>
            {annual && (
              <label>
                Annual review year
                <input
                  required
                  type="number"
                  min="2020"
                  max="2100"
                  value={year}
                  onChange={(e) => setYear(e.target.value)}
                />
              </label>
            )}
            {alternative && (
              <>
                <label>
                  Alternative programme date
                  <input
                    type="date"
                    required
                    value={date}
                    onChange={(e) => {
                      setDate(e.target.value);
                      setEvents([]);
                      setEventId('');
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="btn alt"
                  onClick={async () => {
                    setLoading(true);
                    setError('');
                    try {
                      const data = await niazApi('/events?date=' + date);
                      if (live.current) setEvents(data.items);
                    } catch (problem) {
                      if (live.current) setError(problem.message);
                    } finally {
                      if (live.current) setLoading(false);
                    }
                  }}
                >
                  Find alternative programmes
                </button>
                <label>
                  Alternative programme
                  <select required value={eventId} onChange={(e) => setEventId(e.target.value)}>
                    <option value="">Choose a programme</option>
                    {events.map((event) => (
                      <option key={event.id} value={event.id}>
                        {event.title}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {transfer && (
              <>
                <label>
                  Search destination sponsors
                  <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
                </label>
                <label>
                  Destination sponsor
                  <select required value={sponsorId} onChange={(e) => setSponsorId(e.target.value)}>
                    <option value="">Choose an active sponsor</option>
                    {sponsors
                      .filter(
                        (sponsor) =>
                          sponsor.active &&
                          sponsor.id !== row.sponsorId &&
                          (!search ||
                            (sponsor.name + ' ' + sponsor.email + ' ' + sponsor.phone)
                              .toLowerCase()
                              .includes(search.toLowerCase()) ||
                            sponsor.id === sponsorId)
                      )
                      .map((sponsor) => (
                        <option key={sponsor.id} value={sponsor.id}>
                          {sponsor.name} - {sponsor.email || sponsor.phone}
                        </option>
                      ))}
                  </select>
                </label>
                {next && (
                  <button type="button" className="btn alt" onClick={() => loadSponsors(next)}>
                    Load more destination sponsors
                  </button>
                )}
              </>
            )}
            {!annual && (
              <label>
                Action reason
                <textarea
                  required
                  maxLength={1000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
            )}
            {error && <p role="alert">{error}</p>}
            <button
              type="button"
              className="btn alt"
              onClick={() => {
                setReason('');
                setEventId('');
                setSponsorId('');
                setDate('');
                setEdited(true);
                onDirty(true);
              }}
            >
              Clear
            </button>
            <button
              className="btn"
              disabled={(alternative && !eventId) || (transfer && !sponsorId)}
            >
              Save Niaz action
            </button>
            <button type="button" className="btn alt" onClick={close}>
              Cancel Niaz action
            </button>
          </fieldset>
        </form>
      )}
    </div>
  );
}
function NiazDecision({ row, event, busy, onSave, onDirty }) {
  const [open, setOpen] = useState(false),
    [existing, setExisting] = useState([]),
    [error, setError] = useState(''),
    [decision, setDecision] = useState('approved'),
    [role, setRole] = useState(
      row.events?.find((item) => item.eventId === event.eventId)?.intent === 'new'
        ? 'sole'
        : 'joint'
    ),
    [reason, setReason] = useState(''),
    [reassignIds, setReassignIds] = useState([]),
    [approvedType, setApprovedType] = useState('one_time'),
    [edited, setEdited] = useState(false);
  async function expand() {
    try {
      const value = await niazApi('/event?eventId=' + encodeURIComponent(event.eventId));
      setExisting(value.assignments.filter((item) => item.status === 'approved'));
      setOpen(true);
    } catch (problem) {
      setError(problem.message);
    }
  }
  if (!open)
    return (
      <>
        <button className="btn alt" disabled={busy} onClick={expand}>
          Review event decision
        </button>
        {error && <p role="alert">{error}</p>}
      </>
    );
  return (
    <form
      className="registration-editor"
      onChange={() => {
        setEdited(true);
        onDirty(true);
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (
          reassignIds.length &&
          !confirm(
            'Reassign these existing sponsorships? The reason will be audited and the change recorded in the audit history.'
          )
        )
          return;
        onSave({
          id: row.id,
          revision: row.revision,
          eventId: event.eventId,
          decision,
          role,
          type: approvedType,
          reason,
          reassignIds,
          confirmReassignment: reassignIds.length > 0
        });
      }}
    >
      <fieldset disabled={busy}>
        <legend>Independent event decision</legend>
        <p>
          Existing sponsors:{' '}
          {existing.map((item) => item.sponsor?.name || 'Sponsor details unavailable').join(', ') ||
            'None'}
          . Joint approval never removes them.
        </p>
        <label>
          Decision
          <select
            value={decision}
            onChange={(e) => {
              setDecision(e.target.value);
              setReassignIds([]);
            }}
          >
            <option value="approved">Approve</option>
            <option value="rejected">Decline</option>
          </select>
        </label>
        <label>
          Role
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="joint">Joint</option>
            <option value="sole">Sole (only if no other approved sponsor remains)</option>
          </select>
        </label>
        {row.type === 'discretion' && decision === 'approved' && (
          <label>
            Approved sponsorship type
            <select value={approvedType} onChange={(e) => setApprovedType(e.target.value)}>
              <option value="one_time">One Time - selected event only</option>
              <option value="permanent">Permanent Sponsorship - every year selected event</option>
            </select>
          </label>
        )}
        <label>
          Required decision / reassignment reason
          <textarea
            required
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        {decision === 'approved' && existing.length > 0 && (
          <fieldset>
            <legend>Optional explicit reassignment (not automatic)</legend>
            {existing.map((item) => (
              <label className="registration-check" key={item.id}>
                <input
                  type="checkbox"
                  checked={reassignIds.includes(item.id)}
                  onChange={(e) =>
                    setReassignIds((current) =>
                      e.target.checked
                        ? [...current, item.id]
                        : current.filter((id) => id !== item.id)
                    )
                  }
                />
                {item.sponsor?.name || 'Sponsor details unavailable'}
              </label>
            ))}
          </fieldset>
        )}
        <button
          type="button"
          className="btn alt"
          onClick={() => {
            setReason('');
            setReassignIds([]);
            setEdited(true);
            onDirty(true);
          }}
        >
          Clear
        </button>
        <button className="btn">
          {decision === 'approved' ? 'Approve and finalise EOI' : 'Save decision'}
        </button>
        <button
          className="btn alt"
          type="button"
          onClick={() => {
            if (edited && !confirm('Discard this unsaved event decision?')) return;
            setOpen(false);
            setReason('');
            setReassignIds([]);
            setDecision('approved');
            setRole('joint');
            setEdited(false);
            onDirty(false);
          }}
        >
          Cancel
        </button>
      </fieldset>
    </form>
  );
}
