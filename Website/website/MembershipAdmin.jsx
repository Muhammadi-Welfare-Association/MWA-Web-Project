import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import { auth } from '@calendar/firebase/firebase.js';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import {
  ArrowLeftRight,
  BadgeCheck,
  BarChart3,
  BookUser,
  CirclePause,
  Copy,
  CreditCard,
  Database,
  Download,
  Ellipsis,
  FileSearch,
  FileText,
  Gift,
  History,
  Inbox,
  LayoutDashboard,
  LifeBuoy,
  Mail,
  Megaphone,
  PencilLine,
  Phone,
  Receipt,
  RotateCcw,
  Search,
  ShieldCheck,
  Upload,
  UserPlus,
  Users,
  Vote,
  Wallet
} from 'lucide-react';
import './membership.css';
import MembershipApplications from './MembershipApplications.jsx';
import MembershipClaims from './MembershipClaims.jsx';
import MembershipDuplicates from './MembershipDuplicates.jsx';
import MembershipAccountMerge from './MembershipAccountMerge.jsx';
import MembershipMergeFees from './MembershipMergeFees.jsx';
import MembershipCommunityReview from './MembershipCommunityReview.jsx';
import MembershipImportStaging from './MembershipImportStaging.jsx';
import { downloadProfileCorrectionTemplate } from './profile-correction-template.js';
import MembershipHistoricalAdmissions from './MembershipHistoricalAdmissions.jsx';
import importSchema from '../functions/membership-import-schema.json';
import MembershipFees from './MembershipFees.jsx';
import MembershipDrive from './MembershipDrive.jsx';
import MembershipBenefits from './MembershipBenefits.jsx';
import MembershipExport from './MembershipExport.jsx';
import MembershipRegister from './MembershipRegister.jsx';
import MembershipDashboard from './MembershipDashboard.jsx';
import MembershipReports from './MembershipReports.jsx';
import MembershipReportLists from './MembershipReportLists.jsx';
import MembershipProfileCorrection from './MembershipProfileCorrection.jsx';
import MembershipSourceReview from './MembershipSourceReview.jsx';
import MembershipSourceInventory from './MembershipSourceInventory.jsx';
import MembershipRespondentBridge from './MembershipRespondentBridge.jsx';
import MembershipFeeFollowUp from './MembershipFeeFollowUp.jsx';
import MembershipPaymentHolds from './MembershipPaymentHolds.jsx';
import MembershipPrivacyNotice, { canSeePrivacyNotice } from './MembershipPrivacyNotice.jsx';
import MembershipInvitations from './MembershipInvitations.jsx';
import MembershipPayments from './MembershipPayments.jsx';
import MembershipReinstatements from './MembershipReinstatements.jsx';
import MembershipElection from './MembershipElection.jsx';
import MembershipEligibilityReview from './MembershipEligibilityReview.jsx';
import CommunityDirectoryFilters, {
  DirectorySummary,
  NO_FILTERS,
  labelOf
} from './CommunityDirectoryFilters.jsx';
async function api(path, body, signal) {
  const user = auth.currentUser;
  if (!user) throw Error('Sign in again.');
  const response = await fetch('/api/membership' + path, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    signal,
    headers: {
      Authorization: 'Bearer ' + (await user.getIdToken()),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  if (!response.ok) {
    const error = Error(data.error || 'Membership request failed.');
    error.status = response.status;
    throw error;
  }
  return data;
}
const blank = () => ({
  firstName: '',
  lastName: '',
  preferredName: '',
  email: '',
  mobile: '',
  suburb: ''
});
// The server decides; this only hides the section from people who could not open it.
export const canFollowUp = (session) =>
  session.isAdmin &&
  session.canAccess('membership-admin') &&
  (session.isOwner === true || !!session.membershipOffice);
export default function MembershipAdmin({ initialTab = '' } = {}) {
  const session = useAuth(),
    community = session.isAdmin && session.canAccess('membership-community'),
    register = session.isAdmin && session.canAccess('membership-admin'),
    approval = session.isAdmin && session.canAccess('membership-approval'),
    finance = session.isAdmin && session.canAccess('membership-finance'),
    election = session.isAdmin && session.canAccess('membership-election'),
    drive = session.isAdmin && session.canAccess('membership-drive'),
    exporter = session.isAdmin && session.canAccess('membership-export');
  const followUp = canFollowUp(session);
  const sourceKinds = [
    ...(session.canAccess('niaz') ? ['niaz-sponsor', 'niaz-eoi'] : []),
    ...(finance && session.canAccess('donations') ? ['sandbox-donation'] : []),
    ...(session.canAccess('events-bookings') ? ['event-contact'] : [])
  ];
  const [mergePair, setMergePair] = useState(null);
  const dashboard = community || register || approval || finance;
  const [tab, setTab] = useState(
      initialTab || (dashboard ? 'dashboard' : drive ? 'drive' : exporter ? 'exports' : 'election')
    ),
    [line, setLine] = useState(''),
    [items, setItems] = useState([]),
    [next, setNext] = useState(null),
    [q, setQ] = useState(''),
    [search, setSearch] = useState(''),
    [profile, setProfile] = useState(blank),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [reload, setReload] = useState(0),
    [openPerson, setOpenPerson] = useState(null),
    [filters, setFilters] = useState(NO_FILTERS),
    [directory, setDirectory] = useState(null);
  const generation = useRef(0),
    request = useRef(null),
    writeId = useRef(null);
  useEffect(() => {
    window.mwaPageReady?.();
    generation.current++;
    request.current?.abort();
    setItems([]);
    setNext(null);
    setProfile(blank());
    setError('');
    setNotice('');
    setBusy(false);
    return () => {
      generation.current++;
      request.current?.abort();
    };
  }, [session.user?.uid, community, register, approval, finance, election, drive, exporter]);
  useEffect(() => {
    if (tab !== 'community' || !community) return;
    const control = new AbortController(),
      epoch = ++generation.current;
    request.current?.abort();
    request.current = control;
    setBusy(true);
    setError('');
    setItems([]);
    setNext(null);
    setDirectory(null);
    api('/people/directory', { q: search, ...filters }, control.signal)
      .then((data) => {
        if (epoch === generation.current) {
          setItems(data.items);
          setNext(data.next);
          setDirectory(data);
        }
      })
      .catch((e) => {
        if (epoch === generation.current && e.name !== 'AbortError') setError(e.message);
      })
      .finally(() => {
        if (epoch === generation.current) setBusy(false);
      });
    return () => control.abort();
  }, [tab, search, filters, reload, session.user?.uid, community]);
  const showMembership = (directory?.options?.membership?.length || 0) > 0;
  async function action(fn) {
    const epoch = generation.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn(epoch);
    } catch (e) {
      if (epoch === generation.current) setError(e.message);
    } finally {
      if (epoch === generation.current) setBusy(false);
    }
  }
  async function more() {
    await action(async (epoch) => {
      const data = await api('/people/directory', { q: search, ...filters, after: next });
      if (epoch === generation.current) {
        setItems((old) => [...old, ...data.items]);
        setNext(data.next);
      }
    });
  }
  async function create(event) {
    event.preventDefault();
    await action(async (epoch) => {
      const fingerprint = JSON.stringify(profile);
      if (writeId.current?.fingerprint !== fingerprint)
        writeId.current = { fingerprint, id: crypto.randomUUID() };
      await api('/people', { profile, requestId: writeId.current.id });
      if (epoch === generation.current) {
        setProfile(blank());
        writeId.current = null;
        setNotice('Community person saved. Contacts remain unverified.');
        setReload((n) => n + 1);
      }
    });
  }
  async function template(mode) {
    if (mode === 'correct') {
      await action(() => downloadProfileCorrectionTemplate());
      return;
    }
    await action(async () => {
      const { default: ExcelJS } = await import('exceljs'),
        book = new ExcelJS.Workbook();
      const instructions = book.addWorksheet('Instructions');
      instructions.addRows([
        ['Historical import schema', importSchema.version],
        [
          'Scope',
          'Separate reviewed identity import, approver-certified historical admission and financial evidence.'
        ],
        [
          'Required',
          'firstName, lastName, membershipNumber, migrationReference. All cells must be text.'
        ],
        [
          'Identifiers',
          'Use a stable unique migrationReference across repeat uploads; preserve original membership numbers/IDs and leading zeros.'
        ],
        ['Categories', importSchema.categories.join(', ')],
        [
          'Standing',
          importSchema.statuses.join(', ') + '; recorded claims require approver verification.'
        ],
        [
          'Payment claims',
          importSchema.paymentStatuses.join(', ') +
            '; financial columns require restricted finance access and never verify payment.'
        ],
        ['Dates', 'YYYY-MM-DD. Provide both periodStart and periodEnd, or neither.'],
        [
          'Safety',
          'Populated profile values, original member history and verified login contacts are preserved. Blank cells do not clear data.'
        ],
        [
          'Limits',
          '500 rows, 2 MB compressed, seven-day staging retention. Notes up to 1,200 characters.'
        ],
        [
          'Approval',
          'An assigned approver verifies the original register, joining date/category/standing; no new-applicant referee process. Honorary awards require nomination and ordinary-resolution evidence.'
        ]
      ]);
      instructions.columns = [{ width: 24 }, { width: 95 }];
      const sheet = book.addWorksheet('Membership Import');
      sheet.addRow(importSchema.headers);
      sheet.columns.forEach((column) => {
        column.width = 24;
        column.numFmt = '@';
      });
      sheet.getRow(1).font = { bold: true };
      sheet.views = [{ state: 'frozen', ySplit: 1 }];
      const bytes = await book.xlsx.writeBuffer(),
        url = URL.createObjectURL(
          new Blob([bytes], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          })
        ),
        link = document.createElement('a');
      link.href = url;
      link.download = 'MWA-membership-historical-v2.xlsx';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }
  const groups = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      Icon: LayoutDashboard,
      items: [[dashboard, 'dashboard', 'Dashboard', LayoutDashboard]]
    },
    {
      id: 'people',
      label: 'People',
      Icon: Users,
      items: [
        [community, 'community', 'Community Database', Database],
        [community, 'review', 'Community review', Inbox],
        [register, 'register', 'Membership Register', BookUser],
        [community && sourceKinds.length > 0, 'sources', 'Sources', Search],
        [community && register, 'duplicates', 'Duplicates', Copy],
        [community, 'claims', 'Identity help', LifeBuoy],
        [followUp, 'invitations', 'Invitations', Mail]
      ]
    },
    {
      id: 'admissions',
      label: 'Admissions',
      Icon: UserPlus,
      items: [
        [register || approval, 'applications', 'Applications & referrals', FileText],
        [canSeePrivacyNotice(session), 'privacy', 'Privacy notice', ShieldCheck],
        [approval, 'historical', 'Historical admissions', History],
        [community && register, 'migration', 'Import & review', Upload]
      ]
    },
    {
      id: 'finance',
      label: 'Finance',
      Icon: Wallet,
      items: [
        [finance, 'fees', 'Fees', Receipt],
        [finance, 'payments', 'Payments & activation', CreditCard],
        [finance || followUp, 'holds', 'Payments on hold', CirclePause],
        [followUp, 'follow-up', 'Fee follow-up', Phone],
        [finance, 'merge-fees', 'Fees in merges', Copy],
        [finance, 'benefits', 'Benefits', Gift]
      ]
    },
    {
      id: 'standing',
      label: 'Standing',
      Icon: BadgeCheck,
      items: [
        [finance, 'reinstatements', 'Reinstatements', RotateCcw],
        [finance && approval, 'eligibility', 'Eligibility reviews', ShieldCheck]
      ]
    },
    {
      id: 'engagement',
      label: 'Engagement',
      Icon: Megaphone,
      items: [
        [election, 'election', 'Election eligibility & history', Vote],
        [drive, 'drive', 'Membership Drive', Megaphone]
      ]
    },
    {
      id: 'reports',
      label: 'Reports',
      Icon: BarChart3,
      items: [
        [register || drive, 'reports', 'Reports', BarChart3],
        [exporter, 'exports', 'Exports', Download]
      ]
    }
  ]
    .map((group) => ({
      ...group,
      items: group.items
        .filter(([show]) => show)
        .map(([, id, label, Icon]) => ({ id, label, Icon }))
    }))
    .filter((group) => group.items.length);
  const activeGroup = groups.find((group) => group.items.some((item) => item.id === tab));
  // `from` is the dashboard line that was pressed, so the page can open on the right list.
  function open(id, from = '') {
    generation.current++;
    setLine(from);
    request.current?.abort();
    setBusy(false);
    setTab(id);
    setMergePair(null);
    setError('');
    setNotice('');
  }
  const allowed = community || register || approval || finance || election || drive || exporter;
  return (
    <section className="membership-admin admin-console">
      <AdminBackButton />
      <div className="eyebrow">MWA · ADMINISTRATION</div>
      <h1>Membership Management</h1>
      {!allowed ? (
        <p>You do not have assigned membership access.</p>
      ) : (
        <>
          <p>Maintain community identities, review applications and manage membership records.</p>
          <nav className="mwa-module-menu membership-groups" aria-label="Membership areas">
            {groups.map(({ id, label, Icon, items: options }) => (
              <button
                type="button"
                key={id}
                aria-pressed={activeGroup?.id === id}
                aria-controls={id === 'dashboard' ? undefined : 'membership-section-menu'}
                onClick={() => open(options[0].id)}
              >
                <Icon size={17} aria-hidden="true" />
                {label}
              </button>
            ))}
          </nav>
          {tab === 'dashboard' && dashboard && (
            <MembershipDashboard key={session.user?.uid} request={api} onOpen={open} />
          )}
          {activeGroup && activeGroup.id !== 'dashboard' && (
            <nav
              id="membership-section-menu"
              className="mwa-module-menu membership-sections"
              aria-label={activeGroup.label + ' sections'}
            >
              {activeGroup.items.map(({ id, label, Icon }) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={tab === id}
                  aria-current={tab === id ? 'page' : undefined}
                  onClick={() => open(id)}
                >
                  <Icon size={16} aria-hidden="true" />
                  {label}
                </button>
              ))}
            </nav>
          )}
          {tab === 'sources' && community && sourceKinds.length > 0 && (
            <MembershipSourceInventory
              key={(session.user?.uid || '') + sourceKinds.join(':')}
              kinds={sourceKinds}
              request={api}
              onSaved={() => setReload((n) => n + 1)}
            />
          )}
          {tab === 'reports' && register && (
            <MembershipReportLists
              key={[session.user?.uid, finance, exporter].join(':')}
              request={api}
              finance={finance}
              exporter={exporter}
            />
          )}
          {tab === 'reports' && drive && (
            <MembershipReports key={session.user?.uid} request={api} />
          )}
          {tab === 'exports' && exporter && (
            <MembershipExport key={session.user?.uid} request={api} />
          )}
          {tab === 'drive' && drive && <MembershipDrive key={session.user?.uid} request={api} />}
          {tab === 'election' && election && (
            <MembershipElection key={session.user?.uid} request={api} />
          )}
          {tab === 'historical' && approval && (
            <MembershipHistoricalAdmissions key={session.user?.uid} request={api} />
          )}
          {tab === 'review' && community && (
            <MembershipCommunityReview
              key={session.user?.uid}
              request={api}
              onMerge={(sourceId, targetId) => {
                if (!register) return;
                open('duplicates');
                setMergePair({ sourceId, targetId });
              }}
            />
          )}
          {tab === 'duplicates' && community && register && (
            <MembershipDuplicates
              initialPair={mergePair}
              key={[
                mergePair?.sourceId,
                session.user?.uid,
                ...sourceKinds,
                session.canAccess('form-insights-people')
              ].join(':')}
              request={api}
            />
          )}
          {tab === 'duplicates' && community && register && (
            <MembershipAccountMerge
              initialPair={mergePair}
              key={['accounts', mergePair?.sourceId, session.user?.uid].join(':')}
              request={api}
            />
          )}
          {tab === 'eligibility' && finance && approval && (
            <MembershipEligibilityReview key={session.user?.uid} request={api} />
          )}
          {tab === 'reinstatements' && finance && (
            <MembershipReinstatements
              key={[session.user?.uid, approval].join(':')}
              request={api}
              canApprove={approval}
            />
          )}
          {tab === 'invitations' && followUp && (
            <MembershipInvitations key={session.user?.uid} request={api} />
          )}
          {tab === 'follow-up' && followUp && (
            <MembershipFeeFollowUp key={session.user?.uid} request={api} />
          )}
          {tab === 'payments' && finance && (
            <MembershipPayments key={session.user?.uid} request={api} />
          )}
          {tab === 'holds' && (finance || followUp) && (
            <MembershipPaymentHolds key={session.user?.uid} request={api} />
          )}
          {tab === 'merge-fees' && finance && (
            <MembershipMergeFees key={session.user?.uid} request={api} />
          )}
          {tab === 'privacy' && canSeePrivacyNotice(session) && (
            <MembershipPrivacyNotice key={session.user?.uid} request={api} />
          )}
          {tab === 'benefits' && finance && (
            <MembershipBenefits key={session.user?.uid} request={api} />
          )}
          {tab === 'fees' && finance && <MembershipFees key={session.user?.uid} request={api} />}
          {tab === 'claims' && community && (
            <MembershipClaims
              key={session.user?.uid}
              request={api}
              office={session.membershipOffice}
            />
          )}
          {tab === 'applications' && (register || approval) && (
            <MembershipApplications
              key={[session.user?.uid, register, approval].join(':')}
              request={api}
              session={session}
              initialShow={line === 'needs-referees' ? line : ''}
            />
          )}
          {error && <p role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          {busy && <p role="status">Working…</p>}
          {tab === 'community' && community && (
            <>
              <h2>Community Database</h2>
              <form
                className="membership-actions"
                onSubmit={(event) => {
                  event.preventDefault();
                  setSearch(q);
                  setReload((n) => n + 1);
                }}
              >
                <label>
                  Search name, exact email or mobile
                  <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={160} />
                </label>
                <button disabled={busy}>Search</button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setQ('');
                    setSearch('');
                    setReload((n) => n + 1);
                  }}
                >
                  Clear
                </button>
              </form>
              <CommunityDirectoryFilters
                options={directory?.options}
                value={filters}
                busy={busy}
                onApply={(value) => {
                  setFilters(value);
                  setOpenPerson(null);
                }}
              />
              <DirectorySummary data={directory} />
              {directory?.reviewWaiting > 0 && (
                <p role="status">
                  {directory.reviewWaiting === 1
                    ? '1 submission is'
                    : directory.reviewWaiting + ' submissions are'}{' '}
                  waiting in Community review.{' '}
                  <button type="button" onClick={() => open('review')}>
                    Open Community review
                  </button>
                </p>
              )}
              <p>
                Contacts shown here are not proof of account ownership. Tags and activity come from
                linked records you have access to.
              </p>
              <div className="membership-table membership-people">
                <table>
                  <caption>Community people</caption>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Contact</th>
                      <th>Suburb</th>
                      {showMembership && <th>Membership</th>}
                      <th>Engagement</th>
                      <th>Activity</th>
                      <th>Person ID</th>
                      <th>
                        <span className="visually-hidden">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((p) => {
                      const expanded = openPerson?.id === p.personId,
                        actions = [
                          ...(session.canAccess('form-insights-people')
                            ? [['bridge', 'Bridge', ArrowLeftRight]]
                            : []),
                          ...(sourceKinds.length ? [['source', 'Source', FileSearch]] : []),
                          ['correction', 'Correction', PencilLine]
                        ];
                      return (
                        <React.Fragment key={p.personId}>
                          <tr className={expanded ? 'is-open' : undefined}>
                            <td>
                              <strong>
                                {p.profile?.firstName} {p.profile?.lastName}
                              </strong>
                              {p.mergedInto && <span className="membership-badge">Merged</span>}
                            </td>
                            <td>
                              {p.profile?.email || p.profile?.mobile ? (
                                <>
                                  {p.profile?.email && (
                                    <span>
                                      {p.profile.email}
                                      {p.verified?.email && <small>Verified</small>}
                                    </span>
                                  )}
                                  {p.profile?.mobile && (
                                    <span>
                                      {p.profile.mobile}
                                      {p.verified?.mobile && <small>Verified</small>}
                                    </span>
                                  )}
                                </>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td>{p.profile?.suburb || '—'}</td>
                            {showMembership && (
                              <td>
                                {p.membership
                                  ? labelOf(directory?.options?.membership, p.membership)
                                  : '—'}
                              </td>
                            )}
                            <td>
                              {p.engagement?.length
                                ? p.engagement.map((tag) => (
                                    <span className="membership-badge" key={tag}>
                                      {labelOf(directory?.options?.engagement, tag)}
                                    </span>
                                  ))
                                : '—'}
                            </td>
                            <td>
                              {p.lastActivity ? (
                                <>
                                  <span>Last {p.lastActivity}</span>
                                  <small>First {p.firstActivity}</small>
                                </>
                              ) : (
                                'None linked'
                              )}
                            </td>
                            <td>
                              <code title={p.personId}>{p.personId.slice(0, 8)}…</code>
                              <small>Revision {p.revision ?? 0}</small>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="membership-row-toggle"
                                aria-expanded={expanded}
                                aria-controls={'person-' + p.personId}
                                onClick={() =>
                                  setOpenPerson(expanded ? null : { id: p.personId, action: '' })
                                }
                              >
                                <Ellipsis size={16} aria-hidden="true" />
                                Manage
                              </button>
                            </td>
                          </tr>
                          {expanded && (
                            <tr className="membership-drawer" id={'person-' + p.personId}>
                              <td colSpan={showMembership ? 8 : 7}>
                                <p className="membership-drawer-id">Person ID: {p.personId}</p>
                                <div
                                  className="mwa-module-menu"
                                  role="group"
                                  aria-label={
                                    'Actions for ' +
                                    [p.profile?.firstName, p.profile?.lastName]
                                      .filter(Boolean)
                                      .join(' ')
                                  }
                                >
                                  {actions.map(([id, label, Icon]) => (
                                    <button
                                      type="button"
                                      key={id}
                                      aria-pressed={openPerson.action === id}
                                      onClick={() =>
                                        setOpenPerson({
                                          id: p.personId,
                                          action: openPerson.action === id ? '' : id
                                        })
                                      }
                                    >
                                      <Icon size={16} aria-hidden="true" />
                                      {label}
                                    </button>
                                  ))}
                                </div>
                                {openPerson.action === 'bridge' &&
                                  session.canAccess('form-insights-people') && (
                                    <MembershipRespondentBridge
                                      key={
                                        (session.user?.uid || '') + p.personId + ':' + p.revision
                                      }
                                      embedded
                                      person={p}
                                      request={api}
                                      onSaved={() => setReload((n) => n + 1)}
                                    />
                                  )}
                                {openPerson.action === 'source' && (
                                  <MembershipSourceReview
                                    key={
                                      (session.user?.uid || '') + sourceKinds.join(':') + p.personId
                                    }
                                    embedded
                                    personId={p.personId}
                                    kinds={sourceKinds}
                                    request={api}
                                    onSaved={() => setReload((n) => n + 1)}
                                  />
                                )}
                                {openPerson.action === 'correction' && (
                                  <MembershipProfileCorrection
                                    embedded
                                    personId={p.personId}
                                    request={api}
                                    onSaved={() => setReload((n) => n + 1)}
                                  />
                                )}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {!busy && !items.length && <p>No community people found.</p>}
              <details>
                <summary>Add a community person</summary>
                <p>
                  Use this for an identified individual. Shared contacts require review; membership
                  is managed separately.
                </p>
                <form onSubmit={create}>
                  <div className="membership-fields">
                    {Object.keys(blank()).map((key) => (
                      <label key={key}>
                        {
                          {
                            firstName: 'First name',
                            lastName: 'Last name',
                            preferredName: 'Preferred name',
                            email: 'Email',
                            mobile: 'Mobile',
                            suburb: 'Suburb'
                          }[key]
                        }
                        <input
                          required={['firstName', 'lastName'].includes(key)}
                          type={key === 'email' ? 'email' : 'text'}
                          value={profile[key]}
                          maxLength={
                            key === 'email'
                              ? 254
                              : key === 'mobile'
                                ? 40
                                : key === 'suburb'
                                  ? 100
                                  : 160
                          }
                          onChange={(e) => setProfile((old) => ({ ...old, [key]: e.target.value }))}
                        />
                      </label>
                    ))}
                  </div>
                  <div className="membership-actions">
                    <button disabled={busy}>Save person</button>
                    <button type="button" disabled={busy} onClick={() => setProfile(blank())}>
                      Clear
                    </button>
                  </div>
                </form>
              </details>
            </>
          )}
          {tab === 'register' && register && (
            <MembershipRegister
              key={[session.user?.uid, finance, community].join(':')}
              request={api}
            />
          )}
          {next && tab === 'community' && (
            <button type="button" disabled={busy} onClick={more}>
              Load more
            </button>
          )}
          {tab === 'migration' && community && register && (
            <MembershipImportStaging
              canExport={exporter}
              key={[session.user?.uid, finance, exporter].join(':')}
              request={api}
              onTemplate={template}
            />
          )}
        </>
      )}
    </section>
  );
}
