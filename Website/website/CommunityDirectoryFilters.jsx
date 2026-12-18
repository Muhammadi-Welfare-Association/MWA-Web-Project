import React, { useEffect, useState } from 'react';

// Community Database filters and counts (#277, B5). The server decides which tags this officer
// may see; only those arrive in `options`, so hidden tags are never offered here.
export const NO_FILTERS = { suburb: '', tags: [], membership: '', activity: '' };
export const ACTIVITY_OPTIONS = [
  ['', 'Any time'],
  ['12-months', 'In the last 12 months'],
  ['2-years', 'In the last 2 years'],
  ['none-2-years', 'None in 2 years or more'],
  ['none', 'No linked activity']
];
const asOfText = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && Number.isFinite(d.getTime())
    ? d.toLocaleString('en-AU', {
        timeZone: 'Australia/Sydney',
        dateStyle: 'medium',
        timeStyle: 'short'
      })
    : '';
};
export function labelOf(list, id) {
  return list?.find((o) => o.id === id)?.label || id;
}
export function DirectorySummary({ data }) {
  if (!data?.summary) return null;
  const { summary, options } = data,
    people = summary.total === 1 ? '1 person matches' : `${summary.total} people match`;
  return (
    <div className="membership-directory-summary">
      <p role="status">
        {people}
        {data.asOf ? `, as of ${asOfText(data.asOf)}` : ''}.
      </p>
      {summary.membership && (
        <p>
          <strong>Membership</strong> (adds up to the total):{' '}
          {Object.entries(summary.membership)
            .map(([id, n]) => `${labelOf(options.membership, id)} ${n}`)
            .join(' · ')}
        </p>
      )}
      {Object.keys(summary.engagement || {}).length > 0 && (
        <p>
          <strong>Engagement</strong> (people can have more than one):{' '}
          {Object.entries(summary.engagement)
            .map(([id, n]) => `${labelOf(options.engagement, id)} ${n}`)
            .join(' · ')}
        </p>
      )}
    </div>
  );
}
export default function CommunityDirectoryFilters({ options, value, busy, onApply }) {
  const [draft, setDraft] = useState(value || NO_FILTERS);
  useEffect(() => setDraft(value || NO_FILTERS), [value]);
  const set = (key, v) => setDraft((old) => ({ ...old, [key]: v })),
    engagement = options?.engagement || [],
    membership = options?.membership || [],
    suburbs = options?.suburbs || [];
  return (
    <form
      className="membership-directory-filters"
      aria-label="Filter the Community Database"
      onSubmit={(event) => {
        event.preventDefault();
        onApply(draft);
      }}
    >
      <label>
        Suburb
        <select value={draft.suburb} onChange={(e) => set('suburb', e.target.value)}>
          <option value="">Any suburb</option>
          {suburbs.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      {membership.length > 0 && (
        <label>
          Membership
          <select value={draft.membership} onChange={(e) => set('membership', e.target.value)}>
            <option value="">Anyone</option>
            {membership.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Last activity
        <select value={draft.activity} onChange={(e) => set('activity', e.target.value)}>
          {ACTIVITY_OPTIONS.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {engagement.length > 0 && (
        <fieldset>
          <legend>Engagement (show people with every ticked tag)</legend>
          {engagement.map((o) => (
            <label key={o.id} className="membership-check">
              <input
                type="checkbox"
                checked={draft.tags.includes(o.id)}
                onChange={(e) =>
                  set(
                    'tags',
                    e.target.checked ? [...draft.tags, o.id] : draft.tags.filter((t) => t !== o.id)
                  )
                }
              />
              {o.label}
            </label>
          ))}
        </fieldset>
      )}
      <div className="membership-actions">
        <button disabled={busy}>Apply filters</button>
        <button type="button" disabled={busy} onClick={() => onApply(NO_FILTERS)}>
          Clear filters
        </button>
      </div>
    </form>
  );
}
