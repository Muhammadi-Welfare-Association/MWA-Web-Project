import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import { auth } from '@calendar/firebase/firebase.js';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import {
  ArrowLeftRight,
  BadgeCheck,
  BarChart3,
  BookUser,
  Copy,
  CreditCard,
  Database,
  Download,
  Ellipsis,
  FileSearch,
  FileText,
  Gift,
  History,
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
import MembershipImportStaging from './MembershipImportStaging.jsx';
import { downloadProfileCorrectionTemplate } from './profile-correction-template.js';
import MembershipHistoricalAdmissions from './MembershipHistoricalAdmissions.jsx';
import importSchema from '../functions/membership-import-schema.json';
import MembershipFees from './MembershipFees.jsx';
import MembershipDrive from './MembershipDrive.jsx';
import MembershipBenefits from './MembershipBenefits.jsx';
import MembershipExport from './MembershipExport.jsx';
import MembershipReports from './MembershipReports.jsx';
import MembershipProfileCorrection from './MembershipProfileCorrection.jsx';
import MembershipSourceReview from './MembershipSourceReview.jsx';
import MembershipSourceInventory from './MembershipSourceInventory.jsx';
import MembershipRespondentBridge from './MembershipRespondentBridge.jsx';
import MembershipFeeFollowUp from './MembershipFeeFollowUp.jsx';
import MembershipInvitations from './MembershipInvitations.jsx';
import MembershipPayments from './MembershipPayments.jsx';
import MembershipReinstatements from './MembershipReinstatements.jsx';
import MembershipElection from './MembershipElection.jsx';
import MembershipEligibilityReview from './MembershipEligibilityReview.jsx';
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
export default function MembershipAdmin() {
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
  const [tab, setTab] = useState(
      community
        ? 'community'
        : register
          ? 'register'
          : approval
            ? 'applications'
            : finance
              ? 'fees'
              : drive
                ? 'drive'
                : exporter
                  ? 'exports'
                  : 'election'
    ),
    [items, setItems] = useState([]),
    [next, setNext] = useState(null),
    [q, setQ] = useState(''),
    [search, setSearch] = useState(''),
    [profile, setProfile] = useState(blank),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [reload, setReload] = useState(0),
    [openPerson, setOpenPerson] = useState(null);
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
    if (
      (tab === 'community' && !community) ||
      (tab === 'register' && !register) ||
      !['community', 'register'].includes(tab)
    )
      return;
    const control = new AbortController(),
      epoch = ++generation.current;
    request.current?.abort();
    request.current = control;
    setBusy(true);
    setError('');
    setItems([]);
    setNext(null);
    api(
      tab === 'community' ? '/people?q=' + encodeURIComponent(search) : '/memberships',
      null,
      control.signal
    )
      .then((data) => {
        if (epoch === generation.current) {
          setItems(data.items);
          setNext(data.next);
        }
      })
      .catch((e) => {
        if (epoch === generation.current && e.name !== 'AbortError') setError(e.message);
      })
      .finally(() => {
        if (epoch === generation.current) setBusy(false);
      });
    return () => control.abort();
  }, [tab, search, reload, session.user?.uid, community, register]);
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
      const path =
        tab === 'community'
          ? '/people?q=' + encodeURIComponent(search) + '&after='
          : '/memberships?after=';
      const data = await api(path + encodeURIComponent(next));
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
      id: 'people',
      label: 'People',
      Icon: Users,
      items: [
        [community, 'community', 'Community Database', Database],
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
        [followUp, 'follow-up', 'Fee follow-up', Phone],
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
        [register || finance || drive, 'reports', 'Reports', BarChart3],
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
  function open(id) {
    generation.current++;
    request.current?.abort();
    setBusy(false);
    setTab(id);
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
                aria-controls="membership-section-menu"
                onClick={() => open(options[0].id)}
              >
                <Icon size={17} aria-hidden="true" />
                {label}
              </button>
            ))}
          </nav>
          {activeGroup && (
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
          {tab === 'reports' && (register || finance || drive) && (
            <MembershipReports
              key={[session.user?.uid, register, finance, drive].join(':')}
              request={api}
              scopes={[
                ...(register ? ['membership'] : []),
                ...(finance ? ['finance'] : []),
                ...(drive ? ['drive'] : [])
              ]}
            />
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
          {tab === 'duplicates' && community && register && (
            <MembershipDuplicates
              key={[
                session.user?.uid,
                ...sourceKinds,
                session.canAccess('form-insights-people')
              ].join(':')}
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
              <p>Contacts shown here are not proof of account ownership.</p>
              <div className="membership-table membership-people">
                <table>
                  <caption>Community people</caption>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Contact</th>
                      <th>Suburb</th>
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
                                  {p.profile?.email && <span>{p.profile.email}</span>}
                                  {p.profile?.mobile && <span>{p.profile.mobile}</span>}
                                </>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td>{p.profile?.suburb || '—'}</td>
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
                              <td colSpan={5}>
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
            <>
              <h2>Membership Register</h2>
              <p>
                Membership status and financial eligibility are separate. No imported payment status
                is treated as verified.
              </p>
              <div className="membership-table">
                <table>
                  <caption>Membership records</caption>
                  <thead>
                    <tr>
                      <th>Membership number</th>
                      <th>Name</th>
                      <th>Category</th>
                      <th>Recorded status</th>
                      <th>Membership ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((m) => (
                      <tr key={m.membershipId}>
                        <td>{m.membershipNumber}</td>
                        <td>
                          {m.firstName} {m.lastName}
                        </td>
                        <td>
                          {m.category === 'ordinary'
                            ? 'Ordinary'
                            : m.category === 'honorary'
                              ? 'Honorary'
                              : 'Requires category review'}
                        </td>
                        <td>{m.status}</td>
                        <td>{m.membershipId}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!busy && !items.length && (
                <p>No membership records yet. Production migration has not been performed.</p>
              )}
            </>
          )}
          {next && ['community', 'register'].includes(tab) && (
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
