import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Ban,
  Building2,
  CheckCircle2,
  Eye,
  FileSpreadsheet,
  History,
  Landmark,
  Link2,
  Link2Off,
  Lock,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  ShieldCheck,
  Sparkles,
  Split,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import {
  BANK_IMPORT_STATUS_META,
  BANK_PRESET_META,
  BANK_RECONCILIATION_STATUS_META,
  BANK_RECONCILIATION_SUBVIEWS,
  RECONCILIATION_EXCLUSION_CATEGORIES,
  RECONCILIATION_QUEUE_BUCKETS,
  canManageBankReconciliation,
  centsToInputString,
  formatActivityActionLabel,
  formatAudCents,
  formatFileBytes,
  formatSydneyDateTime,
  parseAudDollarsToCents
} from './expenses-model.mjs';
import ExpensesHealthBanner from './ExpensesHealthBanner.jsx';

const MAX_STATEMENT_BYTES = 2 * 1024 * 1024;

const DEFAULT_CUSTOM_MAPPING = Object.freeze({
  hasHeaderRow: true,
  skipTopRows: 0,
  dateColumn: '',
  dateFormat: 'auto',
  amountMode: 'signed',
  amountColumn: '',
  directionColumn: '',
  debitColumn: '',
  creditColumn: '',
  narrativeColumn: '',
  secondaryNarrativeColumn: '',
  balanceColumn: ''
});

function createClientIdempotencyKey(prefix) {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`.slice(0, 120);
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export default function ExpensesBankReconciliation({
  api,
  principal,
  initialWorkspace = null,
  initialTransactions = null,
  initialQueue = null,
  initialSubView = null,
  onBankRegisterChanged = null,
  onNavigateTab = null
}) {
  const canManage = canManageBankReconciliation(principal);
  const canAudit = Boolean(principal?.capabilities?.includes('audit.read'));
  const canSeeApprovals = Boolean(
    principal?.capabilities?.some((c) =>
      ['claims.review_portfolio', 'claims.approve', 'claims.read_all'].includes(c)
    )
  );
  const canSeeSettings = Boolean(
    principal?.capabilities?.some((c) =>
      ['roles.manage', 'settings.manage', 'audit.read', 'backups.export'].includes(c)
    )
  );

  const [subView, setSubView] = useState(() => {
    if (initialSubView) return initialSubView;
    if (
      initialWorkspace &&
      (initialWorkspace.kpis?.activeTransactionCount ?? 0) === 0 &&
      canManage
    ) {
      return 'upload_wizard';
    }
    return 'reconciliation_queue';
  });
  const [hasAutoRoutedEmpty, setHasAutoRoutedEmpty] = useState(Boolean(initialSubView));

  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [queueData, setQueueData] = useState(initialQueue);
  const [queueBucket, setQueueBucket] = useState('suggested');
  const [transactions, setTransactions] = useState(() =>
    Array.isArray(initialTransactions) ? initialTransactions : []
  );
  const [totalMatchedCount, setTotalMatchedCount] = useState(() =>
    Array.isArray(initialTransactions) ? initialTransactions.length : 0
  );
  const [auditItems, setAuditItems] = useState([]);
  const [loading, setLoading] = useState(!initialWorkspace && !initialQueue);
  const [txLoading, setTxLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // VS-12 Reconciliation Queue action state
  const [confirmBusyKey, setConfirmBusyKey] = useState('');
  const [manualMatchTxId, setManualMatchTxId] = useState('');
  const [manualSearch, setManualSearch] = useState('');
  const [excludingTx, setExcludingTx] = useState(null);
  const [excludeCategory, setExcludeCategory] = useState('bank_fee');
  const [excludeReason, setExcludeReason] = useState('');
  const [excludeError, setExcludeError] = useState('');
  const [excludeBusy, setExcludeBusy] = useState(false);
  const [unlinkingTx, setUnlinkingTx] = useState(null);
  const [unlinkTarget, setUnlinkTarget] = useState(null); // { allocationId?, adjustmentId?, label } | null
  const [unlinkReason, setUnlinkReason] = useState('');
  const [unlinkError, setUnlinkError] = useState('');
  const [unlinkBusy, setUnlinkBusy] = useState(false);
  const [restoringTx, setRestoringTx] = useState(null);
  const [restoreReason, setRestoreReason] = useState('');
  const [restoreError, setRestoreError] = useState('');
  const [restoreBusy, setRestoreBusy] = useState(false);

  // VS-13 Split / Grouped Allocation Drawer state
  const [splitTx, setSplitTx] = useState(null);
  const [splitClaimRows, setSplitClaimRows] = useState([]);
  const [splitAdjRows, setSplitAdjRows] = useState([]);
  const [splitPickerSearch, setSplitPickerSearch] = useState('');
  const [splitNote, setSplitNote] = useState('');
  const [splitError, setSplitError] = useState('');
  const [splitBusy, setSplitBusy] = useState(false);

  // Bank Register filter state
  const [accountFilter, setAccountFilter] = useState('');
  const [directionFilter, setDirectionFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [fyFilter, setFyFilter] = useState('');
  const [importFilterId, setImportFilterId] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Upload Wizard state
  const fileInputRef = useRef(null);
  const [dragOver, setDragOver] = useState(false);
  const [selectedAccountId, setSelectedAccountId] = useState('cba-operating');
  const [selectedPreset, setSelectedPreset] = useState('cba_netbank_csv');
  const [selectedWorksheet, setSelectedWorksheet] = useState('');
  const [selectedFileMeta, setSelectedFileMeta] = useState(null); // { name, size, base64 }
  const [customMapping, setCustomMapping] = useState({ ...DEFAULT_CUSTOM_MAPPING });
  const [saveCustomToAccount, setSaveCustomToAccount] = useState(true);
  const [importNote, setImportNote] = useState('');
  const [previewResult, setPreviewResult] = useState(null);
  const [previewRowFilter, setPreviewRowFilter] = useState('all'); // 'all' | 'new' | 'duplicates'
  const [previewBusy, setPreviewBusy] = useState(false);
  const [commitBusy, setCommitBusy] = useState(false);
  const [wizardError, setWizardError] = useState('');

  // Bank Account configuration drawer state
  const [accountDrawerOpen, setAccountDrawerOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState(null);
  const [acctLabel, setAcctLabel] = useState('');
  const [acctIdInput, setAcctIdInput] = useState('');
  const [acctInstitution, setAcctInstitution] = useState('CBA');
  const [acctMaskedSuffix, setAcctMaskedSuffix] = useState('');
  const [acctDefaultPreset, setAcctDefaultPreset] = useState('cba_netbank_csv');
  const [acctStatus, setAcctStatus] = useState('active');
  const [acctError, setAcctError] = useState('');
  const [acctSaving, setAcctSaving] = useState(false);

  // Void Import modal state
  const [voidingImport, setVoidingImport] = useState(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);

  const accounts = useMemo(
    () =>
      Array.isArray(workspace?.accounts) && workspace.accounts.length > 0
        ? workspace.accounts
        : [
            {
              id: 'cba-operating',
              label: 'MWA CBA Operating Account',
              institution: 'CBA',
              maskedSuffix: null,
              defaultPreset: 'cba_netbank_csv',
              status: 'active',
              customMapping: null
            }
          ],
    [workspace]
  );

  const activeAccounts = useMemo(() => accounts.filter((a) => a.status !== 'archived'), [accounts]);

  const currentWizardAccount = useMemo(
    () => activeAccounts.find((a) => a.id === selectedAccountId) || activeAccounts[0] || null,
    [activeAccounts, selectedAccountId]
  );

  const loadWorkspaceAndRegister = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setLoading(true);
      setTxLoading(true);
      setError('');
      try {
        const txParams = new URLSearchParams();
        if (accountFilter) txParams.set('bankAccountId', accountFilter);
        if (directionFilter) txParams.set('direction', directionFilter);
        if (statusFilter) txParams.set('reconciliationStatus', statusFilter);
        if (fyFilter) txParams.set('financialYear', fyFilter);
        if (importFilterId) txParams.set('bankImportId', importFilterId);
        if (statusFilter === 'reversed') txParams.set('includeVoided', 'true');
        if (searchQuery.trim()) txParams.set('search', searchQuery.trim());
        txParams.set('limit', '250');

        const impParams = new URLSearchParams();
        if (accountFilter) impParams.set('bankAccountId', accountFilter);

        const queueParams = new URLSearchParams();
        if (accountFilter) queueParams.set('bankAccountId', accountFilter);
        if (fyFilter) queueParams.set('financialYear', fyFilter);
        if (searchQuery.trim()) queueParams.set('search', searchQuery.trim());
        queueParams.set('limit', '200');

        const requests = [
          api(`bank-imports${impParams.toString() ? '?' + impParams.toString() : ''}`),
          api(`bank-transactions?${txParams.toString()}`),
          api(`reconciliation/queue?${queueParams.toString()}`)
        ];
        if (canAudit) {
          requests.push(api('audit?entityType=bankImports&limit=15').catch(() => ({ items: [] })));
        }

        const [impRes, txRes, queueRes, auditRes] = await Promise.all(requests);
        setWorkspace(impRes || null);
        setTransactions(Array.isArray(txRes?.items) ? txRes.items : []);
        setTotalMatchedCount(Number(txRes?.totalMatchedCount ?? txRes?.items?.length ?? 0));
        setQueueData(queueRes || null);
        if (canAudit) {
          setAuditItems(Array.isArray(auditRes?.items) ? auditRes.items : []);
        }

        if (
          !hasAutoRoutedEmpty &&
          canManage &&
          Number(impRes?.kpis?.activeTransactionCount ?? 0) === 0 &&
          !accountFilter &&
          !statusFilter &&
          !directionFilter &&
          !searchQuery
        ) {
          setSubView('upload_wizard');
          setHasAutoRoutedEmpty(true);
        } else if (!hasAutoRoutedEmpty) {
          setHasAutoRoutedEmpty(true);
        }
      } catch (err) {
        setError(err?.message || 'Could not load Bank Reconciliation workspace.');
      } finally {
        setLoading(false);
        setTxLoading(false);
      }
    },
    [
      api,
      accountFilter,
      directionFilter,
      statusFilter,
      fyFilter,
      importFilterId,
      searchQuery,
      canAudit,
      canManage,
      hasAutoRoutedEmpty
    ]
  );

  useEffect(() => {
    loadWorkspaceAndRegister();
  }, [loadWorkspaceAndRegister]);

  // Keep wizard account & default preset synced when accounts load
  useEffect(() => {
    if (!activeAccounts.length) return;
    if (!activeAccounts.some((a) => a.id === selectedAccountId)) {
      const first = activeAccounts[0];
      setSelectedAccountId(first.id);
      setSelectedPreset(first.defaultPreset || 'cba_netbank_csv');
      if (first.customMapping) {
        setCustomMapping({ ...DEFAULT_CUSTOM_MAPPING, ...first.customMapping });
      }
    }
  }, [activeAccounts, selectedAccountId]);

  const distinctFinancialYears = useMemo(() => {
    const set = new Set();
    for (const tx of transactions) {
      if (tx.financialYear) set.add(tx.financialYear);
    }
    for (const imp of workspace?.imports || []) {
      if (imp.financialYear) set.add(imp.financialYear);
    }
    return [...set].sort().reverse();
  }, [transactions, workspace]);

  function handleSelectWizardAccount(nextAccountId) {
    setSelectedAccountId(nextAccountId);
    setPreviewResult(null);
    setWizardError('');
    const acct = activeAccounts.find((a) => a.id === nextAccountId);
    if (acct) {
      setSelectedPreset(acct.defaultPreset || 'cba_netbank_csv');
      setCustomMapping(
        acct.customMapping
          ? { ...DEFAULT_CUSTOM_MAPPING, ...acct.customMapping }
          : { ...DEFAULT_CUSTOM_MAPPING }
      );
    }
  }

  function handleSelectPreset(nextPreset) {
    setSelectedPreset(nextPreset);
    setPreviewResult(null);
    setWizardError('');
    if (nextPreset === 'custom' && currentWizardAccount?.customMapping) {
      setCustomMapping({ ...DEFAULT_CUSTOM_MAPPING, ...currentWizardAccount.customMapping });
    }
  }

  async function ingestSelectedFile(file) {
    setWizardError('');
    setPreviewResult(null);
    setSelectedWorksheet('');
    if (!file) return;

    const lower = String(file.name || '').toLowerCase();
    if (!lower.endsWith('.csv') && !lower.endsWith('.xlsx')) {
      setWizardError(
        lower.endsWith('.xls')
          ? 'Legacy .xls files are not supported. Save or export your statement as .csv or .xlsx.'
          : 'Choose a .csv or .xlsx bank statement file.'
      );
      return;
    }
    if (file.size <= 0 || file.size > MAX_STATEMENT_BYTES) {
      setWizardError('Statement file must be between 1 byte and 2 MB.');
      return;
    }

    try {
      const buf = await file.arrayBuffer();
      const base64 = arrayBufferToBase64(buf);
      setSelectedFileMeta({
        name: file.name,
        size: file.size,
        isXlsx: lower.endsWith('.xlsx'),
        base64
      });
      // Auto-switch preset from CBA NetBank CSV to CBA CommBiz if an .xlsx file is picked while NetBank CSV is active
      if (lower.endsWith('.xlsx') && selectedPreset === 'cba_netbank_csv') {
        setSelectedPreset('cba_commbiz');
      }
    } catch {
      setWizardError('Could not read the selected file in your browser.');
    }
  }

  async function runStatementPreview({
    overrideWorksheet = null,
    inspectHeadersOnly = false
  } = {}) {
    if (!selectedFileMeta || !currentWizardAccount) {
      setWizardError('Choose an MWA bank account and a .csv or .xlsx statement file first.');
      return;
    }
    setPreviewBusy(true);
    setWizardError('');
    try {
      const payload = {
        bankAccountId: currentWizardAccount.id,
        preset: selectedPreset,
        worksheetName: overrideWorksheet !== null ? overrideWorksheet : selectedWorksheet || null,
        fileName: selectedFileMeta.name,
        contentBase64: selectedFileMeta.base64
      };
      if (selectedPreset === 'custom' && !inspectHeadersOnly) {
        const hasRequiredCols =
          customMapping.dateColumn &&
          customMapping.narrativeColumn &&
          (customMapping.amountMode === 'split'
            ? customMapping.debitColumn && customMapping.creditColumn
            : customMapping.amountColumn);
        payload.customMapping = hasRequiredCols ? customMapping : null;
      }

      const res = await api('bank-imports/preview', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setPreviewResult(res);
      setPreviewRowFilter('all');
      if (res.selectedWorksheet && !selectedWorksheet) {
        setSelectedWorksheet(res.selectedWorksheet);
      }
      if (res.needsCustomMapping && Array.isArray(res.detectedHeaders)) {
        setCustomMapping((prev) => ({
          ...prev,
          hasHeaderRow: Boolean(res.hasDetectedHeaderRow)
        }));
      }
    } catch (err) {
      setWizardError(err?.message || 'Could not preview statement file.');
    } finally {
      setPreviewBusy(false);
    }
  }

  async function commitStatementImport() {
    if (!previewResult || !selectedFileMeta || !currentWizardAccount) return;
    setCommitBusy(true);
    setWizardError('');
    setNotice('');
    try {
      const res = await api('bank-imports', {
        method: 'POST',
        body: JSON.stringify({
          bankAccountId: currentWizardAccount.id,
          preset: selectedPreset,
          customMapping: selectedPreset === 'custom' ? customMapping : null,
          saveCustomMappingToAccount: Boolean(saveCustomToAccount),
          worksheetName: selectedWorksheet || null,
          fileName: selectedFileMeta.name,
          contentBase64: selectedFileMeta.base64,
          note: importNote.trim(),
          idempotencyKey: createClientIdempotencyKey('bimp_commit')
        })
      });

      const imp = res.importRecord;
      setNotice(
        `Imported ${imp.rowCount} transaction(s) into ${imp.bankAccountLabel} (${imp.importNumber})` +
          (imp.duplicateSkippedCount > 0
            ? ` · ${imp.duplicateSkippedCount} already-imported duplicate row(s) skipped.`
            : '.')
      );
      setSelectedFileMeta(null);
      setPreviewResult(null);
      setImportNote('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setSubView('transactions');
      await loadWorkspaceAndRegister({ silent: true });
      if (onBankRegisterChanged) onBankRegisterChanged();
    } catch (err) {
      setWizardError(err?.message || 'Could not commit bank statement import.');
    } finally {
      setCommitBusy(false);
    }
  }

  function openNewAccountDrawer() {
    setEditingAccount(null);
    setAcctLabel('');
    setAcctIdInput('');
    setAcctInstitution('CBA');
    setAcctMaskedSuffix('');
    setAcctDefaultPreset('cba_netbank_csv');
    setAcctStatus('active');
    setAcctError('');
    setAccountDrawerOpen(true);
  }

  function openEditAccountDrawer(acct) {
    setEditingAccount(acct);
    setAcctLabel(acct.label || '');
    setAcctIdInput(acct.id || '');
    setAcctInstitution(acct.institution || 'CBA');
    setAcctMaskedSuffix(acct.maskedSuffix || '');
    setAcctDefaultPreset(acct.defaultPreset || 'cba_netbank_csv');
    setAcctStatus(acct.status || 'active');
    setAcctError('');
    setAccountDrawerOpen(true);
  }

  async function handleSaveBankAccount(e) {
    e.preventDefault();
    setAcctSaving(true);
    setAcctError('');
    try {
      const res = await api('bank-accounts', {
        method: 'POST',
        body: JSON.stringify({
          accountId: editingAccount ? editingAccount.id : acctIdInput.trim() || null,
          label: acctLabel.trim(),
          institution: acctInstitution.trim() || 'CBA',
          maskedSuffix: acctMaskedSuffix.trim() || null,
          defaultPreset: acctDefaultPreset,
          status: acctStatus,
          customMapping: editingAccount?.customMapping || null,
          expectedVersion: workspace?.accountsVersion ?? null,
          idempotencyKey: createClientIdempotencyKey('bank_acct')
        })
      });
      setAccountDrawerOpen(false);
      setNotice(`Saved bank account "${res.account?.label || acctLabel.trim()}".`);
      if (res.account?.status === 'active') {
        setSelectedAccountId(res.account.id);
        setSelectedPreset(res.account.defaultPreset || 'cba_netbank_csv');
      }
      await loadWorkspaceAndRegister({ silent: true });
    } catch (err) {
      setAcctError(err?.message || 'Could not save MWA bank account.');
    } finally {
      setAcctSaving(false);
    }
  }

  async function handleVoidImport(e) {
    e.preventDefault();
    if (!voidingImport) return;
    setVoidBusy(true);
    setVoidError('');
    try {
      const res = await api(`bank-imports/${encodeURIComponent(voidingImport.id)}/void`, {
        method: 'POST',
        body: JSON.stringify({
          voidReason: voidReason.trim(),
          expectedVersion: voidingImport.version,
          idempotencyKey: createClientIdempotencyKey('bimp_void')
        })
      });
      setVoidingImport(null);
      setVoidReason('');
      setNotice(
        `Voided statement import ${res.importRecord?.importNumber || ''} (${res.voidedTransactionCount} transaction(s) marked reversed).`
      );
      await loadWorkspaceAndRegister({ silent: true });
      if (onBankRegisterChanged) onBankRegisterChanged();
    } catch (err) {
      setVoidError(err?.message || 'Could not void bank statement import.');
    } finally {
      setVoidBusy(false);
    }
  }

  async function handleConfirmMatch(tx, candidate) {
    if (!canManage || !tx || !candidate) return;
    const busyKey = `${tx.id}:${candidate.targetType}:${candidate.targetId}`;
    setConfirmBusyKey(busyKey);
    setError('');
    setNotice('');
    try {
      const res = await api('reconciliation/confirm', {
        method: 'POST',
        body: JSON.stringify({
          bankTransactionId: tx.id,
          targetType: candidate.targetType,
          targetId: candidate.targetId,
          expectedBankTxVersion: tx.version,
          expectedTargetVersion: candidate.version ?? null,
          idempotencyKey: createClientIdempotencyKey('recon_confirm')
        })
      });
      const label =
        candidate.targetType === 'payment'
          ? candidate.paymentNumber || candidate.targetId
          : candidate.claimNumber || candidate.targetId;
      const claimCount = Array.isArray(res?.reconciledClaimIds) ? res.reconciledClaimIds.length : 1;
      setNotice(
        `Reconciled ${formatAudCents(tx.absAmountCents || Math.abs(tx.amountCents))} (${tx.transactionDate}) against ${label} (${claimCount} claim${claimCount === 1 ? '' : 's'} updated).`
      );
      setManualMatchTxId('');
      setManualSearch('');
      await loadWorkspaceAndRegister({ silent: true });
      if (typeof onBankRegisterChanged === 'function') onBankRegisterChanged();
    } catch (err) {
      setError(err?.message || 'Could not confirm bank reconciliation match.');
    } finally {
      setConfirmBusyKey('');
    }
  }

  async function handleExcludeDebit(e) {
    e.preventDefault();
    if (!excludingTx) return;
    setExcludeBusy(true);
    setExcludeError('');
    try {
      await api('reconciliation/exclude', {
        method: 'POST',
        body: JSON.stringify({
          bankTransactionId: excludingTx.id,
          category: excludeCategory,
          reason: excludeReason.trim(),
          expectedBankTxVersion: excludingTx.version,
          idempotencyKey: createClientIdempotencyKey('recon_exclude')
        })
      });
      setNotice(
        `Excluded bank debit ${formatAudCents(excludingTx.absAmountCents || Math.abs(excludingTx.amountCents))} (${excludingTx.transactionDate}) as non-expense.`
      );
      setExcludingTx(null);
      setExcludeReason('');
      await loadWorkspaceAndRegister({ silent: true });
      if (typeof onBankRegisterChanged === 'function') onBankRegisterChanged();
    } catch (err) {
      setExcludeError(err?.message || 'Could not exclude bank transaction.');
    } finally {
      setExcludeBusy(false);
    }
  }

  function openSplitDrawer(tx) {
    setSplitTx(tx);
    setSplitClaimRows([]);
    setSplitAdjRows([]);
    setSplitPickerSearch('');
    setSplitNote('');
    setSplitError('');
  }

  function addClaimToSplit(claim) {
    if (!splitTx || !claim) return;
    if (splitClaimRows.some((r) => r.expenseId === claim.targetId)) return;
    const txRemaining = Math.max(
      0,
      (splitTx.absAmountCents || Math.abs(splitTx.amountCents)) -
        Number(splitTx.allocatedAmountCents ?? 0)
    );
    const currentBatch =
      splitClaimRows.reduce((s, r) => s + (parseAudDollarsToCents(r.amountDollars) || 0), 0) +
      splitAdjRows.reduce((s, r) => s + (parseAudDollarsToCents(r.amountDollars) || 0), 0);
    const avail = Math.max(0, txRemaining - currentBatch);
    const defaultCents = Math.min(
      Number(claim.amountCents || 0),
      avail || Number(claim.amountCents || 0)
    );
    setSplitClaimRows((prev) => [
      ...prev,
      {
        expenseId: claim.targetId,
        claimNumber: claim.claimNumber || claim.targetId,
        payeeDisplayLabel: claim.payeeDisplayLabel || '',
        maxCents: Number(claim.amountCents || 0),
        expectedVersion: claim.version ?? null,
        amountDollars: centsToInputString(defaultCents)
      }
    ]);
  }

  function addAdjustmentToSplit() {
    if (!splitTx) return;
    const txRemaining = Math.max(
      0,
      (splitTx.absAmountCents || Math.abs(splitTx.amountCents)) -
        Number(splitTx.allocatedAmountCents ?? 0)
    );
    const currentBatch =
      splitClaimRows.reduce((s, r) => s + (parseAudDollarsToCents(r.amountDollars) || 0), 0) +
      splitAdjRows.reduce((s, r) => s + (parseAudDollarsToCents(r.amountDollars) || 0), 0);
    const avail = Math.max(0, txRemaining - currentBatch);
    setSplitAdjRows((prev) => [
      ...prev,
      {
        key: `adj_${Date.now()}_${prev.length}`,
        category: 'bank_fee',
        amountDollars: avail > 0 ? centsToInputString(avail) : '',
        reason: ''
      }
    ]);
  }

  async function handleSubmitSplitAllocation(e) {
    e.preventDefault();
    if (!splitTx) return;
    setSplitError('');
    const allocationsPayload = [];
    for (const row of splitClaimRows) {
      const cents = parseAudDollarsToCents(row.amountDollars);
      if (!cents || cents <= 0) {
        setSplitError(`Enter a valid positive AUD amount for ${row.claimNumber}.`);
        return;
      }
      if (cents > row.maxCents) {
        setSplitError(
          `${row.claimNumber} allocation (${formatAudCents(cents)}) exceeds its unreconciled balance (${formatAudCents(row.maxCents)}).`
        );
        return;
      }
      allocationsPayload.push({
        expenseId: row.expenseId,
        amountCents: cents,
        expectedVersion: row.expectedVersion
      });
    }
    const adjustmentsPayload = [];
    for (let i = 0; i < splitAdjRows.length; i += 1) {
      const adj = splitAdjRows[i];
      const cents = parseAudDollarsToCents(adj.amountDollars);
      if (!cents || cents <= 0) {
        setSplitError(`Enter a valid positive AUD amount for adjustment #${i + 1}.`);
        return;
      }
      if (adj.reason.trim().length < 3) {
        setSplitError(`Enter an audit reason (at least 3 characters) for adjustment #${i + 1}.`);
        return;
      }
      adjustmentsPayload.push({
        category: adj.category,
        amountCents: cents,
        reason: adj.reason.trim()
      });
    }
    if (allocationsPayload.length === 0 && adjustmentsPayload.length === 0) {
      setSplitError('Add at least one claim or non-expense split adjustment.');
      return;
    }

    setSplitBusy(true);
    try {
      const res = await api('reconciliation/allocate', {
        method: 'POST',
        body: JSON.stringify({
          bankTransactionId: splitTx.id,
          allocations: allocationsPayload,
          adjustments: adjustmentsPayload,
          expectedBankTxVersion: splitTx.version,
          note: splitNote.trim(),
          idempotencyKey: createClientIdempotencyKey('recon_split')
        })
      });
      const st = res?.bankTransaction?.reconciliationStatus || 'partially_matched';
      setNotice(
        `Saved split allocation (${allocationsPayload.length} claim${allocationsPayload.length === 1 ? '' : 's'}, ${adjustmentsPayload.length} adjustment${adjustmentsPayload.length === 1 ? '' : 's'}). Debit is now ${st === 'reconciled' ? 'Reconciled' : 'Partially Matched'}.`
      );
      setSplitTx(null);
      await loadWorkspaceAndRegister({ silent: true });
      if (typeof onBankRegisterChanged === 'function') onBankRegisterChanged();
    } catch (err) {
      setSplitError(err?.message || 'Could not save split allocation.');
    } finally {
      setSplitBusy(false);
    }
  }

  async function handleUnlinkMatch(e) {
    e.preventDefault();
    if (!unlinkingTx) return;
    setUnlinkBusy(true);
    setUnlinkError('');
    try {
      await api('reconciliation/unlink', {
        method: 'POST',
        body: JSON.stringify({
          bankTransactionId: unlinkingTx.id,
          reason: unlinkReason.trim(),
          allocationId: unlinkTarget?.allocationId || null,
          adjustmentId: unlinkTarget?.adjustmentId || null,
          expectedBankTxVersion: unlinkingTx.version,
          idempotencyKey: createClientIdempotencyKey('recon_unlink')
        })
      });
      setNotice(
        unlinkTarget
          ? `Reversed ${unlinkTarget.label} on ${unlinkingTx.transactionDate} debit and recalculated balances.`
          : `Unlinked all allocations for ${formatAudCents(unlinkingTx.absAmountCents || Math.abs(unlinkingTx.amountCents))} (${unlinkingTx.transactionDate}) and restored linked record(s).`
      );
      setUnlinkingTx(null);
      setUnlinkTarget(null);
      setUnlinkReason('');
      await loadWorkspaceAndRegister({ silent: true });
      if (typeof onBankRegisterChanged === 'function') onBankRegisterChanged();
    } catch (err) {
      setUnlinkError(err?.message || 'Could not unlink bank reconciliation.');
    } finally {
      setUnlinkBusy(false);
    }
  }

  async function handleRestoreExcluded(e) {
    e.preventDefault();
    if (!restoringTx) return;
    setRestoreBusy(true);
    setRestoreError('');
    try {
      await api('reconciliation/unexclude', {
        method: 'POST',
        body: JSON.stringify({
          bankTransactionId: restoringTx.id,
          reason: restoreReason.trim(),
          expectedBankTxVersion: restoringTx.version,
          idempotencyKey: createClientIdempotencyKey('recon_unexclude')
        })
      });
      setNotice(
        `Restored bank debit ${formatAudCents(restoringTx.absAmountCents || Math.abs(restoringTx.amountCents))} (${restoringTx.transactionDate}) to Unmatched.`
      );
      setRestoringTx(null);
      setRestoreReason('');
      await loadWorkspaceAndRegister({ silent: true });
      if (typeof onBankRegisterChanged === 'function') onBankRegisterChanged();
    } catch (err) {
      setRestoreError(err?.message || 'Could not restore excluded bank debit.');
    } finally {
      setRestoreBusy(false);
    }
  }

  const queueCounts = queueData?.counts || {
    totalDebits: 0,
    suggested: 0,
    suggestedCents: 0,
    unmatched: 0,
    unmatchedCents: 0,
    partially_matched: 0,
    partially_matchedCents: 0,
    partially_matchedRemainingCents: 0,
    reconciled: 0,
    reconciledCents: 0,
    excluded: 0,
    excludedCents: 0
  };
  const activeQueueItems = Array.isArray(queueData?.queues?.[queueBucket])
    ? queueData.queues[queueBucket]
    : [];
  const exclusionCategoryLabelMap = useMemo(() => {
    const map = new Map();
    const list =
      Array.isArray(queueData?.exclusionCategories) && queueData.exclusionCategories.length > 0
        ? queueData.exclusionCategories
        : RECONCILIATION_EXCLUSION_CATEGORIES;
    for (const c of list) map.set(c.id, c.label);
    return map;
  }, [queueData]);

  const kpis = workspace?.kpis || {
    activeTransactionCount: 0,
    unmatchedDebitCount: 0,
    unmatchedDebitCents: 0,
    reconciledDebitCount: 0,
    reconciledDebitCents: 0,
    creditCount: 0,
    creditTotalCents: 0,
    completedImportCount: 0,
    voidedImportCount: 0,
    latestTransactionDate: null
  };

  const visiblePreviewRows = useMemo(() => {
    const all = Array.isArray(previewResult?.rows) ? previewResult.rows : [];
    if (previewRowFilter === 'new') return all.filter((r) => !r.isDuplicate);
    if (previewRowFilter === 'duplicates') return all.filter((r) => r.isDuplicate);
    return all;
  }, [previewResult, previewRowFilter]);

  const canCommitPreview =
    Boolean(previewResult) &&
    !previewResult.needsCustomMapping &&
    !previewResult.exactFileAlreadyImported &&
    (previewResult.invalidRows?.length ?? 0) === 0 &&
    (previewResult.summary?.newCount ?? 0) > 0;

  return (
    <div className="expenses-panel" role="tabpanel" aria-label="Bank Reconciliation workspace">
      <div className="expenses-panel-head">
        <div>
          <h2>Bank Reconciliation &amp; Canonical Bank Register</h2>
          <p>
            Import Commonwealth Bank (NetBank 4-column CSV &amp; CommBiz CSV/XLSX) and major
            Australian bank statements with integer-cents conservation and overlapping-export
            deduplication.
          </p>
        </div>
        <div className="expenses-row-actions">
          <span className={`expenses-badge ${canManage ? 'is-active' : 'is-inactive'}`}>
            {canManage ? (
              <>
                <ShieldCheck size={13} aria-hidden="true" /> Treasurer Import &amp; Reconcile Access
              </>
            ) : (
              <>
                <Lock size={13} aria-hidden="true" /> Read-Only Register Oversight
              </>
            )}
          </span>
          <button
            type="button"
            className="expenses-btn-sm"
            onClick={() => loadWorkspaceAndRegister()}
            disabled={loading || txLoading}
          >
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>
          {canManage && subView !== 'upload_wizard' && (
            <button type="button" className="btn" onClick={() => setSubView('upload_wizard')}>
              <Upload size={16} aria-hidden="true" /> Upload Statement
            </button>
          )}
        </div>
      </div>

      {!canManage && (
        <div className="expenses-policy-callout" role="note">
          <Eye size={16} aria-hidden="true" />
          <div>
            <strong>Read-only oversight mode:</strong> You can inspect imported statements, running
            balances, and the canonical bank register. Uploading statements, editing bank account
            mappings, and voiding imports are restricted to the <strong>Treasurer</strong> (
            <code>bank.import_reconcile</code>).
          </div>
        </div>
      )}

      <ExpensesHealthBanner
        health={queueData?.health || null}
        context="bank-reconciliation"
        canSeeBankReconciliation={true}
        canSeeApprovals={canSeeApprovals}
        canSeeSettings={canSeeSettings}
        onNavigateTab={onNavigateTab}
      />

      {notice && (
        <div className="expenses-notice" role="status">
          <span>
            <CheckCircle2 size={16} aria-hidden="true" />
            {notice}
          </span>
          <button type="button" className="expenses-btn-sm" onClick={() => setNotice('')}>
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="expenses-alert" role="alert">
          <span>
            <AlertTriangle size={16} aria-hidden="true" />
            {error}
          </span>
        </div>
      )}

      <div className="expenses-stats" aria-label="Bank register KPIs">
        <div className="expenses-stat">
          <span>Unmatched debits (expenses queue)</span>
          <strong>{kpis.unmatchedDebitCount}</strong>
          <span style={{ marginTop: '4px', marginBottom: 0 }}>
            {formatAudCents(Math.abs(kpis.unmatchedDebitCents || 0))}
          </span>
        </div>
        <div className="expenses-stat">
          <span>Reconciled debits</span>
          <strong>{kpis.reconciledDebitCount}</strong>
          <span style={{ marginTop: '4px', marginBottom: 0 }}>
            {formatAudCents(Math.abs(kpis.reconciledDebitCents || 0))}
          </span>
        </div>
        <div className="expenses-stat">
          <span>Credits / deposits (non-expense)</span>
          <strong>{kpis.creditCount}</strong>
          <span style={{ marginTop: '4px', marginBottom: 0 }}>
            {formatAudCents(kpis.creditTotalCents || 0)}
          </span>
        </div>
        <div className="expenses-stat">
          <span>Active register rows</span>
          <strong>{kpis.activeTransactionCount}</strong>
          <span style={{ marginTop: '4px', marginBottom: 0 }}>
            {kpis.latestTransactionDate ? `Latest: ${kpis.latestTransactionDate}` : 'No rows yet'}
          </span>
        </div>
        <div className="expenses-stat">
          <span>Completed statement imports</span>
          <strong>{kpis.completedImportCount}</strong>
          {kpis.voidedImportCount > 0 && (
            <span style={{ marginTop: '4px', marginBottom: 0 }}>
              {kpis.voidedImportCount} voided
            </span>
          )}
        </div>
      </div>

      <div className="expenses-subtabs" role="navigation" aria-label="Bank Reconciliation views">
        {BANK_RECONCILIATION_SUBVIEWS.filter((v) => canManage || v.id !== 'upload_wizard').map(
          (view) => (
            <button
              key={view.id}
              type="button"
              aria-pressed={subView === view.id}
              onClick={() => setSubView(view.id)}
            >
              {view.id === 'reconciliation_queue' && <Sparkles size={15} aria-hidden="true" />}
              {view.id === 'transactions' && <Landmark size={15} aria-hidden="true" />}
              {view.id === 'upload_wizard' && <Upload size={15} aria-hidden="true" />}
              {view.id === 'imports_accounts' && <History size={15} aria-hidden="true" />}
              <span>{view.label}</span>
              {view.id === 'reconciliation_queue' && (
                <span className="expenses-badge is-uat">
                  {queueCounts.suggested +
                    queueCounts.unmatched +
                    (queueCounts.partially_matched || 0)}
                </span>
              )}
              {view.id === 'transactions' && (
                <span className="expenses-badge is-inactive">{kpis.activeTransactionCount}</span>
              )}
              {view.id === 'imports_accounts' && (
                <span className="expenses-badge is-inactive">
                  {(workspace?.imports || []).length}
                </span>
              )}
            </button>
          )
        )}
      </div>

      {loading ? (
        <div className="expenses-empty" role="status">
          Loading Bank Reconciliation workspace…
        </div>
      ) : subView === 'reconciliation_queue' ? (
        <div className="expenses-recon-queue">
          <div
            className="expenses-recon-pills"
            role="group"
            aria-label="Reconciliation queue filters"
          >
            {RECONCILIATION_QUEUE_BUCKETS.map((bucket) => {
              const count = Number(queueCounts[bucket.id] ?? 0);
              const cents = Number(queueCounts[`${bucket.id}Cents`] ?? 0);
              return (
                <button
                  key={bucket.id}
                  type="button"
                  className="expenses-recon-pill"
                  aria-pressed={queueBucket === bucket.id}
                  onClick={() => setQueueBucket(bucket.id)}
                >
                  <span>{bucket.label}</span>
                  <span
                    className={`expenses-badge ${
                      bucket.id === 'reconciled'
                        ? 'is-active'
                        : bucket.id === 'excluded'
                          ? 'is-inactive'
                          : 'is-uat'
                    }`}
                  >
                    {count}
                  </span>
                  {cents > 0 && (
                    <span className="expenses-person-email">{formatAudCents(cents)}</span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="expenses-toolbar" role="search" aria-label="Filter reconciliation queue">
            <input
              type="search"
              placeholder="Search narrative, payment #, claim #, or payee…"
              aria-label="Search reconciliation queue"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <select
              aria-label="Filter queue by bank account"
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
            >
              <option value="">All bank accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
            {distinctFinancialYears.length > 0 && (
              <select
                aria-label="Filter queue by financial year"
                value={fyFilter}
                onChange={(e) => setFyFilter(e.target.value)}
              >
                <option value="">All financial years</option>
                {distinctFinancialYears.map((fy) => (
                  <option key={fy} value={fy}>
                    {fy}
                  </option>
                ))}
              </select>
            )}
          </div>

          {activeQueueItems.length === 0 ? (
            <div className="expenses-empty">
              {RECONCILIATION_QUEUE_BUCKETS.find((b) => b.id === queueBucket)?.emptyText ||
                'No debits in this queue.'}
            </div>
          ) : (
            activeQueueItems.map((tx) => {
              const isManualOpen = manualMatchTxId === tx.id;
              const manualPayments = Array.isArray(queueData?.manualCandidates?.payments)
                ? queueData.manualCandidates.payments
                : [];
              const manualClaims = Array.isArray(queueData?.manualCandidates?.claims)
                ? queueData.manualCandidates.claims
                : [];
              const qLower = manualSearch.trim().toLowerCase();
              const combinedManual = [...manualPayments, ...manualClaims]
                .filter((cand) => {
                  if (!qLower) return true;
                  const hay = [
                    cand.paymentNumber || '',
                    cand.paymentReference || '',
                    cand.claimNumber || '',
                    ...(cand.claimNumbers || []),
                    cand.payeeDisplayLabel || '',
                    cand.description || ''
                  ]
                    .join(' ')
                    .toLowerCase();
                  return hay.includes(qLower);
                })
                .sort((a, b) => {
                  const aExact = a.amountCents === tx.absAmountCents ? 1 : 0;
                  const bExact = b.amountCents === tx.absAmountCents ? 1 : 0;
                  return (
                    bExact - aExact ||
                    Math.abs(a.amountCents - tx.absAmountCents) -
                      Math.abs(b.amountCents - tx.absAmountCents)
                  );
                });

              return (
                <article key={tx.id} className="expenses-recon-card">
                  <div className="expenses-recon-card-grid">
                    <div className="expenses-recon-debit-box">
                      <div className="expenses-recon-debit-head">
                        <div>
                          <strong>{tx.transactionDate}</strong>
                          <div className="expenses-person-email">
                            {tx.bankAccountLabel || tx.bankAccountId} · {tx.financialYear}
                          </div>
                        </div>
                        <span className="expenses-recon-amount">
                          {formatAudCents(tx.absAmountCents || Math.abs(tx.amountCents))}
                        </span>
                      </div>
                      <div className="expenses-recon-narrative">{tx.narrative}</div>
                      <div className="expenses-row-actions" style={{ marginTop: '4px' }}>
                        {canManage &&
                          (queueBucket === 'suggested' ||
                            queueBucket === 'unmatched' ||
                            queueBucket === 'partially_matched') && (
                            <button
                              type="button"
                              className="expenses-btn-sm"
                              onClick={() => openSplitDrawer(tx)}
                            >
                              <Split size={14} aria-hidden="true" />
                              {queueBucket === 'partially_matched'
                                ? 'Allocate Remaining'
                                : 'Split / Grouped Allocate'}
                            </button>
                          )}
                        {canManage &&
                          (queueBucket === 'suggested' || queueBucket === 'unmatched') && (
                            <>
                              <button
                                type="button"
                                className="expenses-btn-sm"
                                onClick={() => {
                                  setManualMatchTxId(isManualOpen ? '' : tx.id);
                                  setManualSearch('');
                                }}
                              >
                                <Link2 size={14} aria-hidden="true" />
                                {isManualOpen ? 'Close Manual Picker' : 'Match Manually'}
                              </button>
                              <button
                                type="button"
                                className="expenses-btn-sm"
                                onClick={() => {
                                  setExcludingTx(tx);
                                  setExcludeCategory('bank_fee');
                                  setExcludeReason('');
                                  setExcludeError('');
                                }}
                              >
                                <Ban size={14} aria-hidden="true" /> Exclude Non-Expense
                              </button>
                            </>
                          )}
                        {canManage &&
                          (queueBucket === 'reconciled' || queueBucket === 'partially_matched') && (
                            <button
                              type="button"
                              className="expenses-btn-sm"
                              onClick={() => {
                                setUnlinkingTx(tx);
                                setUnlinkTarget(null);
                                setUnlinkReason('');
                                setUnlinkError('');
                              }}
                            >
                              <Link2Off size={14} aria-hidden="true" /> Unlink All
                            </button>
                          )}
                        {canManage && queueBucket === 'excluded' && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={() => {
                              setRestoringTx(tx);
                              setRestoreReason('');
                              setRestoreError('');
                            }}
                          >
                            <RotateCcw size={14} aria-hidden="true" /> Restore to Unmatched
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="expenses-recon-candidates">
                      {queueBucket === 'suggested' &&
                        (tx.suggestions || []).map((cand) => {
                          const busyKey = `${tx.id}:${cand.targetType}:${cand.targetId}`;
                          const isBusy = confirmBusyKey === busyKey;
                          return (
                            <div
                              key={`${cand.targetType}-${cand.targetId}`}
                              className={`expenses-recon-candidate ${cand.confidence === 'high' ? 'is-high' : ''}`}
                            >
                              <div className="expenses-recon-candidate-head">
                                <div>
                                  <span
                                    className={`expenses-badge ${cand.confidence === 'high' ? 'is-active' : 'is-uat'}`}
                                    style={{ marginRight: '8px' }}
                                  >
                                    {cand.confidence === 'high' ? 'High' : 'Medium'} · {cand.score}%
                                  </span>
                                  <strong>
                                    {cand.targetType === 'payment'
                                      ? `${cand.paymentNumber} · ${cand.payeeDisplayLabel}`
                                      : `${cand.claimNumber} · ${cand.payeeDisplayLabel}`}
                                  </strong>
                                </div>
                                <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                                  {formatAudCents(cand.amountCents)}
                                </strong>
                              </div>

                              <div className="expenses-person-email">
                                {cand.targetType === 'payment' ? (
                                  <>
                                    Payment ({cand.status === 'initiated' ? 'Initiated' : 'Paid'}) ·
                                    Ref: <code>{cand.paymentReference}</code> · Date:{' '}
                                    {cand.paymentDate} · {cand.claimCount} claim
                                    {cand.claimCount === 1 ? '' : 's'} (
                                    {(cand.claimNumbers || []).join(', ')})
                                  </>
                                ) : (
                                  <>
                                    Direct Claim ({cand.status}) · {cand.incurredDate}
                                    {cand.description ? ` · ${cand.description.slice(0, 90)}` : ''}
                                  </>
                                )}
                              </div>

                              <div className="expenses-recon-factors">
                                {(cand.factors || []).map((f) => (
                                  <span
                                    key={`${f.key}-${f.label}`}
                                    className="expenses-recon-factor"
                                  >
                                    {f.label} (+{f.points})
                                  </span>
                                ))}
                              </div>

                              {canManage && (
                                <div className="expenses-row-actions">
                                  <button
                                    type="button"
                                    className="btn"
                                    disabled={Boolean(confirmBusyKey) || !cand.exactAmount}
                                    title={
                                      cand.exactAmount
                                        ? 'Confirm exact 1:1 reconciliation match'
                                        : 'Amount differs from bank debit; split/partial matching ships in VS-13'
                                    }
                                    onClick={() => handleConfirmMatch(tx, cand)}
                                  >
                                    <CheckCircle2 size={15} aria-hidden="true" />
                                    {isBusy
                                      ? 'Confirming…'
                                      : cand.exactAmount
                                        ? 'Confirm Match'
                                        : 'Amount Differs (VS-13 Split)'}
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}

                      {queueBucket === 'unmatched' && !isManualOpen && (
                        <div className="expenses-person-email" style={{ padding: '6px 2px' }}>
                          No automatic match met the confidence threshold (≥ 50%).
                          {canManage &&
                            ' Use Match Manually to link to an open payment or claim, or Exclude Non-Expense for bank fees and transfers.'}
                        </div>
                      )}

                      {(queueBucket === 'reconciled' || queueBucket === 'partially_matched') && (
                        <div
                          className={`expenses-recon-candidate ${queueBucket === 'reconciled' ? 'is-high' : ''}`}
                        >
                          <div className="expenses-recon-candidate-head">
                            <span
                              className={`expenses-badge ${queueBucket === 'reconciled' ? 'is-active' : 'is-uat'}`}
                            >
                              {queueBucket === 'reconciled'
                                ? 'Reconciled'
                                : `Partially Matched · ${formatAudCents(tx.remainingAmountCents ?? 0)} remaining`}
                            </span>
                            <span className="expenses-person-email">
                              Allocated {formatAudCents(tx.allocatedAmountCents ?? 0)} of{' '}
                              {formatAudCents(tx.absAmountCents || Math.abs(tx.amountCents))}
                              {tx.reconciledAt
                                ? ` · By ${tx.reconciledByEmail || 'Treasurer'} · ${formatSydneyDateTime(tx.reconciledAt)}`
                                : ''}
                            </span>
                          </div>
                          {(tx.allocations || []).map((alloc) => (
                            <div key={alloc.id} className="expenses-alloc-row">
                              <div className="expenses-person-email">
                                <strong>{alloc.claimNumber || alloc.expenseId}</strong>
                                {alloc.paymentNumber
                                  ? ` via ${alloc.paymentNumber}`
                                  : ' (Direct / Split claim)'}
                                {alloc.payeeDisplayLabel ? ` · ${alloc.payeeDisplayLabel}` : ''} —{' '}
                                <strong>{formatAudCents(alloc.amountCents)}</strong>
                              </div>
                              {canManage && (
                                <button
                                  type="button"
                                  className="expenses-btn-sm"
                                  onClick={() => {
                                    setUnlinkingTx(tx);
                                    setUnlinkTarget({
                                      allocationId: alloc.id,
                                      label: `${alloc.claimNumber || alloc.expenseId} (${formatAudCents(alloc.amountCents)})`
                                    });
                                    setUnlinkReason('');
                                    setUnlinkError('');
                                  }}
                                >
                                  <RotateCcw size={13} aria-hidden="true" /> Reverse Line
                                </button>
                              )}
                            </div>
                          ))}
                          {(tx.activeSplitAdjustments || []).map((adj) => (
                            <div key={adj.id} className="expenses-alloc-row">
                              <div className="expenses-person-email">
                                <span
                                  className="expenses-badge is-inactive"
                                  style={{ marginRight: '6px' }}
                                >
                                  {exclusionCategoryLabelMap.get(adj.category) || adj.category}
                                </span>
                                {adj.reason} — <strong>{formatAudCents(adj.amountCents)}</strong>
                              </div>
                              {canManage && (
                                <button
                                  type="button"
                                  className="expenses-btn-sm"
                                  onClick={() => {
                                    setUnlinkingTx(tx);
                                    setUnlinkTarget({
                                      adjustmentId: adj.id,
                                      label: `adjustment (${formatAudCents(adj.amountCents)})`
                                    });
                                    setUnlinkReason('');
                                    setUnlinkError('');
                                  }}
                                >
                                  <RotateCcw size={13} aria-hidden="true" /> Reverse Line
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {queueBucket === 'excluded' && (
                        <div className="expenses-recon-candidate">
                          <div className="expenses-recon-candidate-head">
                            <span className="expenses-badge is-inactive">
                              {exclusionCategoryLabelMap.get(tx.exclusionCategory) ||
                                tx.exclusionCategory ||
                                'Excluded'}
                            </span>
                            <span className="expenses-person-email">
                              By {tx.excludedByEmail || 'Treasurer'} ·{' '}
                              {formatSydneyDateTime(tx.excludedAt)}
                            </span>
                          </div>
                          <div className="expenses-person-email">
                            Reason: {tx.exclusionReason || '—'}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {isManualOpen && canManage && (
                    <div className="expenses-recon-manual-picker">
                      <div className="expenses-panel-head" style={{ marginBottom: 0 }}>
                        <strong style={{ fontSize: '13.5px' }}>
                          Select an open Payment or eligible Claim matching{' '}
                          {formatAudCents(tx.absAmountCents || Math.abs(tx.amountCents))}
                        </strong>
                        <input
                          type="search"
                          placeholder="Filter by payment #, claim #, or payee…"
                          aria-label="Filter manual match candidates"
                          value={manualSearch}
                          onChange={(e) => setManualSearch(e.target.value)}
                          style={{ maxWidth: '280px' }}
                        />
                      </div>
                      {combinedManual.length === 0 ? (
                        <div className="expenses-person-email">
                          No open payments or eligible claims match your filter.
                        </div>
                      ) : (
                        <div className="expenses-recon-manual-list">
                          {combinedManual.slice(0, 25).map((cand) => {
                            const exact =
                              cand.amountCents === (tx.absAmountCents || Math.abs(tx.amountCents));
                            const busyKey = `${tx.id}:${cand.targetType}:${cand.targetId}`;
                            return (
                              <div
                                key={`manual-${cand.targetType}-${cand.targetId}`}
                                className="expenses-recon-candidate"
                              >
                                <div className="expenses-recon-candidate-head">
                                  <div>
                                    <span
                                      className={`expenses-badge ${exact ? 'is-active' : 'is-inactive'}`}
                                      style={{ marginRight: '8px' }}
                                    >
                                      {exact ? 'Exact Amount' : formatAudCents(cand.amountCents)}
                                    </span>
                                    <strong>
                                      {cand.targetType === 'payment'
                                        ? `${cand.paymentNumber} · ${cand.payeeDisplayLabel}`
                                        : `${cand.claimNumber} · ${cand.payeeDisplayLabel}`}
                                    </strong>
                                  </div>
                                  <button
                                    type="button"
                                    className="expenses-btn-sm"
                                    disabled={!exact || Boolean(confirmBusyKey)}
                                    onClick={() => handleConfirmMatch(tx, cand)}
                                  >
                                    <CheckCircle2 size={14} aria-hidden="true" />
                                    {confirmBusyKey === busyKey
                                      ? 'Confirming…'
                                      : exact
                                        ? 'Confirm Match'
                                        : 'Amount Mismatch'}
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      ) : subView === 'upload_wizard' && canManage ? (
        <div className="expenses-bank-wizard">
          <div className="expenses-gate-card">
            <div className="expenses-panel-head" style={{ marginBottom: '4px' }}>
              <div>
                <h3 style={{ margin: '0 0 4px', fontSize: '1.08rem' }}>
                  Step 1 — Select MWA Bank Account, Statement Format &amp; File
                </h3>
                <p>
                  Supports CBA NetBank headerless 4-column CSV, CBA CommBiz CSV/XLSX, Westpac, NAB,
                  ANZ, St.George, and saveable per-account custom column mappings (up to 2 MB /
                  2,000 rows).
                </p>
              </div>
              <button type="button" className="expenses-btn-sm" onClick={openNewAccountDrawer}>
                <PlusCircle size={14} aria-hidden="true" /> Add Bank Account
              </button>
            </div>

            <div className="expenses-bank-grid-2">
              <div className="expenses-field">
                <label htmlFor="bank-import-account">MWA Bank Account</label>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <select
                    id="bank-import-account"
                    value={currentWizardAccount?.id || ''}
                    onChange={(e) => handleSelectWizardAccount(e.target.value)}
                    style={{ flex: '1 1 auto' }}
                  >
                    {activeAccounts.map((acct) => (
                      <option key={acct.id} value={acct.id}>
                        {acct.label}
                        {acct.maskedSuffix ? ` (${acct.maskedSuffix})` : ''} · {acct.institution}
                      </option>
                    ))}
                  </select>
                  {currentWizardAccount && (
                    <button
                      type="button"
                      className="expenses-btn-sm"
                      onClick={() => openEditAccountDrawer(currentWizardAccount)}
                      title="Edit selected bank account settings"
                    >
                      <Settings size={14} aria-hidden="true" /> Edit
                    </button>
                  )}
                </div>
              </div>

              <div className="expenses-field">
                <label htmlFor="bank-import-preset">Statement Format Preset</label>
                <select
                  id="bank-import-preset"
                  value={selectedPreset}
                  onChange={(e) => handleSelectPreset(e.target.value)}
                >
                  <optgroup label="Primary Defaults — Commonwealth Bank (CBA)">
                    <option value="cba_netbank_csv">
                      {BANK_PRESET_META.cba_netbank_csv.label}
                    </option>
                    <option value="cba_commbiz">{BANK_PRESET_META.cba_commbiz.label}</option>
                  </optgroup>
                  <optgroup label="Other Australian Bank Presets">
                    <option value="westpac">{BANK_PRESET_META.westpac.label}</option>
                    <option value="nab">{BANK_PRESET_META.nab.label}</option>
                    <option value="anz">{BANK_PRESET_META.anz.label}</option>
                    <option value="stgeorge">{BANK_PRESET_META.stgeorge.label}</option>
                  </optgroup>
                  <optgroup label="Flexible Mapping">
                    <option value="custom">{BANK_PRESET_META.custom.label}</option>
                  </optgroup>
                </select>
              </div>
            </div>

            <div
              className={`expenses-dropzone ${dragOver ? 'is-dragover' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                const dropped = e.dataTransfer?.files?.[0];
                if (dropped) ingestSelectedFile(dropped);
              }}
            >
              <input
                ref={fileInputRef}
                id="bank-statement-file-input"
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="expenses-file-input-hidden"
                onChange={(e) => {
                  const picked = e.target.files?.[0];
                  if (picked) ingestSelectedFile(picked);
                }}
              />
              <div>
                <FileSpreadsheet size={24} aria-hidden="true" />
              </div>
              {selectedFileMeta ? (
                <div>
                  <strong>{selectedFileMeta.name}</strong> ({formatFileBytes(selectedFileMeta.size)}
                  )
                  <div className="expenses-field-hint" style={{ marginTop: '4px' }}>
                    Ready to parse on server with SHA-256 duplicate protection and integer-cents
                    validation.
                  </div>
                </div>
              ) : (
                <div>
                  <strong>Drop a bank statement (.csv or .xlsx) here</strong> or browse from your
                  device.
                  <div className="expenses-field-hint" style={{ marginTop: '4px' }}>
                    Max 2 MB · Up to 2,000 rows per upload · Formulas, macros, and legacy .xls
                    archives are rejected automatically.
                  </div>
                </div>
              )}
              <div className="expenses-dropzone-actions">
                <button
                  type="button"
                  className="expenses-btn-sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={14} aria-hidden="true" />{' '}
                  {selectedFileMeta ? 'Choose Different File' : 'Choose CSV / XLSX File'}
                </button>
                {selectedFileMeta && (
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={() => {
                      setSelectedFileMeta(null);
                      setPreviewResult(null);
                      setWizardError('');
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                  >
                    <X size={14} aria-hidden="true" /> Clear File
                  </button>
                )}
              </div>
            </div>

            {previewResult?.worksheetNames?.length > 1 && (
              <div className="expenses-field">
                <label htmlFor="bank-import-worksheet">XLSX Worksheet</label>
                <select
                  id="bank-import-worksheet"
                  value={selectedWorksheet}
                  onChange={(e) => {
                    const nextWs = e.target.value;
                    setSelectedWorksheet(nextWs);
                    runStatementPreview({ overrideWorksheet: nextWs });
                  }}
                >
                  {previewResult.worksheetNames.map((wsName) => (
                    <option key={wsName} value={wsName}>
                      {wsName}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {selectedPreset === 'custom' && (
              <fieldset className="expenses-fieldset">
                <legend>Custom Per-Account Column Mapping</legend>
                <div className="expenses-row-actions" style={{ justifyContent: 'space-between' }}>
                  <label className="expenses-check-row">
                    <input
                      type="checkbox"
                      checked={customMapping.hasHeaderRow}
                      onChange={(e) =>
                        setCustomMapping((prev) => ({
                          ...prev,
                          hasHeaderRow: e.target.checked
                        }))
                      }
                    />
                    <span>
                      Statement has a header row{' '}
                      <small>
                        Uncheck to map by 1-based column numbers (e.g. 1, 2, 3, 4) for headerless
                        CSVs.
                      </small>
                    </span>
                  </label>
                  {selectedFileMeta && (
                    <button
                      type="button"
                      className="expenses-btn-sm"
                      disabled={previewBusy}
                      onClick={() => runStatementPreview({ inspectHeadersOnly: true })}
                    >
                      Inspect File Columns
                    </button>
                  )}
                </div>

                {previewResult?.detectedHeaders?.length > 0 && (
                  <div className="expenses-field-hint">
                    <strong>Detected columns:</strong>{' '}
                    {previewResult.detectedHeaders
                      .map((h, i) => `${i + 1}: ${h || '(blank)'}`)
                      .join(' · ')}
                  </div>
                )}

                <div className="expenses-bank-grid-3">
                  <div className="expenses-field">
                    <label htmlFor="cm-date-col">
                      Date Column {customMapping.hasHeaderRow ? '(Header or #)' : '(1-based #)'} *
                    </label>
                    <input
                      id="cm-date-col"
                      type="text"
                      placeholder={customMapping.hasHeaderRow ? 'e.g. Date' : 'e.g. 1'}
                      value={customMapping.dateColumn}
                      onChange={(e) =>
                        setCustomMapping((prev) => ({ ...prev, dateColumn: e.target.value }))
                      }
                    />
                  </div>
                  <div className="expenses-field">
                    <label htmlFor="cm-date-fmt">Date Format</label>
                    <select
                      id="cm-date-fmt"
                      value={customMapping.dateFormat}
                      onChange={(e) =>
                        setCustomMapping((prev) => ({ ...prev, dateFormat: e.target.value }))
                      }
                    >
                      <option value="auto">Auto (AU DD/MM/YYYY, YYYY-MM-DD, DD MMM YYYY)</option>
                      <option value="DD/MM/YYYY">DD/MM/YYYY (Australian Day-First)</option>
                      <option value="YYYY-MM-DD">YYYY-MM-DD (ISO)</option>
                      <option value="DD MMM YYYY">DD MMM YYYY (e.g. 14 Dec 2026)</option>
                      <option value="MM/DD/YYYY">MM/DD/YYYY (US Month-First)</option>
                    </select>
                  </div>
                  <div className="expenses-field">
                    <label htmlFor="cm-skip-rows">Skip Top Preamble Rows</label>
                    <input
                      id="cm-skip-rows"
                      type="number"
                      min="0"
                      max="50"
                      value={customMapping.skipTopRows}
                      onChange={(e) =>
                        setCustomMapping((prev) => ({
                          ...prev,
                          skipTopRows: Math.max(0, Math.min(50, Number(e.target.value) || 0))
                        }))
                      }
                    />
                  </div>
                </div>

                <div className="expenses-bank-grid-3">
                  <div className="expenses-field">
                    <label htmlFor="cm-amount-mode">Amount Layout</label>
                    <select
                      id="cm-amount-mode"
                      value={customMapping.amountMode}
                      onChange={(e) =>
                        setCustomMapping((prev) => ({ ...prev, amountMode: e.target.value }))
                      }
                    >
                      <option value="signed">Single Amount Column (± or DR/CR)</option>
                      <option value="split">Separate Debit &amp; Credit Columns</option>
                    </select>
                  </div>

                  {customMapping.amountMode === 'signed' ? (
                    <>
                      <div className="expenses-field">
                        <label htmlFor="cm-amount-col">Amount Column *</label>
                        <input
                          id="cm-amount-col"
                          type="text"
                          placeholder={customMapping.hasHeaderRow ? 'e.g. Amount' : 'e.g. 2'}
                          value={customMapping.amountColumn}
                          onChange={(e) =>
                            setCustomMapping((prev) => ({ ...prev, amountColumn: e.target.value }))
                          }
                        />
                      </div>
                      <div className="expenses-field">
                        <label htmlFor="cm-dir-col">DR/CR Direction Column (Optional)</label>
                        <input
                          id="cm-dir-col"
                          type="text"
                          placeholder={customMapping.hasHeaderRow ? 'e.g. DR/CR' : 'Optional'}
                          value={customMapping.directionColumn}
                          onChange={(e) =>
                            setCustomMapping((prev) => ({
                              ...prev,
                              directionColumn: e.target.value
                            }))
                          }
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="expenses-field">
                        <label htmlFor="cm-debit-col">Debit Column *</label>
                        <input
                          id="cm-debit-col"
                          type="text"
                          placeholder={customMapping.hasHeaderRow ? 'e.g. Debit Amount' : 'e.g. 3'}
                          value={customMapping.debitColumn}
                          onChange={(e) =>
                            setCustomMapping((prev) => ({ ...prev, debitColumn: e.target.value }))
                          }
                        />
                      </div>
                      <div className="expenses-field">
                        <label htmlFor="cm-credit-col">Credit Column *</label>
                        <input
                          id="cm-credit-col"
                          type="text"
                          placeholder={customMapping.hasHeaderRow ? 'e.g. Credit Amount' : 'e.g. 4'}
                          value={customMapping.creditColumn}
                          onChange={(e) =>
                            setCustomMapping((prev) => ({ ...prev, creditColumn: e.target.value }))
                          }
                        />
                      </div>
                    </>
                  )}
                </div>

                <div className="expenses-bank-grid-3">
                  <div className="expenses-field">
                    <label htmlFor="cm-narrative-col">Primary Narrative Column *</label>
                    <input
                      id="cm-narrative-col"
                      type="text"
                      placeholder={
                        customMapping.hasHeaderRow ? 'e.g. Narrative or Description' : 'e.g. 3'
                      }
                      value={customMapping.narrativeColumn}
                      onChange={(e) =>
                        setCustomMapping((prev) => ({ ...prev, narrativeColumn: e.target.value }))
                      }
                    />
                  </div>
                  <div className="expenses-field">
                    <label htmlFor="cm-ref-col">Secondary Reference Column (Optional)</label>
                    <input
                      id="cm-ref-col"
                      type="text"
                      placeholder={customMapping.hasHeaderRow ? 'e.g. Reference' : 'Optional'}
                      value={customMapping.secondaryNarrativeColumn}
                      onChange={(e) =>
                        setCustomMapping((prev) => ({
                          ...prev,
                          secondaryNarrativeColumn: e.target.value
                        }))
                      }
                    />
                  </div>
                  <div className="expenses-field">
                    <label htmlFor="cm-balance-col">Running Balance Column (Optional)</label>
                    <input
                      id="cm-balance-col"
                      type="text"
                      placeholder={customMapping.hasHeaderRow ? 'e.g. Balance' : 'e.g. 4'}
                      value={customMapping.balanceColumn}
                      onChange={(e) =>
                        setCustomMapping((prev) => ({ ...prev, balanceColumn: e.target.value }))
                      }
                    />
                  </div>
                </div>
              </fieldset>
            )}

            <div
              className="expenses-row-actions"
              style={{ justifyContent: 'space-between', alignItems: 'center' }}
            >
              <label className="expenses-check-row">
                <input
                  type="checkbox"
                  checked={saveCustomToAccount}
                  onChange={(e) => setSaveCustomToAccount(e.target.checked)}
                />
                <span>
                  Save{' '}
                  <strong>{BANK_PRESET_META[selectedPreset]?.shortLabel || selectedPreset}</strong>{' '}
                  {selectedPreset === 'custom' ? '& column mapping ' : ''}as default for{' '}
                  <strong>{currentWizardAccount?.label || 'this account'}</strong>
                </span>
              </label>

              <button
                type="button"
                className="btn"
                disabled={!selectedFileMeta || previewBusy || commitBusy}
                onClick={() => runStatementPreview()}
              >
                <Eye size={16} aria-hidden="true" />
                {previewBusy ? 'Parsing Statement…' : 'Parse & Preview Statement'}
              </button>
            </div>
          </div>

          {wizardError && (
            <div className="expenses-alert" role="alert" style={{ marginTop: '14px' }}>
              <span>
                <AlertTriangle size={16} aria-hidden="true" />
                {wizardError}
              </span>
            </div>
          )}

          {previewResult && !previewResult.needsCustomMapping && (
            <div className="expenses-panel" style={{ marginTop: '16px', marginBottom: 0 }}>
              <div className="expenses-panel-head">
                <div>
                  <h3 style={{ margin: '0 0 4px', fontSize: '1.08rem' }}>
                    Step 2 — Live Parsed Preview &amp; Duplicate Summary
                  </h3>
                  <p>
                    File <code>{previewResult.fileName}</code> · SHA-256{' '}
                    <code>{String(previewResult.fileSha256 || '').slice(0, 16)}…</code>
                    {previewResult.summary?.dateFrom
                      ? ` · Range ${previewResult.summary.dateFrom} to ${previewResult.summary.dateTo}`
                      : ''}
                  </p>
                </div>
              </div>

              {previewResult.exactFileAlreadyImported && (
                <div className="expenses-alert" role="alert">
                  <span>
                    <AlertTriangle size={16} aria-hidden="true" />
                    <strong>100% Duplicate Statement File:</strong> This exact file was already
                    committed to <strong>{previewResult.bankAccount?.label}</strong> on{' '}
                    {previewResult.existingImport?.importedDate} (
                    <code>{previewResult.existingImport?.importNumber}</code>). Re-committing is
                    blocked to prevent duplicate bank entries.
                  </span>
                </div>
              )}

              {!previewResult.exactFileAlreadyImported &&
                (previewResult.summary?.newCount ?? 0) === 0 &&
                (previewResult.invalidRows?.length ?? 0) === 0 && (
                  <div className="expenses-alert" role="alert">
                    <span>
                      <AlertTriangle size={16} aria-hidden="true" />
                      <strong>All Rows Already Imported:</strong> Every transaction in this
                      overlapping export ({previewResult.summary?.duplicateCount} row(s)) already
                      exists in <strong>{previewResult.bankAccount?.label}</strong>.
                    </span>
                  </div>
                )}

              {(previewResult.invalidRows?.length ?? 0) > 0 && (
                <div className="expenses-alert" role="alert">
                  <div>
                    <strong>
                      <AlertTriangle size={16} aria-hidden="true" />
                      {previewResult.invalidRows.length} Invalid Row(s) Must Be Resolved Before
                      Commit:
                    </strong>
                    <ul style={{ margin: '6px 0 0', paddingLeft: '20px' }}>
                      {previewResult.invalidRows.slice(0, 8).map((inv) => (
                        <li key={inv.rowNumber}>
                          Row {inv.rowNumber}: {inv.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              <div className="expenses-stats" aria-label="Statement preview totals">
                <div className="expenses-stat">
                  <span>New rows to import</span>
                  <strong>{previewResult.summary?.newCount ?? 0}</strong>
                  <span style={{ marginTop: '4px', marginBottom: 0 }}>
                    of {previewResult.summary?.totalParsedCount ?? 0} parsed
                  </span>
                </div>
                <div className="expenses-stat">
                  <span>Duplicates skipped</span>
                  <strong>{previewResult.summary?.duplicateCount ?? 0}</strong>
                  <span style={{ marginTop: '4px', marginBottom: 0 }}>
                    Overlapping rows auto-deduped
                  </span>
                </div>
                <div className="expenses-stat">
                  <span>New debits (expenses)</span>
                  <strong>{previewResult.summary?.newDebitCount ?? 0}</strong>
                  <span style={{ marginTop: '4px', marginBottom: 0 }}>
                    {formatAudCents(Math.abs(previewResult.summary?.newDebitTotalCents || 0))}
                  </span>
                </div>
                <div className="expenses-stat">
                  <span>New credits (deposits)</span>
                  <strong>{previewResult.summary?.newCreditCount ?? 0}</strong>
                  <span style={{ marginTop: '4px', marginBottom: 0 }}>
                    {formatAudCents(previewResult.summary?.newCreditTotalCents || 0)}
                  </span>
                </div>
              </div>

              {(previewResult.skippedInfoRows?.length ?? 0) > 0 && (
                <div className="expenses-policy-callout" role="note">
                  <FileSpreadsheet size={16} aria-hidden="true" />
                  <div>
                    <strong>
                      {previewResult.skippedInfoRows.length} non-transaction preamble/pending row(s)
                      skipped cleanly:
                    </strong>{' '}
                    {previewResult.skippedInfoRows
                      .slice(0, 4)
                      .map((s) => `Row ${s.rowNumber} (${s.reason})`)
                      .join(' · ')}
                    {previewResult.skippedInfoRows.length > 4
                      ? ` · +${previewResult.skippedInfoRows.length - 4} more`
                      : ''}
                  </div>
                </div>
              )}

              <div className="expenses-subtabs" aria-label="Filter preview rows">
                <button
                  type="button"
                  aria-pressed={previewRowFilter === 'all'}
                  onClick={() => setPreviewRowFilter('all')}
                >
                  All Parsed ({previewResult.rows?.length ?? 0})
                </button>
                <button
                  type="button"
                  aria-pressed={previewRowFilter === 'new'}
                  onClick={() => setPreviewRowFilter('new')}
                >
                  New to Import ({previewResult.summary?.newCount ?? 0})
                </button>
                <button
                  type="button"
                  aria-pressed={previewRowFilter === 'duplicates'}
                  onClick={() => setPreviewRowFilter('duplicates')}
                >
                  Duplicates Skipped ({previewResult.summary?.duplicateCount ?? 0})
                </button>
              </div>

              <div className="expenses-table-wrap">
                <table className="expenses-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Narrative</th>
                      <th>Direction</th>
                      <th style={{ textAlign: 'right' }}>Signed Amount</th>
                      <th style={{ textAlign: 'right' }}>Running Balance</th>
                      <th>Import Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePreviewRows.slice(0, 150).map((row) => (
                      <tr
                        key={`${row.sourceRowNumber}_${row.statementSequence}`}
                        className={row.isDuplicate ? 'expenses-bank-row-dup' : ''}
                      >
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <strong>{row.transactionDate}</strong>
                          <div className="expenses-person-email">
                            File row {row.sourceRowNumber}
                          </div>
                        </td>
                        <td>
                          <div>{row.narrative}</div>
                          <div className="expenses-person-email">
                            SHA-256: <code>{String(row.fingerprint || '').slice(0, 12)}</code>
                          </div>
                        </td>
                        <td>
                          {row.direction === 'debit' ? (
                            <span className="expenses-badge is-uat">
                              <ArrowUpRight size={12} aria-hidden="true" /> Debit
                            </span>
                          ) : (
                            <span className="expenses-badge is-inactive">
                              <ArrowDownLeft size={12} aria-hidden="true" /> Credit
                            </span>
                          )}
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            whiteSpace: 'nowrap',
                            fontVariantNumeric: 'tabular-nums'
                          }}
                        >
                          <strong>{formatAudCents(row.amountCents)}</strong>
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            whiteSpace: 'nowrap',
                            fontVariantNumeric: 'tabular-nums'
                          }}
                        >
                          {row.runningBalanceCents === null
                            ? '—'
                            : formatAudCents(row.runningBalanceCents)}
                        </td>
                        <td>
                          {row.isDuplicate ? (
                            <span className="expenses-badge is-inactive">Duplicate — Skipped</span>
                          ) : (
                            <span className="expenses-badge is-active">Will Import</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {visiblePreviewRows.length > 150 && (
                <p className="expenses-field-hint" style={{ marginTop: '8px' }}>
                  Showing first 150 of {visiblePreviewRows.length} preview rows. All{' '}
                  {previewResult.summary?.newCount ?? 0} new rows will be committed.
                </p>
              )}

              <div className="expenses-payment-summary-box" style={{ marginTop: '16px' }}>
                <div className="expenses-field">
                  <label htmlFor="bank-import-note">Import Audit Note (Optional)</label>
                  <input
                    id="bank-import-note"
                    type="text"
                    maxLength={300}
                    placeholder="e.g. December 2026 CBA NetBank monthly statement upload"
                    value={importNote}
                    onChange={(e) => setImportNote(e.target.value)}
                  />
                </div>
                <div
                  className="expenses-row-actions"
                  style={{ justifyContent: 'flex-end', alignItems: 'center' }}
                >
                  <button
                    type="button"
                    className="btn"
                    disabled={!canCommitPreview || commitBusy}
                    onClick={commitStatementImport}
                  >
                    <CheckCircle2 size={16} aria-hidden="true" />
                    {commitBusy
                      ? 'Committing to Canonical Bank Register…'
                      : `Commit ${previewResult.summary?.newCount ?? 0} New Row(s) to Bank Register`}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : subView === 'imports_accounts' ? (
        <div className="expenses-bank-history-wrap">
          <div className="expenses-panel-head">
            <div>
              <h3 style={{ margin: '0 0 4px', fontSize: '1.08rem' }}>
                Configured MWA Bank Accounts &amp; Default Presets
              </h3>
              <p>
                Logical bank account identifiers and saved custom mappings (zero raw BSB or full
                account numbers stored).
              </p>
            </div>
            {canManage && (
              <button type="button" className="expenses-btn-sm" onClick={openNewAccountDrawer}>
                <PlusCircle size={14} aria-hidden="true" /> Add Bank Account
              </button>
            )}
          </div>

          <div className="expenses-table-wrap" style={{ marginBottom: '22px' }}>
            <table className="expenses-table">
              <thead>
                <tr>
                  <th>Account Label &amp; ID</th>
                  <th>Institution</th>
                  <th>Default Preset</th>
                  <th>Custom Mapping</th>
                  <th>Status</th>
                  {canManage && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {accounts.map((acct) => (
                  <tr key={acct.id}>
                    <td>
                      <strong>{acct.label}</strong>
                      {acct.maskedSuffix ? ` (${acct.maskedSuffix})` : ''}
                      <div className="expenses-person-email">
                        <code>{acct.id}</code>
                      </div>
                    </td>
                    <td>{acct.institution || 'CBA'}</td>
                    <td>
                      {BANK_PRESET_META[acct.defaultPreset]?.shortLabel || acct.defaultPreset}
                    </td>
                    <td>
                      {acct.customMapping ? (
                        <span className="expenses-badge is-active">
                          Saved ({acct.customMapping.amountMode})
                        </span>
                      ) : (
                        <span className="expenses-person-email">Standard preset</span>
                      )}
                    </td>
                    <td>
                      <span
                        className={`expenses-badge ${acct.status === 'archived' ? 'is-inactive' : 'is-active'}`}
                      >
                        {acct.status === 'archived' ? 'Archived' : 'Active'}
                      </span>
                    </td>
                    {canManage && (
                      <td>
                        <button
                          type="button"
                          className="expenses-btn-sm"
                          onClick={() => openEditAccountDrawer(acct)}
                        >
                          <Settings size={14} aria-hidden="true" /> Configure
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 style={{ margin: '0 0 10px', fontSize: '1.08rem' }}>
            Statement Import History (<code>bankImports</code>)
          </h3>
          {(workspace?.imports || []).length === 0 ? (
            <div className="expenses-empty">
              No bank statements have been imported yet.
              {canManage && ' Open Upload Statement Wizard to import your first CBA CSV or XLSX.'}
            </div>
          ) : (
            <div className="expenses-table-wrap">
              <table className="expenses-table">
                <thead>
                  <tr>
                    <th>Import #</th>
                    <th>Account &amp; Preset</th>
                    <th>Statement File</th>
                    <th>Rows &amp; Dedup</th>
                    <th style={{ textAlign: 'right' }}>Debits / Credits</th>
                    <th>Imported By</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(workspace?.imports || []).map((imp) => {
                    const st = BANK_IMPORT_STATUS_META[imp.status] || {
                      label: imp.status,
                      tone: 'inactive'
                    };
                    return (
                      <tr key={imp.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <strong>{imp.importNumber || imp.id}</strong>
                          <div className="expenses-person-email">
                            {imp.importedDate} · {imp.financialYear}
                          </div>
                        </td>
                        <td>
                          <strong>{imp.bankAccountLabel || imp.bankAccountId}</strong>
                          <div className="expenses-person-email">
                            {BANK_PRESET_META[imp.preset]?.shortLabel || imp.preset}
                          </div>
                        </td>
                        <td>
                          <div>{imp.originalFileName}</div>
                          <div className="expenses-person-email">
                            SHA-256: <code>{String(imp.fileSha256 || '').slice(0, 12)}…</code>
                            {imp.dateFrom ? ` · ${imp.dateFrom} → ${imp.dateTo}` : ''}
                          </div>
                          {imp.voidReason && (
                            <div className="expenses-activity-note">
                              Void reason: {imp.voidReason}
                            </div>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <strong>{imp.rowCount} imported</strong>
                          <div className="expenses-person-email">
                            {imp.duplicateSkippedCount || 0} dup skipped
                          </div>
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            whiteSpace: 'nowrap',
                            fontVariantNumeric: 'tabular-nums'
                          }}
                        >
                          <div>
                            {imp.debitCount} debits:{' '}
                            <strong>{formatAudCents(imp.debitTotalCents || 0)}</strong>
                          </div>
                          <div className="expenses-person-email">
                            {imp.creditCount} credits: {formatAudCents(imp.creditTotalCents || 0)}
                          </div>
                        </td>
                        <td>
                          <div className="expenses-person-email">{imp.importedByEmail}</div>
                          <div className="expenses-person-email">
                            {formatSydneyDateTime(imp.createdAt)}
                          </div>
                        </td>
                        <td>
                          <span className={`expenses-badge is-${st.tone}`}>{st.label}</span>
                        </td>
                        <td>
                          <div className="expenses-row-actions">
                            <button
                              type="button"
                              className="expenses-btn-sm"
                              onClick={() => {
                                setImportFilterId(imp.id);
                                if (imp.status === 'voided') {
                                  setStatusFilter('reversed');
                                } else {
                                  setStatusFilter('');
                                }
                                setSubView('transactions');
                              }}
                            >
                              <Eye size={14} aria-hidden="true" /> View Rows
                            </button>
                            {canManage &&
                              (imp.status === 'completed' || imp.status === 'staged') && (
                                <button
                                  type="button"
                                  className="expenses-btn-sm"
                                  onClick={() => {
                                    setVoidingImport(imp);
                                    setVoidReason('');
                                    setVoidError('');
                                  }}
                                >
                                  <RotateCcw size={14} aria-hidden="true" />{' '}
                                  {imp.status === 'staged' ? 'Clean Up / Void' : 'Void'}
                                </button>
                              )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {canAudit && auditItems.length > 0 && (
            <div className="expenses-overview-activity">
              <h3 style={{ margin: 0, fontSize: '1.05rem' }}>
                <History size={16} aria-hidden="true" /> Recent Bank Import Audit Trail (
                <code>financeAudit</code>)
              </h3>
              <div className="expenses-activity-list">
                {auditItems.map((ev) => (
                  <div key={ev.id} className="expenses-activity-card">
                    <div className="expenses-activity-head">
                      <span className="expenses-badge">{formatActivityActionLabel(ev.action)}</span>
                      <span className="expenses-activity-time">
                        {formatSydneyDateTime(ev.timestamp)}
                      </span>
                    </div>
                    <div className="expenses-activity-meta">
                      By {ev.actorEmail}
                      {ev.note ? ` · ${ev.note}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div>
          <div className="expenses-toolbar" role="search" aria-label="Filter bank transactions">
            <input
              type="search"
              placeholder="Search narrative or date…"
              aria-label="Search bank transactions"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <select
              aria-label="Filter by bank account"
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
            >
              <option value="">All bank accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by direction"
              value={directionFilter}
              onChange={(e) => setDirectionFilter(e.target.value)}
            >
              <option value="">All directions (Debits &amp; Credits)</option>
              <option value="debit">Debits Only (Expense Outflows)</option>
              <option value="credit">Credits Only (Deposits / Inflows)</option>
            </select>
            <select
              aria-label="Filter by reconciliation status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">All active statuses</option>
              <option value="unmatched">Unmatched</option>
              <option value="suggested">Suggested Match</option>
              <option value="partially_matched">Partially Matched</option>
              <option value="reconciled">Reconciled</option>
              <option value="excluded">Excluded</option>
              <option value="reversed">Voided / Reversed</option>
            </select>
            {distinctFinancialYears.length > 0 && (
              <select
                aria-label="Filter by financial year"
                value={fyFilter}
                onChange={(e) => setFyFilter(e.target.value)}
              >
                <option value="">All financial years</option>
                {distinctFinancialYears.map((fy) => (
                  <option key={fy} value={fy}>
                    {fy}
                  </option>
                ))}
              </select>
            )}
            {(accountFilter ||
              directionFilter ||
              statusFilter ||
              fyFilter ||
              importFilterId ||
              searchQuery) && (
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={() => {
                  setAccountFilter('');
                  setDirectionFilter('');
                  setStatusFilter('');
                  setFyFilter('');
                  setImportFilterId('');
                  setSearchQuery('');
                }}
              >
                <X size={14} aria-hidden="true" /> Clear Filters
              </button>
            )}
          </div>

          {importFilterId && (
            <div className="expenses-policy-callout" role="status">
              <FileSpreadsheet size={16} aria-hidden="true" />
              <div style={{ flex: '1 1 auto' }}>
                Showing transactions from statement import <code>{importFilterId}</code>.
              </div>
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={() => setImportFilterId('')}
              >
                Show All Imports
              </button>
            </div>
          )}

          {transactions.length === 0 ? (
            <div className="expenses-empty">
              <p style={{ margin: '0 0 10px' }}>
                <strong>No bank transactions match the current filters.</strong>
              </p>
              {canManage ? (
                <button type="button" className="btn" onClick={() => setSubView('upload_wizard')}>
                  <Upload size={16} aria-hidden="true" /> Upload First Bank Statement (CSV / XLSX)
                </button>
              ) : (
                <p style={{ margin: 0 }}>
                  Once the Treasurer imports a CBA NetBank or CommBiz statement, transactions will
                  appear here chronologically.
                </p>
              )}
            </div>
          ) : (
            <>
              <div className="expenses-table-wrap">
                <table className="expenses-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Account</th>
                      <th>Statement Narrative</th>
                      <th>Direction</th>
                      <th style={{ textAlign: 'right' }}>Signed Amount</th>
                      <th style={{ textAlign: 'right' }}>Running Balance</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {transactions.map((tx) => {
                      const isCredit = tx.direction === 'credit';
                      const stMeta =
                        isCredit && tx.reconciliationStatus === 'unmatched'
                          ? {
                              label: 'Credit / Deposit (Non-Expense)',
                              tone: 'inactive'
                            }
                          : BANK_RECONCILIATION_STATUS_META[tx.reconciliationStatus] || {
                              label: tx.reconciliationStatus,
                              tone: 'inactive'
                            };
                      return (
                        <tr key={tx.id}>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <strong>{tx.transactionDate}</strong>
                            <div className="expenses-person-email">
                              {tx.financialYear} · #{tx.statementSequence}
                            </div>
                          </td>
                          <td>
                            <strong>{tx.bankAccountLabel || tx.bankAccountId}</strong>
                            <div className="expenses-person-email">
                              <code>{tx.bankAccountId}</code>
                            </div>
                          </td>
                          <td>
                            <div>{tx.narrative}</div>
                            <div className="expenses-person-email">
                              Fingerprint: <code>{String(tx.fingerprint || '').slice(0, 12)}</code>
                            </div>
                          </td>
                          <td>
                            {tx.direction === 'debit' ? (
                              <span className="expenses-badge is-uat">
                                <ArrowUpRight size={12} aria-hidden="true" /> Debit
                              </span>
                            ) : (
                              <span className="expenses-badge is-inactive">
                                <ArrowDownLeft size={12} aria-hidden="true" /> Credit
                              </span>
                            )}
                          </td>
                          <td
                            style={{
                              textAlign: 'right',
                              whiteSpace: 'nowrap',
                              fontVariantNumeric: 'tabular-nums'
                            }}
                          >
                            <strong>{formatAudCents(tx.amountCents)}</strong>
                          </td>
                          <td
                            style={{
                              textAlign: 'right',
                              whiteSpace: 'nowrap',
                              fontVariantNumeric: 'tabular-nums'
                            }}
                          >
                            {tx.runningBalanceCents === null
                              ? '—'
                              : formatAudCents(tx.runningBalanceCents)}
                          </td>
                          <td>
                            <span className={`expenses-badge is-${stMeta.tone}`}>
                              {stMeta.label}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {totalMatchedCount > transactions.length && (
                <p className="expenses-field-hint" style={{ marginTop: '8px' }}>
                  Showing latest {transactions.length} of {totalMatchedCount} matching transactions.
                </p>
              )}
            </>
          )}
        </div>
      )}

      {/* Bank Account Configuration Drawer */}
      {accountDrawerOpen && canManage && (
        <div
          className="expenses-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bank-account-drawer-title"
        >
          <form className="expenses-drawer" onSubmit={handleSaveBankAccount}>
            <div className="expenses-drawer-head">
              <div>
                <h2 id="bank-account-drawer-title">
                  <Building2 size={18} aria-hidden="true" />
                  {editingAccount ? 'Configure MWA Bank Account' : 'Add MWA Bank Account'}
                </h2>
                <p>
                  Configure a logical MWA bank account identifier and default statement preset.
                  Never enter raw BSB or full account numbers here.
                </p>
              </div>
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={() => setAccountDrawerOpen(false)}
              >
                <X size={15} aria-hidden="true" /> Close
              </button>
            </div>

            {acctError && (
              <div className="expenses-alert" role="alert">
                <span>
                  <AlertTriangle size={15} aria-hidden="true" />
                  {acctError}
                </span>
              </div>
            )}

            <div className="expenses-field">
              <label htmlFor="acct-label">Account Display Label *</label>
              <input
                id="acct-label"
                type="text"
                required
                maxLength={120}
                placeholder="e.g. MWA CBA Operating Account or MWA Building Fund"
                value={acctLabel}
                onChange={(e) => setAcctLabel(e.target.value)}
              />
            </div>

            {!editingAccount && (
              <div className="expenses-field">
                <label htmlFor="acct-slug">Account Slug ID (Optional — auto-generated)</label>
                <input
                  id="acct-slug"
                  type="text"
                  maxLength={64}
                  placeholder="e.g. cba-building-fund"
                  value={acctIdInput}
                  onChange={(e) => setAcctIdInput(e.target.value)}
                />
              </div>
            )}

            <div className="expenses-bank-grid-2">
              <div className="expenses-field">
                <label htmlFor="acct-inst">Financial Institution</label>
                <input
                  id="acct-inst"
                  type="text"
                  maxLength={60}
                  value={acctInstitution}
                  onChange={(e) => setAcctInstitution(e.target.value)}
                />
              </div>
              <div className="expenses-field">
                <label htmlFor="acct-suffix">Optional Masked Last-4 Suffix</label>
                <input
                  id="acct-suffix"
                  type="text"
                  maxLength={8}
                  placeholder="e.g. ****1234"
                  value={acctMaskedSuffix}
                  onChange={(e) => setAcctMaskedSuffix(e.target.value)}
                />
                <span className="expenses-field-hint">
                  Enter last 3–4 digits only (e.g. 1234 → ****1234).
                </span>
              </div>
            </div>

            <div className="expenses-field">
              <label htmlFor="acct-preset">Default Statement Preset</label>
              <select
                id="acct-preset"
                value={acctDefaultPreset}
                onChange={(e) => setAcctDefaultPreset(e.target.value)}
              >
                {Object.entries(BANK_PRESET_META).map(([id, meta]) => (
                  <option key={id} value={id}>
                    {meta.label}
                  </option>
                ))}
              </select>
            </div>

            {editingAccount && (
              <div className="expenses-field">
                <label htmlFor="acct-status">Account Status</label>
                <select
                  id="acct-status"
                  value={acctStatus}
                  onChange={(e) => setAcctStatus(e.target.value)}
                >
                  <option value="active">Active (Available for Uploads)</option>
                  <option value="archived">Archived (Read-Only Historical)</option>
                </select>
              </div>
            )}

            <div className="expenses-drawer-actions">
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={() => setAccountDrawerOpen(false)}
                disabled={acctSaving}
              >
                Cancel
              </button>
              <button type="submit" className="btn" disabled={acctSaving}>
                <Save size={15} aria-hidden="true" />
                {acctSaving ? 'Saving…' : 'Save Bank Account'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Non-Destructive Void Import Modal */}
      {voidingImport && canManage && (
        <div
          className="expenses-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="void-bank-import-title"
        >
          <form className="expenses-modal" onSubmit={handleVoidImport}>
            <div className="expenses-panel-head" style={{ marginBottom: 0 }}>
              <div>
                <h3 id="void-bank-import-title" style={{ margin: '0 0 4px' }}>
                  Void Bank Statement Import ({voidingImport.importNumber || voidingImport.id})
                </h3>
                <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)' }}>
                  Non-destructively marks this import <code>voided</code> and its{' '}
                  {voidingImport.rowCount} imported row(s) <code>reversed</code> under 7-year
                  statutory retention, unblocking a clean re-import.
                </p>
              </div>
            </div>

            {voidError && (
              <div className="expenses-alert" role="alert" style={{ margin: 0 }}>
                <span>
                  <AlertTriangle size={15} aria-hidden="true" />
                  {voidError}
                </span>
              </div>
            )}

            <div className="expenses-field">
              <label htmlFor="void-import-reason">Mandatory Audit Reason *</label>
              <textarea
                id="void-import-reason"
                rows={3}
                required
                minLength={3}
                maxLength={500}
                placeholder="e.g. Uploaded to wrong MWA bank account or wrong custom column mapping"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
              />
            </div>

            <div className="expenses-row-actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={() => setVoidingImport(null)}
                disabled={voidBusy}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn"
                disabled={voidBusy || voidReason.trim().length < 3}
              >
                <RotateCcw size={15} aria-hidden="true" />
                {voidBusy ? 'Voiding Import…' : 'Confirm Void Import'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* VS-12 Non-Expense Debit Exclusion Modal */}
      {excludingTx && canManage && (
        <div
          className="expenses-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="exclude-debit-title"
        >
          <form className="expenses-modal" onSubmit={handleExcludeDebit}>
            <div className="expenses-panel-head" style={{ marginBottom: 0 }}>
              <div>
                <h3 id="exclude-debit-title" style={{ margin: '0 0 4px' }}>
                  Exclude Non-Expense Bank Debit (
                  {formatAudCents(excludingTx.absAmountCents || Math.abs(excludingTx.amountCents))})
                </h3>
                <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)' }}>
                  {excludingTx.transactionDate} · {excludingTx.narrative}
                </p>
              </div>
            </div>

            {excludeError && (
              <div className="expenses-alert" role="alert" style={{ margin: 0 }}>
                <span>
                  <AlertTriangle size={15} aria-hidden="true" />
                  {excludeError}
                </span>
              </div>
            )}

            <div className="expenses-field">
              <label htmlFor="exclude-debit-category">Non-Expense Category *</label>
              <select
                id="exclude-debit-category"
                value={excludeCategory}
                onChange={(e) => setExcludeCategory(e.target.value)}
              >
                {(queueData?.exclusionCategories || RECONCILIATION_EXCLUSION_CATEGORIES).map(
                  (c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  )
                )}
              </select>
            </div>

            <div className="expenses-field">
              <label htmlFor="exclude-debit-reason">Mandatory Audit Reason *</label>
              <textarea
                id="exclude-debit-reason"
                rows={3}
                required
                minLength={3}
                maxLength={500}
                placeholder="e.g. Monthly CBA CommBiz account service fee"
                value={excludeReason}
                onChange={(e) => setExcludeReason(e.target.value)}
              />
            </div>

            <div className="expenses-row-actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={() => setExcludingTx(null)}
                disabled={excludeBusy}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn"
                disabled={excludeBusy || excludeReason.trim().length < 3}
              >
                <Ban size={15} aria-hidden="true" />
                {excludeBusy ? 'Excluding…' : 'Confirm Exclusion'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* VS-12 / VS-13 Unlink Reconciliation Modal (Per-Line or All) */}
      {unlinkingTx && canManage && (
        <div
          className="expenses-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="unlink-debit-title"
        >
          <form className="expenses-modal" onSubmit={handleUnlinkMatch}>
            <div className="expenses-panel-head" style={{ marginBottom: 0 }}>
              <div>
                <h3 id="unlink-debit-title" style={{ margin: '0 0 4px' }}>
                  {unlinkTarget
                    ? `Reverse Allocation Line (${unlinkTarget.label})`
                    : `Unlink All Allocations (${formatAudCents(unlinkingTx.absAmountCents || Math.abs(unlinkingTx.amountCents))})`}
                </h3>
                <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)' }}>
                  Non-destructively reverses the selected reconciliation record(s) in{' '}
                  <code>financeAudit</code> and recalculates bank debit and claim balances.
                </p>
              </div>
            </div>

            {unlinkError && (
              <div className="expenses-alert" role="alert" style={{ margin: 0 }}>
                <span>
                  <AlertTriangle size={15} aria-hidden="true" />
                  {unlinkError}
                </span>
              </div>
            )}

            <div className="expenses-field">
              <label htmlFor="unlink-debit-reason">Mandatory Audit Reason *</label>
              <textarea
                id="unlink-debit-reason"
                rows={3}
                required
                minLength={3}
                maxLength={500}
                placeholder="e.g. Incorrect split amount; reversing line to re-allocate accurately"
                value={unlinkReason}
                onChange={(e) => setUnlinkReason(e.target.value)}
              />
            </div>

            <div className="expenses-row-actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={() => {
                  setUnlinkingTx(null);
                  setUnlinkTarget(null);
                }}
                disabled={unlinkBusy}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn"
                disabled={unlinkBusy || unlinkReason.trim().length < 3}
              >
                <Link2Off size={15} aria-hidden="true" />
                {unlinkBusy
                  ? 'Reversing…'
                  : unlinkTarget
                    ? 'Confirm Reverse Line'
                    : 'Confirm Unlink All'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* VS-13 Split / Grouped Allocation Drawer */}
      {splitTx &&
        canManage &&
        (() => {
          const debitAbsCents = splitTx.absAmountCents || Math.abs(splitTx.amountCents);
          const alreadyAllocatedCents = Number(splitTx.allocatedAmountCents ?? 0);
          const claimBatchCents = splitClaimRows.reduce(
            (sum, r) => sum + (parseAudDollarsToCents(r.amountDollars) || 0),
            0
          );
          const adjBatchCents = splitAdjRows.reduce(
            (sum, r) => sum + (parseAudDollarsToCents(r.amountDollars) || 0),
            0
          );
          const batchTotalCents = claimBatchCents + adjBatchCents;
          const remainingAfterCents = debitAbsCents - alreadyAllocatedCents - batchTotalCents;
          const isOverAllocated = remainingAfterCents < 0;
          const allocatableClaims = Array.isArray(queueData?.manualCandidates?.allocatableClaims)
            ? queueData.manualCandidates.allocatableClaims
            : Array.isArray(queueData?.manualCandidates?.claims)
              ? queueData.manualCandidates.claims
              : [];
          const qSplit = splitPickerSearch.trim().toLowerCase();
          const availableClaims = allocatableClaims.filter((c) => {
            if (splitClaimRows.some((r) => r.expenseId === c.targetId)) return false;
            if (!qSplit) return true;
            const hay =
              `${c.claimNumber || ''} ${c.payeeDisplayLabel || ''} ${c.description || ''}`.toLowerCase();
            return hay.includes(qSplit);
          });

          return (
            <div
              className="expenses-drawer-backdrop"
              role="dialog"
              aria-modal="true"
              aria-labelledby="split-allocate-drawer-title"
            >
              <form className="expenses-drawer" onSubmit={handleSubmitSplitAllocation}>
                <div className="expenses-drawer-head">
                  <div>
                    <h3 id="split-allocate-drawer-title" style={{ margin: '0 0 4px' }}>
                      Split / Grouped Debit Allocation
                    </h3>
                    <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)' }}>
                      {splitTx.transactionDate} · {splitTx.narrative}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={() => setSplitTx(null)}
                    disabled={splitBusy}
                  >
                    <X size={15} aria-hidden="true" /> Close
                  </button>
                </div>

                <div className="expenses-payment-summary-box">
                  <div className="expenses-alloc-row">
                    <span>Bank Debit Total:</span>
                    <strong>{formatAudCents(debitAbsCents)}</strong>
                  </div>
                  {alreadyAllocatedCents > 0 && (
                    <div className="expenses-alloc-row">
                      <span>Already Allocated:</span>
                      <strong>{formatAudCents(alreadyAllocatedCents)}</strong>
                    </div>
                  )}
                  <div className="expenses-alloc-row">
                    <span>
                      This Batch ({splitClaimRows.length} claims, {splitAdjRows.length} adj):
                    </span>
                    <strong>{formatAudCents(batchTotalCents)}</strong>
                  </div>
                  <div className="expenses-alloc-row">
                    <span>Remaining Unallocated:</span>
                    <strong style={{ color: isOverAllocated ? '#b91c1c' : undefined }}>
                      {formatAudCents(remainingAfterCents)}
                      {isOverAllocated
                        ? ' (Over-allocated!)'
                        : remainingAfterCents === 0
                          ? ' (Fully Reconciled)'
                          : ' (Partial)'}
                    </strong>
                  </div>
                </div>

                {splitError && (
                  <div className="expenses-alert" role="alert" style={{ margin: 0 }}>
                    <span>
                      <AlertTriangle size={15} aria-hidden="true" />
                      {splitError}
                    </span>
                  </div>
                )}

                <div className="expenses-field">
                  <label>Selected Claim Allocations ({splitClaimRows.length})</label>
                  {splitClaimRows.length === 0 ? (
                    <div className="expenses-person-email">
                      Pick one or more eligible claims below for grouped or partial/instalment
                      reconciliation.
                    </div>
                  ) : (
                    <div className="expenses-alloc-list">
                      {splitClaimRows.map((row) => (
                        <div key={row.expenseId} className="expenses-alloc-card">
                          <div className="expenses-alloc-row">
                            <div>
                              <strong>{row.claimNumber}</strong> · {row.payeeDisplayLabel}
                              <div className="expenses-person-email">
                                Unreconciled balance: {formatAudCents(row.maxCents)}
                              </div>
                            </div>
                            <div className="expenses-alloc-amount-box">
                              <span>$</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                aria-label={`Allocation amount for ${row.claimNumber}`}
                                value={row.amountDollars}
                                onChange={(e) =>
                                  setSplitClaimRows((prev) =>
                                    prev.map((x) =>
                                      x.expenseId === row.expenseId
                                        ? { ...x, amountDollars: e.target.value }
                                        : x
                                    )
                                  )
                                }
                              />
                              <button
                                type="button"
                                className="expenses-btn-sm"
                                onClick={() =>
                                  setSplitClaimRows((prev) =>
                                    prev.filter((x) => x.expenseId !== row.expenseId)
                                  )
                                }
                              >
                                <Trash2 size={14} aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="expenses-field">
                  <label htmlFor="split-claim-search">Add Eligible Claim</label>
                  <input
                    id="split-claim-search"
                    type="search"
                    placeholder="Search claim #, payee, or description…"
                    value={splitPickerSearch}
                    onChange={(e) => setSplitPickerSearch(e.target.value)}
                  />
                  <div className="expenses-recon-manual-list" style={{ marginTop: '6px' }}>
                    {availableClaims.slice(0, 12).map((c) => (
                      <div key={c.targetId} className="expenses-recon-candidate">
                        <div className="expenses-recon-candidate-head">
                          <div>
                            <strong>{c.claimNumber}</strong> · {c.payeeDisplayLabel}
                            <div className="expenses-person-email">
                              {c.status} · Remaining: {formatAudCents(c.amountCents)}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={() => addClaimToSplit(c)}
                          >
                            <PlusCircle size={14} aria-hidden="true" /> Add
                          </button>
                        </div>
                      </div>
                    ))}
                    {availableClaims.length === 0 && (
                      <div className="expenses-person-email">
                        No more matching claims available.
                      </div>
                    )}
                  </div>
                </div>

                <div className="expenses-field">
                  <div className="expenses-alloc-row">
                    <label style={{ margin: 0 }}>
                      Non-Expense Split Adjustments ({splitAdjRows.length})
                    </label>
                    <button
                      type="button"
                      className="expenses-btn-sm"
                      onClick={addAdjustmentToSplit}
                    >
                      <PlusCircle size={14} aria-hidden="true" /> Add Bank Fee / Adjustment
                    </button>
                  </div>
                  {splitAdjRows.map((adj, idx) => (
                    <div key={adj.key} className="expenses-alloc-card" style={{ marginTop: '6px' }}>
                      <div className="expenses-bank-grid-2">
                        <select
                          aria-label={`Adjustment ${idx + 1} category`}
                          value={adj.category}
                          onChange={(e) =>
                            setSplitAdjRows((prev) =>
                              prev.map((x) =>
                                x.key === adj.key ? { ...x, category: e.target.value } : x
                              )
                            )
                          }
                        >
                          {(
                            queueData?.exclusionCategories || RECONCILIATION_EXCLUSION_CATEGORIES
                          ).map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                        <div className="expenses-alloc-amount-box">
                          <span>$</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="0.00"
                            aria-label={`Adjustment ${idx + 1} amount`}
                            value={adj.amountDollars}
                            onChange={(e) =>
                              setSplitAdjRows((prev) =>
                                prev.map((x) =>
                                  x.key === adj.key ? { ...x, amountDollars: e.target.value } : x
                                )
                              )
                            }
                          />
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={() =>
                              setSplitAdjRows((prev) => prev.filter((x) => x.key !== adj.key))
                            }
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                      <input
                        type="text"
                        placeholder="Mandatory audit reason (e.g. CommBiz international wire fee)"
                        value={adj.reason}
                        onChange={(e) =>
                          setSplitAdjRows((prev) =>
                            prev.map((x) =>
                              x.key === adj.key ? { ...x, reason: e.target.value } : x
                            )
                          )
                        }
                      />
                    </div>
                  ))}
                </div>

                <div className="expenses-field">
                  <label htmlFor="split-alloc-note">Optional Reconciliation Note</label>
                  <input
                    id="split-alloc-note"
                    type="text"
                    maxLength={500}
                    placeholder="e.g. Grouped EFT covering 2 facilities claims + $5 bank fee"
                    value={splitNote}
                    onChange={(e) => setSplitNote(e.target.value)}
                  />
                </div>

                <div className="expenses-drawer-actions">
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={() => setSplitTx(null)}
                    disabled={splitBusy}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn"
                    disabled={
                      splitBusy ||
                      isOverAllocated ||
                      batchTotalCents <= 0 ||
                      (splitClaimRows.length === 0 && splitAdjRows.length === 0)
                    }
                  >
                    <CheckCircle2 size={15} aria-hidden="true" />
                    {splitBusy ? 'Saving Split…' : 'Confirm Split Allocation'}
                  </button>
                </div>
              </form>
            </div>
          );
        })()}

      {/* VS-12 Restore Excluded Debit Modal */}
      {restoringTx && canManage && (
        <div
          className="expenses-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="restore-debit-title"
        >
          <form className="expenses-modal" onSubmit={handleRestoreExcluded}>
            <div className="expenses-panel-head" style={{ marginBottom: 0 }}>
              <div>
                <h3 id="restore-debit-title" style={{ margin: '0 0 4px' }}>
                  Restore Excluded Bank Debit (
                  {formatAudCents(restoringTx.absAmountCents || Math.abs(restoringTx.amountCents))})
                </h3>
                <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)' }}>
                  Returns this debit to the Unmatched queue with a full <code>financeAudit</code>{' '}
                  entry.
                </p>
              </div>
            </div>

            {restoreError && (
              <div className="expenses-alert" role="alert" style={{ margin: 0 }}>
                <span>
                  <AlertTriangle size={15} aria-hidden="true" />
                  {restoreError}
                </span>
              </div>
            )}

            <div className="expenses-field">
              <label htmlFor="restore-debit-reason">Mandatory Audit Reason *</label>
              <textarea
                id="restore-debit-reason"
                rows={3}
                required
                minLength={3}
                maxLength={500}
                placeholder="e.g. Confirmed this debit corresponds to an eligible expense claim"
                value={restoreReason}
                onChange={(e) => setRestoreReason(e.target.value)}
              />
            </div>

            <div className="expenses-row-actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={() => setRestoringTx(null)}
                disabled={restoreBusy}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn"
                disabled={restoreBusy || restoreReason.trim().length < 3}
              >
                <RotateCcw size={15} aria-hidden="true" />
                {restoreBusy ? 'Restoring…' : 'Confirm Restore'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
