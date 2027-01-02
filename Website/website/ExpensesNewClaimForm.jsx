import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Download,
  Eye,
  FileCheck2,
  FileText,
  Paperclip,
  Plus,
  Save,
  Send,
  ShieldAlert,
  Trash2,
  Upload
} from 'lucide-react';
import {
  ALLOWED_UPLOAD_MIMES,
  ATTACHMENT_KIND_META,
  DEFAULT_DECLARATION_TEMPLATES,
  DEFAULT_EXPENSE_CATEGORIES,
  DEFAULT_UPLOAD_POLICY,
  PAYEE_VERIFICATION_META,
  SETTLEMENT_MODE_META,
  centsToInputString,
  computeGst10Cents,
  formatAudCents,
  formatFileBytes,
  inferClientMimeType,
  isCertificateStale,
  parseAudDollarsToCents
} from './expenses-model.mjs';
import {
  fetchDeclarationTemplates,
  generateNoReceiptCertificate,
  removeExpenseDocument,
  triggerAuthenticatedDownload,
  uploadExpenseDocument
} from './expenses-documents-client.mjs';
import ExpensesEvidenceViewer from './ExpensesEvidenceViewer.jsx';

const SELECTABLE_ATTACHMENT_KINDS = Object.entries(ATTACHMENT_KIND_META).filter(
  ([, meta]) => meta.userSelectable
);

function todaySydneyIso() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function makeEmptyLine(categories) {
  return {
    key: `li_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    category: categories[0] || 'Other',
    description: '',
    amount: '',
    includesGst: true,
    manualGst: false,
    gstAmount: ''
  };
}

function makeIdempotencyKey(prefix) {
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
}

export default function ExpensesNewClaimForm({
  api,
  getIdToken = null,
  portfolios = [],
  categories = DEFAULT_EXPENSE_CATEGORIES,
  displayName = '',
  initialClaim = null,
  initialEventId = '',
  initialLineItems = null,
  initialAttachments = null,
  onSaved,
  onCancelEdit,
  onOpenBankDetails
}) {
  const safeCategories = categories.length ? categories : DEFAULT_EXPENSE_CATEGORIES;

  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);

  const [events, setEvents] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [ownPayeeStatus, setOwnPayeeStatus] = useState(null);

  // Track claim identity/version locally so partial upload recovery never duplicates drafts.
  const [workingClaim, setWorkingClaim] = useState(initialClaim || null);

  const [settlementMode, setSettlementMode] = useState(
    initialClaim?.settlementMode || 'personal_reimbursement'
  );
  const [portfolioId, setPortfolioId] = useState(
    initialClaim?.portfolioId || portfolios[0]?.id || ''
  );
  const [eventId, setEventId] = useState(initialClaim?.eventId || initialEventId || '');
  const [incurredDate, setIncurredDate] = useState(initialClaim?.incurredDate || todaySydneyIso());
  const [description, setDescription] = useState(initialClaim?.description || '');
  const [supplierId, setSupplierId] = useState(initialClaim?.supplierId || '');
  const [manualSupplierMode, setManualSupplierMode] = useState(
    Boolean(initialClaim && !initialClaim.supplierId && initialClaim.supplierName)
  );
  const [supplierSearch, setSupplierSearch] = useState('');
  const [supplierName, setSupplierName] = useState(initialClaim?.supplierName || '');
  const [invoiceNumber, setInvoiceNumber] = useState(initialClaim?.invoiceNumber || '');
  const [duplicateMatches, setDuplicateMatches] = useState([]);
  const [duplicateChecking, setDuplicateChecking] = useState(false);
  const [duplicateAcknowledged, setDuplicateAcknowledged] = useState(
    Boolean(initialClaim?.duplicateInvoiceAcknowledged)
  );
  const [paymentMethodNote, setPaymentMethodNote] = useState(initialClaim?.paymentMethodNote || '');
  const [lines, setLines] = useState(() => {
    if (Array.isArray(initialLineItems) && initialLineItems.length > 0) {
      return initialLineItems.map((li, idx) => {
        const autoGst = computeGst10Cents(li.amountCents);
        const matchesAuto = li.gstCents === autoGst && li.gstCents > 0;
        return {
          key: li.id || `edit_${idx}`,
          persistedId: li.id || '',
          category: li.category || safeCategories[0],
          description: li.description || '',
          amount: centsToInputString(li.amountCents),
          includesGst: li.gstCents > 0,
          manualGst: li.gstCents > 0 && !matchesAuto,
          gstAmount: li.gstCents > 0 ? centsToInputString(li.gstCents) : '0.00'
        };
      });
    }
    return [makeEmptyLine(safeCategories)];
  });

  const [storedAttachments, setStoredAttachments] = useState(() =>
    Array.isArray(initialAttachments) ? initialAttachments : []
  );
  const [queuedFiles, setQueuedFiles] = useState([]);
  const [dragOver, setDragOver] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState('');
  const [viewerItem, setViewerItem] = useState(null);
  const [removingAttId, setRemovingAttId] = useState('');

  const initialCert = useMemo(
    () =>
      (Array.isArray(initialAttachments) ? initialAttachments : []).find(
        (a) => a.kind === 'no_receipt_certificate' && (a.status || 'active') === 'active'
      ) || null,
    [initialAttachments]
  );

  const [declarationTemplates, setDeclarationTemplates] = useState(DEFAULT_DECLARATION_TEMPLATES);
  const [useNoReceiptDeclaration, setUseNoReceiptDeclaration] = useState(Boolean(initialCert));
  const [declReason, setDeclReason] = useState(
    initialCert?.declaration?.reasonCode ||
      DEFAULT_DECLARATION_TEMPLATES.variants[
        initialClaim?.settlementMode || 'personal_reimbursement'
      ]?.reasonOptions?.[0] ||
      ''
  );
  const [declExplanation, setDeclExplanation] = useState(
    initialCert?.declaration?.explanation || ''
  );
  const [declVendorName, setDeclVendorName] = useState(
    initialCert?.declaration?.vendorName || initialClaim?.supplierName || ''
  );
  const [declPaymentMethod, setDeclPaymentMethod] = useState(
    initialCert?.declaration?.paymentMethodNote || initialClaim?.paymentMethodNote || ''
  );
  const [declDeclarantName, setDeclDeclarantName] = useState(
    initialCert?.declaration?.declarantName || displayName || ''
  );
  const [declAttested, setDeclAttested] = useState(Boolean(initialCert));
  const [generatingCert, setGeneratingCert] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const activeTemplate = useMemo(
    () =>
      declarationTemplates?.variants?.[settlementMode] ||
      DEFAULT_DECLARATION_TEMPLATES.variants[settlementMode] ||
      DEFAULT_DECLARATION_TEMPLATES.variants.personal_reimbursement,
    [declarationTemplates, settlementMode]
  );

  useEffect(() => {
    if (
      activeTemplate?.reasonOptions?.length &&
      !activeTemplate.reasonOptions.includes(declReason)
    ) {
      setDeclReason(activeTemplate.reasonOptions[0]);
    }
  }, [activeTemplate, declReason]);

  useEffect(() => {
    if (!declDeclarantName && displayName) {
      setDeclDeclarantName(displayName);
    }
  }, [displayName, declDeclarantName]);

  useEffect(() => {
    if (typeof getIdToken !== 'function') return undefined;
    let cancelled = false;
    fetchDeclarationTemplates({ getIdToken })
      .then((res) => {
        if (!cancelled && res?.templates?.variants) {
          setDeclarationTemplates(res.templates);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [getIdToken]);

  useEffect(() => {
    if (!portfolioId && portfolios.length > 0) {
      setPortfolioId(portfolios[0].id);
    }
  }, [portfolios, portfolioId]);

  useEffect(() => {
    let cancelled = false;
    api('events')
      .then((d) => {
        if (!cancelled && Array.isArray(d.items)) setEvents(d.items);
      })
      .catch(() => {});
    api('suppliers?status=active')
      .then((d) => {
        if (!cancelled && Array.isArray(d.items)) {
          setSuppliers(d.items.filter((s) => s.status === 'active'));
        }
      })
      .catch(() => {});
    api('payees/me')
      .then((d) => {
        if (!cancelled) {
          setOwnPayeeStatus(d.item?.verificationStatus || 'missing');
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api]);

  const selectedSupplier = useMemo(
    () => suppliers.find((s) => s.id === supplierId) || null,
    [suppliers, supplierId]
  );

  const filteredSuppliers = useMemo(() => {
    const q = supplierSearch.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter((s) => {
      const hay =
        `${s.name} ${s.abn || ''} ${s.abnFormatted || ''} ${s.defaultCategory || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [suppliers, supplierSearch]);

  const effectiveSupplierId =
    settlementMode === 'direct_supplier_invoice' && !manualSupplierMode && supplierId
      ? supplierId
      : null;

  useEffect(() => {
    const trimmedInv = invoiceNumber.trim();
    if (!effectiveSupplierId || !trimmedInv) {
      setDuplicateMatches([]);
      setDuplicateChecking(false);
      return undefined;
    }
    let cancelled = false;
    setDuplicateChecking(true);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({
        supplierId: effectiveSupplierId,
        invoiceNumber: trimmedInv
      });
      if (workingClaim?.id) params.set('excludeClaimId', workingClaim.id);
      api('claims/duplicate-check?' + params.toString())
        .then((res) => {
          if (cancelled) return;
          const matches = Array.isArray(res.matches) ? res.matches : [];
          setDuplicateMatches(matches);
          if (matches.length === 0) setDuplicateAcknowledged(false);
        })
        .catch(() => {
          if (!cancelled) setDuplicateMatches([]);
        })
        .finally(() => {
          if (!cancelled) setDuplicateChecking(false);
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, effectiveSupplierId, invoiceNumber, workingClaim?.id]);

  function handleSelectDirectorySupplier(nextId) {
    setSupplierId(nextId);
    setDuplicateAcknowledged(false);
    const found = suppliers.find((s) => s.id === nextId) || null;
    if (found) {
      setSupplierName(found.name);
      if (
        found.defaultCategory &&
        lines.length === 1 &&
        !lines[0].description.trim() &&
        !lines[0].amount.trim()
      ) {
        setLines((prev) =>
          prev.map((l, idx) => (idx === 0 ? { ...l, category: found.defaultCategory } : l))
        );
      }
    } else {
      setSupplierName('');
    }
  }

  const sortedEvents = useMemo(() => {
    if (!portfolioId) return events;
    return [...events].sort((a, b) => {
      const am = a.departmentId === portfolioId ? 0 : 1;
      const bm = b.departmentId === portfolioId ? 0 : 1;
      if (am !== bm) return am - bm;
      return (b.startDate || '').localeCompare(a.startDate || '');
    });
  }, [events, portfolioId]);

  const computedLines = useMemo(() => {
    let totalAmountCents = 0;
    let totalGstCents = 0;
    const rows = lines.map((line) => {
      const amountCents = parseAudDollarsToCents(line.amount);
      let gstCents = 0;
      if (amountCents !== null) {
        if (line.manualGst) {
          gstCents = parseAudDollarsToCents(line.gstAmount) ?? 0;
        } else if (line.includesGst) {
          gstCents = computeGst10Cents(amountCents);
        }
        totalAmountCents += amountCents;
        totalGstCents += gstCents;
      }
      return { ...line, amountCents, gstCents };
    });
    return { rows, totalAmountCents, totalGstCents };
  }, [lines]);

  const quotaStats = useMemo(() => {
    const activeStored = storedAttachments.filter((a) => (a.status || 'active') === 'active');
    const storedBytes = activeStored.reduce((acc, a) => acc + Number(a.sizeBytes || 0), 0);
    const queuedBytes = queuedFiles.reduce((acc, q) => acc + Number(q.file?.size || 0), 0);
    const activeCert = activeStored.find((a) => a.kind === 'no_receipt_certificate') || null;
    const uploadedEvidenceCount =
      activeStored.filter((a) => a.kind !== 'no_receipt_certificate').length + queuedFiles.length;
    return {
      activeCount: activeStored.length + queuedFiles.length,
      activeBytes: storedBytes + queuedBytes,
      storedActiveCount: activeStored.length,
      activeCert,
      uploadedEvidenceCount
    };
  }, [storedAttachments, queuedFiles]);

  const certificateStale = useMemo(
    () =>
      isCertificateStale(quotaStats.activeCert, {
        settlementMode,
        totalAmountCents: computedLines.totalAmountCents
      }),
    [quotaStats.activeCert, settlementMode, computedLines.totalAmountCents]
  );

  function updateLine(key, patch) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function addLine() {
    setLines((prev) => [...prev, makeEmptyLine(safeCategories)]);
  }

  function removeLine(key) {
    setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== key) : prev));
    setQueuedFiles((prev) => prev.map((q) => (q.lineKey === key ? { ...q, lineKey: '' } : q)));
  }

  function stageIncomingFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (incoming.length === 0) return;
    setError('');

    const defaultKind = settlementMode === 'direct_supplier_invoice' ? 'tax_invoice' : 'receipt';
    let nextCount = quotaStats.activeCount;
    let nextBytes = quotaStats.activeBytes;
    const additions = [];

    for (const file of incoming) {
      if (!file || file.size <= 0) {
        setError(`"${file?.name || 'File'}" is empty. Choose a valid PDF or receipt photo.`);
        return;
      }
      if (file.size > DEFAULT_UPLOAD_POLICY.maxFileBytes) {
        setError(
          `"${file.name}" (${formatFileBytes(file.size)}) exceeds the ${formatFileBytes(DEFAULT_UPLOAD_POLICY.maxFileBytes)} per-file limit.`
        );
        return;
      }
      const mime = inferClientMimeType(file);
      if (!ALLOWED_UPLOAD_MIMES.includes(mime)) {
        setError(
          `"${file.name}" is not a supported format. Upload a PDF, JPEG, PNG, WebP, or HEIC/HEIF receipt.`
        );
        return;
      }
      if (nextCount + 1 > DEFAULT_UPLOAD_POLICY.maxFilesPerClaim) {
        setError(
          `A claim can include at most ${DEFAULT_UPLOAD_POLICY.maxFilesPerClaim} active attachments.`
        );
        return;
      }
      if (nextBytes + file.size > DEFAULT_UPLOAD_POLICY.maxTotalBytesPerClaim) {
        setError(
          `Adding "${file.name}" would exceed the ${formatFileBytes(DEFAULT_UPLOAD_POLICY.maxTotalBytesPerClaim)} per-claim limit.`
        );
        return;
      }
      nextCount += 1;
      nextBytes += file.size;
      additions.push({
        key: `qf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        mimeType: mime,
        kind: defaultKind,
        lineKey: ''
      });
    }

    setQueuedFiles((prev) => [...prev, ...additions]);
  }

  function updateQueuedFile(key, patch) {
    setQueuedFiles((prev) => prev.map((q) => (q.key === key ? { ...q, ...patch } : q)));
  }

  function removeQueuedFile(key) {
    setQueuedFiles((prev) => prev.filter((q) => q.key !== key));
  }

  async function handleRemoveStoredAttachment(att) {
    if (!att?.id || removingAttId || saving) return;
    setRemovingAttId(att.id);
    setError('');
    setNotice('');
    try {
      const res = await removeExpenseDocument({
        getIdToken,
        attachmentId: att.id,
        reason:
          workingClaim?.status === 'returned_for_correction'
            ? 'Replaced during returned-claim correction'
            : 'Removed from draft before submission',
        expectedClaimVersion: workingClaim?.version ? Number(workingClaim.version) : null
      });
      if (res.outcome === 'superseded' && res.attachment) {
        setStoredAttachments((prev) =>
          prev.map((item) => (item.id === att.id ? res.attachment : item))
        );
        setNotice(
          `Marked "${att.originalFileName}" as superseded (original retained in R2 for statutory audit).`
        );
      } else {
        setStoredAttachments((prev) => prev.filter((item) => item.id !== att.id));
        setNotice(`Removed draft attachment "${att.originalFileName}".`);
      }
      if (res.claimVersion) {
        setWorkingClaim((prev) =>
          prev
            ? {
                ...prev,
                version: res.claimVersion,
                attachmentCount: res.attachmentCount ?? prev.attachmentCount
              }
            : prev
        );
      }
    } catch (err) {
      setError(err?.message || 'Could not remove attachment.');
    } finally {
      setRemovingAttId('');
    }
  }

  function validateBaseClaimFields() {
    if (!portfolioId) {
      setError('Please select a portfolio.');
      return null;
    }
    if (!description.trim()) {
      setError('Please enter a short claim summary.');
      return null;
    }
    const payloadLines = [];
    for (let i = 0; i < computedLines.rows.length; i += 1) {
      const row = computedLines.rows[i];
      if (!row.description.trim()) {
        setError(`Line item ${i + 1} needs a description.`);
        return null;
      }
      if (row.amountCents === null || row.amountCents <= 0) {
        setError(`Line item ${i + 1} needs a valid AUD amount greater than $0.00.`);
        return null;
      }
      if (row.gstCents < 0 || row.gstCents > row.amountCents) {
        setError(`Line item ${i + 1} GST cannot exceed the line amount.`);
        return null;
      }
      payloadLines.push({
        category: row.category,
        description: row.description.trim(),
        amountCents: row.amountCents,
        gstCents: row.gstCents,
        incurredDate,
        portfolioId,
        eventId: eventId || null
      });
    }
    return payloadLines;
  }

  function validateDeclarationFields() {
    const effectiveVendor = (declVendorName || supplierName || '').trim();
    const effectivePayment = (declPaymentMethod || paymentMethodNote || '').trim();
    if (!declReason.trim()) {
      setError('Select a reason why a receipt or tax invoice is unavailable.');
      return null;
    }
    if (declExplanation.trim().length < 15) {
      setError('Please explain the expense and missing receipt in at least 15 characters.');
      return null;
    }
    if (activeTemplate.requireVendorName && effectiveVendor.length < 2) {
      setError('Enter the vendor, merchant, or payee name for the No-Receipt Declaration.');
      return null;
    }
    if (activeTemplate.requirePaymentMethod && effectivePayment.length < 2) {
      setError('Enter the payment method or funding source for the No-Receipt Declaration.');
      return null;
    }
    if (declDeclarantName.trim().length < 2) {
      setError('Type your full legal name to electronically attest the declaration.');
      return null;
    }
    if (!declAttested) {
      setError(
        'Tick the declaration attestation checkbox before generating the Certificate of Expense.'
      );
      return null;
    }
    return {
      reasonCode: declReason.trim(),
      explanation: declExplanation.trim(),
      vendorName: effectiveVendor,
      paymentMethodNote: effectivePayment,
      declarantName: declDeclarantName.trim(),
      attested: true
    };
  }

  async function persistCertificateForClaim(targetClaim, declPayload) {
    const certRes = await generateNoReceiptCertificate({
      getIdToken,
      claimId: targetClaim.id,
      ...declPayload,
      expectedClaimVersion: targetClaim?.version ? Number(targetClaim.version) : null,
      idempotencyKey: makeIdempotencyKey('cert-gen')
    });

    if (certRes.attachment) {
      setStoredAttachments((prev) => {
        const nextList = prev
          .map((item) => {
            if (item.kind !== 'no_receipt_certificate' || (item.status || 'active') !== 'active') {
              return item;
            }
            if (targetClaim.status === 'returned_for_correction') {
              return { ...item, status: 'superseded' };
            }
            return null;
          })
          .filter(Boolean);
        return [...nextList, certRes.attachment];
      });
    }

    const updatedClaim = {
      ...targetClaim,
      version: certRes.claimVersion ?? targetClaim.version,
      attachmentCount: certRes.attachmentCount ?? targetClaim.attachmentCount
    };
    setWorkingClaim(updatedClaim);
    return { certRes, updatedClaim };
  }

  async function handleGenerateCertificate() {
    if (saving || generatingCert) return;
    setError('');
    setNotice('');

    const payloadLines = validateBaseClaimFields();
    if (!payloadLines) return;
    const declPayload = validateDeclarationFields();
    if (!declPayload) return;

    setGeneratingCert(true);
    try {
      let currentClaim = workingClaim;
      const isReturnedClaim = currentClaim?.status === 'returned_for_correction';

      // Save/sync draft first (or update returned claim fields in draft-compatible way)
      // so the generated vector PDF matches the latest settlement mode, description, and line items.
      if (!isReturnedClaim) {
        const draftRes = await api('claims', {
          method: 'POST',
          body: JSON.stringify({
            claimId: currentClaim?.id || null,
            mode: 'draft',
            settlementMode,
            portfolioId,
            eventId: eventId || null,
            description: description.trim(),
            incurredDate,
            invoiceNumber: invoiceNumber.trim() || null,
            supplierId: effectiveSupplierId,
            supplierName: (supplierName || declPayload.vendorName).trim(),
            duplicateInvoiceAcknowledged: duplicateMatches.length > 0 && duplicateAcknowledged,
            paymentMethodNote: (paymentMethodNote || declPayload.paymentMethodNote).trim(),
            lineItems: payloadLines,
            displayName,
            expectedVersion: currentClaim ? Number(currentClaim.version) : null,
            idempotencyKey: makeIdempotencyKey('claim-cert-draft')
          })
        });
        currentClaim = draftRes.claim;
        setWorkingClaim(currentClaim);
      }

      const { certRes } = await persistCertificateForClaim(currentClaim, declPayload);
      setNotice(
        `Generated Certificate of Expense PDF (${certRes.attachment?.originalFileName || 'PDF'}) and stored it in private R2.`
      );
      if (certRes.attachment) {
        setViewerItem({ type: 'stored', attachment: certRes.attachment });
      }
    } catch (err) {
      setError(err?.message || 'Could not generate Certificate of Expense PDF.');
    } finally {
      setGeneratingCert(false);
    }
  }

  async function submitWithMode(mode) {
    if (saving || generatingCert) return;
    setError('');
    setNotice('');

    const payloadLines = validateBaseClaimFields();
    if (!payloadLines) return;

    if (mode === 'submit' && duplicateMatches.length > 0 && !duplicateAcknowledged) {
      setError(
        'Possible duplicate supplier invoice detected. Tick the duplicate-invoice confirmation checkbox before submitting.'
      );
      return;
    }

    const needsCertificateGeneration =
      mode === 'submit' &&
      quotaStats.uploadedEvidenceCount === 0 &&
      (!quotaStats.activeCert || certificateStale);

    let declPayload = null;
    if (needsCertificateGeneration) {
      if (!useNoReceiptDeclaration) {
        setError(
          certificateStale
            ? 'Your No-Receipt Certificate no longer matches the claim amount or settlement mode. Open the No-Receipt Declaration below to regenerate it before submitting.'
            : 'Attach at least one receipt/tax invoice or tick "No receipt available — complete Statutory/Expense Declaration" below before submitting.'
        );
        return;
      }
      declPayload = validateDeclarationFields();
      if (!declPayload) return;
    }

    setSaving(true);
    setUploadProgressText('');
    try {
      let currentClaim = workingClaim;
      let savedLineItems = [];
      let finalResult = null;

      const hasPendingUploads = queuedFiles.length > 0;
      const isReturnedClaim = currentClaim?.status === 'returned_for_correction';

      // Step 1: If there are queued files or a certificate to generate on an unsaved/draft claim,
      // save/update the draft first so attachments/certificate bind to the persisted claimId & latest totals.
      if ((hasPendingUploads || needsCertificateGeneration) && !isReturnedClaim) {
        const draftRes = await api('claims', {
          method: 'POST',
          body: JSON.stringify({
            claimId: currentClaim?.id || null,
            mode: 'draft',
            settlementMode,
            portfolioId,
            eventId: eventId || null,
            description: description.trim(),
            incurredDate,
            invoiceNumber: invoiceNumber.trim() || null,
            supplierId: effectiveSupplierId,
            supplierName: (supplierName || declPayload?.vendorName || '').trim(),
            duplicateInvoiceAcknowledged: duplicateMatches.length > 0 && duplicateAcknowledged,
            paymentMethodNote: (paymentMethodNote || declPayload?.paymentMethodNote || '').trim(),
            lineItems: payloadLines,
            displayName,
            expectedVersion: currentClaim ? Number(currentClaim.version) : null,
            idempotencyKey: makeIdempotencyKey('claim-stage-draft')
          })
        });
        currentClaim = draftRes.claim;
        savedLineItems = Array.isArray(draftRes.lineItems) ? draftRes.lineItems : [];
        setWorkingClaim(currentClaim);
        finalResult = draftRes;
      }

      // Step 2: Upload each queued document sequentially to private R2 via `expensesDocumentsApi`.
      if (hasPendingUploads) {
        const queueSnapshot = [...queuedFiles];
        for (let idx = 0; idx < queueSnapshot.length; idx += 1) {
          const entry = queueSnapshot[idx];
          setUploadProgressText(
            `Uploading receipt ${idx + 1} of ${queueSnapshot.length} (${entry.file.name})…`
          );

          let resolvedLineItemId = '';
          if (entry.lineKey) {
            const lineIdx = lines.findIndex((l) => l.key === entry.lineKey);
            if (lineIdx >= 0) {
              resolvedLineItemId =
                savedLineItems[lineIdx]?.id ||
                lines[lineIdx]?.persistedId ||
                `${currentClaim.id}_li_${String(lineIdx + 1).padStart(2, '0')}`;
            }
          }

          const upRes = await uploadExpenseDocument({
            getIdToken,
            claimId: currentClaim.id,
            file: entry.file,
            kind: entry.kind,
            lineItemId: resolvedLineItemId,
            idempotencyKey: makeIdempotencyKey(`att-up-${idx}`)
          });

          if (upRes.attachment) {
            setStoredAttachments((prev) => [...prev, upRes.attachment]);
          }
          setQueuedFiles((prev) => prev.filter((q) => q.key !== entry.key));
          currentClaim = {
            ...currentClaim,
            version: upRes.claimVersion ?? currentClaim.version,
            attachmentCount: upRes.attachmentCount ?? currentClaim.attachmentCount
          };
          setWorkingClaim(currentClaim);
        }
        setUploadProgressText('');
      }

      // Step 2b: If submitting via No-Receipt Declaration without a fresh certificate, generate it now.
      if (needsCertificateGeneration && declPayload) {
        setUploadProgressText('Generating server-side vector Certificate of Expense PDF…');
        const { updatedClaim } = await persistCertificateForClaim(currentClaim, declPayload);
        currentClaim = updatedClaim;
        setUploadProgressText('');
      }

      // Step 3: Perform the final claim save/submit if needed (always when mode === 'submit',
      // when editing a returned claim, or when there were no queued uploads).
      if (!hasPendingUploads || mode === 'submit' || isReturnedClaim) {
        const isResubmit =
          currentClaim?.id &&
          currentClaim.status === 'returned_for_correction' &&
          mode === 'submit';
        const endpoint = isResubmit ? `claims/${currentClaim.id}/resubmit` : 'claims';
        finalResult = await api(endpoint, {
          method: 'POST',
          body: JSON.stringify({
            claimId: currentClaim?.id || null,
            mode,
            settlementMode,
            portfolioId,
            eventId: eventId || null,
            description: description.trim(),
            incurredDate,
            invoiceNumber: invoiceNumber.trim() || null,
            supplierId: effectiveSupplierId,
            supplierName: (supplierName || declPayload?.vendorName || '').trim(),
            duplicateInvoiceAcknowledged: duplicateMatches.length > 0 && duplicateAcknowledged,
            paymentMethodNote: (paymentMethodNote || declPayload?.paymentMethodNote || '').trim(),
            lineItems: payloadLines,
            displayName,
            expectedVersion: currentClaim ? Number(currentClaim.version) : null,
            idempotencyKey: makeIdempotencyKey(`claim-${mode}`)
          })
        });
        currentClaim = finalResult.claim;
        setWorkingClaim(currentClaim);
      }

      setNotice(
        mode === 'draft'
          ? `Saved draft ${currentClaim?.claimNumber || ''} (${formatAudCents(currentClaim?.totalAmountCents ?? 0)}).`
          : `Submitted claim ${currentClaim?.claimNumber || ''} (${formatAudCents(currentClaim?.totalAmountCents ?? 0)}).`
      );
      if (!initialClaim) {
        setWorkingClaim(null);
        setDescription('');
        setSupplierId('');
        setManualSupplierMode(false);
        setSupplierSearch('');
        setSupplierName('');
        setInvoiceNumber('');
        setDuplicateMatches([]);
        setDuplicateAcknowledged(false);
        setPaymentMethodNote('');
        setEventId('');
        setLines([makeEmptyLine(safeCategories)]);
        setStoredAttachments([]);
        setQueuedFiles([]);
        setUseNoReceiptDeclaration(false);
        setDeclExplanation('');
        setDeclVendorName('');
        setDeclPaymentMethod('');
        setDeclAttested(false);
      }
      onSaved?.(finalResult || { claim: currentClaim, lineItems: savedLineItems }, mode);
    } catch (err) {
      setUploadProgressText('');
      setError(err?.message || 'Could not save expense claim.');
    } finally {
      setSaving(false);
    }
  }

  const isEditing = Boolean(workingClaim?.id);

  return (
    <div className="expenses-panel">
      <div className="expenses-panel-head">
        <div>
          <h2>
            {isEditing ? `Edit Claim ${workingClaim.claimNumber || ''}` : 'New Expense Claim'}
          </h2>
          <p>
            Choose a settlement mode, add one or more AUD line items, attach receipts or tax
            invoices (PDF, photo, or mobile camera HEIC), and save as draft or submit for review.
          </p>
        </div>
        {isEditing && onCancelEdit && (
          <button type="button" className="expenses-btn-sm" onClick={onCancelEdit}>
            Cancel edit
          </button>
        )}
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

      {workingClaim?.purchaseRequestId && (
        <div
          className={
            workingClaim.purchaseRequestEstimatedCents != null &&
            computedLines.totalAmountCents > workingClaim.purchaseRequestEstimatedCents
              ? 'expenses-alert'
              : 'expenses-notice'
          }
          role="status"
        >
          <span>
            <strong>Linked Purchase Request ({workingClaim.purchaseRequestId}):</strong> Approved
            estimate{' '}
            <strong>{formatAudCents(workingClaim.purchaseRequestEstimatedCents ?? 0)}</strong>.
            {workingClaim.purchaseRequestEstimatedCents != null &&
            computedLines.totalAmountCents > workingClaim.purchaseRequestEstimatedCents
              ? ` Actual claim total exceeds the approved PR estimate by ${formatAudCents(computedLines.totalAmountCents - workingClaim.purchaseRequestEstimatedCents)} (advisory notice — you can still submit with receipts).`
              : ' Attach receipts or tax invoices and adjust actual amounts before submitting.'}
          </span>
        </div>
      )}

      {settlementMode === 'personal_reimbursement' &&
        ownPayeeStatus &&
        ownPayeeStatus !== 'verified' && (
          <div className="expenses-notice" role="status">
            <span>
              <ShieldAlert size={15} aria-hidden="true" />{' '}
              <strong>Bank verification reminder:</strong> Your reimbursement bank details are{' '}
              <strong>
                {ownPayeeStatus === 'missing'
                  ? 'not submitted yet'
                  : ownPayeeStatus === 'suspended'
                    ? 'suspended / needs correction'
                    : 'pending verification'}
              </strong>
              . You can still submit this claim now; verified bank details will be required before
              payout.
            </span>
            {onOpenBankDetails && (
              <button type="button" className="expenses-btn-sm" onClick={onOpenBankDetails}>
                Open Payee Bank Details
              </button>
            )}
          </div>
        )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitWithMode('submit');
        }}
        style={{ display: 'grid', gap: '18px' }}
      >
        <fieldset className="expenses-fieldset">
          <legend>1. Settlement Mode</legend>
          <div className="expenses-placeholder-grid" style={{ marginTop: 0 }}>
            {Object.entries(SETTLEMENT_MODE_META).map(([modeKey, meta]) => {
              const active = settlementMode === modeKey;
              return (
                <label
                  key={modeKey}
                  className={`expenses-check-row expenses-mode-card${active ? ' is-active' : ''}`}
                >
                  <input
                    type="radio"
                    name="settlementMode"
                    value={modeKey}
                    checked={active}
                    onChange={() => setSettlementMode(modeKey)}
                  />
                  <span>
                    <strong>{meta.label}</strong>
                    <small>{meta.description}</small>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: '12px'
          }}
        >
          <div className="expenses-field">
            <label htmlFor="claim-portfolio">MWA Portfolio</label>
            <select
              id="claim-portfolio"
              required
              value={portfolioId}
              onChange={(e) => setPortfolioId(e.target.value)}
            >
              <option value="">Select a portfolio…</option>
              {portfolios.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="expenses-field">
            <label htmlFor="claim-event">Linked Calendar Event (optional)</label>
            <select id="claim-event" value={eventId} onChange={(e) => setEventId(e.target.value)}>
              <option value="">Not linked to a specific event</option>
              {sortedEvents.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.startDate ? `${ev.startDate} — ` : ''}
                  {ev.title}
                </option>
              ))}
            </select>
          </div>

          <div className="expenses-field">
            <label htmlFor="claim-date">Expense Date</label>
            <input
              id="claim-date"
              type="date"
              required
              value={incurredDate}
              onChange={(e) => setIncurredDate(e.target.value)}
            />
          </div>
        </div>

        <div className="expenses-field">
          <label htmlFor="claim-description">Claim Summary / Purpose</label>
          <textarea
            id="claim-description"
            rows={2}
            required
            maxLength={1000}
            placeholder="e.g. Catering supplies and paper goods for Community Iftar Night"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        {settlementMode === 'direct_supplier_invoice' && (
          <div style={{ display: 'grid', gap: '12px' }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                gap: '12px'
              }}
            >
              <div className="expenses-field">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px'
                  }}
                >
                  <label htmlFor={manualSupplierMode ? 'claim-supplier-name' : 'claim-supplier-id'}>
                    {manualSupplierMode ? 'Unlisted Supplier Name' : 'MWA Supplier Directory'}
                  </label>
                  <button
                    type="button"
                    className="expenses-btn-sm"
                    style={{ padding: '2px 8px', fontSize: '12px' }}
                    onClick={() => {
                      const nextManual = !manualSupplierMode;
                      setManualSupplierMode(nextManual);
                      if (nextManual) {
                        setSupplierId('');
                        setDuplicateMatches([]);
                        setDuplicateAcknowledged(false);
                      } else {
                        setSupplierName('');
                      }
                    }}
                  >
                    {manualSupplierMode ? 'Pick from directory' : 'Supplier not listed?'}
                  </button>
                </div>

                {manualSupplierMode ? (
                  <input
                    id="claim-supplier-name"
                    type="text"
                    maxLength={140}
                    placeholder="e.g. Sydney Catering Co Pty Ltd"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                  />
                ) : (
                  <>
                    {suppliers.length > 6 && (
                      <input
                        type="search"
                        aria-label="Filter MWA suppliers"
                        placeholder="Filter suppliers by name or ABN…"
                        value={supplierSearch}
                        onChange={(e) => setSupplierSearch(e.target.value)}
                        style={{ marginBottom: '6px' }}
                      />
                    )}
                    <select
                      id="claim-supplier-id"
                      value={supplierId}
                      onChange={(e) => handleSelectDirectorySupplier(e.target.value)}
                    >
                      <option value="">Select an active MWA supplier…</option>
                      {filteredSuppliers.map((sup) => {
                        const pv = sup.payeeSummary?.verificationStatus || 'missing';
                        const pvLabel = PAYEE_VERIFICATION_META[pv]?.label || pv;
                        return (
                          <option key={sup.id} value={sup.id}>
                            {sup.name}
                            {sup.abnFormatted ? ` · ABN ${sup.abnFormatted}` : ''} ({pvLabel})
                          </option>
                        );
                      })}
                    </select>
                  </>
                )}
              </div>

              <div className="expenses-field">
                <label htmlFor="claim-invoice-number">Supplier Invoice Number</label>
                <input
                  id="claim-invoice-number"
                  type="text"
                  maxLength={120}
                  placeholder="e.g. INV-2026-0412"
                  value={invoiceNumber}
                  onChange={(e) => {
                    setInvoiceNumber(e.target.value);
                    setDuplicateAcknowledged(false);
                  }}
                />
                {duplicateChecking && (
                  <small style={{ color: 'var(--muted)' }}>
                    Checking for duplicate supplier invoices…
                  </small>
                )}
              </div>
            </div>

            {selectedSupplier && !manualSupplierMode && (
              <div className="expenses-notice" role="status" style={{ margin: 0 }}>
                <span>
                  <strong>{selectedSupplier.name}</strong>
                  {selectedSupplier.abnFormatted ? ` · ABN ${selectedSupplier.abnFormatted}` : ''} ·
                  Bank status:{' '}
                  <strong>
                    {PAYEE_VERIFICATION_META[
                      selectedSupplier.payeeSummary?.verificationStatus || 'missing'
                    ]?.label || 'Not linked'}
                  </strong>
                  {selectedSupplier.payeeSummary?.maskedBsb
                    ? ` (BSB ${selectedSupplier.payeeSummary.maskedBsb} · Acct ${selectedSupplier.payeeSummary.maskedAccountNumber})`
                    : ' — Treasurer will need to add & verify supplier bank details before payout.'}
                </span>
              </div>
            )}

            {duplicateMatches.length > 0 && (
              <div
                className="expenses-alert"
                role="alert"
                style={{
                  margin: 0,
                  background: '#fffbeb',
                  borderColor: '#f59e0b',
                  color: '#92400e',
                  display: 'grid',
                  gap: '8px'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700 }}>
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>
                    Possible duplicate supplier invoice detected ({duplicateMatches.length} matching{' '}
                    {duplicateMatches.length === 1 ? 'claim' : 'claims'})
                  </span>
                </div>
                <div style={{ fontSize: '13px' }}>
                  Invoice <strong>{invoiceNumber.trim()}</strong> for{' '}
                  <strong>{selectedSupplier?.name || supplierName}</strong> already appears on:
                  <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                    {duplicateMatches.map((m) => (
                      <li key={m.claimId}>
                        <strong>{m.claimNumber}</strong> · {m.incurredDate} ·{' '}
                        {formatAudCents(m.totalAmountCents)} · status: {m.status}
                      </li>
                    ))}
                  </ul>
                </div>
                <label className="expenses-check-row" style={{ margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={duplicateAcknowledged}
                    onChange={(e) => setDuplicateAcknowledged(e.target.checked)}
                  />
                  <span>
                    <strong>I confirm this is not a duplicate payment</strong> (e.g. separate
                    instalment or credit adjustment) and should be flagged for reviewer
                    verification.
                  </span>
                </label>
              </div>
            )}
          </div>
        )}

        {settlementMode === 'personal_reimbursement' && (
          <div className="expenses-field">
            <label htmlFor="claim-reimbursement-vendor">
              Merchant / Supplier Name (optional — quick-pick or type any vendor)
            </label>
            <input
              id="claim-reimbursement-vendor"
              type="text"
              list="mwa-active-suppliers-datalist"
              maxLength={140}
              placeholder="e.g. Woolworths, Bunnings, or pick a known MWA supplier"
              value={supplierName}
              onChange={(e) => setSupplierName(e.target.value)}
            />
          </div>
        )}

        {settlementMode === 'already_paid_acquittal' && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: '12px'
            }}
          >
            <div className="expenses-field">
              <label htmlFor="claim-payment-method">How Was It Paid?</label>
              <input
                id="claim-payment-method"
                type="text"
                maxLength={140}
                placeholder="e.g. MWA Debit Card or Petty Cash Tin"
                value={paymentMethodNote}
                onChange={(e) => setPaymentMethodNote(e.target.value)}
              />
            </div>
            <div className="expenses-field">
              <label htmlFor="claim-acquittal-vendor">Merchant / Supplier (optional)</label>
              <input
                id="claim-acquittal-vendor"
                type="text"
                list="mwa-active-suppliers-datalist"
                maxLength={140}
                placeholder="e.g. Bunnings or pick a known MWA supplier"
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
              />
            </div>
            <div className="expenses-field">
              <label htmlFor="claim-acquittal-ref">Receipt / Reference Number (optional)</label>
              <input
                id="claim-acquittal-ref"
                type="text"
                maxLength={120}
                placeholder="e.g. POS-88412"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
              />
            </div>
          </div>
        )}

        {suppliers.length > 0 && (
          <datalist id="mwa-active-suppliers-datalist">
            {suppliers.map((sup) => (
              <option key={sup.id} value={sup.name} />
            ))}
          </datalist>
        )}

        <fieldset className="expenses-fieldset">
          <legend>2. Line Items (AUD)</legend>
          <div style={{ display: 'grid', gap: '12px' }}>
            {computedLines.rows.map((line, index) => (
              <div
                key={line.key}
                style={{
                  border: '1px solid var(--line)',
                  borderRadius: '12px',
                  padding: '12px',
                  background: 'var(--paper)',
                  display: 'grid',
                  gap: '10px'
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px'
                  }}
                >
                  <strong style={{ fontSize: '13px' }}>Line item {index + 1}</strong>
                  {lines.length > 1 && (
                    <button
                      type="button"
                      className="expenses-btn-sm"
                      onClick={() => removeLine(line.key)}
                    >
                      <Trash2 size={14} aria-hidden="true" /> Remove
                    </button>
                  )}
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                    gap: '10px'
                  }}
                >
                  <div className="expenses-field">
                    <label htmlFor={`li-cat-${line.key}`}>Category</label>
                    <select
                      id={`li-cat-${line.key}`}
                      value={line.category}
                      onChange={(e) => updateLine(line.key, { category: e.target.value })}
                    >
                      {safeCategories.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="expenses-field">
                    <label htmlFor={`li-desc-${line.key}`}>Description</label>
                    <input
                      id={`li-desc-${line.key}`}
                      type="text"
                      required
                      maxLength={500}
                      placeholder="Item or service purchased"
                      value={line.description}
                      onChange={(e) => updateLine(line.key, { description: e.target.value })}
                    />
                  </div>

                  <div className="expenses-field">
                    <label htmlFor={`li-amt-${line.key}`}>Amount (AUD, incl. GST)</label>
                    <input
                      id={`li-amt-${line.key}`}
                      type="text"
                      inputMode="decimal"
                      required
                      placeholder="0.00"
                      value={line.amount}
                      onChange={(e) => updateLine(line.key, { amount: e.target.value })}
                    />
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: '14px',
                    fontSize: '13px'
                  }}
                >
                  <label className="expenses-check-row" style={{ alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={line.includesGst && !line.manualGst}
                      onChange={(e) =>
                        updateLine(line.key, {
                          includesGst: e.target.checked,
                          manualGst: false
                        })
                      }
                    />
                    <span>Includes 10% Australian GST (auto 1/11th)</span>
                  </label>

                  <label className="expenses-check-row" style={{ alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={line.manualGst}
                      onChange={(e) =>
                        updateLine(line.key, {
                          manualGst: e.target.checked,
                          gstAmount: e.target.checked ? centsToInputString(line.gstCents) : '0.00'
                        })
                      }
                    />
                    <span>Custom GST amount</span>
                  </label>

                  {line.manualGst ? (
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label={`Line item ${index + 1} custom GST AUD`}
                      placeholder="0.00"
                      style={{ width: '110px' }}
                      value={line.gstAmount}
                      onChange={(e) => updateLine(line.key, { gstAmount: e.target.value })}
                    />
                  ) : (
                    <span style={{ color: 'var(--muted)' }}>
                      GST: <strong>{formatAudCents(line.gstCents)}</strong>
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div style={{ marginTop: '6px' }}>
            <button type="button" className="expenses-btn-sm" onClick={addLine}>
              <Plus size={15} aria-hidden="true" /> Add another line item
            </button>
          </div>
        </fieldset>

        <fieldset className="expenses-fieldset">
          <legend>3. Receipts &amp; Supporting Documents (Private R2)</legend>

          <div
            className={`expenses-dropzone${dragOver ? ' is-dragover' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              stageIncomingFiles(e.dataTransfer?.files);
            }}
          >
            <div>
              <strong style={{ fontSize: '14px' }}>
                Drag &amp; drop tax invoices or receipt photos here
              </strong>
              <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '4px' }}>
                Supports untouched <strong>PDF</strong>, <strong>JPEG</strong>, <strong>PNG</strong>
                , <strong>WebP</strong>, and iPhone <strong>HEIC / HEIF</strong> (auto WebP
                preview). Up to 10 MB per file · 10 files / 25 MB per claim.
              </div>
            </div>

            <div className="expenses-dropzone-actions">
              <input
                ref={fileInputRef}
                id="claim-receipt-file-input"
                type="file"
                multiple
                accept="image/*,application/pdf,.heic,.heif,.pdf"
                className="expenses-file-input-hidden"
                onChange={(e) => {
                  stageIncomingFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <input
                ref={cameraInputRef}
                id="claim-receipt-camera-input"
                type="file"
                accept="image/*"
                capture="environment"
                className="expenses-file-input-hidden"
                onChange={(e) => {
                  stageIncomingFiles(e.target.files);
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                className="expenses-btn-sm"
                disabled={saving}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={15} aria-hidden="true" /> Choose PDF or Image
              </button>
              <button
                type="button"
                className="expenses-btn-sm"
                disabled={saving}
                onClick={() => cameraInputRef.current?.click()}
              >
                <Camera size={15} aria-hidden="true" /> Take Receipt Photo
              </button>
            </div>
          </div>

          <div className="expenses-quota-bar" aria-live="polite">
            <span>
              <Paperclip size={13} aria-hidden="true" /> Active evidence:{' '}
              <strong>{quotaStats.activeCount}</strong> / {DEFAULT_UPLOAD_POLICY.maxFilesPerClaim}{' '}
              files · <strong>{formatFileBytes(quotaStats.activeBytes)}</strong> /{' '}
              {formatFileBytes(DEFAULT_UPLOAD_POLICY.maxTotalBytesPerClaim)}
            </span>
            <span>
              {quotaStats.activeCount === 0
                ? 'Required before submit — upload a receipt or complete a No-Receipt Declaration below'
                : 'Stored in isolated private R2 bucket'}
            </span>
          </div>

          <div className="expenses-declaration-box">
            <label className="expenses-check-row">
              <input
                type="checkbox"
                checked={useNoReceiptDeclaration}
                onChange={(e) => setUseNoReceiptDeclaration(e.target.checked)}
              />
              <span>
                <strong>
                  <FileCheck2 size={15} aria-hidden="true" /> No receipt available — complete
                  Statutory/Expense Declaration
                </strong>
                <small>
                  Generates a signed, branded server-side vector Certificate of Expense PDF (
                  {activeTemplate.templateVersion}) for <strong>{activeTemplate.shortLabel}</strong>{' '}
                  and stores it in private R2.
                </small>
              </span>
            </label>

            {certificateStale && (
              <div className="expenses-alert" role="alert" style={{ marginBottom: 0 }}>
                <span>
                  Your existing No-Receipt Certificate no longer matches the current settlement mode
                  or claim total. Regenerate the Certificate of Expense PDF before submitting.
                </span>
              </div>
            )}

            {useNoReceiptDeclaration && (
              <div style={{ display: 'grid', gap: '12px' }}>
                <div className="expenses-pill-row">
                  <span className="expenses-badge is-uat">
                    Template {activeTemplate.templateVersion}
                  </span>
                  <span className="expenses-badge">{activeTemplate.shortLabel}</span>
                </div>

                <div className="expenses-field">
                  <label htmlFor="decl-reason">Reason Receipt / Tax Invoice Is Unavailable *</label>
                  <select
                    id="decl-reason"
                    value={declReason}
                    onChange={(e) => setDeclReason(e.target.value)}
                  >
                    {(activeTemplate.reasonOptions || []).map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                    gap: '12px'
                  }}
                >
                  <div className="expenses-field">
                    <label htmlFor="decl-vendor">
                      Vendor / Merchant / Payee Paid {activeTemplate.requireVendorName ? '*' : ''}
                    </label>
                    <input
                      id="decl-vendor"
                      type="text"
                      maxLength={140}
                      placeholder={supplierName || 'e.g. Flemington Fresh Produce Stall'}
                      value={declVendorName}
                      onChange={(e) => setDeclVendorName(e.target.value)}
                    />
                  </div>

                  <div className="expenses-field">
                    <label htmlFor="decl-payment-method">
                      {activeTemplate.paymentMethodLabel || 'Payment Method / Funding Source'}{' '}
                      {activeTemplate.requirePaymentMethod ? '*' : ''}
                    </label>
                    <input
                      id="decl-payment-method"
                      type="text"
                      maxLength={140}
                      placeholder={paymentMethodNote || 'e.g. Cash or Personal Debit Card'}
                      value={declPaymentMethod}
                      onChange={(e) => setDeclPaymentMethod(e.target.value)}
                    />
                  </div>
                </div>

                <div className="expenses-field">
                  <label htmlFor="decl-explanation">
                    Detailed Explanation of Expense &amp; Missing Receipt *
                  </label>
                  <textarea
                    id="decl-explanation"
                    rows={3}
                    maxLength={2000}
                    placeholder="Explain what was purchased, for which MWA activity, and why a receipt or tax invoice could not be obtained (min. 15 characters)…"
                    value={declExplanation}
                    onChange={(e) => setDeclExplanation(e.target.value)}
                  />
                </div>

                <div className="expenses-declaration-legal" aria-label="Formal declaration wording">
                  <strong style={{ display: 'block', marginBottom: '4px', fontSize: '12px' }}>
                    {activeTemplate.title} ({activeTemplate.templateVersion})
                  </strong>
                  {activeTemplate.legalNotice}
                </div>

                <div className="expenses-field">
                  <label htmlFor="decl-name">
                    Declarant Full Legal Name (Electronic Signature) *
                  </label>
                  <input
                    id="decl-name"
                    type="text"
                    maxLength={120}
                    placeholder="Type your full name as electronic attestation"
                    value={declDeclarantName}
                    onChange={(e) => setDeclDeclarantName(e.target.value)}
                  />
                </div>

                <label className="expenses-check-row">
                  <input
                    type="checkbox"
                    checked={declAttested}
                    onChange={(e) => setDeclAttested(e.target.checked)}
                  />
                  <span>
                    I confirm the above declaration is true and accurate, and authorise generation
                    of a signed Certificate of Expense PDF stored for 7-year ACNC/NSW statutory
                    retention.
                  </span>
                </label>

                <div className="expenses-row-actions">
                  <button
                    type="button"
                    className="btn alt"
                    disabled={saving || generatingCert}
                    onClick={handleGenerateCertificate}
                  >
                    <FileCheck2 size={15} aria-hidden="true" />{' '}
                    {generatingCert
                      ? 'Generating Certificate PDF…'
                      : quotaStats.activeCert
                        ? 'Regenerate & Preview Certificate PDF'
                        : 'Generate & Preview Certificate PDF'}
                  </button>
                  {quotaStats.activeCert && !certificateStale && (
                    <button
                      type="button"
                      className="expenses-btn-sm"
                      onClick={() =>
                        setViewerItem({ type: 'stored', attachment: quotaStats.activeCert })
                      }
                    >
                      <Eye size={14} aria-hidden="true" /> Preview Certificate
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {uploadProgressText && (
            <div className="expenses-notice" role="status" style={{ marginBottom: 0 }}>
              <span>{uploadProgressText}</span>
            </div>
          )}

          {(storedAttachments.length > 0 || queuedFiles.length > 0) && (
            <div className="expenses-attachment-list">
              {storedAttachments.map((att) => {
                const isSuperseded = att.status === 'superseded';
                const kindLabel = ATTACHMENT_KIND_META[att.kind]?.label || att.kind;
                return (
                  <div
                    key={att.id}
                    className={`expenses-attachment-card${isSuperseded ? ' is-superseded' : ''}`}
                  >
                    <div className="expenses-attachment-top">
                      <div>
                        <strong style={{ fontSize: '13px', overflowWrap: 'anywhere' }}>
                          <FileText size={14} aria-hidden="true" />
                          {att.originalFileName}
                        </strong>
                        <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
                          <span
                            className={`expenses-badge ${isSuperseded ? 'is-inactive' : 'is-active'}`}
                          >
                            {isSuperseded ? 'Superseded (Retained)' : 'Stored in R2'}
                          </span>
                          <span className="expenses-badge">{kindLabel}</span>
                          {att.kind === 'no_receipt_certificate' &&
                            att.declaration?.templateVersion && (
                              <span className="expenses-badge is-uat">
                                Certificate PDF ({att.declaration.templateVersion})
                              </span>
                            )}
                          {att.kind === 'no_receipt_certificate' &&
                            !isSuperseded &&
                            isCertificateStale(att, {
                              settlementMode,
                              totalAmountCents: computedLines.totalAmountCents
                            }) && (
                              <span className="expenses-badge is-suspended">
                                Needs regeneration
                              </span>
                            )}
                          <span className="expenses-badge is-inactive">
                            {formatFileBytes(att.sizeBytes)}
                          </span>
                          {att.hasPreview && (
                            <span className="expenses-badge is-uat">HEIC WebP Preview</span>
                          )}
                          {att.sha256 && (
                            <span
                              className="expenses-badge is-inactive"
                              title={`SHA-256: ${att.sha256}`}
                            >
                              SHA-256 {att.sha256.slice(0, 10)}…
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="expenses-row-actions">
                        <button
                          type="button"
                          className="expenses-btn-sm"
                          onClick={() => setViewerItem({ type: 'stored', attachment: att })}
                        >
                          <Eye size={14} aria-hidden="true" /> Preview
                        </button>
                        <button
                          type="button"
                          className="expenses-btn-sm"
                          onClick={() =>
                            triggerAuthenticatedDownload({ getIdToken, attachment: att }).catch(
                              (err) => setError(err?.message || 'Could not download file.')
                            )
                          }
                        >
                          <Download size={14} aria-hidden="true" /> Original
                        </button>
                        {!isSuperseded && (
                          <button
                            type="button"
                            className="expenses-btn-sm"
                            disabled={removingAttId === att.id || saving}
                            onClick={() => handleRemoveStoredAttachment(att)}
                          >
                            <Trash2 size={14} aria-hidden="true" />{' '}
                            {removingAttId === att.id
                              ? 'Updating…'
                              : workingClaim?.status === 'returned_for_correction'
                                ? 'Supersede'
                                : 'Remove'}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {queuedFiles.map((q) => (
                <div key={q.key} className="expenses-attachment-card">
                  <div className="expenses-attachment-top">
                    <div>
                      <strong style={{ fontSize: '13px', overflowWrap: 'anywhere' }}>
                        <FileText size={14} aria-hidden="true" />
                        {q.file.name}
                      </strong>
                      <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
                        <span className="expenses-badge is-uat">Queued to upload</span>
                        <span className="expenses-badge is-inactive">
                          {formatFileBytes(q.file.size)}
                        </span>
                        <span className="expenses-badge is-inactive">{q.mimeType}</span>
                      </div>
                    </div>

                    <div className="expenses-row-actions">
                      <button
                        type="button"
                        className="expenses-btn-sm"
                        onClick={() =>
                          setViewerItem({ type: 'staged', file: q.file, kind: q.kind })
                        }
                      >
                        <Eye size={14} aria-hidden="true" /> Preview
                      </button>
                      <button
                        type="button"
                        className="expenses-btn-sm"
                        disabled={saving}
                        onClick={() => removeQueuedFile(q.key)}
                      >
                        <Trash2 size={14} aria-hidden="true" /> Remove
                      </button>
                    </div>
                  </div>

                  <div className="expenses-attachment-controls">
                    <div className="expenses-field">
                      <label htmlFor={`att-kind-${q.key}`}>Document Type</label>
                      <select
                        id={`att-kind-${q.key}`}
                        value={q.kind}
                        onChange={(e) => updateQueuedFile(q.key, { kind: e.target.value })}
                      >
                        {SELECTABLE_ATTACHMENT_KINDS.map(([k, meta]) => (
                          <option key={k} value={k}>
                            {meta.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="expenses-field">
                      <label htmlFor={`att-line-${q.key}`}>Applies To</label>
                      <select
                        id={`att-line-${q.key}`}
                        value={q.lineKey}
                        onChange={(e) => updateQueuedFile(q.key, { lineKey: e.target.value })}
                      >
                        <option value="">Whole claim</option>
                        {lines.map((l, idx) => (
                          <option key={l.key} value={l.key}>
                            Line item {idx + 1}
                            {l.description ? ` — ${l.description.slice(0, 32)}` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </fieldset>

        <div className="expenses-stats" aria-label="Claim totals">
          <div className="expenses-stat">
            <span>Line items</span>
            <strong>{lines.length}</strong>
          </div>
          <div className="expenses-stat">
            <span>Receipts / Files</span>
            <strong>{quotaStats.activeCount}</strong>
          </div>
          <div className="expenses-stat">
            <span>Total GST (AUD)</span>
            <strong>{formatAudCents(computedLines.totalGstCents)}</strong>
          </div>
          <div className="expenses-stat">
            <span>Total Claim Amount (AUD)</span>
            <strong>{formatAudCents(computedLines.totalAmountCents)}</strong>
          </div>
        </div>

        <div className="expenses-row-actions">
          <button
            type="button"
            className="btn alt"
            disabled={saving}
            onClick={() => submitWithMode('draft')}
          >
            <Save size={16} aria-hidden="true" /> {saving ? 'Saving…' : 'Save draft'}
          </button>
          <button type="submit" className="btn" disabled={saving} aria-busy={saving}>
            <Send size={16} aria-hidden="true" />{' '}
            {saving
              ? 'Submitting…'
              : workingClaim?.status === 'returned_for_correction'
                ? 'Resubmit claim'
                : 'Submit claim'}
          </button>
        </div>
      </form>

      {viewerItem && (
        <ExpensesEvidenceViewer
          item={viewerItem}
          getIdToken={getIdToken}
          onClose={() => setViewerItem(null)}
        />
      )}
    </div>
  );
}
