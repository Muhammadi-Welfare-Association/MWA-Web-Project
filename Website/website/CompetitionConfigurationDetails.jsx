import React from 'react';
const makeId = () =>
  globalThis.crypto?.randomUUID?.().replaceAll('-', '').slice(0, 16) ||
  'f' + Date.now().toString(36) + Math.random().toString(36).slice(2);
const fieldTypes = [
  'text',
  'textarea',
  'number',
  'date',
  'email',
  'phone',
  'select',
  'radio',
  'checkboxes',
  'multi-select',
  'address',
  'image',
  'document',
  'audio',
  'video',
  'files',
  'url',
  'consent',
  'acknowledgement',
  'heading'
];
const stages = [
  'draft',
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
  'archived',
  'cancelled'
];
const label = (value) => value.replaceAll('-', ' ').replace(/\b\w/g, (m) => m.toUpperCase());
function Text({ label: caption, value, onChange, type = 'text' }) {
  return (
    <label className="competition-field">
      <span>{caption}</span>
      <input
        type={type}
        value={value ?? ''}
        onChange={(e) =>
          onChange(
            type === 'number'
              ? e.target.value === ''
                ? null
                : Number(e.target.value)
              : e.target.value
          )
        }
      />
    </label>
  );
}
function Choose({ label: caption, value, onChange, options }) {
  return (
    <label className="competition-field">
      <span>{caption}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((v) => (
          <option key={v} value={v}>
            {label(v)}
          </option>
        ))}
      </select>
    </label>
  );
}
function RowActions({ onMove, onRemove, index, last }) {
  return (
    <div className="competition-row-actions">
      <button type="button" disabled={index === 0} onClick={() => onMove(-1)} aria-label="Move up">
        ↑
      </button>
      <button
        type="button"
        disabled={index === last}
        onClick={() => onMove(1)}
        aria-label="Move down"
      >
        ↓
      </button>
      <button type="button" onClick={onRemove}>
        Remove
      </button>
    </div>
  );
}
function Editor({ rows, onChange, empty, render, addLabel }) {
  const update = (index, patch) =>
      onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row))),
    remove = (index) => onChange(rows.filter((_, i) => i !== index)),
    move = (index, direction) => {
      const result = [...rows];
      [result[index], result[index + direction]] = [result[index + direction], result[index]];
      onChange(result);
    };
  return (
    <div className="competition-rows">
      {rows.map((row, index) => (
        <div className="competition-config-row" key={row.id}>
          <div className="competition-config-row-main">
            {render(row, (patch) => update(index, patch), index)}
          </div>
          <RowActions
            index={index}
            last={rows.length - 1}
            onRemove={() => remove(index)}
            onMove={(d) => move(index, d)}
          />
        </div>
      ))}
      <button type="button" onClick={() => onChange([...rows, { id: makeId(), ...empty }])}>
        + {addLabel}
      </button>
    </div>
  );
}
export default function CompetitionConfigurationDetails({ section, config, onChange }) {
  const set = (key, value) => onChange({ ...config, [key]: value });
  if (section === 'categories')
    return (
      <div className="competition-detail">
        <h3>Categories</h3>
        <p>Leave empty for a competition with one shared category.</p>
        <Editor
          rows={config.categories}
          onChange={(value) => set('categories', value)}
          empty={{ name: '', eligibilityOverride: null, participantLimit: null }}
          addLabel="Add category"
          render={(row, update) => (
            <div className="competition-grid">
              <Text label="Category name" value={row.name} onChange={(v) => update({ name: v })} />
              <Text
                label="Participant limit (optional)"
                type="number"
                value={row.participantLimit}
                onChange={(v) => update({ participantLimit: v })}
              />
              <Text
                label="Minimum age (optional)"
                type="number"
                value={row.eligibilityOverride?.minAge}
                onChange={(v) =>
                  update({ eligibilityOverride: { ...row.eligibilityOverride, minAge: v } })
                }
              />
              <Text
                label="Maximum age (optional)"
                type="number"
                value={row.eligibilityOverride?.maxAge}
                onChange={(v) =>
                  update({ eligibilityOverride: { ...row.eligibilityOverride, maxAge: v } })
                }
              />
              <label>
                <input
                  type="checkbox"
                  checked={row.eligibilityOverride?.membersOnly || false}
                  onChange={(e) =>
                    update({
                      eligibilityOverride: {
                        ...row.eligibilityOverride,
                        membersOnly: e.target.checked
                      }
                    })
                  }
                />{' '}
                Members only in this category
              </label>
            </div>
          )}
        />{' '}
      </div>
    );
  if (section === 'criteria')
    return (
      <div className="competition-detail">
        <h3>Judging and voting</h3>
        <p>
          Criteria weights must total 100%. Scores and votes require the later secure assessment
          workflow.
        </p>
        <Editor
          rows={config.assessment.criteria}
          onChange={(value) => set('assessment', { ...config.assessment, criteria: value })}
          empty={{ name: '', weight: 0 }}
          addLabel="Add criterion"
          render={(row, update) => (
            <div className="competition-grid">
              <Text label="Criterion" value={row.name} onChange={(v) => update({ name: v })} />
              <Text
                label="Weight %"
                type="number"
                value={row.weight}
                onChange={(v) => update({ weight: v ?? 0 })}
              />
            </div>
          )}
        />
        <p>Total: {config.assessment.criteria.reduce((n, r) => n + (Number(r.weight) || 0), 0)}%</p>
        <Choose
          label="Voting method"
          value={config.voting.method}
          onChange={(v) => set('voting', { ...config.voting, method: v })}
          options={[
            'one-per-person',
            'multiple',
            'one-per-category',
            'ranked',
            'multiple-entries',
            'judges-only',
            'members-only',
            'participants-only',
            'verified-public'
          ]}
        />
        <Text
          label="Votes allowed"
          type="number"
          value={config.voting.limit}
          onChange={(v) => set('voting', { ...config.voting, limit: v ?? 1 })}
        />
      </div>
    );
  if (section === 'workflow')
    return (
      <div className="competition-detail">
        <h3>Workflow stages</h3>
        <p>
          Choose the stages that apply. Draft is always first; result publication will require an
          authorised approval.
        </p>
        <div className="competition-stage-list">
          {stages.map((stage) => (
            <label key={stage}>
              <input
                type="checkbox"
                disabled={stage === 'draft'}
                checked={config.stages.includes(stage)}
                onChange={(e) => {
                  const old = config.stages;
                  if (!e.target.checked)
                    return set(
                      'stages',
                      old.filter((x) => x !== stage)
                    );
                  const next = [...old],
                    terminal = next.findIndex((x) =>
                      ['completed', 'archived', 'cancelled'].includes(x)
                    );
                  if (stage === 'cancelled') next.push(stage);
                  else if (stage === 'archived')
                    next.splice(
                      next.indexOf('cancelled') < 0 ? next.length : next.indexOf('cancelled'),
                      0,
                      stage
                    );
                  else if (stage === 'completed')
                    next.splice(terminal < 0 ? next.length : terminal, 0, stage);
                  else next.splice(terminal < 0 ? next.length : terminal, 0, stage);
                  set('stages', next);
                }}
              />
              {label(stage)}
              {config.stages.includes(stage) && stage !== 'draft' && (
                <span>
                  <button
                    type="button"
                    disabled={
                      config.stages.indexOf(stage) <= 1 ||
                      ['completed', 'archived', 'cancelled'].includes(stage)
                    }
                    onClick={() => {
                      const a = [...config.stages],
                        i = a.indexOf(stage);
                      [a[i - 1], a[i]] = [a[i], a[i - 1]];
                      set('stages', a);
                    }}
                    aria-label={'Move ' + stage + ' earlier'}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={
                      config.stages.indexOf(stage) === config.stages.length - 1 ||
                      ['completed', 'archived', 'cancelled'].includes(stage) ||
                      ['completed', 'archived', 'cancelled'].includes(
                        config.stages[config.stages.indexOf(stage) + 1]
                      )
                    }
                    onClick={() => {
                      const a = [...config.stages],
                        i = a.indexOf(stage);
                      [a[i + 1], a[i]] = [a[i], a[i + 1]];
                      set('stages', a);
                    }}
                    aria-label={'Move ' + stage + ' later'}
                  >
                    ↓
                  </button>
                </span>
              )}
            </label>
          ))}
        </div>
      </div>
    );
  if (section === 'awards')
    return (
      <div className="competition-detail">
        <h3>Prizes</h3>
        <Editor
          rows={config.prizes}
          onChange={(v) => set('prizes', v)}
          empty={{ name: '', type: 'cash', value: 0, conditions: '' }}
          addLabel="Add prize"
          render={(row, update) => (
            <div className="competition-grid">
              <Text label="Prize name" value={row.name} onChange={(v) => update({ name: v })} />
              <Choose
                label="Type"
                value={row.type}
                onChange={(v) => update({ type: v })}
                options={[
                  'cash',
                  'gift-voucher',
                  'physical-gift',
                  'trophy',
                  'medal',
                  'certificate',
                  'sponsored',
                  'custom'
                ]}
              />
              <Text
                label="Value (AUD)"
                type="number"
                value={row.value}
                onChange={(v) => update({ value: v ?? 0 })}
              />
              <Text
                label="Conditions"
                value={row.conditions}
                onChange={(v) => update({ conditions: v })}
              />
            </div>
          )}
        />
        <h3>Winner deliverables</h3>
        <Editor
          rows={config.deliverables}
          onChange={(v) => set('deliverables', v)}
          empty={{ name: '', description: '', required: true, formats: [] }}
          addLabel="Add deliverable"
          render={(row, update) => (
            <div className="competition-grid">
              <Text label="Deliverable" value={row.name} onChange={(v) => update({ name: v })} />
              <Text
                label="Description"
                value={row.description}
                onChange={(v) => update({ description: v })}
              />
              <Text
                label="Formats (comma separated)"
                value={row.formats.join(', ')}
                onChange={(v) =>
                  update({
                    formats: v
                      .split(',')
                      .map((x) => x.trim())
                      .filter(Boolean)
                  })
                }
              />
              <label>
                <input
                  type="checkbox"
                  checked={row.required}
                  onChange={(e) => update({ required: e.target.checked })}
                />{' '}
                Mandatory
              </label>
            </div>
          )}
        />
      </div>
    );
  return null;
}
