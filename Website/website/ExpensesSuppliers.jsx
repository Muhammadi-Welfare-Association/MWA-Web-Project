import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Building2,
  CheckCircle2,
  Edit3,
  Landmark,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle
} from 'lucide-react';
import {
  DEFAULT_EXPENSE_CATEGORIES,
  PAYEE_VERIFICATION_META,
  SUPPLIER_STATUS_META,
  formatAustralianAbn,
  formatSydneyDateTime,
  validateAustralianAbnClient
} from './expenses-model.mjs';

function makeIdempotencyKey(prefix, id = 'new') {
  return `${prefix}:${String(id).slice(0, 32)}:${Date.now()}`;
}

export default function ExpensesSuppliers({
  api,
  principal,
  categories = DEFAULT_EXPENSE_CATEGORIES,
  onSuppliersChanged = null
}) {
  const safeCategories = categories.length ? categories : DEFAULT_EXPENSE_CATEGORIES;
  const caps = useMemo(() => new Set(principal?.capabilities || []), [principal]);
  const [canManage, setCanManage] = useState(caps.has('suppliers.manage'));
  const [canVerifyPayees, setCanVerifyPayees] = useState(caps.has('payees.verify'));

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [bankFilter, setBankFilter] = useState('all');

  // Add / Edit Supplier drawer state.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState(null);
  const [name, setName] = useState('');
  const [abn, setAbn] = useState('');
  const [defaultCategory, setDefaultCategory] = useState('');
  const [status, setStatus] = useState('active');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [editBankSection, setEditBankSection] = useState(false);
  const [accountHolder, setAccountHolder] = useState('');
  const [bsb, setBsb] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [saving, setSaving] = useState(false);
  const [drawerError, setDrawerError] = useState('');
  const [conflict, setConflict] = useState(false);

  // Archive / Reactivate modal state.
  const [statusTarget, setStatusTarget] = useState(null);
  const [targetNextStatus, setTargetNextStatus] = useState('archived');
  const [statusReason, setStatusReason] = useState('');
  const [statusSaving, setStatusSaving] = useState(false);
  const [statusError, setStatusError] = useState('');

  // Inline Dual-Control Bank Verification modal state.
  const [verifyTarget, setVerifyTarget] = useState(null);
  const [verifyDecision, setVerifyDecision] = useState('verify');
  const [verifyNote, setVerifyNote] = useState('');
  const [verifySaving, setVerifySaving] = useState(false);
  const [verifyError, setVerifyError] = useState('');

  const loadSuppliers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api('suppliers');
      setItems(Array.isArray(data.items) ? data.items : []);
      if (typeof data.canManage === 'boolean') setCanManage(data.canManage);
      if (typeof data.canVerifyPayees === 'boolean') setCanVerifyPayees(data.canVerifyPayees);
    } catch (err) {
      setError(err?.message || 'Could not load MWA supplier directory.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    loadSuppliers();
  }, [loadSuppliers]);

  const stats = useMemo(() => {
    let active = 0;
    let verifiedBank = 0;
    let pendingBank = 0;
    let archivedOrInactive = 0;
    for (const sup of items) {
      if (sup.status === 'active') active += 1;
      else archivedOrInactive += 1;
      const pv = sup.payeeSummary?.verificationStatus || 'missing';
      if (pv === 'verified') verifiedBank += 1;
      else if (pv === 'pending_verification') pendingBank += 1;
    }
    return { total: items.length, active, verifiedBank, pendingBank, archivedOrInactive };
  }, [items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((sup) => {
      if (statusFilter !== 'all' && sup.status !== statusFilter) return false;
      const pv = sup.payeeSummary?.verificationStatus || 'missing';
      if (bankFilter !== 'all' && pv !== bankFilter) return false;
      if (q) {
        const hay = [
          sup.name,
          sup.abn,
          sup.abnFormatted,
          sup.defaultCategory,
          sup.contactEmail,
          sup.contactPhone,
          sup.payeeSummary?.maskedBsb,
          sup.payeeSummary?.maskedAccountNumber
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, search, statusFilter, bankFilter]);

  const abnCheck = useMemo(() => validateAustralianAbnClient(abn), [abn]);

  function openCreateDrawer() {
    setEditingSupplier(null);
    setName('');
    setAbn('');
    setDefaultCategory('');
    setStatus('active');
    setContactEmail('');
    setContactPhone('');
    setNotes('');
    setEditBankSection(false);
    setAccountHolder('');
    setBsb('');
    setAccountNumber('');
    setDrawerError('');
    setConflict(false);
    setDrawerOpen(true);
  }

  function openEditDrawer(sup) {
    setEditingSupplier(sup);
    setName(sup.name || '');
    setAbn(sup.abnFormatted || formatAustralianAbn(sup.abn || ''));
    setDefaultCategory(sup.defaultCategory || '');
    setStatus(sup.status || 'active');
    setContactEmail(sup.contactEmail || '');
    setContactPhone(sup.contactPhone || '');
    setNotes(sup.notes || '');
    setEditBankSection(false);
    setAccountHolder('');
    setBsb('');
    setAccountNumber('');
    setDrawerError('');
    setConflict(false);
    setDrawerOpen(true);
  }

  function closeDrawer() {
    if (saving) return;
    setDrawerOpen(false);
    setEditingSupplier(null);
    setDrawerError('');
    setConflict(false);
  }

  async function handleSaveSupplier(event) {
    event.preventDefault();
    if (!canManage || saving) return;
    setDrawerError('');
    setConflict(false);
    setNotice('');

    if (!name.trim()) {
      setDrawerError('Supplier name is required.');
      return;
    }
    if (!abnCheck.valid) {
      setDrawerError(abnCheck.error || 'Enter a valid 11-digit Australian Business Number.');
      return;
    }

    const bankDetails = editBankSection
      ? {
          accountHolder: accountHolder.trim(),
          bsb: bsb.trim(),
          accountNumber: accountNumber.trim()
        }
      : null;

    if (editBankSection) {
      if (!bankDetails.accountHolder || !bankDetails.bsb || !bankDetails.accountNumber) {
        setDrawerError(
          'Enter Account Holder, 6-digit BSB, and Account Number to save encrypted bank details, or collapse the bank section.'
        );
        return;
      }
    }

    setSaving(true);
    try {
      const endpoint = editingSupplier ? `suppliers/${editingSupplier.id}` : 'suppliers';
      const result = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          supplierId: editingSupplier?.id || null,
          name: name.trim(),
          abn: abnCheck.digits || null,
          defaultCategory: defaultCategory || null,
          status,
          contactEmail: contactEmail.trim() || null,
          contactPhone: contactPhone.trim() || null,
          notes: notes.trim() || null,
          bankDetails,
          expectedVersion: editingSupplier ? Number(editingSupplier.version) : null,
          idempotencyKey: makeIdempotencyKey(
            editingSupplier ? 'sup-upd' : 'sup-new',
            editingSupplier?.id || 'create'
          )
        })
      });
      setDrawerOpen(false);
      setEditingSupplier(null);
      setNotice(
        editingSupplier
          ? `Updated supplier "${result.supplier?.name || name.trim()}" (v${result.supplier?.version ?? ''})${bankDetails ? ' — bank details reset to Pending Verification.' : '.'}`
          : `Added supplier "${result.supplier?.name || name.trim()}"${bankDetails ? ' with encrypted bank details pending independent Office Bearer verification.' : '.'}`
      );
      await loadSuppliers();
      onSuppliersChanged?.();
    } catch (err) {
      if (err?.status === 409 && err?.code === 'version-conflict') setConflict(true);
      setDrawerError(err?.message || 'Could not save supplier.');
    } finally {
      setSaving(false);
    }
  }

  function openStatusModal(sup, nextStatus) {
    setStatusTarget(sup);
    setTargetNextStatus(nextStatus);
    setStatusReason('');
    setStatusError('');
  }

  async function handleConfirmStatus(event) {
    event.preventDefault();
    if (!statusTarget || !canManage || statusSaving) return;
    setStatusSaving(true);
    setStatusError('');
    setNotice('');
    try {
      const result = await api(`suppliers/${statusTarget.id}/status`, {
        method: 'POST',
        body: JSON.stringify({
          status: targetNextStatus,
          reason: statusReason.trim(),
          expectedVersion: Number(statusTarget.version),
          idempotencyKey: makeIdempotencyKey(`sup-${targetNextStatus}`, statusTarget.id)
        })
      });
      setStatusTarget(null);
      setNotice(
        `Supplier "${result.supplier?.name || statusTarget.name}" status updated to ${SUPPLIER_STATUS_META[targetNextStatus]?.label || targetNextStatus}.`
      );
      await loadSuppliers();
      onSuppliersChanged?.();
    } catch (err) {
      setStatusError(err?.message || 'Could not update supplier status.');
    } finally {
      setStatusSaving(false);
    }
  }

  function openVerifyModal(sup, initialDecision) {
    setVerifyTarget(sup);
    setVerifyDecision(initialDecision);
    setVerifyNote('');
    setVerifyError('');
  }

  async function handleConfirmVerify(event) {
    event.preventDefault();
    if (!verifyTarget?.payeeSummary?.id || !canVerifyPayees || verifySaving) return;
    setVerifySaving(true);
    setVerifyError('');
    setNotice('');
    try {
      const payee = verifyTarget.payeeSummary;
      await api('payees/verify', {
        method: 'POST',
        body: JSON.stringify({
          payeeId: payee.id,
          decision: verifyDecision,
          note: verifyNote.trim(),
          expectedVersion: Number(payee.version),
          idempotencyKey: makeIdempotencyKey(`sup-payee-${verifyDecision}`, payee.id)
        })
      });
      setVerifyTarget(null);
      setNotice(
        verifyDecision === 'verify'
          ? `Verified encrypted bank details for supplier "${verifyTarget.name}".`
          : `Rejected bank details for supplier "${verifyTarget.name}" (status set to Suspended).`
      );
      await loadSuppliers();
      onSuppliersChanged?.();
    } catch (err) {
      setVerifyError(err?.message || 'Could not record bank verification decision.');
    } finally {
      setVerifySaving(false);
    }
  }

  return (
    <div className="expenses-panel">
      <div className="expenses-panel-head">
        <div>
          <h2>
            <Building2
              size={20}
              aria-hidden="true"
              style={{ verticalAlign: '-3px', marginRight: '8px' }}
            />
            Suppliers Directory
          </h2>
          <p>
            Manage MWA suppliers with official ATO 11-digit ABN modulus-89 checksum validation,
            AES-256-GCM encrypted payee bank links, and dual-control Office Bearer verification.
          </p>
        </div>
        <div className="expenses-row-actions">
          <button
            type="button"
            className="expenses-btn-sm"
            onClick={() => loadSuppliers()}
            disabled={loading}
          >
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>
          {canManage && (
            <button type="button" className="btn" onClick={openCreateDrawer}>
              <Plus size={16} aria-hidden="true" /> Add Supplier
            </button>
          )}
        </div>
      </div>

      {!canManage && (
        <div className="expenses-notice" role="status">
          <ShieldAlert size={16} aria-hidden="true" />
          <span>
            <strong>Read-only directory:</strong> Only the Treasurer can add, edit, or archive
            suppliers.
            {canVerifyPayees
              ? ' As an Office Bearer, you can verify or reject pending supplier bank details below.'
              : ''}
          </span>
        </div>
      )}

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

      <div className="expenses-stats">
        <div className="expenses-stat">
          <span>Active suppliers</span>
          <strong>{stats.active}</strong>
        </div>
        <div className="expenses-stat">
          <span>Verified bank details</span>
          <strong>{stats.verifiedBank}</strong>
        </div>
        <div className="expenses-stat">
          <span>Pending bank verification</span>
          <strong>{stats.pendingBank}</strong>
        </div>
        <div className="expenses-stat">
          <span>Inactive / archived</span>
          <strong>{stats.archivedOrInactive}</strong>
        </div>
      </div>

      <div className="expenses-toolbar">
        <input
          type="search"
          aria-label="Search suppliers by name, ABN, category, email, or masked bank details"
          placeholder="Search by supplier name, ABN, category, email, or masked BSB/account…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Filter suppliers by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="all">All statuses</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
          <option value="archived">Archived</option>
        </select>
        <select
          aria-label="Filter suppliers by bank verification status"
          value={bankFilter}
          onChange={(e) => setBankFilter(e.target.value)}
        >
          <option value="all">All bank statuses</option>
          <option value="verified">Bank Verified</option>
          <option value="pending_verification">Pending Verification</option>
          <option value="suspended">Suspended / Rejected</option>
          <option value="missing">No Bank Linked</option>
        </select>
      </div>

      {loading ? (
        <div className="expenses-empty" role="status">
          Loading MWA suppliers directory…
        </div>
      ) : filtered.length === 0 ? (
        <div className="expenses-empty">
          {items.length === 0
            ? 'No suppliers have been added yet.'
            : 'No suppliers match your current search or filters.'}
        </div>
      ) : (
        <div className="expenses-table-wrap">
          <table className="expenses-table">
            <thead>
              <tr>
                <th>Supplier</th>
                <th>ABN (ATO Mod-89)</th>
                <th>Encrypted Bank Details</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((sup) => {
                const stMeta = SUPPLIER_STATUS_META[sup.status] || {
                  label: sup.status,
                  tone: 'inactive'
                };
                const payee = sup.payeeSummary || null;
                const pvKey = payee?.verificationStatus || 'missing';
                const pvMeta = PAYEE_VERIFICATION_META[pvKey] || PAYEE_VERIFICATION_META.missing;

                return (
                  <tr key={sup.id}>
                    <td>
                      <span className="expenses-person-name">{sup.name}</span>
                      <div className="expenses-person-email">
                        {[sup.contactEmail, sup.contactPhone].filter(Boolean).join(' · ') || '—'}
                      </div>
                      <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
                        {sup.defaultCategory && (
                          <span className="expenses-badge">{sup.defaultCategory}</span>
                        )}
                        <span className="expenses-badge">v{sup.version}</span>
                      </div>
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {sup.abnFormatted ? (
                        <>
                          <code>{sup.abnFormatted}</code>
                          <div
                            style={{ fontSize: '12px', color: 'var(--brand)', marginTop: '4px' }}
                          >
                            <CheckCircle2
                              size={12}
                              aria-hidden="true"
                              style={{ verticalAlign: '-2px', marginRight: '4px' }}
                            />
                            Checksum valid
                          </div>
                        </>
                      ) : (
                        <span style={{ color: 'var(--muted)' }}>Not provided</span>
                      )}
                    </td>
                    <td>
                      {payee ? (
                        <>
                          <div className="expenses-pill-row">
                            <span className={`expenses-badge is-${pvMeta.tone}`}>
                              {pvMeta.label}
                            </span>
                          </div>
                          <div style={{ fontWeight: 600, marginTop: '4px', fontSize: '13px' }}>
                            {payee.maskedAccountHolder || '—'}
                          </div>
                          <div className="expenses-person-email">
                            BSB: <code>{payee.maskedBsb}</code> · Acct:{' '}
                            <code>{payee.maskedAccountNumber}</code>
                          </div>
                          {payee.verificationStatus === 'verified' && payee.verifiedByEmail && (
                            <div
                              style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '3px' }}
                            >
                              Verified by {payee.verifiedByEmail}
                              {payee.verifiedAt
                                ? ` · ${formatSydneyDateTime(payee.verifiedAt)}`
                                : ''}
                            </div>
                          )}
                          {payee.verificationStatus === 'pending_verification' &&
                            canVerifyPayees &&
                            !payee.canVerifyByActor && (
                              <div
                                style={{
                                  fontSize: '12px',
                                  color: 'var(--muted)',
                                  marginTop: '3px'
                                }}
                              >
                                Edited by you — independent Office Bearer required
                              </div>
                            )}
                        </>
                      ) : (
                        <span className="expenses-badge is-inactive">No bank linked</span>
                      )}
                    </td>
                    <td>
                      <span className={`expenses-badge is-${stMeta.tone}`}>{stMeta.label}</span>
                    </td>
                    <td>
                      <div className="expenses-row-actions">
                        {canManage && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={() => openEditDrawer(sup)}
                          >
                            <Edit3 size={13} aria-hidden="true" /> Edit
                          </button>
                        )}
                        {canManage && sup.status !== 'archived' && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={() => openStatusModal(sup, 'archived')}
                          >
                            <Archive size={13} aria-hidden="true" /> Archive
                          </button>
                        )}
                        {canManage && sup.status === 'archived' && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            onClick={() => openStatusModal(sup, 'active')}
                          >
                            <RotateCcw size={13} aria-hidden="true" /> Reactivate
                          </button>
                        )}
                        {canVerifyPayees &&
                          payee &&
                          payee.verificationStatus === 'pending_verification' &&
                          payee.canVerifyByActor && (
                            <>
                              <button
                                type="button"
                                className="expenses-btn-sm"
                                onClick={() => openVerifyModal(sup, 'verify')}
                              >
                                <ShieldCheck size={13} aria-hidden="true" /> Verify Bank
                              </button>
                              <button
                                type="button"
                                className="expenses-btn-sm"
                                onClick={() => openVerifyModal(sup, 'reject')}
                              >
                                <XCircle size={13} aria-hidden="true" /> Reject Bank
                              </button>
                            </>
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

      {drawerOpen && (
        <div
          className="expenses-drawer-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeDrawer();
          }}
        >
          <aside
            className="expenses-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="supplier-drawer-title"
          >
            <div className="expenses-drawer-head">
              <div>
                <h2 id="supplier-drawer-title">
                  {editingSupplier ? `Edit Supplier` : 'Add MWA Supplier'}
                </h2>
                <p>
                  {editingSupplier
                    ? `${editingSupplier.name} · v${editingSupplier.version}`
                    : 'Register an operational supplier with ATO ABN validation and optional encrypted bank details.'}
                </p>
              </div>
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={closeDrawer}
                aria-label="Close supplier drawer"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {drawerError && (
              <div className="expenses-alert" role="alert">
                <span>{drawerError}</span>
                {conflict && (
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    onClick={async () => {
                      closeDrawer();
                      await loadSuppliers();
                    }}
                  >
                    Refresh
                  </button>
                )}
              </div>
            )}

            <form onSubmit={handleSaveSupplier} style={{ display: 'grid', gap: '14px' }}>
              <div className="expenses-field">
                <label htmlFor="supplier-name">Supplier / Business Name</label>
                <input
                  id="supplier-name"
                  type="text"
                  required
                  maxLength={160}
                  placeholder="e.g. Sydney Catering Co Pty Ltd"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                  gap: '12px'
                }}
              >
                <div className="expenses-field">
                  <label htmlFor="supplier-abn">ABN (optional · 11 digits)</label>
                  <input
                    id="supplier-abn"
                    type="text"
                    inputMode="numeric"
                    maxLength={16}
                    placeholder="51 824 753 556"
                    value={abn}
                    onChange={(e) => setAbn(e.target.value)}
                    onBlur={() => {
                      if (abn.trim()) setAbn(formatAustralianAbn(abn));
                    }}
                  />
                  {!abnCheck.empty && (
                    <small
                      style={{
                        color: abnCheck.valid ? 'var(--brand)' : '#b42318',
                        fontWeight: 600
                      }}
                    >
                      {abnCheck.valid
                        ? `Valid ATO ABN checksum (${abnCheck.formatted})`
                        : abnCheck.error}
                    </small>
                  )}
                </div>

                <div className="expenses-field">
                  <label htmlFor="supplier-category">Default Expense Category</label>
                  <select
                    id="supplier-category"
                    value={defaultCategory}
                    onChange={(e) => setDefaultCategory(e.target.value)}
                  >
                    <option value="">None / choose per claim</option>
                    {safeCategories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                  gap: '12px'
                }}
              >
                <div className="expenses-field">
                  <label htmlFor="supplier-email">Contact / Accounts Email (optional)</label>
                  <input
                    id="supplier-email"
                    type="email"
                    maxLength={160}
                    placeholder="accounts@supplier.com.au"
                    value={contactEmail}
                    onChange={(e) => setContactEmail(e.target.value)}
                  />
                </div>
                <div className="expenses-field">
                  <label htmlFor="supplier-phone">Contact Phone (optional)</label>
                  <input
                    id="supplier-phone"
                    type="tel"
                    maxLength={40}
                    placeholder="02 9000 0000"
                    value={contactPhone}
                    onChange={(e) => setContactPhone(e.target.value)}
                  />
                </div>
              </div>

              {editingSupplier && (
                <div className="expenses-field">
                  <label htmlFor="supplier-status">Directory Status</label>
                  <select
                    id="supplier-status"
                    value={status}
                    onChange={(e) => setStatus(e.target.value)}
                  >
                    <option value="active">Active (selectable on new claims)</option>
                    <option value="inactive">Inactive (hidden from new claims)</option>
                    <option value="archived">Archived (retired, retained for audit)</option>
                  </select>
                </div>
              )}

              <div className="expenses-field">
                <label htmlFor="supplier-notes">Notes (non-bank notes only)</label>
                <textarea
                  id="supplier-notes"
                  rows={2}
                  maxLength={1000}
                  placeholder="Account terms, preferred contact person, or delivery instructions…"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              <fieldset className="expenses-fieldset">
                <legend>
                  <Landmark
                    size={14}
                    aria-hidden="true"
                    style={{ verticalAlign: '-2px', marginRight: '6px' }}
                  />
                  Encrypted Bank Details (AES-256-GCM Vault)
                </legend>
                {editingSupplier?.payeeSummary && !editBankSection && (
                  <div style={{ fontSize: '13px', marginBottom: '10px' }}>
                    <div>
                      <strong>Current linked vault record:</strong>{' '}
                      {editingSupplier.payeeSummary.maskedAccountHolder} · BSB{' '}
                      <code>{editingSupplier.payeeSummary.maskedBsb}</code> · Acct{' '}
                      <code>{editingSupplier.payeeSummary.maskedAccountNumber}</code>
                    </div>
                    <div style={{ color: 'var(--muted)', marginTop: '4px' }}>
                      Status:{' '}
                      <strong>
                        {PAYEE_VERIFICATION_META[editingSupplier.payeeSummary.verificationStatus]
                          ?.label || editingSupplier.payeeSummary.verificationStatus}
                      </strong>
                    </div>
                  </div>
                )}

                <label className="expenses-check-row" style={{ marginBottom: '10px' }}>
                  <input
                    type="checkbox"
                    checked={editBankSection}
                    onChange={(e) => setEditBankSection(e.target.checked)}
                  />
                  <span>
                    <strong>
                      {editingSupplier?.payeeSummary
                        ? 'Replace supplier bank details (resets verification to Pending)'
                        : 'Add encrypted supplier bank details now'}
                    </strong>
                    <small>
                      Stored encrypted in <code>_expensePayeeVault</code>. An independent Office
                      Bearer must verify before payouts.
                    </small>
                  </span>
                </label>

                {editBankSection && (
                  <div style={{ display: 'grid', gap: '10px' }}>
                    <div className="expenses-field">
                      <label htmlFor="supplier-bank-holder">Account Holder Name</label>
                      <input
                        id="supplier-bank-holder"
                        type="text"
                        required
                        maxLength={120}
                        placeholder="Sydney Catering Co Pty Ltd"
                        value={accountHolder}
                        onChange={(e) => setAccountHolder(e.target.value)}
                      />
                    </div>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr',
                        gap: '10px'
                      }}
                    >
                      <div className="expenses-field">
                        <label htmlFor="supplier-bank-bsb">BSB (6 digits)</label>
                        <input
                          id="supplier-bank-bsb"
                          type="text"
                          required
                          inputMode="numeric"
                          maxLength={10}
                          placeholder="062-000"
                          value={bsb}
                          onChange={(e) => setBsb(e.target.value)}
                        />
                      </div>
                      <div className="expenses-field">
                        <label htmlFor="supplier-bank-acct">Account Number (5–10 digits)</label>
                        <input
                          id="supplier-bank-acct"
                          type="text"
                          required
                          inputMode="numeric"
                          maxLength={14}
                          placeholder="12345678"
                          value={accountNumber}
                          onChange={(e) => setAccountNumber(e.target.value)}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </fieldset>

              <div className="expenses-row-actions" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="btn alt" disabled={saving} onClick={closeDrawer}>
                  Cancel
                </button>
                <button type="submit" className="btn" disabled={saving || !abnCheck.valid}>
                  {saving ? 'Saving…' : editingSupplier ? 'Save Changes' : 'Create Supplier'}
                </button>
              </div>
            </form>
          </aside>
        </div>
      )}

      {statusTarget && (
        <div
          className="expenses-drawer-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !statusSaving) setStatusTarget(null);
          }}
        >
          <form
            className="expenses-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="supplier-status-modal-title"
            onSubmit={handleConfirmStatus}
          >
            <div className="expenses-drawer-head">
              <div>
                <h2 id="supplier-status-modal-title">
                  {targetNextStatus === 'archived' ? 'Archive Supplier' : 'Reactivate Supplier'}
                </h2>
                <p>
                  {statusTarget.name} · v{statusTarget.version}
                </p>
              </div>
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={statusSaving}
                onClick={() => setStatusTarget(null)}
                aria-label="Close supplier status dialog"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {statusError && (
              <div className="expenses-alert" role="alert">
                <span>{statusError}</span>
              </div>
            )}

            <p style={{ fontSize: '14px', lineHeight: 1.5, margin: 0 }}>
              {targetNextStatus === 'archived'
                ? 'Archiving hides this supplier from new expense claims while preserving all historical claims, payments, and audit logs.'
                : 'Reactivating restores this supplier to the active directory for new expense claims.'}
            </p>

            <div className="expenses-field">
              <label htmlFor="supplier-status-reason">Audit Note (optional)</label>
              <input
                id="supplier-status-reason"
                type="text"
                maxLength={300}
                placeholder={
                  targetNextStatus === 'archived'
                    ? 'e.g. No longer trading or replaced by new vendor'
                    : 'e.g. Re-engaged for upcoming event'
                }
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
              />
            </div>

            <div className="expenses-row-actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn alt"
                disabled={statusSaving}
                onClick={() => setStatusTarget(null)}
              >
                Cancel
              </button>
              <button type="submit" className="btn" disabled={statusSaving}>
                {statusSaving
                  ? 'Updating…'
                  : targetNextStatus === 'archived'
                    ? 'Confirm Archive'
                    : 'Confirm Reactivate'}
              </button>
            </div>
          </form>
        </div>
      )}

      {verifyTarget?.payeeSummary && (
        <div
          className="expenses-drawer-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !verifySaving) setVerifyTarget(null);
          }}
        >
          <form
            className="expenses-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="supplier-verify-modal-title"
            onSubmit={handleConfirmVerify}
          >
            <div className="expenses-drawer-head">
              <div>
                <h2 id="supplier-verify-modal-title">
                  {verifyDecision === 'verify'
                    ? 'Verify Supplier Bank Details'
                    : 'Reject Supplier Bank Details'}
                </h2>
                <p>
                  {verifyTarget.name} · Vault v{verifyTarget.payeeSummary.version}
                </p>
              </div>
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={verifySaving}
                onClick={() => setVerifyTarget(null)}
                aria-label="Close supplier bank verification dialog"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {verifyError && (
              <div className="expenses-alert" role="alert">
                <span>{verifyError}</span>
              </div>
            )}

            <div className="expenses-stat">
              <span>Masked Supplier Bank Record</span>
              <div style={{ fontWeight: 600 }}>
                {verifyTarget.payeeSummary.maskedAccountHolder || '—'}
              </div>
              <div className="expenses-person-email">
                BSB: <code>{verifyTarget.payeeSummary.maskedBsb}</code> · Acct:{' '}
                <code>{verifyTarget.payeeSummary.maskedAccountNumber}</code>
              </div>
              <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '4px' }}>
                Last edited by {verifyTarget.payeeSummary.editedByEmail || '—'} · Dual-control
                enforced
              </div>
            </div>

            <div className="expenses-field">
              <label htmlFor="supplier-verify-note">
                {verifyDecision === 'verify'
                  ? 'Verification Note (optional — e.g. confirmed against tax invoice)'
                  : 'Rejection Reason (required)'}
              </label>
              <textarea
                id="supplier-verify-note"
                rows={2}
                required={verifyDecision === 'reject'}
                maxLength={300}
                placeholder={
                  verifyDecision === 'verify'
                    ? 'e.g. Verified BSB & account against supplier tax invoice PDF'
                    : 'e.g. BSB does not match supplier tax invoice'
                }
                value={verifyNote}
                onChange={(e) => setVerifyNote(e.target.value)}
              />
            </div>

            <div className="expenses-row-actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn alt"
                disabled={verifySaving}
                onClick={() => setVerifyTarget(null)}
              >
                Cancel
              </button>
              <button type="submit" className="btn" disabled={verifySaving}>
                {verifySaving
                  ? 'Saving…'
                  : verifyDecision === 'verify'
                    ? 'Confirm Verification'
                    : 'Confirm Rejection'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
