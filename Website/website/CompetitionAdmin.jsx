import React, { useEffect, useState } from 'react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import { auth } from '@calendar/firebase/firebase.js';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import CompetitionConfigurationDetails from './CompetitionConfigurationDetails.jsx';
import CompetitionEntryReview from './CompetitionEntryReview.jsx';
import CompetitionJudgingSetup from './CompetitionJudgingSetup.jsx';
import CompetitionResultsAdmin from './CompetitionResultsAdmin.jsx';
import CompetitionVoteReview from './CompetitionVoteReview.jsx';
import CompetitionQuizSetup from './CompetitionQuizSetup.jsx';
import CompetitionFormPreview from './CompetitionFormPreview.jsx';
import CompetitionNotificationSettings from './CompetitionNotificationSettings.jsx';
import { toCompetitionLocal, fromCompetitionLocal } from './competition-time.mjs';
import { Copy, Plus, Save, FileStack } from 'lucide-react';
import './competition-admin.css';

const base = () => ({
  name: '',
  type: 'general',
  customType: '',
  method: 'online-submission',
  description: '',
  objectives: '',
  theme: '',
  department: '',
  coordinator: '',
  instructions: '',
  contactEmail: '',
  bannerUrl: '',
  thumbnailUrl: '',
  faq: [],
  timezone: 'Australia/Sydney',
  schedule: {},
  eligibility: {
    audience: 'public',
    geography: '',
    minAge: null,
    maxAge: null,
    teamMode: 'individual',
    minTeamSize: 1,
    maxTeamSize: 1,
    maxEntries: 1,
    guardianConsent: false,
    membershipVerification: false,
    excludeAssignedJudges: false,
    declarations: [],
    customRules: ''
  },
  categories: [],
  form: { registration: [], submission: [] },
  quiz: { questions: [] },
  ai: { policy: 'not-applicable', permitted: '', prohibited: '', evidence: '' },
  fees: { registration: 0, entry: 0, categoryFees: [], refundPolicy: '' },
  stages: ['draft', 'registration-open', 'registration-closed', 'completed'],
  assessment: { anonymous: false, criteria: [], minimumJudges: 1, method: 'weighted' },
  voting: { enabled: false, method: 'one-per-person', limit: 1, verification: true },
  scoring: {
    judging: 100,
    voting: 0,
    automatic: 0,
    tieRule: 'approver-decision',
    winnerCount: 1,
    automaticPublish: false,
    allowNoAward: false
  },
  prizes: [],
  deliverables: [],
  certificateTemplate: { message: '', signatoryName: '', signatoryTitle: '', footer: '' },
  terms: ''
});
const types = [
  'logo-design',
  'art',
  'photography',
  'quran-recitation',
  'islamic-knowledge',
  'essay',
  'speech',
  'poetry',
  'quiz',
  'video',
  'talent',
  'children',
  'community-awards',
  'general',
  'custom'
];
async function api(path, options = {}) {
  const user = auth.currentUser;
  if (!user) throw Error('Sign in again.');
  const response = await fetch('/api/competitions' + path, {
      cache: 'no-store',
      ...options,
      headers: {
        Authorization: 'Bearer ' + (await user.getIdToken()),
        ...(options.body ? { 'Content-Type': 'application/json' } : {})
      }
    }),
    data = await response.json();
  if (!response.ok) throw Error(data.error || 'Competition request failed.');
  return data;
}
function CompetitionForms({ id, canBuild, eligibility }) {
  const [forms, setForms] = useState([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [previewFormId, setPreviewFormId] = useState('');
  useEffect(() => {
    if (!id) return;
    let active = true;
    setBusy(true);
    api('/forms?id=' + encodeURIComponent(id))
      .then((data) => {
        if (active) setForms(data.items);
      })
      .catch((problem) => {
        if (active) setError(problem.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [id]);
  const url = '/admin-login?module=form-builder&competition=' + encodeURIComponent(id || '');
  return (
    <section className="competition-detail" aria-label="Competition forms">
      <h3>Forms</h3>
      <p>
        Use the shared Form Builder to create and edit competition forms. Calendar event links are
        available there too.
      </p>
      {!id ? (
        <p>Save this competition draft first, then open Form Builder to link a form.</p>
      ) : (
        <>
          {error && <p role="alert">{error}</p>}
          {busy && <p role="status">Loading linked forms…</p>}
          {forms.length ? (
            <ul className="competition-form-list">
              {forms.map((form) => (
                <li key={form.id}>
                  <strong>{form.title}</strong>
                  <span>
                    {form.competitionPhase
                      ? form.competitionPhase.replace('-', ' ')
                      : 'Stage not selected'}{' '}
                    · {form.published ? 'Prepared' : 'Draft'} · closes {form.expiryDate}
                  </span>
                  {canBuild && (
                    <>
                      <button type="button" onClick={() => setPreviewFormId(form.id)}>
                        Preview visitor form
                      </button>
                      <a className="btn alt" href={url + '&form=' + encodeURIComponent(form.id)}>
                        Edit in Form Builder
                      </a>
                    </>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            !busy && <p>No forms linked yet.</p>
          )}
          {canBuild ? (
            <a className="btn" href={url}>
              Create form in Form Builder
            </a>
          ) : (
            <p>Form Builder permission is required to create or edit forms.</p>
          )}
        </>
      )}
      {previewFormId && (
        <CompetitionFormPreview
          competitionId={id}
          formId={previewFormId}
          eligibility={eligibility}
          onClose={() => setPreviewFormId('')}
        />
      )}
    </section>
  );
}
function Input({ label, value, onChange, type = 'text', ...props }) {
  return (
    <label className="competition-field">
      <span>{label}</span>
      <input
        type={type}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value)}
        {...props}
      />
    </label>
  );
}
function Select({ label, value, onChange, choices }) {
  return (
    <label className="competition-field">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {choices.map(([v, n]) => (
          <option key={v} value={v}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
}
export default function CompetitionAdmin() {
  const session = useAuth(),
    allowed = session.isAdmin && session.canAccess('competitions');
  const [wording, setWording] = useState({ description: '', instructions: '', terms: '' }),
    [publishName, setPublishName] = useState(''),
    [showPublishConfirm, setShowPublishConfirm] = useState(false);
  const [items, setItems] = useState([]),
    [draft, setDraft] = useState(null),
    [step, setStep] = useState('general'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [preview, setPreview] = useState(false),
    [dirty, setDirty] = useState(false),
    [nextStage, setNextStage] = useState('');
  async function load() {
    if (!allowed) return;
    setBusy(true);
    try {
      setItems((await api('/')).items);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (allowed) {
      load();
      const id = new URLSearchParams(location.search).get('competition');
      if (/^[A-Za-z0-9_-]{1,80}$/.test(id || '')) open(id);
    } else {
      setItems([]);
      setDraft(null);
    }
    window.mwaPageReady?.();
  }, [allowed, session.user?.uid]);
  async function open(id) {
    setBusy(true);
    setError('');
    try {
      const data = await api('/detail?id=' + encodeURIComponent(id));
      setDraft(data);
      setWording({
        description: data.config.description,
        instructions: data.config.instructions,
        terms: data.config.terms
      });
      setStep('general');
      setPreview(false);
      setDirty(false);
      setNextStage('');
      setPublishName('');
      setShowPublishConfirm(false);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function importDraft(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError('');
    try {
      if (file.size > 200000) throw Error('Choose a configuration file under 200 KB.');
      const config = JSON.parse(await file.text());
      if (!config || typeof config !== 'object' || Array.isArray(config))
        throw Error('Choose a valid JSON configuration.');
      setDraft({ config: { ...base(), ...config }, revision: 0, status: 'draft' });
      setDirty(true);
      setStep('review');
      setNotice(
        'Configuration loaded locally. Review and create the unpublished draft to save it.'
      );
    } catch (e) {
      setError(e.message);
    } finally {
      event.target.value = '';
    }
  }
  function change(key, value) {
    setDirty(true);
    setDraft((current) => ({ ...current, config: { ...current.config, [key]: value } }));
  }
  function nested(section, key, value) {
    setDirty(true);
    setDraft((current) => ({
      ...current,
      config: { ...current.config, [section]: { ...current.config[section], [key]: value } }
    }));
  }
  function showDate(iso) {
    try {
      return toCompetitionLocal(iso, c.timezone);
    } catch {
      return '';
    }
  }
  function changeDate(key, value) {
    try {
      nested('schedule', key, value ? fromCompetitionLocal(value, c.timezone) : null);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }
  async function action(path, payload) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const data = await api(path, { method: 'POST', body: JSON.stringify(payload) });
      if (path === '/template') setNotice('Reusable template saved.');
      else {
        setDraft(data);
        setWording({
          description: data.config.description,
          instructions: data.config.instructions,
          terms: data.config.terms
        });
        setDirty(false);
        setNextStage('');
        setPublishName('');
        setShowPublishConfirm(false);
        setNotice(
          path === '/save'
            ? 'Draft saved. It remains unpublished.'
            : path === '/publish'
              ? 'Competition published in its first configured stage.'
              : path === '/wording'
                ? 'Public wording updated and versioned.'
                : path === '/advance'
                  ? 'Competition stage updated.'
                  : 'Unpublished draft created.'
        );
        await load();
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const c = draft?.config;
  if (!allowed)
    return (
      <section className="competition-admin">
        <AdminBackButton />
        <h1>Competition Management</h1>
        <p>You do not have access to this module.</p>
      </section>
    );
  return (
    <section className="competition-admin">
      <AdminBackButton />
      <div className="competition-admin-head">
        <div>
          <div className="eyebrow">MWA · ADMINISTRATION</div>
          <h1>Competition Management</h1>
          <p>
            Configure and review competitions. Entries require a published form and an open
            competition stage; judging and voting require approved entries and the configured
            stages. Results still require approval.
          </p>
        </div>
        <div className="competition-actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setDraft({ config: base(), revision: 0, status: 'draft' });
              setDirty(false);
              setStep('general');
              setError('');
              setNotice('');
            }}
          >
            <Plus size={17} /> Create competition
          </button>
          <label className="competition-import">
            Import draft configuration
            <input type="file" accept=".json,application/json" onChange={importDraft} />
          </label>
        </div>
      </div>
      {error && (
        <p className="competition-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!draft ? (
        <div className="competition-list">
          <h2>Competitions</h2>
          {items.length ? (
            items.map((item) => (
              <button key={item.id} type="button" onClick={() => open(item.id)}>
                <strong>{item.name}</strong>
                <span>
                  {item.type.replaceAll('-', ' ')} · {item.status} · updated{' '}
                  {new Date(item.updatedAt).toLocaleDateString('en-AU')}
                </span>
              </button>
            ))
          ) : (
            <p>No competitions configured yet.</p>
          )}
        </div>
      ) : (
        <div className="competition-editor">
          <div className="competition-editor-top">
            <div>
              <h2>{c.name || 'New competition'}</h2>
              <p>
                {draft.status === 'draft' ? 'Unpublished draft' : 'Status: ' + draft.status} ·
                Revision {draft.revision}
              </p>
            </div>
            <button type="button" onClick={() => setDraft(null)}>
              Close
            </button>
          </div>
          <nav aria-label="Configuration steps">
            {[
              ['general', 'General'],
              ['schedule', 'Schedule'],
              ['eligibility', 'Eligibility'],
              ['categories', 'Categories'],
              ['forms', 'Forms'],
              ['entries', 'Entry review'],
              ['judging-setup', 'Judging setup'],
              ['quiz', 'Quiz answers'],
              ['participation', 'Participation'],
              ['assessment', 'Assessment'],
              ['criteria', 'Criteria & voting'],
              ['vote-review', 'Vote review'],
              ['notifications', 'Notifications'],
              ['workflow', 'Workflow'],
              ['awards', 'Prizes (manual)'],
              ['results', 'Results'],
              ['review', 'Review']
            ].map(([key, label]) => (
              <button
                type="button"
                key={key}
                className={step === key ? 'active' : ''}
                onClick={() => setStep(key)}
              >
                {label}
              </button>
            ))}
          </nav>
          {['categories', 'criteria', 'workflow', 'awards'].includes(step) && (
            <CompetitionConfigurationDetails
              section={step}
              config={c}
              onChange={(config) => {
                setDirty(true);
                setDraft((current) => ({ ...current, config }));
              }}
            />
          )}
          {step === 'forms' && (
            <CompetitionForms
              id={draft.id}
              canBuild={session.canAccess('form-builder')}
              eligibility={c.eligibility}
            />
          )}
          {step === 'entries' && (
            <CompetitionEntryReview
              competitionId={draft.id}
              method={c.method}
              categories={c.categories}
              api={api}
            />
          )}
          {step === 'judging-setup' && (
            <CompetitionJudgingSetup competitionId={draft.id} api={api} />
          )}
          {step === 'vote-review' && draft.id && (
            <CompetitionVoteReview competition={draft} api={api} />
          )}
          {step === 'results' && draft.id && (
            <CompetitionResultsAdmin competition={draft} api={api} isSuperAdmin={session.isOwner} />
          )}
          {step === 'notifications' && (
            <CompetitionNotificationSettings
              competitionId={draft.id}
              api={api}
              isSuperAdmin={session.isOwner}
            />
          )}
          {step === 'quiz' && (
            <CompetitionQuizSetup
              competitionId={draft.id}
              config={c}
              onChange={(config) => {
                setDirty(true);
                setDraft((current) => ({ ...current, config }));
              }}
              api={api}
            />
          )}
          {step === 'general' && draft.status !== 'draft' && (
            <div className="competition-review">
              <p>The published configuration is locked. To correct public wording, use Review.</p>
            </div>
          )}
          {step === 'general' && draft.status === 'draft' && (
            <div className="competition-grid">
              <Input
                label="Competition name"
                value={c.name}
                onChange={(v) => change('name', v)}
                required
              />
              <Select
                label="Type"
                value={c.type}
                onChange={(v) => change('type', v)}
                choices={types.map((v) => [v, v.replaceAll('-', ' ')])}
              />
              {c.type === 'custom' && (
                <Input
                  label="Custom type"
                  value={c.customType}
                  onChange={(v) => change('customType', v)}
                />
              )}
              <Select
                label="Participation method"
                value={c.method}
                onChange={(v) => change('method', v)}
                choices={['online-submission', 'in-person', 'online-assessment', 'hybrid'].map(
                  (v) => [v, v.replaceAll('-', ' ')]
                )}
              />
              <Input label="Theme" value={c.theme} onChange={(v) => change('theme', v)} />
              <Input
                label="Organising department"
                value={c.department}
                onChange={(v) => change('department', v)}
              />
              <Input
                label="Coordinator"
                value={c.coordinator}
                onChange={(v) => change('coordinator', v)}
              />
              <Input
                label="Contact email"
                type="email"
                value={c.contactEmail}
                onChange={(v) => change('contactEmail', v)}
              />
              <label className="competition-field wide">
                <span>Description</span>
                <textarea
                  value={c.description}
                  onChange={(e) => change('description', e.target.value)}
                />
              </label>
              <label className="competition-field wide">
                <span>Instructions</span>
                <textarea
                  value={c.instructions}
                  onChange={(e) => change('instructions', e.target.value)}
                />
              </label>
            </div>
          )}
          {step === 'schedule' && (
            <div className="competition-grid">
              <Input label="Timezone" value={c.timezone} onChange={(v) => change('timezone', v)} />
              {[
                ['announcement', 'Announcement'],
                ['registrationOpen', 'Registration opens'],
                ['registrationClose', 'Registration closes'],
                ['submissionOpen', 'Submissions open'],
                ['submissionClose', 'Submissions close'],
                ['judgingStart', 'Judging starts'],
                ['judgingEnd', 'Judging ends'],
                ['votingOpen', 'Voting opens'],
                ['votingClose', 'Voting closes'],
                ['winnerAnnouncement', 'Winner announcement']
              ].map(([key, label]) => (
                <Input
                  key={key}
                  label={label}
                  type="datetime-local"
                  value={showDate(c.schedule[key])}
                  onChange={(v) => changeDate(key, v)}
                />
              ))}
            </div>
          )}
          {step === 'eligibility' && (
            <div className="competition-grid">
              <Select
                label="Who may enter"
                value={c.eligibility.audience}
                onChange={(v) => nested('eligibility', 'audience', v)}
                choices={[
                  ['public', 'General public'],
                  ['members', 'MWA members only']
                ]}
              />
              <Input
                label="Geographic rule"
                value={c.eligibility.geography}
                onChange={(v) => nested('eligibility', 'geography', v)}
              />
              <Input
                label="Minimum age"
                type="number"
                value={c.eligibility.minAge}
                onChange={(v) => nested('eligibility', 'minAge', v === '' ? null : Number(v))}
              />
              <Input
                label="Maximum age"
                type="number"
                value={c.eligibility.maxAge}
                onChange={(v) => nested('eligibility', 'maxAge', v === '' ? null : Number(v))}
              />
              <Select
                label="Entry format"
                value={c.eligibility.teamMode}
                onChange={(v) => nested('eligibility', 'teamMode', v)}
                choices={[
                  ['individual', 'Individual'],
                  ['team', 'Team'],
                  ['both', 'Both']
                ]}
              />
              <Input
                label="Maximum entries per participant"
                type="number"
                min="1"
                value={c.eligibility.maxEntries}
                onChange={(v) => nested('eligibility', 'maxEntries', Number(v))}
              />
              <label>
                <input
                  type="checkbox"
                  checked={c.eligibility.guardianConsent}
                  onChange={(e) => nested('eligibility', 'guardianConsent', e.target.checked)}
                />{' '}
                Require guardian consent for minors
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={c.eligibility.membershipVerification}
                  onChange={(e) =>
                    nested('eligibility', 'membershipVerification', e.target.checked)
                  }
                />{' '}
                Verify membership
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={c.eligibility.excludeAssignedJudges === true}
                  onChange={(e) => nested('eligibility', 'excludeAssignedJudges', e.target.checked)}
                />{' '}
                Exclude appointed judges (verified email required)
              </label>
              <label className="competition-field wide">
                <span>Additional eligibility rules</span>
                <textarea
                  value={c.eligibility.customRules}
                  onChange={(e) => nested('eligibility', 'customRules', e.target.value)}
                />
              </label>
            </div>
          )}
          {step === 'participation' && draft.status !== 'draft' && (
            <div className="competition-review">
              <p>
                The published participation settings and terms are locked. To correct public
                wording, use Review.
              </p>
            </div>
          )}
          {step === 'participation' && draft.status === 'draft' && (
            <div className="competition-grid">
              <Select
                label="AI policy"
                value={c.ai.policy}
                onChange={(v) => nested('ai', 'policy', v)}
                choices={[
                  'prohibited',
                  'limited-disclosed',
                  'permitted-disclosed',
                  'unrestricted',
                  'not-applicable',
                  'custom'
                ].map((v) => [v, v.replaceAll('-', ' ')])}
              />
              <Input
                label="Registration fee (AUD)"
                type="number"
                min="0"
                step="0.01"
                value={c.fees.registration}
                onChange={(v) => nested('fees', 'registration', Number(v))}
              />
              <Input
                label="Entry fee (AUD)"
                type="number"
                min="0"
                step="0.01"
                value={c.fees.entry}
                onChange={(v) => nested('fees', 'entry', Number(v))}
              />
              <label className="competition-field wide">
                <span>Permitted AI activities</span>
                <textarea
                  value={c.ai.permitted}
                  onChange={(e) => nested('ai', 'permitted', e.target.value)}
                />
              </label>
              <label className="competition-field wide">
                <span>Prohibited AI activities</span>
                <textarea
                  value={c.ai.prohibited}
                  onChange={(e) => nested('ai', 'prohibited', e.target.value)}
                />
              </label>
              <label className="competition-field wide">
                <span>Terms and conditions</span>
                <textarea value={c.terms} onChange={(e) => change('terms', e.target.value)} />
              </label>
              <p className="wide">
                Fees entered here do not activate payment. Paid entry remains unavailable until
                payment integration is ready.
              </p>
            </div>
          )}
          {step === 'assessment' && (
            <div className="competition-grid">
              <Select
                label="Assessment method"
                value={c.assessment.method}
                onChange={(v) => nested('assessment', 'method', v)}
                choices={[
                  'weighted',
                  'pass-fail',
                  'ranking',
                  'checklist',
                  'automatic-quiz',
                  'manual',
                  'combined'
                ].map((v) => [v, v.replaceAll('-', ' ')])}
              />
              <Input
                label="Minimum judges"
                type="number"
                value={c.assessment.minimumJudges}
                onChange={(v) => nested('assessment', 'minimumJudges', Number(v))}
              />
              <label>
                <input
                  type="checkbox"
                  checked={c.assessment.anonymous}
                  onChange={(e) => nested('assessment', 'anonymous', e.target.checked)}
                />{' '}
                Anonymous judging
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={c.voting.enabled}
                  onChange={(e) => {
                    nested('voting', 'enabled', e.target.checked);
                    if (!e.target.checked)
                      change('scoring', {
                        ...c.scoring,
                        judging: c.scoring.judging + c.scoring.voting,
                        voting: 0
                      });
                  }}
                />{' '}
                Community voting
              </label>
              <Input
                label="Judging weight %"
                type="number"
                min="0"
                max="100"
                value={c.scoring.judging}
                onChange={(v) => nested('scoring', 'judging', Number(v))}
              />
              <Input
                label="Voting weight %"
                type="number"
                min="0"
                max="100"
                value={c.scoring.voting}
                onChange={(v) => nested('scoring', 'voting', Number(v))}
              />
              <Input
                label="Automatic scoring weight %"
                type="number"
                min="0"
                max="100"
                value={c.scoring.automatic}
                onChange={(v) => nested('scoring', 'automatic', Number(v))}
              />
              <Input
                label="Number of winners"
                type="number"
                min="1"
                value={c.scoring.winnerCount}
                onChange={(v) => nested('scoring', 'winnerCount', Number(v))}
              />
              <label className="competition-field">
                <span>Allow the committee to publish a no-award decision</span>
                <input
                  type="checkbox"
                  checked={c.scoring.allowNoAward === true}
                  onChange={(event) => nested('scoring', 'allowNoAward', event.target.checked)}
                />
              </label>
              <p className="wide">
                Weights must total 100%. Scores are entered by accepted judges. Automatic quiz
                answers are configured in Quiz answers.
              </p>
            </div>
          )}
          {step === 'review' && (
            <div className="competition-review">
              <h3>Draft preview</h3>
              <p>
                <strong>{c.name || 'Untitled competition'}</strong> · {c.type.replaceAll('-', ' ')}{' '}
                · {c.method.replaceAll('-', ' ')}
              </p>
              <p>{c.description || 'No description yet.'}</p>
              <p>
                Entries: {c.eligibility.audience}; maximum {c.eligibility.maxEntries} per
                participant. Fees: AUD {c.fees.registration + c.fees.entry}.
              </p>
              <p>
                Judging {c.scoring.judging}%, voting {c.scoring.voting}%, automatic{' '}
                {c.scoring.automatic}%.
              </p>
              <p>
                {draft.status === 'draft'
                  ? 'This preview is visible only to authorised administrators. No public page is created by saving.'
                  : 'This competition is public. Wording corrections create a new configuration version; existing entries retain their recorded version.'}
              </p>
              {draft.status !== 'draft' && session.isOwner && (
                <div className="competition-wording">
                  <label className="competition-field">
                    <span>Public description</span>
                    <textarea
                      value={wording.description}
                      onChange={(event) =>
                        setWording((current) => ({ ...current, description: event.target.value }))
                      }
                    />
                  </label>
                  <label className="competition-field">
                    <span>Public instructions</span>
                    <textarea
                      value={wording.instructions}
                      onChange={(event) =>
                        setWording((current) => ({ ...current, instructions: event.target.value }))
                      }
                    />
                  </label>
                  <label className="competition-field">
                    <span>Public terms</span>
                    <textarea
                      value={wording.terms}
                      onChange={(event) =>
                        setWording((current) => ({ ...current, terms: event.target.value }))
                      }
                    />
                  </label>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      !wording.description.trim() ||
                      !wording.instructions.trim() ||
                      !wording.terms.trim()
                    }
                    onClick={() =>
                      action('/wording', {
                        id: draft.id,
                        revision: draft.revision,
                        confirmName: c.name,
                        ...wording
                      })
                    }
                  >
                    Save public wording
                  </button>
                </div>
              )}
            </div>
          )}
          <div className="competition-actions">
            {draft.status === 'draft' && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  action(draft.id ? '/save' : '/create', {
                    id: draft.id,
                    revision: draft.revision,
                    config: c
                  })
                }
              >
                <Save size={17} /> {draft.id ? 'Save draft' : 'Create draft'}
              </button>
            )}
            {draft.id && draft.status === 'draft' && session.isOwner && (
              <button
                type="button"
                disabled={busy || dirty}
                onClick={() => {
                  setPublishName('');
                  setShowPublishConfirm(true);
                }}
              >
                Publish competition
              </button>
            )}
            {draft.id && draft.status !== 'draft' && session.isOwner && (
              <>
                <select
                  aria-label="Next competition stage"
                  value={nextStage}
                  onChange={(event) => setNextStage(event.target.value)}
                >
                  <option value="">Next stage</option>
                  {c.stages
                    .slice(c.stages.indexOf(draft.status) + 1, c.stages.indexOf(draft.status) + 2)
                    .filter((stage) =>
                      [
                        'coming-soon',
                        'registration-open',
                        'registration-closed',
                        'submission-open',
                        'submission-closed',
                        'eligibility-review',
                        'preliminary-assessment',
                        'initial-judging',
                        'shortlisting',
                        'community-voting',
                        'live-assessment',
                        'final-judging',
                        'awaiting-approval',
                        'results-published',
                        'award-distribution',
                        'completed',
                        'archived'
                      ].includes(stage)
                    )
                    .map((stage) => (
                      <option key={stage} value={stage}>
                        {stage.replaceAll('-', ' ')}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const next = nextStage;
                    if (
                      next &&
                      window.confirm('Move this competition to ' + next.replaceAll('-', ' ') + '?')
                    )
                      action('/advance', {
                        id: draft.id,
                        revision: draft.revision,
                        next,
                        reason: ''
                      });
                  }}
                >
                  Advance stage
                </button>
              </>
            )}
            {showPublishConfirm && draft.id && draft.status === 'draft' && (
              <div
                className="competition-publish-confirm"
                role="group"
                aria-label="Confirm competition publication"
              >
                <p>
                  This makes the competition public. Type its exact name to confirm:{' '}
                  <strong>{c.name}</strong>
                </p>
                <Input
                  label="Competition name to publish"
                  value={publishName}
                  onChange={setPublishName}
                />
                <button
                  type="button"
                  disabled={busy || dirty || publishName !== c.name}
                  onClick={() =>
                    action('/publish', {
                      id: draft.id,
                      revision: draft.revision,
                      confirmName: publishName
                    })
                  }
                >
                  Confirm publication
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPublishName('');
                    setShowPublishConfirm(false);
                  }}
                >
                  Cancel
                </button>
              </div>
            )}
            {dirty && draft.id && draft.status === 'draft' && (
              <span role="status">Save draft changes before publishing.</span>
            )}
            {draft.id && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => action('/duplicate', { id: draft.id })}
                >
                  <Copy size={17} /> Duplicate
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => action('/template', { id: draft.id })}
                >
                  <FileStack size={17} /> Save template
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
