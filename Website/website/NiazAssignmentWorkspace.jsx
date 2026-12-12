import React, { useEffect, useMemo, useState } from 'react';
import { getHijriSettings } from '@calendar/services/calendarSettingsService.js';
import { getHijriDisplay } from '@calendar/services/hijriService.js';
import { niazApi } from './niaz-client.js';
import NiazMonthPicker from './NiazMonthPicker.jsx';
import { monthKey } from './niaz-months.mjs';
import {
  visibleAssignments,
  assignedSponsorIds,
  visibleSponsorRows
} from './niaz-assignment-visibility.mjs';
import './niaz-assignment-workspace.css';

const dateKey = (value) =>
  value
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Australia/Sydney',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date(value))
    : '';
const dateLabel = (value) =>
  value
    ? new Date(value).toLocaleDateString('en-AU', {
        timeZone: 'Australia/Sydney',
        day: 'numeric',
        month: 'short',
        year: 'numeric'
      })
    : '—';
async function allPages(path, limit = 10000) {
  let after = '',
    items = [];
  do {
    const page = await niazApi(path + (after ? '?after=' + encodeURIComponent(after) : ''));
    items.push(...page.items);
    after = page.next;
    if (after && items.length >= limit)
      throw Error('The assignment list exceeds ' + limit + ' records. Ask for a scoped report.');
  } while (after);
  return items;
}
const approved = (rows) => rows.filter((row) => row.status === 'approved');
function selectionMode(eventCount, sponsorCount) {
  if (!eventCount || !sponsorCount) return 'Select an event and a sponsor';
  if (eventCount > 1 && sponsorCount > 1) return 'Choose one event or one sponsor';
  return eventCount > 1
    ? 'One sponsor → several events'
    : sponsorCount > 1
      ? 'One event → several sponsors'
      : 'One event → one sponsor';
}

export default function NiazAssignmentWorkspace({ manage, onEditEvent, onDirty }) {
  const [events, setEvents] = useState([]),
    [sponsors, setSponsors] = useState([]),
    [assignments, setAssignments] = useState([]),
    [overrides, setOverrides] = useState([]);
  const [eventIds, setEventIds] = useState([]),
    [sponsorIds, setSponsorIds] = useState([]),
    [eventSearch, setEventSearch] = useState(''),
    [sponsorSearch, setSponsorSearch] = useState(''),
    [monthMode, setMonthMode] = useState('gregorian'),
    [selectedMonth, setSelectedMonth] = useState(''),
    [eventStatus, setEventStatus] = useState(''),
    [audience, setAudience] = useState(''),
    [sponsorStatus, setSponsorStatus] = useState('active'),
    [mobilePane, setMobilePane] = useState('events');
  const [type, setType] = useState('one_time'),
    [role, setRole] = useState('sole'),
    [inKind, setInKind] = useState(''),
    [notes, setNotes] = useState(''),
    [preview, setPreview] = useState(null),
    [results, setResults] = useState([]),
    [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false),
    [error, setError] = useState('');
  const [editingAssignmentId, setEditingAssignmentId] = useState(''),
    [editType, setEditType] = useState('one_time'),
    [editRole, setEditRole] = useState('sole');
  const [removedAssignmentIds, setRemovedAssignmentIds] = useState([]);
  async function refresh() {
    setLoading(true);
    setError('');
    try {
      const [e, s, a, h] = await Promise.all([
        allPages('/assignment-events'),
        allPages('/sponsors'),
        allPages('/assignments'),
        getHijriSettings()
      ]);
      setEvents(e);
      setSponsors(s);
      setAssignments(a);
      setOverrides(h.overrides || []);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    refresh();
  }, []);
  useEffect(() => {
    onDirty(
      eventIds.length > 0 ||
        sponsorIds.length > 0 ||
        removedAssignmentIds.length > 0 ||
        !!preview ||
        !!inKind ||
        !!notes ||
        !!editingAssignmentId
    );
    return () => onDirty(false);
  }, [eventIds, sponsorIds, removedAssignmentIds, preview, inKind, notes, editingAssignmentId]);
  const byEvent = useMemo(() => {
    const map = new Map();
    for (const row of approved(assignments)) {
      if (!map.has(row.eventId)) map.set(row.eventId, []);
      map.get(row.eventId).push(row);
    }
    return map;
  }, [assignments]);
  const jointRequired =
    sponsorIds.length > 1 ||
    (eventIds.length === 1 &&
      (byEvent.get(eventIds[0])?.filter((row) => !removedAssignmentIds.includes(row.id)).length ||
        0) +
        sponsorIds.length >
        1);
  useEffect(() => {
    if (jointRequired) setRole('joint');
  }, [jointRequired]);
  const assignedToSelection = useMemo(
    () => assignedSponsorIds(assignments, eventIds),
    [assignments, eventIds]
  );
  const chosenEvents = events.filter((row) => eventIds.includes(row.id)),
    chosenSponsors = sponsors.filter((row) => sponsorIds.includes(row.id));
  const shownEvents = events
    .filter((row) => {
      const q = eventSearch.trim().toLowerCase(),
        day = dateKey(row.startAt),
        current = byEvent.get(row.id) || [];
      return (
        (!q || `${row.title} ${day}`.toLowerCase().includes(q)) &&
        (!selectedMonth || monthKey(row.startAt, monthMode, overrides).startsWith(selectedMonth)) &&
        (!audience || row.audience === audience) &&
        (!eventStatus || (eventStatus === 'sponsored' ? current.length > 0 : current.length === 0))
      );
    })
    .sort((a, b) => String(a.startAt).localeCompare(String(b.startAt)));
  const shownSponsors = visibleSponsorRows(sponsors, {
    query: sponsorSearch,
    status: sponsorStatus,
    selectedIds: new Set(sponsorIds),
    assignedIds: assignedToSelection
  });
  const selectedAssignments = visibleAssignments(assignments, eventIds, sponsorIds);
  const invalid =
    (eventIds.length > 1 && sponsorIds.length > 1) ||
    eventIds.length > 25 ||
    sponsorIds.length > 25 ||
    !eventIds.length ||
    (!sponsorIds.length && !removedAssignmentIds.length) ||
    chosenSponsors.some((row) => !row.active) ||
    (type === 'permanent' && sponsorIds.length > 0 && chosenEvents.some((row) => !row.seriesId));
  function toggle(id, side) {
    setPreview(null);
    setResults([]);
    setEditingAssignmentId('');
    const selected = side === 'events' ? eventIds : sponsorIds;
    const setter = side === 'events' ? setEventIds : setSponsorIds;
    const next = selected.includes(id)
      ? selected.filter((item) => item !== id)
      : selected.length >= 25
        ? selected
        : [...selected, id];
    if (side === 'events') {
      setRemovedAssignmentIds([]);
      setSponsorSearch('');
      setSponsorStatus('');
      if (next.length === 1) {
        const existing = assignedSponsorIds(assignments, next);
        setSponsorIds((current) => current.filter((sponsorId) => !existing.has(sponsorId)));
      }
    } else if (next.length > 1) setRole('joint');
    setter(next);
  }
  function toggleExisting(row) {
    if (row.origin === 'event_donation') return;
    setPreview(null);
    setResults([]);
    setEditingAssignmentId('');
    setRemovedAssignmentIds((current) =>
      current.includes(row.id) ? current.filter((id) => id !== row.id) : [...current, row.id]
    );
  }
  function clear() {
    setEventIds([]);
    setSponsorIds([]);
    setRemovedAssignmentIds([]);
    setType('one_time');
    setRole('sole');
    setInKind('');
    setNotes('');
    setPreview(null);
    setResults([]);
    setError('');
  }
  function beginEdit(row) {
    if (row.origin === 'event_donation') return;
    setEditingAssignmentId(row.id);
    setEditType(row.type === 'permanent' ? 'one_time' : row.type);
    setEditRole((byEvent.get(row.eventId)?.length || 0) > 1 ? 'joint' : row.role);
    setPreview(null);
    setError('');
  }
  async function saveExisting(row) {
    if (!manage || saving) return;
    setSaving(true);
    setError('');
    try {
      const detail = await niazApi('/event?eventId=' + encodeURIComponent(row.eventId));
      const current = approved(detail.assignments);
      const chosen = current.find((item) => item.id === row.id);
      if (!chosen) throw Error('This assignment changed. Refresh and reopen it.');
      if (current.length > 1 && editRole === 'sole')
        throw Error('An event with more than one sponsor must use Joint sponsorship.');
      if (editType === 'permanent' && !detail.event.seriesId)
        throw Error(
          'Permanent sponsorship needs a stable programme series. Edit the programme series first.'
        );
      const assignmentRows = current.map((item) => ({
        id: item.id,
        revision: item.revision,
        sponsorId: item.sponsorId,
        type: item.id === row.id ? editType : item.type,
        role: current.length > 1 ? 'joint' : item.id === row.id ? editRole : item.role,
        seriesId:
          item.id === row.id
            ? editType === 'permanent'
              ? detail.event.seriesId
              : ''
            : item.seriesId || '',
        inKind: item.inKind || '',
        notes: item.notes || ''
      }));
      await niazApi('/event-plan', {
        eventId: row.eventId,
        revision: detail.coverage.revision || 0,
        baseline: current.map((item) => ({ id: item.id, revision: item.revision })),
        assignments: assignmentRows,
        mwaArranged: detail.coverage.mwaArranged === true,
        arrangementConfirmed: detail.coverage.arrangementConfirmed === true,
        acceptExtraEOIs: detail.coverage.acceptExtraEOIs === true,
        notes: detail.coverage.notes || ''
      });
      setEditingAssignmentId('');
      setResults([
        { event: detail.event.title, state: 'Updated', detail: 'Sponsorship type and role saved.' }
      ]);
      await refresh();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setSaving(false);
    }
  }
  async function makePreview() {
    if (invalid) return;
    setLoading(true);
    setError('');
    try {
      const details = await Promise.all(
        chosenEvents.map((row) => niazApi('/event?eventId=' + encodeURIComponent(row.id)))
      );
      const plan = details.map((detail) => {
        const current = approved(detail.assignments);
        const removed = current.filter((row) => removedAssignmentIds.includes(row.id));
        if (removed.some((row) => row.origin === 'event_donation'))
          throw Error('Donation-linked sponsors cannot be removed from Assign Sponsors.');
        const remaining = current.filter((row) => !removedAssignmentIds.includes(row.id));
        const missing = chosenSponsors.filter(
          (sponsor) => !remaining.some((row) => row.sponsorId === sponsor.id)
        );
        return {
          detail,
          missing,
          removed,
          existing: chosenSponsors.filter((sponsor) => !missing.includes(sponsor)),
          joint: missing.length > 0 && remaining.some((row) => row.role === 'sole')
        };
      });
      setPreview(plan);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setLoading(false);
    }
  }
  async function save() {
    if (invalid || !preview || !manage) return;
    const ready = preview.filter((row) => row.missing.length);
    if (
      ready.some((row) => row.joint) &&
      !window.confirm(
        'Some programmes have a sole sponsor. Adding another sponsor changes their role to joint. Continue?'
      )
    )
      return;
    setSaving(true);
    setError('');
    const outcome = [];
    for (const row of preview) {
      const { detail, missing, removed } = row;
      if (!missing.length && !removed.length) {
        outcome.push({
          event: detail.event.title,
          state: 'Unchanged',
          detail: 'Selected sponsor already assigned.'
        });
        continue;
      }
      const current = approved(detail.assignments);
      const remaining = current.filter((item) => !removed.some((old) => old.id === item.id));
      const assignmentRows = [
        ...remaining.map((item) => ({
          id: item.id,
          revision: item.revision,
          sponsorId: item.sponsorId,
          type: item.type,
          role: item.role,
          seriesId: item.seriesId || '',
          inKind: item.inKind || '',
          notes: item.notes || ''
        })),
        ...missing.map((sponsor) => ({
          sponsorId: sponsor.id,
          type,
          role: remaining.length || missing.length > 1 ? 'joint' : role,
          seriesId: type === 'permanent' ? detail.event.seriesId : '',
          inKind,
          notes
        }))
      ];
      try {
        await niazApi('/event-plan', {
          eventId: detail.event.id,
          revision: detail.coverage.revision || 0,
          baseline: current.map((item) => ({ id: item.id, revision: item.revision })),
          assignments: assignmentRows,
          mwaArranged: detail.coverage.mwaArranged === true,
          arrangementConfirmed: detail.coverage.arrangementConfirmed === true,
          acceptExtraEOIs: detail.coverage.acceptExtraEOIs === true,
          notes: detail.coverage.notes || ''
        });
        outcome.push({
          event: detail.event.title,
          state: 'Updated',
          detail: `${missing.length} added, ${removed.length} removed.`
        });
      } catch (problem) {
        outcome.push({ event: detail.event.title, state: 'Failed', detail: problem.message });
      }
    }
    setResults(outcome);
    setPreview(null);
    setSaving(false);
    if (!outcome.some((row) => row.state === 'Failed')) {
      setRemovedAssignmentIds([]);
      setSponsorIds([]);
    }
    await refresh();
  }
  return (
    <div className="niaz-workspace">
      <p className="niaz-hint">
        Select from the shared public MWA programme calendar and the Sponsor Directory. Assignments
        made here are approved immediately.
      </p>
      {error && (
        <p role="alert" className="niaz-message niaz-error">
          {error}
        </p>
      )}
      <div className="niaz-workspace-summary">
        <strong>
          {eventIds.length} event{eventIds.length === 1 ? '' : 's'} · {sponsorIds.length} sponsor
          {sponsorIds.length === 1 ? '' : 's'}
        </strong>
        <span>
          {selectionMode(eventIds.length, sponsorIds.length)} · maximum 25 on the multiple side
        </span>
        <button type="button" className="btn alt" onClick={clear}>
          Clear selection
        </button>
      </div>
      <div className="niaz-workspace-switch">
        <button
          type="button"
          aria-pressed={mobilePane === 'events'}
          onClick={() => setMobilePane('events')}
        >
          Events
        </button>
        <button
          type="button"
          aria-pressed={mobilePane === 'sponsors'}
          onClick={() => setMobilePane('sponsors')}
        >
          Sponsors
        </button>
      </div>
      <div className="niaz-workspace-panes">
        <section
          className={mobilePane === 'events' ? 'is-mobile-active' : ''}
          aria-label="Programme selection"
        >
          <h3>
            Events <small>{shownEvents.length} shown</small>
          </h3>
          <div className="niaz-workspace-filters">
            <label>
              Find event
              <input
                type="search"
                value={eventSearch}
                onChange={(e) => setEventSearch(e.target.value)}
                placeholder="Title or date"
              />
            </label>
            <NiazMonthPicker
              mode={monthMode}
              value={selectedMonth}
              allowAll
              onModeChange={(value) => {
                setMonthMode(value);
                setSelectedMonth('');
              }}
              onChange={setSelectedMonth}
            />
            <label>
              Status
              <select value={eventStatus} onChange={(e) => setEventStatus(e.target.value)}>
                <option value="">All</option>
                <option value="sponsored">Sponsored</option>
                <option value="unassigned">Unassigned</option>
              </select>
            </label>
            <label>
              Audience
              <select value={audience} onChange={(e) => setAudience(e.target.value)}>
                <option value="">All</option>
                {[...new Set(events.map((row) => row.audience))].sort().map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {monthMode === 'hijri' && (
            <p className="niaz-hint">
              Hijri months follow MWA Calendar Management settings and may change after moon
              sighting.
            </p>
          )}
          <div className="niaz-workspace-list">
            {shownEvents.map((row) => {
              const current = byEvent.get(row.id) || [];
              return (
                <label key={row.id} className="niaz-workspace-row">
                  <input
                    type="checkbox"
                    disabled={
                      !manage ||
                      loading ||
                      saving ||
                      (!eventIds.includes(row.id) && eventIds.length >= 25)
                    }
                    checked={eventIds.includes(row.id)}
                    onChange={() => toggle(row.id, 'events')}
                  />
                  <span>
                    <strong>{row.title}</strong>
                    <small>
                      {dateLabel(row.startAt)} · {getHijriDisplay(dateKey(row.startAt), overrides)}{' '}
                      · {row.audience}
                    </small>
                    <small>
                      {current.length
                        ? current
                            .map(
                              (item) =>
                                item.sponsorName ||
                                sponsors.find((s) => s.id === item.sponsorId)?.name ||
                                'Sponsor'
                            )
                            .join(', ')
                        : 'No sponsor'}
                    </small>
                  </span>
                </label>
              );
            })}
            {!shownEvents.length && <p>No matching public MWA programmes.</p>}
          </div>
        </section>
        <section
          className={mobilePane === 'sponsors' ? 'is-mobile-active' : ''}
          aria-label="Sponsor selection"
        >
          <h3>
            Sponsors <small>{shownSponsors.length} shown</small>
          </h3>
          <div className="niaz-workspace-filters">
            <label>
              Find sponsor
              <input
                type="search"
                value={sponsorSearch}
                onChange={(e) => setSponsorSearch(e.target.value)}
                placeholder="Name, email or mobile"
              />
            </label>
            <label>
              Status
              <select value={sponsorStatus} onChange={(e) => setSponsorStatus(e.target.value)}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="">All</option>
              </select>
            </label>
            <button
              type="button"
              className="btn alt"
              onClick={() => {
                setSponsorSearch('');
                setSponsorStatus('');
              }}
            >
              Clear filters
            </button>
          </div>
          {!!eventIds.length && (
            <p className="niaz-hint">
              Existing sponsors are checked. Uncheck a coordinator assignment to remove it after
              review; donation-linked assignments stay locked to their payment. Use Edit assignment
              below to change a role.
            </p>
          )}
          <div className="niaz-workspace-list">
            {shownSponsors.map((row) => {
              const assignment =
                eventIds.length === 1
                  ? (byEvent.get(eventIds[0]) || []).find((item) => item.sponsorId === row.id)
                  : null;
              const alreadyAssigned = !!assignment;
              const donationLinked = assignment?.origin === 'event_donation';
              return (
                <label key={row.id} className="niaz-workspace-row">
                  <input
                    type="checkbox"
                    disabled={
                      !manage ||
                      loading ||
                      saving ||
                      (!alreadyAssigned && !row.active) ||
                      donationLinked ||
                      (!alreadyAssigned && !sponsorIds.includes(row.id) && sponsorIds.length >= 25)
                    }
                    checked={
                      alreadyAssigned
                        ? !removedAssignmentIds.includes(assignment.id)
                        : sponsorIds.includes(row.id)
                    }
                    onChange={() =>
                      alreadyAssigned ? toggleExisting(assignment) : toggle(row.id, 'sponsors')
                    }
                  />
                  <span>
                    <strong>{row.name}</strong>
                    <small>
                      {row.email || row.phone || 'No contact detail'} ·{' '}
                      {row.active ? 'Active' : 'Inactive'}
                    </small>
                    {assignment && (
                      <small>
                        {donationLinked
                          ? 'Donation-linked · managed by payment'
                          : 'Assigned to this event · uncheck to remove'}
                      </small>
                    )}
                  </span>
                </label>
              );
            })}
            {!shownSponsors.length && <p>No matching sponsors.</p>}
          </div>
        </section>
      </div>
      {!!(eventIds.length || sponsorIds.length) && (
        <section className="niaz-workspace-existing">
          <h3>
            Current assignments for selected{' '}
            {eventIds.length
              ? 'event' + (eventIds.length === 1 ? '' : 's')
              : 'sponsor' + (sponsorIds.length === 1 ? '' : 's')}
          </h3>
          {selectedAssignments.length ? (
            <div className="niaz-table-wrap">
              <table className="niaz-directory">
                <thead>
                  <tr>
                    <th>Event</th>
                    <th>Sponsor</th>
                    <th>Role</th>
                    <th>Type</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedAssignments.map((row) => (
                    <React.Fragment key={row.id}>
                      <tr>
                        <td>
                          {events.find((e) => e.id === row.eventId)?.title ||
                            row.eventTitle ||
                            'Event'}
                        </td>
                        <td>
                          {sponsors.find((s) => s.id === row.sponsorId)?.name ||
                            row.sponsorName ||
                            'Sponsor'}
                        </td>
                        <td>{row.role}</td>
                        <td>{row.type}</td>
                        <td>
                          {manage ? (
                            <button
                              type="button"
                              className="btn alt"
                              disabled={saving || row.origin === 'event_donation'}
                              onClick={() => beginEdit(row)}
                            >
                              Edit assignment
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn alt"
                              onClick={() => onEditEvent(row.eventId)}
                            >
                              View
                            </button>
                          )}
                        </td>
                      </tr>
                      {editingAssignmentId === row.id && (
                        <tr className="niaz-expanded-row">
                          <td colSpan="5">
                            <div className="niaz-workspace-edit">
                              <strong>
                                Edit{' '}
                                {row.sponsorName ||
                                  sponsors.find((s) => s.id === row.sponsorId)?.name ||
                                  'sponsor'}{' '}
                                for this event
                              </strong>
                              <div className="niaz-workspace-filters">
                                <label>
                                  Sponsorship type
                                  <select
                                    value={editType}
                                    onChange={(e) => setEditType(e.target.value)}
                                  >
                                    <option value="one_time">One time</option>
                                    {!['one_time', 'permanent'].includes(row.type) && (
                                      <option value={row.type}>{row.type}</option>
                                    )}
                                  </select>
                                </label>
                                <label>
                                  Role
                                  <select
                                    value={
                                      byEvent.get(row.eventId)?.length > 1 ? 'joint' : editRole
                                    }
                                    onChange={(e) => setEditRole(e.target.value)}
                                  >
                                    <option
                                      value="sole"
                                      disabled={(byEvent.get(row.eventId)?.length || 0) > 1}
                                    >
                                      Sole sponsor
                                    </option>
                                    <option value="joint">Joint sponsor</option>
                                  </select>
                                </label>
                              </div>
                              <p className="niaz-hint">
                                If an event has other sponsors or is MWA arranged, the saved role is
                                joint. Approved sponsorship offers may be carried to next year's
                                matching programme; the coordinator can remove them.
                              </p>
                              <div className="registration-actions">
                                <button
                                  type="button"
                                  className="btn alt"
                                  disabled={saving}
                                  onClick={() => {
                                    setEditType(row.type);
                                    setEditRole(row.role);
                                  }}
                                >
                                  Clear
                                </button>
                                <button
                                  type="button"
                                  className="btn alt"
                                  disabled={saving}
                                  onClick={() => setEditingAssignmentId('')}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  className="btn"
                                  disabled={saving}
                                  onClick={() => saveExisting(row)}
                                >
                                  {saving ? 'Saving…' : 'Save assignment'}
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="niaz-hint">
              No approved sponsorship is currently assigned to the selected{' '}
              {eventIds.length
                ? 'event' + (eventIds.length === 1 ? '' : 's')
                : 'sponsor' + (sponsorIds.length === 1 ? '' : 's')}
              .
            </p>
          )}
        </section>
      )}
      {manage && (
        <section className="niaz-workspace-settings">
          <h3>Assignment details</h3>
          <div className="niaz-workspace-filters">
            <label>
              Type
              <select
                value={type}
                onChange={(e) => {
                  setType(e.target.value);
                  setPreview(null);
                }}
              >
                <option value="one_time">This event only</option>
              </select>
            </label>
            <label>
              Role
              <select
                value={jointRequired ? 'joint' : role}
                onChange={(e) => {
                  setRole(e.target.value);
                  setPreview(null);
                }}
              >
                <option value="sole" disabled={jointRequired}>
                  Sole sponsor
                </option>
                <option value="joint">Joint sponsor</option>
              </select>
            </label>
          </div>
          {jointRequired && (
            <p className="niaz-hint">
              This event has or will have multiple sponsors. Their role must be Joint; Sole
              sponsorship is unavailable.
            </p>
          )}
          <label>
            Additional Offers / Requests
            <textarea
              value={inKind}
              maxLength={1000}
              onChange={(e) => {
                setInKind(e.target.value);
                setPreview(null);
              }}
            />
          </label>
          <label>
            Internal notes
            <textarea
              value={notes}
              maxLength={2000}
              onChange={(e) => {
                setNotes(e.target.value);
                setPreview(null);
              }}
            />
          </label>
          {type === 'permanent' && chosenEvents.some((row) => !row.seriesId) && (
            <p role="alert">
              Permanent sponsorship needs a stable programme series for every selected event.
            </p>
          )}
          {preview && (
            <section className="niaz-workspace-review" role="status" aria-live="polite">
              <h3>Review before saving</h3>
              {preview.map((row) => (
                <p key={row.detail.event.id}>
                  <strong>{row.detail.event.title}</strong> · {row.missing.length} new ·{' '}
                  {row.removed.length} removed · {row.existing.length} already assigned
                  {row.joint ? ' · Sole sponsor will become joint' : ''}
                </p>
              ))}
              <p>No payment is recorded by this action.</p>
            </section>
          )}
          <div className="registration-actions">
            <button type="button" className="btn alt" onClick={clear}>
              Clear
            </button>
            <button type="button" className="btn alt" onClick={clear}>
              Cancel
            </button>
            <button
              type="button"
              className="btn alt"
              disabled={invalid || loading || saving}
              onClick={makePreview}
            >
              Review assignments
            </button>
            <button
              type="button"
              className="btn"
              disabled={!preview || invalid || loading || saving}
              onClick={save}
            >
              {saving ? 'Saving…' : 'Assign sponsorship'}
            </button>
          </div>
        </section>
      )}
      {!!results.length && (
        <section className="niaz-workspace-review" role="status">
          <h3>Save results</h3>
          {results.map((row, index) => (
            <p key={index}>
              <strong>{row.state}:</strong> {row.event} — {row.detail}
            </p>
          ))}
          {results.some((row) => row.state === 'Failed') && (
            <p>
              Failed events were not changed. Review the selection and retry; saved pairs are
              recognised and skipped.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
