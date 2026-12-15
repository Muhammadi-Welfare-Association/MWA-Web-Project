import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  History,
  RefreshCw,
  Save,
  Scale,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal
} from 'lucide-react';
import {
  DEFAULT_APPROVAL_POLICY_CLIENT,
  SETTLEMENT_MODE_META,
  centsToDollarInput,
  evaluatePolicyGatePreview,
  formatAudCents,
  formatSydneyDateTime,
  parseAudDollarsToCents
} from './expenses-model.mjs';

const SIMULATOR_PRESETS = [
  { label: '$75', amount: '75.00' },
  { label: '$250', amount: '250.00' },
  { label: '$750', amount: '750.00' },
  { label: '$2,500', amount: '2500.00' }
];

function policyToFormState(policy) {
  const safe = policy || DEFAULT_APPROVAL_POLICY_CLIENT;
  return {
    twoOfficeBearerDollars: centsToDollarInput(safe.twoOfficeBearerThresholdCents ?? 50000),
    ecResolutionDollars: centsToDollarInput(safe.ecResolutionThresholdCents ?? 50000),
    dualSignatoryDollars: centsToDollarInput(safe.dualSignatoryThresholdCents ?? 20000),
    bands: (safe.bands || DEFAULT_APPROVAL_POLICY_CLIENT.bands).map((b) => ({
      id: b.id,
      label: b.label || b.id,
      minCents: Number(b.minCents ?? 0),
      maxCents: b.maxCents === null || b.maxCents === undefined ? null : Number(b.maxCents),
      maxDollars:
        b.maxCents === null || b.maxCents === undefined ? '' : centsToDollarInput(b.maxCents),
      initialApproversRequired: Number(b.initialApproversRequired ?? 1),
      requiresTwoOfficeBearers: Boolean(b.requiresTwoOfficeBearers),
      requiresEcResolution: Boolean(b.requiresEcResolution),
      requiresDualPaymentAuthority: Boolean(b.requiresDualPaymentAuthority)
    })),
    note: ''
  };
}

export default function ExpensesApprovalPolicies({ api, principal }) {
  const canManage = Boolean(principal?.capabilities?.includes('settings.manage'));
  const [activePolicy, setActivePolicy] = useState(null);
  const [history, setHistory] = useState([]);
  const [form, setForm] = useState(() => policyToFormState(DEFAULT_APPROVAL_POLICY_CLIENT));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Live simulator state
  const [simAmount, setSimAmount] = useState('350.00');
  const [simMode, setSimMode] = useState('personal_reimbursement');

  const loadPolicies = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api('approval-policies');
      const current = data.activePolicy || DEFAULT_APPROVAL_POLICY_CLIENT;
      setActivePolicy(current);
      setHistory(Array.isArray(data.history) ? data.history : [current]);
      setForm(policyToFormState(current));
    } catch (err) {
      setError(err?.message || 'Could not load approval policies.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    loadPolicies();
  }, [loadPolicies]);

  const draftPolicyForPreview = useMemo(() => {
    const twoOb = parseAudDollarsToCents(form.twoOfficeBearerDollars);
    const ecRes = parseAudDollarsToCents(form.ecResolutionDollars);
    const dualPay = parseAudDollarsToCents(form.dualSignatoryDollars);
    const bands = [];
    let nextMin = 0;
    for (let i = 0; i < form.bands.length; i += 1) {
      const b = form.bands[i];
      const isLast = i === form.bands.length - 1;
      const parsedMax = isLast ? null : parseAudDollarsToCents(b.maxDollars);
      const maxCents = isLast ? null : parsedMax !== null && parsedMax > 0 ? parsedMax : b.maxCents;
      bands.push({
        id: b.id,
        label: b.label,
        minCents: nextMin,
        maxCents,
        initialApproversRequired: Number(b.initialApproversRequired || 1),
        requiresTwoOfficeBearers: Boolean(b.requiresTwoOfficeBearers),
        requiresEcResolution: Boolean(b.requiresEcResolution),
        requiresDualPaymentAuthority: Boolean(b.requiresDualPaymentAuthority)
      });
      if (!isLast && maxCents !== null) {
        nextMin = maxCents + 1;
      }
    }
    return {
      policyVersion: activePolicy?.policyVersion ?? 1,
      twoOfficeBearerThresholdCents: twoOb ?? activePolicy?.twoOfficeBearerThresholdCents ?? 50000,
      ecResolutionThresholdCents: ecRes ?? activePolicy?.ecResolutionThresholdCents ?? 50000,
      dualSignatoryThresholdCents: dualPay ?? activePolicy?.dualSignatoryThresholdCents ?? 20000,
      bands
    };
  }, [form, activePolicy]);

  const simPreview = useMemo(() => {
    const cents = parseAudDollarsToCents(simAmount) ?? 0;
    return evaluatePolicyGatePreview(cents, simMode, draftPolicyForPreview);
  }, [simAmount, simMode, draftPolicyForPreview]);

  function updateBand(index, patch) {
    setForm((prev) => {
      const nextBands = prev.bands.map((b, i) => (i === index ? { ...b, ...patch } : b));
      // Keep subsequent band minCents contiguous whenever a non-final band's maxDollars changes.
      let runningMin = 0;
      const reconciled = nextBands.map((b, i) => {
        const isLast = i === nextBands.length - 1;
        const parsedMax = isLast ? null : parseAudDollarsToCents(b.maxDollars);
        const effectiveMax = isLast
          ? null
          : parsedMax !== null && parsedMax > 0
            ? parsedMax
            : b.maxCents;
        const updated = { ...b, minCents: runningMin, maxCents: effectiveMax };
        if (!isLast && effectiveMax !== null) {
          runningMin = effectiveMax + 1;
        }
        return updated;
      });
      return { ...prev, bands: reconciled };
    });
  }

  async function handleSave(e) {
    e.preventDefault();
    if (!canManage) return;
    setError('');
    setNotice('');

    const twoOfficeBearerThresholdCents = parseAudDollarsToCents(form.twoOfficeBearerDollars);
    const ecResolutionThresholdCents = parseAudDollarsToCents(form.ecResolutionDollars);
    const dualSignatoryThresholdCents = parseAudDollarsToCents(form.dualSignatoryDollars);

    if (
      twoOfficeBearerThresholdCents === null ||
      ecResolutionThresholdCents === null ||
      dualSignatoryThresholdCents === null
    ) {
      setError('Enter valid non-negative AUD amounts for all three constitutional thresholds.');
      return;
    }

    const payloadBands = [];
    let expectedMin = 0;
    for (let i = 0; i < form.bands.length; i += 1) {
      const b = form.bands[i];
      const isLast = i === form.bands.length - 1;
      const maxCents = isLast ? null : parseAudDollarsToCents(b.maxDollars);
      if (!isLast && (maxCents === null || maxCents <= 0 || maxCents < expectedMin)) {
        setError(
          `Band ${i + 1} upper bound must be a valid AUD amount greater than or equal to ${formatAudCents(expectedMin)}.`
        );
        return;
      }
      payloadBands.push({
        id: b.id,
        label: b.label.trim() || b.id,
        minCents: expectedMin,
        maxCents,
        initialApproversRequired: Number(b.initialApproversRequired) || 1,
        requiresTwoOfficeBearers: Boolean(b.requiresTwoOfficeBearers),
        requiresEcResolution: Boolean(b.requiresEcResolution),
        requiresDualPaymentAuthority: Boolean(b.requiresDualPaymentAuthority)
      });
      if (!isLast) expectedMin = maxCents + 1;
    }

    setSaving(true);
    try {
      const result = await api('approval-policies', {
        method: 'POST',
        body: {
          twoOfficeBearerThresholdCents,
          ecResolutionThresholdCents,
          dualSignatoryThresholdCents,
          bands: payloadBands,
          expectedVersion: activePolicy?.policyVersion ?? null,
          note: form.note.trim()
        }
      });
      const updated = result.activePolicy || result.policy;
      setActivePolicy(updated);
      setHistory(Array.isArray(result.history) ? result.history : [updated]);
      setForm(policyToFormState(updated));
      setNotice(
        `Saved immutable Approval Policy v${updated.policyVersion} and recorded change in financeAudit.`
      );
    } catch (err) {
      if (err?.status === 409) {
        setError(
          err.message || 'Approval policy was updated by another administrator. Reloading latest…'
        );
        loadPolicies();
      } else {
        setError(err?.message || 'Could not save approval policy.');
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="expenses-panel">
      <div className="expenses-panel-head">
        <div>
          <div className="expenses-pill-row" style={{ marginBottom: '6px' }}>
            <span className="expenses-badge is-active">
              <Scale size={11} aria-hidden="true" /> Active Policy v
              {activePolicy?.policyVersion ?? 1}
            </span>
            <span className="expenses-badge is-uat">Two-Step Constitutional Gate</span>
          </div>
          <h2>Approval Policies &amp; Constitutional Thresholds</h2>
          <p>
            Configure the 4-band approval matrix and MWA constitutional payability thresholds in
            exact integer AUD cents. Every update creates a new immutable version snapshot and logs
            to <code>financeAudit</code>.
          </p>
        </div>
        <div className="expenses-row-actions">
          <button
            type="button"
            className="expenses-btn-sm"
            onClick={() => loadPolicies()}
            disabled={loading || saving}
          >
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>
        </div>
      </div>

      <div className="expenses-policy-callout" role="note">
        <ShieldCheck size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: '2px' }} />
        <div>
          <strong>Hard Governance Invariants (Enforced Server-Side):</strong> Any one Office Bearer
          (<code>Treasurer</code>, <code>President</code>, or <code>Secretary</code>) completes
          initial system approval. <strong>Super Admin</strong> is hard-barred (<code>403</code>)
          from approving claims unless explicitly holding an Office Bearer role, and{' '}
          <strong>anti-self-approval</strong> holds across all roles.
        </div>
      </div>

      {!canManage && (
        <div className="expenses-alert" role="status" style={{ marginBottom: '14px' }}>
          <ShieldAlert size={16} aria-hidden="true" />
          <span>
            Read-only governance view. Only the <strong>Treasurer</strong> or{' '}
            <strong>Super Admin</strong> (<code>settings.manage</code>) can publish a new Approval
            Policy version.
          </span>
        </div>
      )}

      {error && (
        <div className="expenses-alert" role="alert">
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="expenses-policy-callout is-success" role="status">
          <CheckCircle2 size={16} aria-hidden="true" style={{ flexShrink: 0 }} />
          <span>{notice}</span>
        </div>
      )}

      {loading ? (
        <div className="expenses-empty" role="status">
          Loading Approval Policy &amp; Constitutional Thresholds…
        </div>
      ) : (
        <>
          <form onSubmit={handleSave} style={{ display: 'grid', gap: '18px' }}>
            <div>
              <h3 style={{ margin: '0 0 10px', fontSize: '1rem' }}>
                <SlidersHorizontal
                  size={15}
                  aria-hidden="true"
                  style={{ verticalAlign: '-2px', marginRight: '6px' }}
                />
                Constitutional Payability Thresholds (AUD)
              </h3>
              <div className="expenses-policy-thresholds">
                <div className="expenses-field">
                  <label htmlFor="policy-two-ob">Two Office Bearers limit (AUD)</label>
                  <input
                    id="policy-two-ob"
                    type="text"
                    inputMode="decimal"
                    disabled={!canManage || saving}
                    value={form.twoOfficeBearerDollars}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, twoOfficeBearerDollars: e.target.value }))
                    }
                  />
                  <span className="expenses-field-hint">
                    Claims up to this amount require Two Office Bearers constitutional
                    authorisation.
                  </span>
                </div>

                <div className="expenses-field">
                  <label htmlFor="policy-ec-res">EC Resolution threshold (AUD)</label>
                  <input
                    id="policy-ec-res"
                    type="text"
                    inputMode="decimal"
                    disabled={!canManage || saving}
                    value={form.ecResolutionDollars}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, ecResolutionDollars: e.target.value }))
                    }
                  />
                  <span className="expenses-field-hint">
                    Claims above this amount require Executive Committee (EC) resolution &amp;
                    minutes reference.
                  </span>
                </div>

                <div className="expenses-field">
                  <label htmlFor="policy-dual-pay">Dual-Signatory Payment threshold (AUD)</label>
                  <input
                    id="policy-dual-pay"
                    type="text"
                    inputMode="decimal"
                    disabled={!canManage || saving}
                    value={form.dualSignatoryDollars}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, dualSignatoryDollars: e.target.value }))
                    }
                  />
                  <span className="expenses-field-hint">
                    Payouts above this amount require dual-signatory / electronic payment authority.
                  </span>
                </div>
              </div>
            </div>

            <div>
              <h3 style={{ margin: '0 0 10px', fontSize: '1rem' }}>
                4-Band Approval Matrix (Contiguous Integer AUD Cents)
              </h3>
              <div className="expenses-table-wrap">
                <table className="expenses-table">
                  <thead>
                    <tr>
                      <th>Band Label</th>
                      <th>Min (AUD)</th>
                      <th>Max (AUD)</th>
                      <th>Initial Approvers</th>
                      <th>Constitutional Requirements</th>
                    </tr>
                  </thead>
                  <tbody>
                    {form.bands.map((band, idx) => {
                      const isLast = idx === form.bands.length - 1;
                      return (
                        <tr key={band.id}>
                          <td>
                            <input
                              type="text"
                              aria-label={`Band ${idx + 1} label`}
                              maxLength={80}
                              disabled={!canManage || saving}
                              value={band.label}
                              onChange={(e) => updateBand(idx, { label: e.target.value })}
                            />
                          </td>
                          <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                            <strong>{formatAudCents(band.minCents)}</strong>
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {isLast ? (
                              <span className="expenses-badge is-inactive">No upper limit</span>
                            ) : (
                              <input
                                type="text"
                                inputMode="decimal"
                                aria-label={`Band ${idx + 1} max AUD`}
                                style={{ maxWidth: '120px' }}
                                disabled={!canManage || saving}
                                value={band.maxDollars}
                                onChange={(e) => updateBand(idx, { maxDollars: e.target.value })}
                              />
                            )}
                          </td>
                          <td>
                            <select
                              aria-label={`Band ${idx + 1} initial approvers`}
                              disabled={!canManage || saving}
                              value={band.initialApproversRequired}
                              onChange={(e) =>
                                updateBand(idx, {
                                  initialApproversRequired: Number(e.target.value)
                                })
                              }
                            >
                              <option value={1}>1 Office Bearer</option>
                              <option value={2}>2 Office Bearers</option>
                            </select>
                          </td>
                          <td>
                            <div className="expenses-policy-checks">
                              <label>
                                <input
                                  type="checkbox"
                                  disabled={!canManage || saving}
                                  checked={band.requiresTwoOfficeBearers}
                                  onChange={(e) =>
                                    updateBand(idx, {
                                      requiresTwoOfficeBearers: e.target.checked
                                    })
                                  }
                                />
                                <span>2 Office Bearers</span>
                              </label>
                              <label>
                                <input
                                  type="checkbox"
                                  disabled={!canManage || saving}
                                  checked={band.requiresEcResolution}
                                  onChange={(e) =>
                                    updateBand(idx, { requiresEcResolution: e.target.checked })
                                  }
                                />
                                <span>EC Resolution</span>
                              </label>
                              <label>
                                <input
                                  type="checkbox"
                                  disabled={!canManage || saving}
                                  checked={band.requiresDualPaymentAuthority}
                                  onChange={(e) =>
                                    updateBand(idx, {
                                      requiresDualPaymentAuthority: e.target.checked
                                    })
                                  }
                                />
                                <span>Dual Payment Auth</span>
                              </label>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {canManage && (
              <div className="expenses-policy-savebar">
                <div className="expenses-field" style={{ flex: '1 1 280px' }}>
                  <label htmlFor="policy-change-note">Version change note (optional)</label>
                  <input
                    id="policy-change-note"
                    type="text"
                    maxLength={300}
                    placeholder="e.g. Updated dual-signatory threshold per AGM / EC resolution"
                    disabled={saving}
                    value={form.note}
                    onChange={(e) => setForm((prev) => ({ ...prev, note: e.target.value }))}
                  />
                </div>
                <button type="submit" className="btn" disabled={saving}>
                  <Save size={15} aria-hidden="true" />{' '}
                  {saving
                    ? 'Publishing…'
                    : `Publish Policy v${(activePolicy?.policyVersion ?? 1) + 1}`}
                </button>
              </div>
            )}
          </form>

          <div className="expenses-policy-simulator">
            <div className="expenses-overview-activity-head">
              <h3 style={{ margin: 0, fontSize: '1rem' }}>
                Test an Amount &amp; Settlement Mode (Live Constitutional Gate Simulator)
              </h3>
              <div className="expenses-pill-row" style={{ margin: 0 }}>
                {SIMULATOR_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className="expenses-btn-sm"
                    onClick={() => setSimAmount(p.amount)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="expenses-policy-thresholds">
              <div className="expenses-field">
                <label htmlFor="policy-sim-amount">Test Claim Amount (AUD)</label>
                <input
                  id="policy-sim-amount"
                  type="text"
                  inputMode="decimal"
                  value={simAmount}
                  onChange={(e) => setSimAmount(e.target.value)}
                />
              </div>
              <div className="expenses-field">
                <label htmlFor="policy-sim-mode">Settlement Mode</label>
                <select
                  id="policy-sim-mode"
                  value={simMode}
                  onChange={(e) => setSimMode(e.target.value)}
                >
                  {Object.entries(SETTLEMENT_MODE_META).map(([key, meta]) => (
                    <option key={key} value={key}>
                      {meta.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="expenses-policy-sim-result">
              <div className="expenses-pill-row" style={{ margin: 0 }}>
                <span className="expenses-badge is-active">
                  Band: {simPreview.matchedBand?.label || simPreview.matchedBand?.id}
                </span>
                <span className="expenses-badge">
                  Step 1 Initial Approval: {simPreview.matchedBand?.initialApproversRequired ?? 1}{' '}
                  Office Bearer (Treasurer / President / Secretary)
                </span>
              </div>
              <ul className="expenses-policy-gate-list">
                <li>
                  <strong>Payee Bank Verification:</strong>{' '}
                  {simPreview.requiresPayout
                    ? 'Required before payout (independent Office Bearer verification).'
                    : 'Not required — already paid by MWA (acquittal mode).'}
                </li>
                <li>
                  <strong>Constitutional Expenditure Authorisation:</strong>{' '}
                  {simPreview.requiresEcResolution
                    ? `Executive Committee (EC) resolution & minutes reference required (> ${formatAudCents(simPreview.ecResolutionThresholdCents)}).`
                    : `Two Office Bearers constitutional authorisation required (<= ${formatAudCents(simPreview.twoOfficeBearerThresholdCents)}).`}
                </li>
                <li>
                  <strong>Payment Authority:</strong>{' '}
                  {!simPreview.requiresPayout
                    ? 'Not required — already paid by MWA (acquittal mode).'
                    : simPreview.requiresDualPayment
                      ? `Dual-signatory / electronic payment authority required (> ${formatAudCents(simPreview.dualSignatoryThresholdCents)}).`
                      : `Single payment authority permitted (<= ${formatAudCents(simPreview.dualSignatoryThresholdCents)}).`}
                </li>
              </ul>
            </div>
          </div>

          <div style={{ marginTop: '20px' }}>
            <h3 style={{ margin: '0 0 10px', fontSize: '1rem' }}>
              <History
                size={15}
                aria-hidden="true"
                style={{ verticalAlign: '-2px', marginRight: '6px' }}
              />
              Immutable Policy Version History
            </h3>
            <div className="expenses-table-wrap">
              <table className="expenses-table">
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>Status</th>
                    <th>Thresholds (2-OB / EC / Dual Pay)</th>
                    <th>Published By</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((item) => (
                    <tr key={item.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <strong>v{item.policyVersion}</strong>
                        <div className="expenses-person-email">{item.id}</div>
                      </td>
                      <td>
                        <span
                          className={`expenses-badge is-${item.active ? 'active' : 'inactive'}`}
                        >
                          {item.active ? 'Active' : 'Superseded'}
                        </span>
                      </td>
                      <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                        {formatAudCents(item.twoOfficeBearerThresholdCents)} /{' '}
                        {formatAudCents(item.ecResolutionThresholdCents)} /{' '}
                        {formatAudCents(item.dualSignatoryThresholdCents)}
                      </td>
                      <td>
                        <div className="expenses-person-email">
                          {item.createdByEmail || 'system'}
                        </div>
                        <div className="expenses-person-email">
                          {formatSydneyDateTime(item.createdAt)}
                        </div>
                      </td>
                      <td>{item.note || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
