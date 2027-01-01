import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  HardDriveDownload,
  RefreshCw,
  ShieldCheck,
  Trash2
} from 'lucide-react';
import {
  BACKUP_JOB_STATE_META,
  buildAuFinancialYearOptions,
  canManageBackups,
  canViewBackupHistory,
  computeCurrentAuFinancialYearClient,
  formatFileBytes
} from './expenses-model.mjs';
import {
  downloadExpensesBackupZip,
  fetchExpensesBackupJobs,
  purgeExpiredExpensesBackups,
  runExpensesBackupJob,
  triggerBlobDownload
} from './expenses-documents-client.mjs';

function makeIdempotencyKey(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatShortDate(iso) {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('en-AU', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(iso));
  } catch {
    return String(iso).slice(0, 16);
  }
}

export default function ExpensesBackups({ getIdToken, principal = null, initialData = null }) {
  const canExport = canManageBackups(principal);
  const canView = canViewBackupHistory(principal);
  const currentFy = useMemo(() => computeCurrentAuFinancialYearClient(), []);

  const [items, setItems] = useState(Array.isArray(initialData?.items) ? initialData.items : []);
  const [availableFys, setAvailableFys] = useState(
    Array.isArray(initialData?.availableFinancialYears) ? initialData.availableFinancialYears : []
  );
  const [expiryDays, setExpiryDays] = useState(Number(initialData?.expiryDays ?? 7));

  const [scopeType, setScopeType] = useState('financial_year');
  const [financialYear, setFinancialYear] = useState(currentFy);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [includeSuperseded, setIncludeSuperseded] = useState(true);
  const [includeDraftsWithdrawn, setIncludeDraftsWithdrawn] = useState(false);

  const [loading, setLoading] = useState(!initialData);
  const [runningJob, setRunningJob] = useState(false);
  const [downloadingId, setDownloadingId] = useState('');
  const [purging, setPurging] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const fyOptions = useMemo(() => {
    const set = new Set(buildAuFinancialYearOptions());
    for (const fy of availableFys) set.add(fy);
    return [...set].sort().reverse();
  }, [availableFys]);

  const hasExpiredUnpurged = useMemo(
    () => items.some((job) => job.state === 'expired' && job.rawState === 'completed'),
    [items]
  );

  const loadJobs = useCallback(async () => {
    if (!canView) return;
    setLoading(true);
    setError('');
    try {
      const data = await fetchExpensesBackupJobs({ getIdToken, limit: 30 });
      setItems(Array.isArray(data.items) ? data.items : []);
      setAvailableFys(
        Array.isArray(data.availableFinancialYears) ? data.availableFinancialYears : []
      );
      if (data.expiryDays) setExpiryDays(Number(data.expiryDays));
    } catch (err) {
      setError(err?.message || 'Could not load R2 evidence backup jobs.');
    } finally {
      setLoading(false);
    }
  }, [canView, getIdToken]);

  useEffect(() => {
    if (!initialData && canView) {
      loadJobs();
    }
  }, [initialData, canView, loadJobs]);

  async function handleRunBackup(e) {
    e.preventDefault();
    if (!canExport || runningJob) return;
    if (scopeType === 'date_range' && !dateFrom && !dateTo) {
      setError('Select a start date and/or end date for a date-range backup.');
      return;
    }
    if (scopeType === 'date_range' && dateFrom && dateTo && dateFrom > dateTo) {
      setError('Start date must be on or before end date.');
      return;
    }

    setRunningJob(true);
    setError('');
    setNotice('');
    try {
      const res = await runExpensesBackupJob({
        getIdToken,
        scopeType,
        financialYear: scopeType === 'financial_year' ? financialYear : null,
        dateFrom: scopeType === 'date_range' ? dateFrom || null : null,
        dateTo: scopeType === 'date_range' ? dateTo || null : null,
        includeSuperseded,
        includeDraftsWithdrawn,
        idempotencyKey: makeIdempotencyKey('bkp-run')
      });
      const job = res.job;
      setNotice(
        `Backup archive ${job.id} built (${job.fileCount} files across ${job.claimCount} claims, ${formatFileBytes(job.zipSizeBytes)}). Ready for authenticated download for ${expiryDays} days.`
      );
      await loadJobs();
    } catch (err) {
      setError(err?.message || 'Backup ZIP generation failed.');
      await loadJobs();
    } finally {
      setRunningJob(false);
    }
  }

  async function handleDownload(job) {
    if (!canExport || !job?.downloadable || downloadingId) return;
    setDownloadingId(job.id);
    setError('');
    setNotice('');
    try {
      const res = await downloadExpensesBackupZip({ getIdToken, jobId: job.id });
      triggerBlobDownload({ blob: res.blob, fileName: res.fileName });
      setNotice(
        `Downloaded ${res.fileName} (ZIP SHA-256 ${res.zipSha256.slice(0, 12)}…) — download logged in immutable financeAudit.`
      );
    } catch (err) {
      setError(err?.message || 'Could not download backup ZIP archive.');
      if (err?.status === 410) {
        await loadJobs();
      }
    } finally {
      setDownloadingId('');
    }
  }

  async function handlePurgeExpired() {
    if (!canExport || purging) return;
    setPurging(true);
    setError('');
    setNotice('');
    try {
      const res = await purgeExpiredExpensesBackups({ getIdToken });
      setNotice(
        res.purgedCount > 0
          ? `Purged ${res.purgedCount} expired temporary backup ZIP(s) from R2 (original claim evidence untouched).`
          : 'No expired temporary backup ZIPs needed cleanup.'
      );
      await loadJobs();
    } catch (err) {
      setError(err?.message || 'Could not clean up expired backup archives.');
    } finally {
      setPurging(false);
    }
  }

  if (!canView) return null;

  return (
    <div className="expenses-panel" id="expenses-backups-panel">
      <div className="expenses-panel-head">
        <div>
          <h2>
            <Archive
              size={18}
              aria-hidden="true"
              style={{ verticalAlign: '-3px', marginRight: '8px' }}
            />
            R2 Evidence ZIP Backups &amp; SHA-256 Manifests
          </h2>
          <p>
            Bundle untouched original receipts, tax invoices, No-Receipt Certificate PDFs,
            constitutional evidence, and a SHA-256-verified <code>manifest.csv</code> for 7-year
            ACNC/NSW archival. Zero bank BSB/account numbers are included.
          </p>
        </div>
        <div className="expenses-actions">
          <span className={`expenses-badge ${canExport ? 'is-active' : 'is-inactive'}`}>
            {canExport ? 'Backup Export Access' : 'Read-Only Backup History'}
          </span>
          <button type="button" className="btn ghost" onClick={loadJobs} disabled={loading}>
            <RefreshCw size={15} aria-hidden="true" /> Refresh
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

      {canExport ? (
        <form className="expenses-reports-filters" onSubmit={handleRunBackup}>
          <div className="expenses-reports-filters-head">
            <strong>
              <HardDriveDownload
                size={14}
                aria-hidden="true"
                style={{ verticalAlign: '-2px', marginRight: 6 }}
              />
              Create New R2 ZIP Backup Archive
            </strong>
            <span className="expenses-muted-line">
              Temporary ZIP expires after {expiryDays} days; source R2 evidence is never altered.
            </span>
          </div>

          <div className="expenses-reports-filter-grid">
            <label className="expenses-field">
              <span>Backup Scope</span>
              <select value={scopeType} onChange={(e) => setScopeType(e.target.value)}>
                <option value="financial_year">Australian Financial Year</option>
                <option value="date_range">Custom Incurred Date Range</option>
                <option value="all">All Financial Years (Full Archive)</option>
              </select>
            </label>

            {scopeType === 'financial_year' && (
              <label className="expenses-field">
                <span>Financial Year (AU)</span>
                <select value={financialYear} onChange={(e) => setFinancialYear(e.target.value)}>
                  {fyOptions.map((fy) => (
                    <option key={fy} value={fy}>
                      {fy}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {scopeType === 'date_range' && (
              <>
                <label className="expenses-field">
                  <span>Incurred From</span>
                  <input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                  />
                </label>
                <label className="expenses-field">
                  <span>Incurred To</span>
                  <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
                </label>
              </>
            )}
          </div>

          <div className="expenses-reports-filter-foot">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px' }}>
              <label className="expenses-checkbox-inline">
                <input
                  type="checkbox"
                  checked={includeSuperseded}
                  onChange={(e) => setIncludeSuperseded(e.target.checked)}
                />
                <span>Include superseded attachments (7-year audit trail)</span>
              </label>
              <label className="expenses-checkbox-inline">
                <input
                  type="checkbox"
                  checked={includeDraftsWithdrawn}
                  onChange={(e) => setIncludeDraftsWithdrawn(e.target.checked)}
                />
                <span>Include draft &amp; withdrawn claims</span>
              </label>
            </div>

            <div className="expenses-actions">
              {hasExpiredUnpurged && (
                <button
                  type="button"
                  className="btn ghost"
                  disabled={purging}
                  onClick={handlePurgeExpired}
                >
                  <Trash2 size={14} aria-hidden="true" />{' '}
                  {purging ? 'Cleaning…' : 'Purge Expired ZIPs'}
                </button>
              )}
              <button type="submit" className="btn" disabled={runningJob}>
                <HardDriveDownload size={15} aria-hidden="true" />{' '}
                {runningJob ? 'Building R2 ZIP Backup…' : 'Build R2 ZIP Backup'}
              </button>
            </div>
          </div>
        </form>
      ) : (
        <div className="expenses-muted-banner" role="status">
          <ShieldCheck
            size={15}
            aria-hidden="true"
            style={{ verticalAlign: '-3px', marginRight: 6 }}
          />
          Read-only audit view: backup ZIP generation and downloads require the{' '}
          <code>backups.export</code> capability (Treasurer or Super Admin).
        </div>
      )}

      {loading ? (
        <div className="expenses-empty" role="status">
          Loading backup job history…
        </div>
      ) : items.length === 0 ? (
        <div className="expenses-empty">
          No R2 ZIP backup jobs have been run in this environment yet.
        </div>
      ) : (
        <div className="expenses-table-wrap">
          <table className="expenses-table">
            <thead>
              <tr>
                <th>Job ID &amp; Scope</th>
                <th>Status</th>
                <th>Claims &amp; Files</th>
                <th>SHA-256 Integrity</th>
                <th>Archive Size &amp; Manifest</th>
                <th>Requested By</th>
                <th>Expires</th>
                {canExport && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {items.map((job) => {
                const stateMeta = BACKUP_JOB_STATE_META[job.state] || {
                  label: job.state,
                  tone: 'inactive'
                };
                const hasIntegrityIssue = job.mismatchCount > 0 || job.missingCount > 0;
                return (
                  <tr key={job.id}>
                    <td>
                      <strong>{job.id}</strong>
                      <div className="expenses-muted-line">{job.scopeLabel}</div>
                    </td>
                    <td>
                      <span className={`expenses-badge is-${stateMeta.tone}`}>
                        {stateMeta.label}
                      </span>
                      {job.errorMessage && (
                        <div className="expenses-muted-line" style={{ color: '#b91c1c' }}>
                          {job.errorMessage}
                        </div>
                      )}
                    </td>
                    <td>
                      <div>
                        <strong>{job.fileCount}</strong> files
                      </div>
                      <div className="expenses-muted-line">{job.claimCount} claims</div>
                    </td>
                    <td>
                      {job.state === 'failed' ? (
                        <span className="expenses-muted-line">—</span>
                      ) : hasIntegrityIssue ? (
                        <span style={{ color: '#b45309', fontSize: '12.5px' }}>
                          <AlertTriangle
                            size={13}
                            aria-hidden="true"
                            style={{ verticalAlign: '-2px', marginRight: 4 }}
                          />
                          {job.verifiedCount} ok
                          {job.mismatchCount > 0 ? `, ${job.mismatchCount} mismatch` : ''}
                          {job.missingCount > 0 ? `, ${job.missingCount} missing` : ''}
                        </span>
                      ) : (
                        <span style={{ color: 'var(--primary)', fontSize: '12.5px' }}>
                          <CheckCircle2
                            size={13}
                            aria-hidden="true"
                            style={{ verticalAlign: '-2px', marginRight: 4 }}
                          />
                          {job.verifiedCount}/{job.fileCount} verified
                        </span>
                      )}
                    </td>
                    <td>
                      <div>{job.zipSizeBytes > 0 ? formatFileBytes(job.zipSizeBytes) : '—'}</div>
                      {job.manifestSha256 && (
                        <div className="expenses-muted-line">
                          <code>manifest {job.manifestSha256.slice(0, 10)}…</code>
                        </div>
                      )}
                    </td>
                    <td>
                      <div>{job.requestedByEmail || '—'}</div>
                      <div className="expenses-muted-line">{formatShortDate(job.createdAt)}</div>
                    </td>
                    <td style={{ fontSize: '12.5px', color: 'var(--muted)' }}>
                      {job.expiresAt ? formatShortDate(job.expiresAt) : '—'}
                    </td>
                    {canExport && (
                      <td>
                        {job.downloadable ? (
                          <button
                            type="button"
                            className="btn ghost"
                            disabled={downloadingId === job.id}
                            onClick={() => handleDownload(job)}
                          >
                            <Download size={14} aria-hidden="true" />{' '}
                            {downloadingId === job.id ? 'Downloading…' : 'Download ZIP'}
                          </button>
                        ) : (
                          <span className="expenses-muted-line">
                            {job.state === 'expired' ? 'Expired — re-run' : 'Unavailable'}
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
