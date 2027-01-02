import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Download,
  FileBarChart2,
  FileSpreadsheet,
  FileText,
  Filter,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal
} from 'lucide-react';
import {
  CLAIM_STATUS_META,
  REPORT_RECONCILIATION_FILTERS,
  REPORT_RECONCILIATION_META,
  SETTLEMENT_MODE_META,
  buildAuFinancialYearOptions,
  canManageObaPresets,
  canViewFilteredReports,
  computeCurrentAuFinancialYearClient,
  formatAudCents
} from './expenses-model.mjs';
import { requestExpensesReportExport, triggerBlobDownload } from './expenses-documents-client.mjs';

function makeIdempotencyKey(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const DEFAULT_FILTERS = Object.freeze({
  financialYear: 'all',
  dateFrom: '',
  dateTo: '',
  portfolioId: 'all',
  eventId: 'all',
  supplierId: 'all',
  category: 'all',
  status: 'all',
  settlementMode: 'all',
  reconciliationState: 'all',
  includeDraftsWithdrawn: false,
  search: '',
  granularity: 'claims'
});

const STATUS_OPTIONS = Object.keys(CLAIM_STATUS_META);
const SETTLEMENT_OPTIONS = Object.keys(SETTLEMENT_MODE_META);

export default function ExpensesReports({
  api,
  getIdToken,
  principal = null,
  portfolios = [],
  categories = [],
  initialEventId = '',
  initialData = null
}) {
  const canRead = canViewFilteredReports(principal);
  const canManagePresets = canManageObaPresets(principal);
  const currentFy = useMemo(() => computeCurrentAuFinancialYearClient(), []);

  const [filters, setFilters] = useState(() => ({
    ...DEFAULT_FILTERS,
    financialYear: initialEventId ? 'all' : initialData?.filters?.financialYear || currentFy,
    eventId: initialEventId || initialData?.filters?.eventId || 'all',
    granularity: initialData?.filters?.granularity || 'claims',
    includeDraftsWithdrawn: Boolean(initialData?.filters?.includeDraftsWithdrawn)
  }));
  const [page, setPage] = useState(initialData?.pagination?.page || 1);
  const [pageSize] = useState(initialData?.pagination?.pageSize || 50);

  const [rows, setRows] = useState(Array.isArray(initialData?.rows) ? initialData.rows : []);
  const [summary, setSummary] = useState(initialData?.summary || null);
  const [pagination, setPagination] = useState(
    initialData?.pagination || { page: 1, pageSize: 50, totalRows: 0, totalPages: 1 }
  );
  const [filterOptions, setFilterOptions] = useState(
    initialData?.filterOptions || { financialYears: [], categories: [], suppliers: [], events: [] }
  );
  const [presets, setPresets] = useState(
    Array.isArray(initialData?.presets) ? initialData.presets : []
  );
  const [presetsVersion, setPresetsVersion] = useState(Number(initialData?.presetsVersion ?? 0));
  const [fieldCatalog, setFieldCatalog] = useState(
    Array.isArray(initialData?.fieldCatalog) ? initialData.fieldCatalog : []
  );

  const [selectedPresetId, setSelectedPresetId] = useState('oba_claim_register');
  const [showColumnEditor, setShowColumnEditor] = useState(false);
  const [useCustomColumns, setUseCustomColumns] = useState(false);
  const [draftColumns, setDraftColumns] = useState([]);
  const [presetNameInput, setPresetNameInput] = useState('');
  const [presetDescInput, setPresetDescInput] = useState('');
  const [editingCustomPresetId, setEditingCustomPresetId] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);

  const [loading, setLoading] = useState(!initialData);
  const [exportingFormat, setExportingFormat] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [lastExportMeta, setLastExportMeta] = useState(null);

  const fyOptions = useMemo(() => {
    const set = new Set(buildAuFinancialYearOptions());
    for (const fy of filterOptions.financialYears || []) set.add(fy);
    return [...set].sort().reverse();
  }, [filterOptions.financialYears]);

  const categoryOptions = useMemo(() => {
    const set = new Set(Array.isArray(categories) ? categories : []);
    for (const c of filterOptions.categories || []) set.add(c);
    return [...set].sort((a, b) => a.localeCompare(b, 'en-AU'));
  }, [categories, filterOptions.categories]);

  const matchingPresets = useMemo(
    () => presets.filter((p) => p.granularity === filters.granularity),
    [presets, filters.granularity]
  );

  const activePreset = useMemo(() => {
    return (
      matchingPresets.find((p) => p.id === selectedPresetId) ||
      matchingPresets[0] ||
      presets[0] ||
      null
    );
  }, [matchingPresets, selectedPresetId, presets]);

  const availableFieldsForGranularity = useMemo(
    () =>
      fieldCatalog.filter((f) => f.granularity === 'both' || f.granularity === filters.granularity),
    [fieldCatalog, filters.granularity]
  );

  useEffect(() => {
    if (matchingPresets.length > 0 && !matchingPresets.some((p) => p.id === selectedPresetId)) {
      setSelectedPresetId(matchingPresets[0].id);
      setUseCustomColumns(false);
    }
  }, [matchingPresets, selectedPresetId]);

  const buildQueryParams = useCallback(
    (targetFilters, targetPage) => {
      const params = new URLSearchParams();
      if (targetFilters.financialYear && targetFilters.financialYear !== 'all') {
        params.set('financialYear', targetFilters.financialYear);
      }
      if (targetFilters.dateFrom) params.set('dateFrom', targetFilters.dateFrom);
      if (targetFilters.dateTo) params.set('dateTo', targetFilters.dateTo);
      if (targetFilters.portfolioId && targetFilters.portfolioId !== 'all') {
        params.set('portfolioId', targetFilters.portfolioId);
      }
      if (targetFilters.eventId && targetFilters.eventId !== 'all') {
        params.set('eventId', targetFilters.eventId);
      }
      if (targetFilters.supplierId && targetFilters.supplierId !== 'all') {
        params.set('supplierId', targetFilters.supplierId);
      }
      if (targetFilters.category && targetFilters.category !== 'all') {
        params.set('category', targetFilters.category);
      }
      if (targetFilters.status && targetFilters.status !== 'all') {
        params.set('status', targetFilters.status);
      }
      if (targetFilters.settlementMode && targetFilters.settlementMode !== 'all') {
        params.set('settlementMode', targetFilters.settlementMode);
      }
      if (targetFilters.reconciliationState && targetFilters.reconciliationState !== 'all') {
        params.set('reconciliationState', targetFilters.reconciliationState);
      }
      if (targetFilters.includeDraftsWithdrawn) {
        params.set('includeDraftsWithdrawn', 'true');
      }
      if (targetFilters.search.trim()) {
        params.set('search', targetFilters.search.trim());
      }
      params.set('granularity', targetFilters.granularity);
      params.set('page', String(targetPage));
      params.set('pageSize', String(pageSize));
      return params;
    },
    [pageSize]
  );

  const loadReport = useCallback(
    async (targetFilters = filters, targetPage = page) => {
      if (!canRead) return;
      setLoading(true);
      setError('');
      try {
        const qs = buildQueryParams(targetFilters, targetPage).toString();
        const data = await api(`reports?${qs}`);
        setRows(Array.isArray(data.rows) ? data.rows : []);
        setSummary(data.summary || null);
        setPagination(
          data.pagination || { page: targetPage, pageSize, totalRows: 0, totalPages: 1 }
        );
        if (data.filterOptions) setFilterOptions(data.filterOptions);
        if (Array.isArray(data.presets)) setPresets(data.presets);
        if (data.presetsVersion !== undefined) setPresetsVersion(Number(data.presetsVersion));
        if (Array.isArray(data.fieldCatalog)) setFieldCatalog(data.fieldCatalog);
      } catch (err) {
        setError(err?.message || 'Could not load filtered operational report.');
      } finally {
        setLoading(false);
      }
    },
    [api, canRead, buildQueryParams, filters, page, pageSize]
  );

  useEffect(() => {
    if (!initialData && canRead) {
      loadReport(filters, page);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialData, canRead]);

  function updateFilter(patch, resetPage = true) {
    const next = { ...filters, ...patch };
    const nextPage = resetPage ? 1 : page;
    setFilters(next);
    setPage(nextPage);
    if (patch.granularity && patch.granularity !== filters.granularity) {
      setUseCustomColumns(false);
      setShowColumnEditor(false);
    }
    loadReport(next, nextPage);
  }

  function handleSearchSubmit(e) {
    e.preventDefault();
    setPage(1);
    loadReport(filters, 1);
  }

  function handleResetFilters() {
    const reset = { ...DEFAULT_FILTERS, financialYear: currentFy };
    setFilters(reset);
    setPage(1);
    setUseCustomColumns(false);
    setNotice('');
    loadReport(reset, 1);
  }

  function openColumnEditor() {
    const baseCols =
      useCustomColumns && draftColumns.length > 0
        ? draftColumns
        : (activePreset?.columns || []).map((c) => ({ key: c.key, header: c.header }));
    setDraftColumns(baseCols);
    if (activePreset && !activePreset.builtIn) {
      setEditingCustomPresetId(activePreset.id);
      setPresetNameInput(activePreset.name);
      setPresetDescInput(activePreset.description || '');
    } else {
      setEditingCustomPresetId('');
      setPresetNameInput('');
      setPresetDescInput('');
    }
    setShowColumnEditor((v) => !v);
  }

  function toggleDraftColumn(field) {
    setDraftColumns((prev) => {
      const exists = prev.some((c) => c.key === field.key);
      if (exists) {
        if (prev.length <= 1) return prev;
        return prev.filter((c) => c.key !== field.key);
      }
      return [...prev, { key: field.key, header: field.defaultHeader }];
    });
    setUseCustomColumns(true);
  }

  function moveDraftColumn(idx, delta) {
    setDraftColumns((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
    setUseCustomColumns(true);
  }

  function renameDraftColumn(key, header) {
    setDraftColumns((prev) => prev.map((c) => (c.key === key ? { ...c, header } : c)));
    setUseCustomColumns(true);
  }

  async function handleSaveCustomPreset(e) {
    e.preventDefault();
    if (!canManagePresets) return;
    if (!presetNameInput.trim()) {
      setError('Enter a name for the custom OBA preset.');
      return;
    }
    if (draftColumns.length === 0) {
      setError('Select at least one column for the OBA preset.');
      return;
    }
    setSavingPreset(true);
    setError('');
    setNotice('');
    try {
      const data = await api('reports/presets', {
        method: 'POST',
        body: JSON.stringify({
          presetId: editingCustomPresetId || null,
          name: presetNameInput.trim(),
          description: presetDescInput.trim(),
          granularity: filters.granularity,
          columns: draftColumns,
          expectedVersion: presetsVersion,
          idempotencyKey: makeIdempotencyKey('oba-preset-save')
        })
      });
      if (Array.isArray(data.presets)) setPresets(data.presets);
      if (data.version !== undefined) setPresetsVersion(Number(data.version));
      if (data.preset?.id) {
        setSelectedPresetId(data.preset.id);
        setEditingCustomPresetId(data.preset.id);
      }
      setUseCustomColumns(false);
      setNotice(
        editingCustomPresetId
          ? `Updated custom OBA preset "${data.preset?.name || presetNameInput.trim()}".`
          : `Saved custom OBA preset "${data.preset?.name || presetNameInput.trim()}".`
      );
    } catch (err) {
      setError(err?.message || 'Could not save custom OBA preset.');
    } finally {
      setSavingPreset(false);
    }
  }

  async function handleArchivePreset(preset) {
    if (!canManagePresets || !preset || preset.builtIn) return;
    setSavingPreset(true);
    setError('');
    setNotice('');
    try {
      const data = await api(`reports/presets/${encodeURIComponent(preset.id)}/archive`, {
        method: 'POST',
        body: JSON.stringify({
          expectedVersion: presetsVersion,
          idempotencyKey: makeIdempotencyKey('oba-preset-arch')
        })
      });
      if (Array.isArray(data.presets)) setPresets(data.presets);
      if (data.version !== undefined) setPresetsVersion(Number(data.version));
      setEditingCustomPresetId('');
      setUseCustomColumns(false);
      setNotice(`Archived custom OBA preset "${preset.name}".`);
    } catch (err) {
      setError(err?.message || 'Could not archive custom OBA preset.');
    } finally {
      setSavingPreset(false);
    }
  }

  async function handleExport(format) {
    if (exportingFormat) return;
    setExportingFormat(format);
    setError('');
    setNotice('');
    try {
      const exportFilters = {
        financialYear: filters.financialYear === 'all' ? null : filters.financialYear,
        dateFrom: filters.dateFrom || null,
        dateTo: filters.dateTo || null,
        portfolioId: filters.portfolioId === 'all' ? null : filters.portfolioId,
        eventId: filters.eventId === 'all' ? null : filters.eventId,
        supplierId: filters.supplierId === 'all' ? null : filters.supplierId,
        category: filters.category === 'all' ? null : filters.category,
        status: filters.status === 'all' ? null : filters.status,
        settlementMode: filters.settlementMode === 'all' ? null : filters.settlementMode,
        reconciliationState:
          filters.reconciliationState === 'all' ? null : filters.reconciliationState,
        includeDraftsWithdrawn: filters.includeDraftsWithdrawn,
        search: filters.search.trim(),
        granularity: filters.granularity
      };

      const res = await requestExpensesReportExport({
        getIdToken,
        format,
        filters: exportFilters,
        presetId: format === 'pdf' ? null : activePreset?.id || null,
        columnsOverride:
          format !== 'pdf' && useCustomColumns && draftColumns.length > 0 ? draftColumns : null,
        idempotencyKey: makeIdempotencyKey(`rpt-${format}`)
      });

      triggerBlobDownload({ blob: res.blob, fileName: res.fileName });
      setLastExportMeta({
        reportId: res.reportId,
        format: res.format.toUpperCase(),
        fileName: res.fileName,
        rowCount: res.rowCount,
        sha256: res.sha256
      });
      setNotice(
        `Downloaded ${res.format.toUpperCase()} report (${res.rowCount} rows) — logged in immutable financeAudit.`
      );
    } catch (err) {
      setError(err?.message || `Could not export ${format.toUpperCase()} report.`);
    } finally {
      setExportingFormat('');
    }
  }

  if (!canRead) {
    return (
      <div className="expenses-panel" role="tabpanel">
        <div className="expenses-panel-head">
          <div>
            <h2>Filtered Reports &amp; OBA Exports</h2>
            <p>
              Operational expense reporting requires the <code>reports.read_filtered</code>{' '}
              capability (Treasurer, President, Secretary, or Auditor).
            </p>
          </div>
        </div>
        <div className="expenses-alert" role="alert">
          <span>
            Your current Expenses role does not include operational report access. Super Admins
            without an Office Bearer role can inspect audit logs under{' '}
            <strong>Settings &rarr; Roles &amp; Audit</strong>.
          </span>
        </div>
      </div>
    );
  }

  const isLineMode = filters.granularity === 'line_items';

  return (
    <div className="expenses-panel" role="tabpanel" aria-label="Filtered Reports and OBA Exports">
      <div className="expenses-panel-head">
        <div>
          <h2>
            <FileBarChart2
              size={18}
              aria-hidden="true"
              style={{ verticalAlign: '-3px', marginRight: '8px' }}
            />
            Filtered Operational Reports &amp; OBA Exports
          </h2>
          <p>
            Multi-dimensional operational reporting with full-dataset server vector PDFs and
            configurable OBA CSV/XLSX exports. OBA remains MWA&rsquo;s authoritative statutory
            accounting ledger; bank numbers are always masked.
          </p>
        </div>
        <div className="expenses-actions">
          <span className={`expenses-badge ${canManagePresets ? 'is-active' : 'is-inactive'}`}>
            {canManagePresets ? 'Treasurer · Preset Manager' : 'Read-Only Report & Export Access'}
          </span>
          <button
            type="button"
            className="btn ghost"
            onClick={() => loadReport(filters, page)}
            disabled={loading}
          >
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

      {/* Multi-Dimensional Filter Bar */}
      <form className="expenses-reports-filters" onSubmit={handleSearchSubmit}>
        <div className="expenses-reports-filters-head">
          <strong>
            <Filter
              size={14}
              aria-hidden="true"
              style={{ verticalAlign: '-2px', marginRight: 6 }}
            />
            Report Filters &amp; Granularity
          </strong>
          <div className="expenses-subtabs" style={{ marginBottom: 0 }}>
            <button
              type="button"
              aria-pressed={!isLineMode}
              onClick={() => updateFilter({ granularity: 'claims' })}
            >
              Claim Level
            </button>
            <button
              type="button"
              aria-pressed={isLineMode}
              onClick={() => updateFilter({ granularity: 'line_items' })}
            >
              Line-Item Breakdown
            </button>
          </div>
        </div>

        <div className="expenses-reports-filter-grid">
          <label className="expenses-field">
            <span>Financial Year (AU)</span>
            <select
              value={filters.financialYear}
              onChange={(e) => updateFilter({ financialYear: e.target.value })}
            >
              <option value="all">All Financial Years</option>
              {fyOptions.map((fy) => (
                <option key={fy} value={fy}>
                  {fy}
                </option>
              ))}
            </select>
          </label>

          <label className="expenses-field">
            <span>Incurred From</span>
            <input
              type="date"
              value={filters.dateFrom}
              onChange={(e) => updateFilter({ dateFrom: e.target.value })}
            />
          </label>

          <label className="expenses-field">
            <span>Incurred To</span>
            <input
              type="date"
              value={filters.dateTo}
              onChange={(e) => updateFilter({ dateTo: e.target.value })}
            />
          </label>

          <label className="expenses-field">
            <span>Portfolio</span>
            <select
              value={filters.portfolioId}
              onChange={(e) => updateFilter({ portfolioId: e.target.value })}
            >
              <option value="all">All Portfolios</option>
              {portfolios.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name || p.id}
                </option>
              ))}
            </select>
          </label>

          <label className="expenses-field">
            <span>Calendar Event</span>
            <select
              value={filters.eventId}
              onChange={(e) => updateFilter({ eventId: e.target.value })}
            >
              <option value="all">All Events</option>
              <option value="__none__">Non-Event Operational Claims</option>
              {(filterOptions.events || []).map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.title || ev.id}
                </option>
              ))}
            </select>
          </label>

          <label className="expenses-field">
            <span>Supplier</span>
            <select
              value={filters.supplierId}
              onChange={(e) => updateFilter({ supplierId: e.target.value })}
            >
              <option value="all">All Suppliers</option>
              {(filterOptions.suppliers || []).map((sup) => (
                <option key={sup.id} value={sup.id}>
                  {sup.name}
                  {sup.abn ? ` (ABN ${sup.abn})` : ''}
                </option>
              ))}
            </select>
          </label>

          <label className="expenses-field">
            <span>Category</span>
            <select
              value={filters.category}
              onChange={(e) => updateFilter({ category: e.target.value })}
            >
              <option value="all">All Categories</option>
              {categoryOptions.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </label>

          <label className="expenses-field">
            <span>Claim Status</span>
            <select
              value={filters.status}
              onChange={(e) => updateFilter({ status: e.target.value })}
            >
              <option value="all">All Operational Statuses</option>
              {STATUS_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  {CLAIM_STATUS_META[st]?.label || st}
                </option>
              ))}
            </select>
          </label>

          <label className="expenses-field">
            <span>Settlement Mode</span>
            <select
              value={filters.settlementMode}
              onChange={(e) => updateFilter({ settlementMode: e.target.value })}
            >
              <option value="all">All Settlement Modes</option>
              {SETTLEMENT_OPTIONS.map((mode) => (
                <option key={mode} value={mode}>
                  {SETTLEMENT_MODE_META[mode]?.short || SETTLEMENT_MODE_META[mode]?.label || mode}
                </option>
              ))}
            </select>
          </label>

          <label className="expenses-field">
            <span>Reconciliation State</span>
            <select
              value={filters.reconciliationState}
              onChange={(e) => updateFilter({ reconciliationState: e.target.value })}
            >
              {REPORT_RECONCILIATION_FILTERS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="expenses-field expenses-reports-search">
            <span>Search (Claim #, Invoice, Supplier, Description)</span>
            <input
              type="search"
              placeholder="e.g. EXP-FY2026, Catering, INV-104…"
              value={filters.search}
              onChange={(e) => setFilters((prev) => ({ ...prev, search: e.target.value }))}
            />
          </label>
        </div>

        <div className="expenses-reports-filter-foot">
          <label className="expenses-checkbox-inline">
            <input
              type="checkbox"
              checked={filters.includeDraftsWithdrawn}
              onChange={(e) => updateFilter({ includeDraftsWithdrawn: e.target.checked })}
            />
            <span>Include draft &amp; withdrawn claims</span>
          </label>
          <div className="expenses-actions">
            <button type="submit" className="btn">
              Apply Search
            </button>
            <button type="button" className="btn ghost" onClick={handleResetFilters}>
              <RotateCcw size={14} aria-hidden="true" /> Reset Filters
            </button>
          </div>
        </div>
      </form>

      {/* Executive KPI Summary Strip */}
      <div className="expenses-kpi-grid" aria-label="Filtered Report Totals">
        <article className="expenses-kpi-card">
          <span>{isLineMode ? 'Matched Line Items' : 'Matched Claims'}</span>
          <strong>{isLineMode ? (summary?.lineItemCount ?? 0) : (summary?.claimCount ?? 0)}</strong>
          <small>
            {isLineMode
              ? `Across ${summary?.claimCount ?? 0} claims`
              : `${summary?.lineItemCount ?? 0} line items`}
          </small>
        </article>
        <article className="expenses-kpi-card">
          <span>Total Amount</span>
          <strong>{formatAudCents(summary?.totalAmountCents ?? 0)}</strong>
          <small>Net ex-GST: {formatAudCents(summary?.totalNetExGstCents ?? 0)}</small>
        </article>
        <article className="expenses-kpi-card">
          <span>Total GST</span>
          <strong>{formatAudCents(summary?.totalGstCents ?? 0)}</strong>
          <small>Integer-cents ATO rollup</small>
        </article>
        <article className="expenses-kpi-card">
          <span>Paid to Date</span>
          <strong>{formatAudCents(summary?.totalPaidCents ?? 0)}</strong>
          <small>Outstanding: {formatAudCents(summary?.totalOutstandingCents ?? 0)}</small>
        </article>
        <article className="expenses-kpi-card">
          <span>Bank Reconciled</span>
          <strong>{formatAudCents(summary?.totalReconciledCents ?? 0)}</strong>
          <small>Matched to CBA debits</small>
        </article>
      </div>

      {/* OBA Mapping Preset & Export Actions Bar */}
      <div className="expenses-reports-export-bar">
        <div className="expenses-reports-preset-select">
          <label className="expenses-field" style={{ margin: 0 }}>
            <span>OBA CSV / XLSX Column Preset ({isLineMode ? 'Line Items' : 'Claims'})</span>
            <select
              value={activePreset?.id || ''}
              onChange={(e) => {
                setSelectedPresetId(e.target.value);
                setUseCustomColumns(false);
                setShowColumnEditor(false);
              }}
            >
              {matchingPresets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.builtIn ? ' (Built-in)' : ' (Custom)'}
                </option>
              ))}
            </select>
          </label>
          {activePreset?.description && (
            <small className="expenses-muted-line">
              {activePreset.description}
              {useCustomColumns ? ' — Using ad-hoc column overrides for next CSV/XLSX export.' : ''}
            </small>
          )}
        </div>

        <div className="expenses-actions">
          <button
            type="button"
            className="btn ghost"
            onClick={openColumnEditor}
            aria-expanded={showColumnEditor}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />{' '}
            {canManagePresets ? 'Customise / Manage OBA Presets' : 'Customise Columns'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={Boolean(exportingFormat)}
            onClick={() => handleExport('pdf')}
          >
            <FileText size={15} aria-hidden="true" />{' '}
            {exportingFormat === 'pdf' ? 'Generating PDF…' : 'Download Vector PDF'}
          </button>
          <button
            type="button"
            className="btn ghost"
            disabled={Boolean(exportingFormat)}
            onClick={() => handleExport('csv')}
          >
            <Download size={15} aria-hidden="true" />{' '}
            {exportingFormat === 'csv' ? 'Exporting CSV…' : 'Export OBA CSV'}
          </button>
          <button
            type="button"
            className="btn ghost"
            disabled={Boolean(exportingFormat)}
            onClick={() => handleExport('xlsx')}
          >
            <FileSpreadsheet size={15} aria-hidden="true" />{' '}
            {exportingFormat === 'xlsx' ? 'Exporting XLSX…' : 'Export OBA XLSX'}
          </button>
        </div>
      </div>

      {lastExportMeta && (
        <div className="expenses-muted-banner" role="status">
          <span>
            Last export: <strong>{lastExportMeta.fileName}</strong> ({lastExportMeta.format},{' '}
            {lastExportMeta.rowCount} rows) · Ref <code>{lastExportMeta.reportId}</code> · SHA-256{' '}
            <code>{lastExportMeta.sha256.slice(0, 12)}…</code>
          </span>
        </div>
      )}

      {/* Configurable Column Mapping & Saved Preset Editor */}
      {showColumnEditor && (
        <div className="expenses-reports-preset-editor">
          <div className="expenses-panel-head" style={{ marginBottom: 10 }}>
            <div>
              <h3>OBA Export Column Mapping ({isLineMode ? 'Line-Item' : 'Claim'} Mode)</h3>
              <p>
                Choose columns, reorder them, or rename column headers to match MWA&rsquo;s OBA
                spreadsheet template. Bank numbers remain strictly masked.
              </p>
            </div>
            {canManagePresets && activePreset && !activePreset.builtIn && (
              <button
                type="button"
                className="btn ghost"
                disabled={savingPreset}
                onClick={() => handleArchivePreset(activePreset)}
              >
                <Archive size={14} aria-hidden="true" /> Archive Preset
              </button>
            )}
          </div>

          <div className="expenses-reports-columns-split">
            <div>
              <strong className="expenses-section-label">Available Fields</strong>
              <div className="expenses-column-picker-list">
                {availableFieldsForGranularity.map((field) => {
                  const checked = draftColumns.some((c) => c.key === field.key);
                  return (
                    <label key={field.key} className="expenses-checkbox-inline">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleDraftColumn(field)}
                      />
                      <span>{field.defaultHeader}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <strong className="expenses-section-label">
                Selected Export Order &amp; OBA Headers ({draftColumns.length})
              </strong>
              <div className="expenses-column-order-list">
                {draftColumns.map((col, idx) => (
                  <div key={col.key} className="expenses-column-order-row">
                    <code>{col.key}</code>
                    <input
                      type="text"
                      value={col.header}
                      aria-label={`Column header for ${col.key}`}
                      onChange={(e) => renameDraftColumn(col.key, e.target.value)}
                    />
                    <div className="expenses-actions" style={{ gap: 4 }}>
                      <button
                        type="button"
                        className="btn ghost"
                        disabled={idx === 0}
                        aria-label={`Move ${col.key} up`}
                        onClick={() => moveDraftColumn(idx, -1)}
                      >
                        <ArrowUp size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        disabled={idx === draftColumns.length - 1}
                        aria-label={`Move ${col.key} down`}
                        onClick={() => moveDraftColumn(idx, 1)}
                      >
                        <ArrowDown size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {canManagePresets && (
            <form className="expenses-reports-save-preset" onSubmit={handleSaveCustomPreset}>
              <label className="expenses-field">
                <span>Save as Shared OBA Preset Name</span>
                <input
                  type="text"
                  maxLength={80}
                  placeholder="e.g. MWA Monthly OBA Cashbook"
                  value={presetNameInput}
                  onChange={(e) => setPresetNameInput(e.target.value)}
                />
              </label>
              <label className="expenses-field">
                <span>Notes / Description (optional)</span>
                <input
                  type="text"
                  maxLength={240}
                  placeholder="Custom OBA column order for monthly manual entry"
                  value={presetDescInput}
                  onChange={(e) => setPresetDescInput(e.target.value)}
                />
              </label>
              <div className="expenses-actions" style={{ alignSelf: 'end' }}>
                {editingCustomPresetId && (
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => {
                      setEditingCustomPresetId('');
                      setPresetNameInput('');
                      setPresetDescInput('');
                    }}
                  >
                    Save as New Copy
                  </button>
                )}
                <button type="submit" className="btn" disabled={savingPreset}>
                  <Save size={14} aria-hidden="true" />{' '}
                  {savingPreset
                    ? 'Saving…'
                    : editingCustomPresetId
                      ? 'Update Preset'
                      : 'Save Custom Preset'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Breakdown Cards: By Category, By Portfolio, By Status */}
      {summary && (
        <div className="expenses-reports-breakdowns">
          <section className="expenses-breakdown-card">
            <h3>By Category (Line Items)</h3>
            {(summary.byCategory || []).length === 0 ? (
              <p className="expenses-muted-line">No matching categories.</p>
            ) : (
              <ul>
                {summary.byCategory.slice(0, 8).map((item) => (
                  <li key={item.id}>
                    <span>
                      {item.label} <small>({item.lineCount})</small>
                    </span>
                    <strong>{formatAudCents(item.amountCents)}</strong>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="expenses-breakdown-card">
            <h3>By Portfolio</h3>
            {(summary.byPortfolio || []).length === 0 ? (
              <p className="expenses-muted-line">No matching portfolios.</p>
            ) : (
              <ul>
                {summary.byPortfolio.slice(0, 8).map((item) => (
                  <li key={item.id}>
                    <span>
                      {item.label} <small>({item.claimCount})</small>
                    </span>
                    <strong>{formatAudCents(item.amountCents)}</strong>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="expenses-breakdown-card">
            <h3>By Status &amp; Reconciliation</h3>
            {(summary.byStatus || []).length === 0 ? (
              <p className="expenses-muted-line">No matching claims.</p>
            ) : (
              <ul>
                {summary.byStatus.slice(0, 8).map((item) => (
                  <li key={item.id}>
                    <span>
                      {item.label} <small>({item.claimCount})</small>
                    </span>
                    <strong>{formatAudCents(item.amountCents)}</strong>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* Paginated Preview Table */}
      {loading ? (
        <div className="expenses-empty" role="status">
          Loading filtered operational report…
        </div>
      ) : rows.length === 0 ? (
        <div className="expenses-empty">
          No expense records match the active filter criteria. Adjust your filters or enable{' '}
          <strong>Include draft &amp; withdrawn claims</strong>.
        </div>
      ) : (
        <>
          <div className="expenses-table-wrap">
            <table className="expenses-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Claim #</th>
                  <th>Portfolio / Event</th>
                  {isLineMode && <th>Category</th>}
                  <th>Supplier / Payee</th>
                  <th>Description</th>
                  <th>Status</th>
                  <th>Reconciliation</th>
                  <th style={{ textAlign: 'right' }}>GST</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                  {!isLineMode && <th style={{ textAlign: 'right' }}>Paid</th>}
                  <th>Payee Bank (Masked)</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const statusTone = CLAIM_STATUS_META[row.status]?.tone || 'inactive';
                  const reconTone =
                    REPORT_RECONCILIATION_META[row.reconciliationState]?.tone || 'inactive';
                  return (
                    <tr key={row.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>{row.incurredDate || '—'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <strong>{row.claimNumber}</strong>
                        {isLineMode && (
                          <div className="expenses-muted-line">Line #{row.lineItemIndex}</div>
                        )}
                      </td>
                      <td>
                        <div>{row.portfolioName}</div>
                        {row.eventTitle && (
                          <div className="expenses-muted-line">{row.eventTitle}</div>
                        )}
                      </td>
                      {isLineMode && <td>{row.category}</td>}
                      <td>
                        <div>{row.supplierName || row.claimantName || '—'}</div>
                        {row.supplierAbn && (
                          <div className="expenses-muted-line">ABN {row.supplierAbn}</div>
                        )}
                      </td>
                      <td>
                        <div>{row.description || '—'}</div>
                        {!isLineMode && row.category && (
                          <div className="expenses-muted-line">{row.category}</div>
                        )}
                      </td>
                      <td>
                        <span className={`expenses-badge is-${statusTone}`}>{row.statusLabel}</span>
                      </td>
                      <td>
                        <span className={`expenses-badge is-${reconTone}`}>
                          {row.reconciliationStateLabel}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                        {formatAudCents(row.gstCents)}
                      </td>
                      <td
                        style={{
                          textAlign: 'right',
                          fontWeight: 600,
                          fontVariantNumeric: 'tabular-nums'
                        }}
                      >
                        {formatAudCents(row.amountCents)}
                      </td>
                      {!isLineMode && (
                        <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          {formatAudCents(row.paidAmountCents)}
                        </td>
                      )}
                      <td style={{ fontSize: '12.5px', color: 'var(--muted)' }}>
                        {row.payeeBankMasked}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="expenses-reports-pagination">
            <span>
              Showing page <strong>{pagination.page}</strong> of{' '}
              <strong>{pagination.totalPages}</strong> ({pagination.totalRows} total{' '}
              {isLineMode ? 'line items' : 'claims'} — exports include the full filtered dataset)
            </span>
            <div className="expenses-actions">
              <button
                type="button"
                className="btn ghost"
                disabled={pagination.page <= 1 || loading}
                onClick={() => {
                  const prevPage = Math.max(1, pagination.page - 1);
                  setPage(prevPage);
                  loadReport(filters, prevPage);
                }}
              >
                <ChevronLeft size={14} aria-hidden="true" /> Previous
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={pagination.page >= pagination.totalPages || loading}
                onClick={() => {
                  const nextPage = Math.min(pagination.totalPages, pagination.page + 1);
                  setPage(nextPage);
                  loadReport(filters, nextPage);
                }}
              >
                Next <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
