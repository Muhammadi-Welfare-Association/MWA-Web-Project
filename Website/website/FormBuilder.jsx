import EventViewers from './EventViewers.jsx';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ArrowDown, GripVertical, Trash2 } from 'lucide-react';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import { auth } from '@calendar/firebase/firebase.js';
import {
  FIELD_TYPES,
  FORM_TEMPLATES,
  templateFields,
  applyTemplate,
  MAX_FORM_QUESTIONS,
  makeField,
  consentLast,
  moveField,
  cleanFields,
  cleanIntroduction,
  validateAnswers,
  canRepeat,
  cleanChildren,
  MAX_CHILDREN,
  MAX_TABLE_COLUMNS,
  canBeColumn,
  cleanTableColumns
} from '../functions/registration-model.mjs';
import QuestionOrder from './QuestionOrder.jsx';
import RegistrationFamily from './RegistrationFamily.jsx';
import RegistrationFields from './RegistrationFields.jsx';
import {
  RegistrationIntroduction,
  RegistrationIntroductionEditor
} from './RegistrationIntroduction.jsx';
import RegistrationPoster from './RegistrationPoster.jsx';
import RegistrationShare from './RegistrationShare.jsx';
import FormTargetPicker from './FormTargetPicker.jsx';
import { registrationApi, expiryLabel, isFormOpen } from './registration-client.js';
import {
  filterResponses,
  responseQuestions,
  responseAnswer,
  sortResponses
} from '../functions/registration-response-model.mjs';
import { ResponseCard, ResponsesTable } from './RegistrationResponses.jsx';
import { importCompetitionQuestions } from './competition-form-import.mjs';
import { toCompetitionLocal } from './competition-time.mjs';
import './registrations.css';
const DEFAULT_PURPOSE = 'Your answers will be used by MWA to organise this activity.';
const NEWEST = { key: 'received', descending: true };
const newDraft = () => ({
  revision: 0,
  title: '',
  description: '',
  descriptionRuns: [],
  purpose: DEFAULT_PURPOSE,
  expiryDate: '',
  eventId: '',
  competitionId: '',
  competitionPhase: '',
  published: false,
  // #349: new forms are shared by link only until an admin lists them publicly.
  listed: false,
  notifyEmails: '',
  fields: templateFields(FORM_TEMPLATES[0])
});
export default function FormBuilder() {
  const session = useAuth(),
    viewer = !!session.isResponseViewer,
    allowed = viewer || (session.isAdmin && session.canAccess('form-builder'));
  const query = new URLSearchParams(typeof location === 'undefined' ? '' : location.search),
    competitionId = /^[A-Za-z0-9_-]{1,80}$/.test(query.get('competition') || '')
      ? query.get('competition')
      : '',
    requestedFormId = /^[a-f0-9-]{36}$/.test(query.get('form') || '') ? query.get('form') : '';
  const competitionReturn = competitionId
    ? '/admin-login?module=competitions&competition=' + encodeURIComponent(competitionId)
    : '';
  const [items, setItems] = useState([]),
    [next, setNext] = useState(null),
    [draft, setDraft] = useState(null),
    [preview, setPreview] = useState(false),
    [reordering, setReordering] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  const [eventDate, setEventDate] = useState(''),
    [events, setEvents] = useState([]),
    [eventBusy, setEventBusy] = useState(false),
    [eventSearched, setEventSearched] = useState(false);
  const [responseForm, setResponseForm] = useState(null),
    [responses, setResponses] = useState([]),
    [responseNext, setResponseNext] = useState(null);
  const [exporting, setExporting] = useState(false);
  const exportStop = useRef(false);
  const requestedFormHandled = useRef(false);
  const [competitions, setCompetitions] = useState([]);
  const [filterDraft, setFilterDraft] = useState({ field: '', query: '' }),
    [responseFilter, setResponseFilter] = useState(null),
    [responseSource, setResponseSource] = useState(null),
    [responseVisible, setResponseVisible] = useState(50);
  const [editingResponse, setEditingResponse] = useState(null),
    [answerErrors, setAnswerErrors] = useState({});
  const [sort, setSort] = useState(NEWEST),
    [openId, setOpenId] = useState('');
  const filteredResponses = useMemo(
    () => filterResponses(responseSource?.items || [], responseFilter || {}),
    [responseSource, responseFilter]
  );
  // The server already sends newest first, so that order needs no sorting.
  const loadedResponses = responseFilter ? filteredResponses : responses,
    shownResponses = useMemo(
      () =>
        sort.key === 'received' && sort.descending
          ? loadedResponses
          : sortResponses(loadedResponses, sort),
      [loadedResponses, sort]
    ),
    openAt = shownResponses.findIndex((row) => row.id === openId),
    openResponse = shownResponses[openAt];
  const filterQuestions = useMemo(
    () => responseQuestions(responseForm, responseSource?.items || responses),
    [responseForm, responseSource, responses]
  );
  const request = useRef(0),
    eventRequest = useRef(0),
    responsesRequest = useRef(0),
    posterRequest = useRef(0),
    active = useRef(false),
    draftGeneration = useRef(0);
  active.current = allowed;
  async function downloadImage(formId, responseId, fieldId, fileName) {
    setError('');
    try {
      const user = auth.currentUser;
      if (!user) throw Error('Sign in again to download this image.');
      const result = await fetch(
        '/api/registrations/admin/' + formId + '/responses/' + responseId + '/files/' + fieldId,
        { headers: { Authorization: 'Bearer ' + (await user.getIdToken()) }, cache: 'no-store' }
      );
      if (!result.ok) {
        const data = await result.json();
        throw Error(data.error || 'The image could not be downloaded.');
      }
      const blob = await result.blob(),
        url = URL.createObjectURL(blob),
        link = document.createElement('a');
      link.href = url;
      link.download =
        'MWA-submission-' +
        responseId.slice(0, 12) +
        '-' +
        String(fileName || 'image.png').replace(/[^A-Za-z0-9._-]/g, '_');
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (problem) {
      setError(problem.message);
    }
  }
  const api = (path, options) => {
    if (viewer && /^\/[a-f0-9-]{36}\/(responses|export)/.test(path)) {
      const revision = responseForm?.grantRevision;
      if (options?.body)
        options = {
          ...options,
          body: JSON.stringify({ ...JSON.parse(options.body), grantRevision: revision })
        };
      else path += (path.includes('?') ? '&' : '?') + 'grantRevision=' + revision;
    }
    return registrationApi('/admin' + path, options, true);
  };
  async function load(after = '') {
    const ticket = ++request.current,
      userId = auth.currentUser?.uid;
    setBusy(true);
    setError('');
    try {
      const data = await api(after ? '?after=' + encodeURIComponent(after) : '');
      if (ticket !== request.current || !active.current || auth.currentUser?.uid !== userId) return;
      setItems((current) => (after ? [...current, ...data.items] : data.items));
      setNext(data.next);
      if (!after && requestedFormId && !requestedFormHandled.current) {
        requestedFormHandled.current = true;
        try {
          const found = (await api('/' + requestedFormId)).form;
          if (found.competitionId === competitionId) edit(found);
          else setError('This form is not linked to the selected competition.');
        } catch (problem) {
          setError(problem.message);
        }
      }
    } catch (problem) {
      if (ticket === request.current) setError(problem.message);
    } finally {
      if (ticket === request.current) setBusy(false);
    }
  }
  useEffect(() => {
    setItems([]);
    setDraft(null);
    setResponses([]);
    setResponseForm(null);
    setEvents([]);
    setBusy(false);
    setExporting(false);
    setResponseSource(null);
    setResponseFilter(null);
    setFilterDraft({ field: '', query: '' });
    setEditingResponse(null);
    setAnswerErrors({});
    setOpenId('');
    setNotice('');
    setError('');
    if (allowed) load();
    if (allowed && !viewer && session.canAccess('competitions')) {
      const user = auth.currentUser;
      user
        ?.getIdToken()
        .then((token) =>
          fetch('/api/competitions/', { headers: { Authorization: 'Bearer ' + token } })
        )
        .then((response) => (response?.ok ? response.json() : null))
        .then((data) => {
          if (data && active.current) setCompetitions(data.items || []);
        })
        .catch(() => {});
    }
    return () => {
      request.current++;
      eventRequest.current++;
      responsesRequest.current++;
      posterRequest.current++;
      exportStop.current = true;
    };
  }, [allowed, session.user?.uid]);
  useEffect(() => {
    window.mwaPageReady?.();
  }, []);
  async function findEvents(date = eventDate) {
    const ticket = ++eventRequest.current;
    setEventBusy(true);
    setError('');
    setEvents([]);
    setEventSearched(false);
    try {
      const data = await api('/events?date=' + encodeURIComponent(date));
      if (ticket === eventRequest.current && active.current) {
        setEvents(data.items);
        setEventSearched(true);
      }
    } catch (problem) {
      if (ticket === eventRequest.current) setError(problem.message);
    } finally {
      if (ticket === eventRequest.current) setEventBusy(false);
    }
  }
  async function save(event) {
    event.preventDefault();
    setError('');
    setNotice('');
    try {
      const fields = cleanFields(draft.fields),
        children = cleanChildren(draft.children, fields),
        tableColumns = cleanTableColumns(draft.tableColumns, fields),
        introduction = cleanIntroduction(draft.description, draft.descriptionRuns);
      setBusy(true);
      const userId = auth.currentUser?.uid,
        ticket = request.current;
      const data = await api(draft.id ? '/' + draft.id : '', {
        method: draft.id ? 'PUT' : 'POST',
        body: JSON.stringify({ ...draft, ...introduction, fields, children, tableColumns })
      });
      if (!active.current || auth.currentUser?.uid !== userId || request.current !== ticket) return;
      // Saved: back to the Form Builder home list, with the message at the top (#375).
      setDraft(null);
      window.scrollTo?.({ top: 0, behavior: 'smooth' });
      setNotice(
        data.posterCleanupPending
          ? 'Form saved, but old poster cleanup is pending. Contact the MWA administrator.'
          : data.form.published
            ? data.form.competitionId
              ? 'Competition form prepared. It opens only when the competition stage opens.'
              : data.form.listed === false
                ? 'Form open until its expiry date. Share it with the link on its card below; it is not listed publicly.'
                : 'Form open and listed in Registrations until its expiry date.'
            : 'Draft saved. It is not open or listed publicly.'
      );
      await load();
    } catch (problem) {
      if (active.current) setError(problem.message);
    } finally {
      if (active.current) setBusy(false);
    }
  }
  async function showResponses(form, after = '') {
    const ticket = ++responsesRequest.current,
      userId = auth.currentUser?.uid;
    setBusy(true);
    setError('');
    setResponseForm(form);
    setDraft(null);
    if (!after) {
      setResponses([]);
      setResponseNext(null);
      clearFilter();
      setSort(NEWEST);
      setEditingResponse(null);
      setNotice('');
    }
    try {
      const data = await registrationApi(
        '/admin/' +
          form.id +
          '/responses?' +
          new URLSearchParams({ after, ...(viewer ? { grantRevision: form.grantRevision } : {}) }),
        undefined,
        true
      );
      if (
        ticket !== responsesRequest.current ||
        !active.current ||
        auth.currentUser?.uid !== userId
      )
        return;
      setResponses((current) => (after ? [...current, ...data.items] : data.items));
      setResponseNext(data.next);
      return data.items;
    } catch (problem) {
      if (ticket === responsesRequest.current) setError(problem.message);
    } finally {
      if (ticket === responsesRequest.current) setBusy(false);
    }
  }
  // Sorting and family links need every response, not only the pages loaded so far.
  async function loadEveryResponse() {
    if (responseFilter || !responseNext) return true;
    const ticket = responsesRequest.current,
      userId = auth.currentUser?.uid,
      cancelled = () =>
        ticket !== responsesRequest.current || !active.current || auth.currentUser?.uid !== userId;
    setBusy(true);
    setError('');
    try {
      const { collectResponses } = await import('./registration-exports.mjs'),
        rows = await collectResponses(api, responseForm.id, { cancelled });
      if (cancelled()) return false;
      setResponses(rows);
      setResponseNext(null);
      return true;
    } catch (problem) {
      if (!cancelled()) setError(problem.message);
      return false;
    } finally {
      if (!cancelled()) setBusy(false);
    }
  }
  async function sortBy(next) {
    if (busy) return;
    const newest = next.key === 'received' && next.descending;
    if (newest || (await loadEveryResponse())) {
      setSort(next);
      setResponseVisible(50);
    }
  }
  function closeResponse() {
    if (editingResponse && !confirm('Discard unsaved response edits?')) return;
    setEditingResponse(null);
    setAnswerErrors({});
    setError('');
    setNotice('');
    setOpenId('');
  }
  function openResponseCard(id) {
    setError('');
    setNotice('');
    setOpenId(id);
  }
  // A brother or sister may be outside the filter, so the filter is cleared to reach them.
  function openFamilyResponse(id) {
    if (responseFilter && !filteredResponses.some((row) => row.id === id)) {
      const { items } = responseSource;
      clearFilter();
      setResponses(items);
      setResponseNext(null);
      openResponseCard(id);
      setNotice('The filter was cleared to show this response.');
    } else openResponseCard(id);
  }
  async function nextResponse() {
    const row =
      shownResponses[openAt + 1] ||
      (!responseFilter && responseNext && (await showResponses(responseForm, responseNext))?.[0]);
    if (row) openResponseCard(row.id);
  }
  function clearFilter() {
    setOpenId('');
    setResponseSource(null);
    setResponseFilter(null);
    setFilterDraft({ field: '', query: '' });
    setResponseVisible(50);
  }
  async function applyFilter(event) {
    event.preventDefault();
    if (busy) return;
    const filter = {
      ...filterDraft,
      query: filterDraft.query.trim(),
      label:
        filterQuestions.find((question) => question.id === filterDraft.field)?.label ||
        'All answers'
    };
    if (!filter.query) {
      clearFilter();
      return;
    }
    const ticket = responsesRequest.current,
      userId = auth.currentUser?.uid,
      asOf = new Date().toISOString();
    const cancelled = () =>
      ticket !== responsesRequest.current || !active.current || auth.currentUser?.uid !== userId;
    setBusy(true);
    setError('');
    setNotice('Searching all response pages...');
    try {
      const { collectResponses } = await import('./registration-exports.mjs');
      const rows = await collectResponses(api, responseForm.id, {
        asOf,
        cancelled,
        progress: (count) => {
          if (!cancelled()) setNotice('Searching ' + count + ' responses...');
        }
      });
      if (cancelled()) return;
      setResponseSource({ items: rows, asOf });
      setResponseFilter(filter);
      setResponseVisible(50);
      setNotice('Filter applied.');
    } catch (problem) {
      if (!cancelled()) {
        setError(problem.message);
        setNotice('');
      }
    } finally {
      if (!cancelled()) setBusy(false);
    }
  }
  async function saveResponse(event) {
    event.preventDefault();
    const errors = validateAnswers(editingResponse.fields, editingResponse.answers);
    setAnswerErrors(errors);
    if (Object.keys(errors).length) {
      setError('Check the response answers.');
      return;
    }
    const ticket = responsesRequest.current,
      userId = auth.currentUser?.uid;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const data = await api('/' + responseForm.id + '/responses/' + editingResponse.id, {
        method: 'PUT',
        body: JSON.stringify({
          answers: editingResponse.answers,
          editRevision: editingResponse.editRevision || 0
        })
      });
      if (
        ticket !== responsesRequest.current ||
        !active.current ||
        auth.currentUser?.uid !== userId
      )
        return;
      const replace = (rows) =>
        rows.map((row) => (row.id === data.response.id ? data.response : row));
      setResponses(replace);
      setResponseSource((source) => (source ? { ...source, items: replace(source.items) } : null));
      setEditingResponse(null);
      setNotice(
        (data.response.editRevision || 0) === (editingResponse.editRevision || 0)
          ? 'No answers changed.'
          : 'Response updated. Original consent and submission order are unchanged.'
      );
    } catch (problem) {
      if (ticket === responsesRequest.current && active.current) setError(problem.message);
    } finally {
      if (ticket === responsesRequest.current && active.current) setBusy(false);
    }
  }
  async function exportResponses(format = 'xlsx', single = null) {
    const userId = auth.currentUser?.uid,
      form = responseForm;
    if (!allowed || !userId || !form || busy) return;
    const ticket = responsesRequest.current,
      asOf = responseFilter && !single ? responseSource.asOf : new Date().toISOString(),
      cancelled = () =>
        exportStop.current ||
        ticket !== responsesRequest.current ||
        !active.current ||
        auth.currentUser?.uid !== userId;
    exportStop.current = false;
    setExporting(true);
    setBusy(true);
    setError('');
    setNotice('Preparing ' + format.toUpperCase() + ' export...');
    try {
      const exporter = await import('./registration-exports.mjs');
      const found = single
        ? [single]
        : responseFilter
          ? filteredResponses
          : await exporter.collectResponses(api, form.id, {
              asOf,
              cancelled,
              progress: (count) => {
                if (!cancelled()) setNotice('Preparing export: ' + count + ' responses...');
              }
            });
      // The PDF forms follow the order on the screen.
      const rows = format === 'pdf' ? sortResponses(found, sort) : found;
      const forms = format === 'pdf' && (await import('./registration-form-pdf.mjs'));
      const blob = forms
        ? await forms.responseFormsPdf(form, rows, {
            cancelled,
            logo: await forms.formLogo(),
            progress: (count) => {
              if (!cancelled())
                setNotice('Preparing PDF: ' + count + ' of ' + rows.length + ' forms...');
            }
          })
        : await exporter.responseWorkbook(form, rows, asOf, {
            cancelled,
            filter: responseFilter
          });
      if (cancelled()) throw Error('Export cancelled.');
      await api('/' + form.id + '/export', {
        method: 'POST',
        body: JSON.stringify({
          asOf,
          count: rows.length,
          filtered: Boolean(responseFilter || single),
          format
        })
      });
      if (cancelled()) throw Error('Export cancelled.');
      exporter.downloadResponses(blob, form.id, asOf, format, single?.reference);
      setNotice(
        single
          ? 'PDF form downloaded.'
          : format.toUpperCase() + ' download prepared: ' + rows.length + ' responses.'
      );
    } catch (problem) {
      if (
        ticket === responsesRequest.current &&
        active.current &&
        auth.currentUser?.uid === userId
      ) {
        setError(problem.message);
        setNotice('');
      }
    } finally {
      if (
        ticket === responsesRequest.current &&
        active.current &&
        auth.currentUser?.uid === userId
      ) {
        setExporting(false);
        setBusy(false);
      }
    }
  }
  function edit(form) {
    draftGeneration.current++;
    eventRequest.current++;
    responsesRequest.current++;
    posterRequest.current++;
    setDraft(structuredClone(form));
    setPreview(false);
    setReordering(false);
    setResponseForm(null);
    setResponses([]);
    setEvents([]);
    setEventDate('');
    setEventSearched(false);
    setEventBusy(false);
    setError('');
    setNotice('');
  }
  async function importCompetitionDraft() {
    if (!competitionId || draft?.id || busy) return;
    if (
      draft.fields.some((field) => !['name', 'email', 'phone'].includes(field.id)) &&
      !confirm('Replace the unsaved questions with this competition draft?')
    )
      return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const user = auth.currentUser;
      if (!user) throw Error('Sign in again.');
      const response = await fetch(
          '/api/competitions/detail?id=' + encodeURIComponent(competitionId),
          { headers: { Authorization: 'Bearer ' + (await user.getIdToken()) }, cache: 'no-store' }
        ),
        body = await response.json();
      if (!response.ok) throw Error(body.error || 'Competition could not be opened.');
      const config = body.config,
        fields = importCompetitionQuestions(config),
        description = (config.instructions || '').slice(0, 2000),
        closing = config.schedule?.submissionClose || config.schedule?.registrationClose || null,
        expiryDate = closing ? toCompetitionLocal(closing, config.timezone).slice(0, 10) : '';
      setDraft((current) => ({
        ...current,
        competitionId,
        title: (config.name + ' entry').slice(0, 160),
        description,
        descriptionRuns: description ? [{ text: description, bold: false }] : [],
        purpose: 'Manage registration, entries and eligibility for this MWA competition.',
        expiryDate,
        competitionPhase: 'submission',
        fields,
        published: false
      }));
      setNotice(
        'Draft questions imported. Review every question, consent text and closing date before saving. This form remains unpublished.'
      );
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  function choosePoster(event) {
    const file = event.target.files?.[0],
      ticket = ++posterRequest.current,
      userId = auth.currentUser?.uid;
    event.target.value = '';
    if (!file) return;
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
      file.size > 2 * 1024 * 1024
    ) {
      setError('Choose a PNG, JPEG or WebP poster up to 2 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (ticket !== posterRequest.current || !active.current || auth.currentUser?.uid !== userId)
        return;
      const data = String(reader.result).split(',')[1];
      setDraft((current) =>
        current
          ? { ...current, posterUpload: { type: file.type, data }, removePoster: false }
          : current
      );
      setError('');
    };
    reader.onerror = () => {
      if (ticket === posterRequest.current) setError('The selected poster could not be read.');
    };
    reader.readAsDataURL(file);
  }
  const update = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  const change = (id, patch) =>
    setDraft((current) => ({
      ...current,
      fields: current.fields.map((field) => (field.id === id ? { ...field, ...patch } : field))
    }));
  if (session.loading) return <p>Checking Form Builder access...</p>;
  if (!allowed)
    return (
      <section className="admin-console">
        <AdminBackButton />
        <h1>Form Builder</h1>
        <p>Your account does not have access to this module.</p>
      </section>
    );
  function back() {
    if (editingResponse) {
      if (!confirm('Discard unsaved response edits?')) return;
      setEditingResponse(null);
      setAnswerErrors({});
      return;
    }
    if (preview && draft) {
      setPreview(false);
      return;
    }
    if (draft) {
      if (!confirm('Leave the form editor? Unsaved changes will be lost.')) return;
      setDraft(null);
      return;
    }
    if (responseForm) {
      responsesRequest.current++;
      setResponseForm(null);
      setResponses([]);
      clearFilter();
      return;
    }
  }
  const repeats = !!draft?.fields.some((field) => field.perChild);
  // New forms start with the templates, so officers see them first (#375). An existing form keeps
  // them lower down, because a template replaces its questions.
  const templateChoice = draft && (
    <section className="registration-card registration-templates">
      <h2>Start with a template</h2>
      <p>
        {draft.id
          ? 'Choosing a template replaces the questions in this form.'
          : 'Pick a ready-made form, or keep the basic one and add your own questions.'}{' '}
        A blank title or introduction is filled from the template.
      </p>
      <div className="registration-template-grid">
        {FORM_TEMPLATES.map((template) => {
          const count = templateFields(template).length;
          return (
            <button
              type="button"
              className="registration-template"
              key={template.name}
              onClick={() => {
                if (window.confirm('Replace the current questions with this template?')) {
                  const next = applyTemplate(draft, template, DEFAULT_PURPOSE);
                  if (next.description !== draft.description) draftGeneration.current++;
                  setDraft(next);
                }
              }}
            >
              <strong>{template.name}</strong>
              <span>
                {count} question{count === 1 ? '' : 's'}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
  return (
    <section className="admin-console form-builder">
      <AdminBackButton disabled={busy} onBack={draft || responseForm ? back : undefined} />
      <div className="eyebrow">MWA ADMINISTRATION</div>
      <h1>{viewer ? 'Assigned Event Responses' : 'Form Builder'}</h1>
      {competitionReturn && (
        <p>
          <a className="btn alt" href={competitionReturn}>
            Return to competition
          </a>
        </p>
      )}
      {viewer ? (
        <p>
          View, filter and download responses for your assigned event. Other modules and Insights
          are not available.
        </p>
      ) : (
        <p>
          Create event-linked or standalone forms. Published forms appear in the Registrations panel
          until the end of their expiry date in Sydney.
        </p>
      )}
      <p>
        {viewer && (
          <button type="button" className="btn alt small" onClick={session.logout}>
            Sign out
          </button>
        )}{' '}
        <a className="text-link" href="/registrations/">
          Public registrations
        </a>
      </p>
      <div className="registration-actions mwa-module-menu">
        {!viewer && session.canAccess('form-insights') && (
          <a className="btn alt" href="/admin-login?module=form-insights">
            Insights
          </a>
        )}
        {!viewer && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => edit({ ...newDraft(), competitionId })}
          >
            Create form
          </button>
        )}
        <button type="button" className="btn alt" disabled={busy} onClick={() => load()}>
          Refresh list
        </button>
      </div>
      {session.isOwner && !viewer && !draft && !responseForm && (
        <EventViewers forms={items} api={api} />
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!draft && !responseForm && (
        <>
          <div className="registration-admin-list">
            {items.map((form) => (
              <article className="registration-card" key={form.id}>
                <h2>{form.title}</h2>
                {!viewer && (
                  <p>
                    {!form.published
                      ? 'Draft'
                      : !isFormOpen(form)
                        ? 'Expired'
                        : form.competitionId
                          ? 'Published'
                          : form.listed !== false
                            ? 'Open · listed'
                            : 'Open · link only'}{' '}
                    &middot; Closes {expiryLabel(form.expiryDate)}
                  </p>
                )}
                <div className="registration-actions">
                  {!viewer && (
                    <button className="btn alt small" disabled={busy} onClick={() => edit(form)}>
                      Edit form
                    </button>
                  )}
                  <button
                    className="btn alt small"
                    disabled={busy}
                    onClick={() => showResponses(form)}
                  >
                    Responses
                  </button>
                  {!viewer && isFormOpen(form) && !form.competitionId && (
                    <a className="text-link" href={'/registrations/?form=' + form.id}>
                      Open public form
                    </a>
                  )}
                </div>
                {!viewer && <RegistrationShare form={form} />}
              </article>
            ))}
          </div>
          {!busy && !items.length && <p>No forms have been created.</p>}
          {next && (
            <button type="button" className="btn alt" disabled={busy} onClick={() => load(next)}>
              Load more forms
            </button>
          )}
        </>
      )}
      {draft && (
        <form onSubmit={save} className="registration-editor">
          <fieldset disabled={busy}>
            <legend>{draft.id ? 'Edit form' : 'New form'}</legend>
            {!draft.id && templateChoice}
            <RegistrationShare form={items.find((form) => form.id === draft.id) || {}} />
            <FormTargetPicker
              key={draft.id || 'new-' + draftGeneration.current}
              draft={draft}
              onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
              api={api}
              canLinkCompetition={session.canAccess('competitions')}
            />
            {competitionId && session.canAccess('competitions') && !draft.id && (
              <section className="registration-card">
                <h2>Use competition draft questions</h2>
                <p>
                  Bring registration and entry questions into this shared Form Builder. Review
                  consent wording and dates before saving.
                </p>
                <button type="button" className="btn alt" onClick={importCompetitionDraft}>
                  Import draft questions
                </button>
              </section>
            )}
            <label>
              Form title
              <input
                required
                maxLength={160}
                value={draft.title}
                onChange={(event) => update('title', event.target.value)}
              />
            </label>
            <section className="registration-card">
              <h2>Event poster (optional)</h2>
              <p>
                Choose a PNG, JPEG or WebP image up to 2 MB. It is saved with the form and shown
                whole below its title.
              </p>
              <label>
                Choose or replace poster
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={choosePoster}
                />
              </label>
              {(draft.poster || draft.posterUpload) && !draft.removePoster && (
                <>
                  <label>
                    Poster size
                    <select
                      value={draft.posterSize || draft.poster?.size || 'medium'}
                      onChange={(event) => update('posterSize', event.target.value)}
                    >
                      <option value="small">Small</option>
                      <option value="medium">Medium</option>
                      <option value="large">Large</option>
                    </select>
                  </label>
                  <label>
                    Poster description for screen readers
                    <input
                      maxLength={300}
                      value={draft.posterAlt ?? draft.poster?.alt ?? ''}
                      onChange={(event) => update('posterAlt', event.target.value)}
                    />
                  </label>
                  <p>
                    Describe the important information in the poster; include it in the form text as
                    well.
                  </p>
                  <button
                    type="button"
                    className="btn alt small"
                    onClick={() => {
                      posterRequest.current++;
                      setDraft((current) => ({
                        ...current,
                        posterUpload: null,
                        removePoster: true
                      }));
                    }}
                  >
                    Remove poster
                  </button>
                  <RegistrationPoster form={draft} upload={draft.posterUpload} admin />
                </>
              )}
            </section>
            <div className="registration-rich-field">
              <span className="registration-rich-label">Introduction</span>
              <RegistrationIntroductionEditor
                key={draftGeneration.current}
                description={draft.description}
                descriptionRuns={draft.descriptionRuns}
                onChange={(description, descriptionRuns) =>
                  setDraft((current) => ({ ...current, description, descriptionRuns }))
                }
              />
            </div>
            <label>
              Why are you collecting these answers?
              <textarea
                required
                maxLength={1000}
                value={draft.purpose}
                onChange={(event) => update('purpose', event.target.value)}
              />
            </label>

            {!draft.competitionId && (
              <>
                <label>
                  Email each response to (optional)
                  <input
                    type="text"
                    inputMode="email"
                    autoComplete="off"
                    maxLength={800}
                    placeholder="e.g. tutoring@muhammadiwelfare.org.au"
                    value={
                      Array.isArray(draft.notifyEmails)
                        ? draft.notifyEmails.join(', ')
                        : draft.notifyEmails || ''
                    }
                    onChange={(event) => update('notifyEmails', event.target.value)}
                  />
                </label>
                <p>
                  Each new response is emailed in full (every question and answer, with its
                  reference number) to these addresses from the MWA mailbox, with a filled-in PDF of
                  the form attached: one for each child on a family form. Up to 3 addresses,
                  separated by commas. Uploaded files are listed by name; download them here. Leave
                  blank to send no emails. Use only MWA mailboxes, as the emails hold personal
                  details.
                </p>
              </>
            )}
            <label>
              Expiry date (Sydney)
              <input
                type="date"
                required
                value={draft.expiryDate}
                onChange={(event) => update('expiryDate', event.target.value)}
              />
            </label>
            <p>
              Required for every form. Responses close at midnight after this date, including
              daylight-saving changes.
            </p>

            <section className="registration-card">
              <h2>Responses table</h2>
              <p>
                Every table shows the name, reference and date received. Choose up to{' '}
                {MAX_TABLE_COLUMNS} answers to show beside them, such as age or a mobile number.
              </p>
              <div className="response-columns">
                {Array.from({ length: MAX_TABLE_COLUMNS }, (_, i) => {
                  const chosen = cleanTableColumns(draft.tableColumns, draft.fields),
                    choices = draft.fields.filter(
                      (field) =>
                        canBeColumn(field) && (field.id === chosen[i] || !chosen.includes(field.id))
                    );
                  return (
                    <label key={i}>
                      Extra column {i + 1}
                      <select
                        value={chosen[i] || ''}
                        disabled={i > chosen.length}
                        onChange={(event) => {
                          const next = [...chosen];
                          next[i] = event.target.value;
                          update('tableColumns', next.filter(Boolean));
                        }}
                      >
                        <option value="">Not used</option>
                        {choices.map((field) => (
                          <option key={field.id} value={field.id}>
                            {field.label || 'Untitled question'}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </div>
            </section>

            {draft.id && templateChoice}
            {reordering ? (
              <QuestionOrder
                fields={draft.fields}
                onChange={(fields) => update('fields', fields)}
                onDone={() => setReordering(false)}
              />
            ) : (
              <>
                {draft.fields.length > 2 && (
                  <div className="registration-actions">
                    <button type="button" className="btn alt" onClick={() => setReordering(true)}>
                      <GripVertical size={18} aria-hidden="true" /> Reorder questions
                    </button>
                  </div>
                )}
                {draft.fields.map((field, index) => (
                  <section className="registration-card" key={field.id}>
                    <h2>
                      Question {index + 1} &middot;{' '}
                      {FIELD_TYPES.find(([type]) => type === field.type)?.[1]}
                    </h2>
                    <label>
                      Question
                      <input
                        required
                        maxLength={200}
                        value={field.label}
                        onChange={(event) => change(field.id, { label: event.target.value })}
                      />
                    </label>
                    <label>
                      Help text
                      <input
                        maxLength={500}
                        value={field.description}
                        onChange={(event) => change(field.id, { description: event.target.value })}
                      />
                    </label>
                    {['select', 'radio', 'checkboxes'].includes(field.type) && (
                      <label>
                        Options (one per line)
                        <textarea
                          value={field.options.join('\n')}
                          onChange={(event) =>
                            change(field.id, { options: event.target.value.split('\n') })
                          }
                        />
                      </label>
                    )}
                    {field.type === 'consent' && (
                      <label>
                        Terms and conditions
                        <textarea
                          required
                          maxLength={1000}
                          value={field.terms}
                          onChange={(event) => change(field.id, { terms: event.target.value })}
                        />
                      </label>
                    )}
                    <label className="registration-check">
                      <input
                        type="checkbox"
                        checked={field.required}
                        disabled={field.type === 'consent'}
                        onChange={(event) => change(field.id, { required: event.target.checked })}
                      />
                      Required
                    </label>
                    {!draft.competitionId && canRepeat(field) && (
                      <label className="registration-check">
                        <input
                          type="checkbox"
                          checked={field.perChild === true}
                          onChange={(event) => change(field.id, { perChild: event.target.checked })}
                        />
                        Ask for each child
                      </label>
                    )}
                    {draft.fields
                      .slice(0, index)
                      .some((previous) =>
                        ['select', 'radio', 'checkboxes'].includes(previous.type)
                      ) && (
                      <>
                        <label>
                          Show this question when
                          <select
                            value={field.showWhen?.fieldId || ''}
                            onChange={(event) =>
                              change(field.id, {
                                showWhen: event.target.value
                                  ? { fieldId: event.target.value, equals: '' }
                                  : null
                              })
                            }
                          >
                            <option value="">Always show</option>
                            {draft.fields
                              .slice(0, index)
                              .filter((previous) =>
                                ['select', 'radio', 'checkboxes'].includes(previous.type)
                              )
                              .map((previous) => (
                                <option key={previous.id} value={previous.id}>
                                  {previous.label}
                                </option>
                              ))}
                          </select>
                        </label>
                        {field.showWhen && (
                          <label>
                            Selected answer
                            <select
                              value={field.showWhen.equals}
                              onChange={(event) =>
                                change(field.id, {
                                  showWhen: { ...field.showWhen, equals: event.target.value }
                                })
                              }
                            >
                              <option value="">Choose answer</option>
                              {draft.fields
                                .find((previous) => previous.id === field.showWhen.fieldId)
                                ?.options.map((option) => (
                                  <option key={option} value={option}>
                                    {option}
                                  </option>
                                ))}
                            </select>
                          </label>
                        )}
                      </>
                    )}
                    <div className="registration-actions">
                      <button
                        type="button"
                        className="btn alt small"
                        aria-label={'Move question ' + (index + 1) + ' up'}
                        disabled={
                          index === 0 ||
                          field.type === 'consent' ||
                          draft.fields[index - 1]?.type === 'consent'
                        }
                        onClick={() => update('fields', moveField(draft.fields, index, -1))}
                      >
                        <ArrowUp size={18} />
                      </button>
                      <button
                        type="button"
                        className="btn alt small"
                        aria-label={'Move question ' + (index + 1) + ' down'}
                        disabled={
                          index === draft.fields.length - 1 ||
                          field.type === 'consent' ||
                          draft.fields[index + 1]?.type === 'consent'
                        }
                        onClick={() => update('fields', moveField(draft.fields, index, 1))}
                      >
                        <ArrowDown size={18} />
                      </button>
                      <button
                        type="button"
                        className="btn alt small"
                        aria-label={'Remove question ' + (index + 1)}
                        onClick={() =>
                          update(
                            'fields',
                            draft.fields.filter((item) => item.id !== field.id)
                          )
                        }
                      >
                        <Trash2 size={18} />
                      </button>
                    </div>
                  </section>
                ))}
              </>
            )}
            <section className="registration-card">
              <h2>Add a question</h2>
              <div className="registration-actions">
                {FIELD_TYPES.map(([type, label]) => (
                  <button
                    type="button"
                    className="btn alt small"
                    disabled={draft.fields.length >= MAX_FORM_QUESTIONS}
                    key={type}
                    onClick={() =>
                      update(
                        'fields',
                        consentLast([...draft.fields, makeField(type, 'q-' + crypto.randomUUID())])
                      )
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </section>
            {repeats && (
              <section className="registration-card">
                <h2>Several children on one form</h2>
                <p>
                  {draft.fields.filter((field) => field.perChild).length} of {draft.fields.length}{' '}
                  questions are asked for each child, together in one section. The others are asked
                  once. Each child is saved as a separate response with the same family reference.
                </p>
                <label>
                  Most children on one form
                  <input
                    type="number"
                    min={1}
                    max={MAX_CHILDREN}
                    required
                    value={draft.children?.max ?? 5}
                    onChange={(event) =>
                      update('children', { ...draft.children, max: event.target.value })
                    }
                  />
                </label>
                <label>
                  Fee for each child in dollars (optional)
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    step="0.01"
                    placeholder="e.g. 50"
                    value={draft.children?.fee || ''}
                    onChange={(event) =>
                      update('children', { ...draft.children, fee: event.target.value })
                    }
                  />
                </label>
                <label>
                  When or how to pay (optional)
                  <input
                    maxLength={120}
                    placeholder="e.g. to be paid at the beginning of Term 1"
                    value={draft.children?.feeNote || ''}
                    onChange={(event) =>
                      update('children', { ...draft.children, feeNote: event.target.value })
                    }
                  />
                </label>
                <p>
                  The form adds up the fee and shows it to the family. It does not take a payment.
                </p>
              </section>
            )}
            <label className="registration-check">
              <input
                type="checkbox"
                checked={draft.published}
                onChange={(event) => update('published', event.target.checked)}
              />
              {draft.competitionId
                ? 'Publish for the linked competition stage'
                : 'Open for responses until expiry'}
            </label>
            {!draft.competitionId && (
              <label className="registration-check registration-check-sub">
                <input
                  type="checkbox"
                  checked={draft.published && draft.listed !== false}
                  disabled={!draft.published}
                  onChange={(event) => update('listed', event.target.checked)}
                />
                Also show in the public Registrations list
              </label>
            )}
            <p>
              {draft.competitionId
                ? 'Uncheck and save to close and hide a form.'
                : 'An open form can be shared with its link once saved. Leave the second box unticked to share it privately; tick it to list it publicly in Registrations, where MWA Khadim can also mention it. Untick the first box and save to close the form.'}{' '}
              Existing responses are retained. Editing an open form requires visitors to reload
              before submitting.
            </p>
            <div className="registration-actions">
              <button type="submit" className="btn">
                {busy ? 'Saving...' : 'Save form'}
              </button>
              <button
                type="button"
                className="btn alt"
                onClick={() => setPreview((value) => !value)}
              >
                {preview ? 'Hide preview' : 'Preview form'}
              </button>
            </div>
            {preview && (
              <section className="registration-card">
                <h2>Public form preview</h2>
                <p>{draft.title}</p>
                <RegistrationPoster
                  form={draft}
                  upload={draft.posterUpload}
                  removed={draft.removePoster}
                  admin
                />
                <RegistrationIntroduction
                  description={draft.description}
                  descriptionRuns={draft.descriptionRuns}
                  className="registration-introduction"
                  as="p"
                />
                <p>{draft.purpose}</p>
                <fieldset disabled>
                  {repeats ? (
                    <RegistrationFamily
                      form={{
                        fields: draft.fields,
                        children: {
                          ...draft.children,
                          max: Number(draft.children?.max ?? 5),
                          fee: Number(draft.children?.fee || 0)
                        }
                      }}
                      answers={{}}
                      family={[{ key: 'preview', answers: {} }]}
                      onChange={() => {}}
                      onChildren={() => {}}
                    />
                  ) : (
                    <RegistrationFields fields={draft.fields} answers={{}} onChange={() => {}} />
                  )}
                </fieldset>
              </section>
            )}
          </fieldset>
          <div className="registration-actions">
            <button
              type="button"
              className="btn alt"
              disabled={busy}
              onClick={() => {
                if (confirm('Clear this unsaved form draft? Saved data is unchanged until Save.')) {
                  draftGeneration.current++;
                  posterRequest.current++;
                  setDraft({
                    ...newDraft(),
                    id: draft.id,
                    revision: draft.revision,
                    competitionId: draft.competitionId
                  });
                  setPreview(false);
                }
              }}
            >
              Clear
            </button>
            <button
              type="button"
              className="btn alt"
              disabled={busy}
              onClick={() => {
                back();
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {responseForm && (
        <section className="registration-responses">
          <div className="response-top">
            <h2>Responses: {responseForm.title}</h2>
            <div className="registration-actions">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => exportResponses('xlsx')}
              >
                {responseFilter ? 'Export filtered Excel' : 'Export Excel'}
              </button>
              <button
                type="button"
                className="btn alt"
                disabled={busy || !shownResponses.length}
                onClick={() => exportResponses('pdf')}
              >
                {responseFilter ? 'Export filtered PDF' : 'Export PDF'}
              </button>
              {exporting && (
                <button
                  type="button"
                  className="btn alt"
                  onClick={() => {
                    exportStop.current = true;
                    setNotice('Cancelling export...');
                  }}
                >
                  Cancel export
                </button>
              )}
            </div>
          </div>
          <form className="response-filter" aria-label="Filter responses" onSubmit={applyFilter}>
            <fieldset disabled={busy}>
              <label>
                Question
                <select
                  value={filterDraft.field}
                  onChange={(event) =>
                    setFilterDraft((current) => ({ ...current, field: event.target.value }))
                  }
                >
                  <option value="">All answers</option>
                  {filterQuestions.map((question) => (
                    <option key={question.id} value={question.id}>
                      {question.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Answer contains
                <input
                  type="search"
                  maxLength={2000}
                  value={filterDraft.query}
                  onChange={(event) =>
                    setFilterDraft((current) => ({ ...current, query: event.target.value }))
                  }
                  placeholder="For example, a name"
                />
              </label>
              <button type="submit" className="btn alt">
                Apply filter
              </button>
              {(responseFilter || filterDraft.query || filterDraft.field) && (
                <button
                  type="button"
                  className="btn alt"
                  onClick={() => {
                    clearFilter();
                    setNotice(
                      responseFilter ? 'Filter cleared. Exports will include all responses.' : ''
                    );
                  }}
                >
                  Clear filter
                </button>
              )}
            </fieldset>
          </form>
          {responseFilter && (
            <p role="status">
              {filteredResponses.length} matching responses: {responseFilter.label} contains &quot;
              {responseFilter.query}&quot;. Exports include every match, not only those displayed.
              Apply the filter again to include new submissions.
            </p>
          )}
          {shownResponses.length > 0 && (
            <>
              <p className="response-hint">
                Click a response to open it. Showing{' '}
                {Math.min(responseVisible, shownResponses.length)} of {shownResponses.length}
                {!responseFilter && responseNext && '+'}.
              </p>
              <ResponsesTable
                form={responseForm}
                rows={shownResponses.slice(0, responseVisible)}
                sort={sort}
                disabled={busy}
                onSort={sortBy}
                onOpen={openResponseCard}
              />
            </>
          )}
          {!busy && !shownResponses.length && (
            <p>{responseFilter ? 'No responses match this filter.' : 'No responses yet.'}</p>
          )}
          {(responseVisible < shownResponses.length || (!responseFilter && responseNext)) && (
            <button
              type="button"
              className="btn alt"
              disabled={busy}
              onClick={() => {
                if (responseVisible >= shownResponses.length)
                  showResponses(responseForm, responseNext);
                setResponseVisible((count) => count + 50);
              }}
            >
              Load more responses
            </button>
          )}
          <p className="response-hint">
            Excel and PDF include every response, up to 20,000, or every match when a filter is on.
            They contain private community information; share only with authorised MWA staff.
            Responses keep the original questions and consent terms. Contact details are given by
            visitors and are not verified.
          </p>
          {openResponse && (
            <ResponseCard
              response={openResponse}
              rows={responseSource?.items || responses}
              position={openAt + 1}
              total={shownResponses.length}
              more={!responseFilter && Boolean(responseNext)}
              busy={busy}
              viewer={viewer}
              error={error}
              notice={notice}
              onClose={closeResponse}
              onOpen={openFamilyResponse}
              onPrevious={() => openResponseCard(shownResponses[openAt - 1].id)}
              onNext={nextResponse}
              onLoadFamily={loadEveryResponse}
              onEdit={() => {
                setEditingResponse(structuredClone(openResponse));
                setAnswerErrors({});
                setError('');
                setNotice('');
              }}
              onPdf={() => exportResponses('pdf', openResponse)}
              onImage={(fieldId, name) =>
                downloadImage(responseForm.id, openResponse.id, fieldId, name)
              }
            >
              {editingResponse && (
                <form className="registration-response-editor" onSubmit={saveResponse}>
                  <h3>Edit {editingResponse.reference}</h3>
                  <p>
                    {editingResponse.family?.children > 1 &&
                      'This changes one child only. Correct family details on each child’s response. '}
                    Correct answers using the original questions. Submitted consent and images
                    cannot be changed. Corrections are recorded against your admin account.
                  </p>
                  <fieldset disabled={busy}>
                    <RegistrationFields
                      fields={editingResponse.fields.filter(
                        (field) => !['consent', 'image'].includes(field.type)
                      )}
                      answers={editingResponse.answers}
                      errors={answerErrors}
                      onChange={(id, value) =>
                        setEditingResponse((current) => ({
                          ...current,
                          answers: { ...current.answers, [id]: value }
                        }))
                      }
                    />
                    {editingResponse.fields
                      .filter((field) => field.type === 'consent')
                      .map((field) => (
                        <section key={field.id}>
                          <h4>{field.label} (read-only)</h4>
                          <p className="registration-terms">{field.terms}</p>
                          <p>{responseAnswer(field, editingResponse.answers[field.id])}</p>
                        </section>
                      ))}
                    <div className="registration-actions">
                      <button type="submit" className="btn">
                        Save response
                      </button>
                      <button
                        type="button"
                        className="btn alt"
                        onClick={() => {
                          setEditingResponse(null);
                          setAnswerErrors({});
                          setError('');
                        }}
                      >
                        Cancel edit
                      </button>
                    </div>
                  </fieldset>
                  <div className="registration-actions">
                    <button
                      type="button"
                      className="btn alt"
                      disabled={busy}
                      onClick={() => {
                        setEditingResponse((current) => ({
                          ...current,
                          answers: Object.fromEntries(
                            current.fields
                              .filter((field) => ['consent', 'image'].includes(field.type))
                              .map((field) => [field.id, current.answers[field.id]])
                          )
                        }));
                        setAnswerErrors({});
                      }}
                    >
                      Clear
                    </button>
                  </div>
                </form>
              )}
            </ResponseCard>
          )}
        </section>
      )}
      {busy && <p role="status">Loading...</p>}
    </section>
  );
}
