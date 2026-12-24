import React, { useCallback, useEffect, useState } from 'react';
import { Bell, CalendarClock, Eye, Lock, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import { formatSydneyDateTime } from './expenses-model.mjs';

const DEFAULT_FORM = Object.freeze({
  enabled: true,
  overdueApprovalDays: 7,
  paidUnreconciledGraceDays: 14,
  sendHealthyDigest: false,
  note: ''
});

export default function ExpensesReminderSettings({
  api,
  principal,
  initialSettings = null,
  initialLastRun = null,
  initialSchedule = null
}) {
  const canManage = Boolean(principal?.capabilities?.includes('settings.manage'));
  const [settings, setSettings] = useState(initialSettings);
  const [lastRun, setLastRun] = useState(initialLastRun);
  const [schedule, setSchedule] = useState(initialSchedule);
  const [form, setForm] = useState(() =>
    initialSettings
      ? {
          enabled: initialSettings.enabled !== false,
          overdueApprovalDays: initialSettings.overdueApprovalDays ?? 7,
          paidUnreconciledGraceDays: initialSettings.paidUnreconciledGraceDays ?? 14,
          sendHealthyDigest: Boolean(initialSettings.sendHealthyDigest),
          note: ''
        }
      : { ...DEFAULT_FORM }
  );
  const [loading, setLoading] = useState(!initialSettings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [previewData, setPreviewData] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api('settings/reminders');
      const s = res.settings || null;
      setSettings(s);
      setLastRun(res.lastRun || null);
      setSchedule(res.schedule || null);
      if (s) {
        setForm({
          enabled: s.enabled !== false,
          overdueApprovalDays: s.overdueApprovalDays ?? 7,
          paidUnreconciledGraceDays: s.paidUnreconciledGraceDays ?? 14,
          sendHealthyDigest: Boolean(s.sendHealthyDigest),
          note: ''
        });
      }
    } catch (err) {
      setError(err?.message || 'Could not load monthly reminder settings.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (!initialSettings) loadSettings();
  }, [initialSettings, loadSettings]);

  async function handleSave(e) {
    e.preventDefault();
    if (!canManage) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const res = await api('settings/reminders', {
        method: 'POST',
        body: JSON.stringify({
          enabled: Boolean(form.enabled),
          overdueApprovalDays: Number.parseInt(String(form.overdueApprovalDays), 10),
          paidUnreconciledGraceDays: Number.parseInt(String(form.paidUnreconciledGraceDays), 10),
          sendHealthyDigest: Boolean(form.sendHealthyDigest),
          expectedVersion: settings?.version ?? 0,
          note: form.note.trim()
        })
      });
      setSettings(res.settings || null);
      setLastRun(res.lastRun || null);
      setSchedule(res.schedule || null);
      setForm((prev) => ({ ...prev, note: '' }));
      setNotice('Monthly reminder thresholds saved and recorded in the finance audit log.');
    } catch (err) {
      setError(err?.message || 'Could not save monthly reminder settings.');
    } finally {
      setSaving(false);
    }
  }

  async function handlePreviewDryRun() {
    setPreviewLoading(true);
    setPreviewError('');
    try {
      const res = await api('settings/reminders/preview');
      setPreviewData(res.preview || null);
    } catch (err) {
      setPreviewError(err?.message || 'Could not generate dry-run digest preview.');
    } finally {
      setPreviewLoading(false);
    }
  }

  return (
    <div className="expenses-panel" aria-labelledby="expenses-reminders-title">
      <div className="expenses-panel-head">
        <div>
          <h2 id="expenses-reminders-title">Monthly Reminders &amp; Health Thresholds</h2>
          <p>
            Configure the scheduled 1st-business-day (<code>Australia/Sydney</code>) reconciliation
            &amp; overdue-approval digest worker and live Health Banner thresholds.
          </p>
        </div>
        <div className="expenses-row-actions">
          <span className={`expenses-badge ${canManage ? 'is-active' : 'is-inactive'}`}>
            {canManage ? (
              <>
                <ShieldCheck size={13} aria-hidden="true" /> Configurable
              </>
            ) : (
              <>
                <Lock size={13} aria-hidden="true" /> Read-only
              </>
            )}
          </span>
          <button
            type="button"
            className="expenses-btn-sm"
            onClick={() => loadSettings()}
            disabled={loading}
          >
            <RefreshCw size={14} aria-hidden="true" /> Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="expenses-alert" role="alert">
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="expenses-notice" role="status">
          <span>{notice}</span>
        </div>
      )}

      {loading ? (
        <div className="expenses-empty" role="status">
          Loading reminder thresholds…
        </div>
      ) : (
        <>
          <div className="expenses-reminder-meta-grid">
            <div className="expenses-stat">
              <span>Schedule cadence</span>
              <strong>1st Sydney business day · 09:00</strong>
              <span style={{ marginTop: '4px', marginBottom: 0 }}>
                Skips weekends &amp; Jan 1 · Next: {schedule?.nextScheduledRunDate || '—'}
              </span>
            </div>
            <div className="expenses-stat">
              <span>Last monthly evaluation</span>
              <strong>{lastRun?.lastEvaluatedPeriodLabel || 'No run recorded yet'}</strong>
              <span style={{ marginTop: '4px', marginBottom: 0 }}>
                {lastRun?.lastRunAt
                  ? `${lastRun.lastRunOutcome || 'evaluated'} · ${lastRun.lastEnqueuedCount ?? 0} queued · ${formatSydneyDateTime(lastRun.lastRunAt)}`
                  : 'Worker runs automatically on the 1st business day of each month.'}
              </span>
            </div>
          </div>

          <form onSubmit={handleSave} className="expenses-reminder-form">
            <div className="expenses-form-grid">
              <label className="expenses-checkbox-row">
                <input
                  type="checkbox"
                  checked={Boolean(form.enabled)}
                  disabled={!canManage || saving}
                  onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
                />
                <span>
                  <strong>Enable monthly digest emails</strong> — enqueue idempotent{' '}
                  <code>_expenseOutbox</code> reminders on the 1st Sydney business day (live Health
                  Banner stays visible even when paused).
                </span>
              </label>

              <label className="expenses-checkbox-row">
                <input
                  type="checkbox"
                  checked={Boolean(form.sendHealthyDigest)}
                  disabled={!canManage || saving}
                  onChange={(e) => setForm((f) => ({ ...f, sendHealthyDigest: e.target.checked }))}
                />
                <span>
                  <strong>Send “All Clear” digest when healthy</strong> — off by default so Office
                  Bearers are only emailed when action items exist.
                </span>
              </label>
            </div>

            <div className="expenses-form-grid">
              <div className="expenses-field">
                <label htmlFor="rem-overdue-days">Overdue approval threshold (days, 1–60)</label>
                <input
                  id="rem-overdue-days"
                  type="number"
                  min={1}
                  max={60}
                  step={1}
                  required
                  disabled={!canManage || saving}
                  value={form.overdueApprovalDays}
                  onChange={(e) => setForm((f) => ({ ...f, overdueApprovalDays: e.target.value }))}
                />
              </div>

              <div className="expenses-field">
                <label htmlFor="rem-grace-days">
                  Paid-but-unreconciled grace window (days, 0–90)
                </label>
                <input
                  id="rem-grace-days"
                  type="number"
                  min={0}
                  max={90}
                  step={1}
                  required
                  disabled={!canManage || saving}
                  value={form.paidUnreconciledGraceDays}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, paidUnreconciledGraceDays: e.target.value }))
                  }
                />
              </div>
            </div>

            {canManage && (
              <div className="expenses-field" style={{ marginTop: '10px' }}>
                <label htmlFor="rem-audit-note">Audit note (optional)</label>
                <input
                  id="rem-audit-note"
                  type="text"
                  maxLength={300}
                  disabled={saving}
                  placeholder="Reason for changing reminder thresholds…"
                  value={form.note}
                  onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
                />
              </div>
            )}

            <div className="expenses-row-actions" style={{ marginTop: '14px' }}>
              {canManage && (
                <button type="submit" className="btn" disabled={saving}>
                  <Save size={15} aria-hidden="true" />{' '}
                  {saving ? 'Saving thresholds…' : 'Save Reminder Thresholds'}
                </button>
              )}
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={handlePreviewDryRun}
                disabled={previewLoading}
              >
                <Eye size={15} aria-hidden="true" />{' '}
                {previewLoading ? 'Generating dry-run preview…' : 'Preview Next Digest (Dry-Run)'}
              </button>
            </div>
          </form>

          {previewError && (
            <div className="expenses-alert" role="alert" style={{ marginTop: '14px' }}>
              <span>{previewError}</span>
            </div>
          )}

          {previewData && (
            <div className="expenses-reminder-preview" aria-label="Dry-run monthly digest preview">
              <div className="expenses-reminder-preview-head">
                <div>
                  <strong>
                    <Bell size={14} aria-hidden="true" /> Dry-Run Preview —{' '}
                    {previewData.schedule?.priorMonthLabel || previewData.periodKey}
                  </strong>
                  <span style={{ marginLeft: '8px', color: 'var(--muted)', fontSize: '13px' }}>
                    Read-only simulation · 0 emails sent · {previewData.plannedDigests?.length ?? 0}{' '}
                    planned outbox digest(s)
                  </span>
                </div>
                <span className="expenses-badge is-uat">
                  <CalendarClock size={12} aria-hidden="true" /> Dry-Run
                </span>
              </div>

              {Array.isArray(previewData.plannedDigests) &&
              previewData.plannedDigests.length > 0 ? (
                <div className="expenses-reminder-preview-list">
                  {previewData.plannedDigests.map((item, idx) => (
                    <article
                      key={`${item.template}-${item.recipientEmail}-${idx}`}
                      className="expenses-reminder-preview-card"
                    >
                      <div className="expenses-reminder-preview-meta">
                        <span className="expenses-badge is-active">{item.audience}</span>
                        <code>{item.recipientEmail}</code>
                      </div>
                      <div className="expenses-reminder-preview-subject">{item.subject}</div>
                      <pre className="expenses-reminder-preview-body">{item.body}</pre>
                    </article>
                  ))}
                </div>
              ) : (
                <p style={{ margin: '8px 0 0', fontSize: '13.5px', color: 'var(--muted)' }}>
                  No digest emails would be queued right now (either 0 action items with “All Clear”
                  digest disabled, or no active Office Bearer / Portfolio Manager recipients).
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
