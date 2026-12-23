// Idempotent Expenses Notification Outbox & Gmail OAuth Worker (#179 / VS-6).
// Enqueues deterministic _expensesUat_outbox / _expenseOutbox records inside
// claim lifecycle transactions, enforces UAT [UAT TEST] + domain safety guardrails,
// guarantees zero bank-detail or private R2 URL leakage, and processes delivery
// via MWA Gmail OAuth (`mailSecrets`) with transactional leases, exponential backoff,
// and RFC822 Message-ID reconciliation to prevent duplicate sends.

const { createHash, randomUUID } = require('node:crypto');
const { FieldValue } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection, isUatEnvironment } = require('./expensesNamespace');
const { formatAudCents } = require('./expensesMoney');
const { validateOutboxRecord, assertNoPlaintextBankSecrets } = require('./expensesSchema');
const enquiriesCore = require('./enquiries-core');
const enquiriesGmail = require('./enquiries-gmail');

const NOTIFICATION_TEMPLATES = Object.freeze({
  CLAIM_SUBMITTED: 'claim_submitted',
  CLAIM_RESUBMITTED: 'claim_resubmitted',
  CLAIM_ENDORSED: 'claim_endorsed',
  CLAIM_RETURNED: 'claim_returned',
  CLAIM_REJECTED: 'claim_rejected',
  CLAIM_APPROVED: 'claim_approved',
  CLAIM_PAID: 'claim_paid'
});

const DIGEST_NOTIFICATION_TEMPLATES = Object.freeze({
  MONTHLY_RECONCILIATION_DIGEST: 'monthly_reconciliation_digest',
  OVERDUE_PORTFOLIO_DIGEST: 'overdue_portfolio_digest'
});

const TEMPLATE_LABELS = Object.freeze({
  claim_submitted: 'Claim submitted',
  claim_resubmitted: 'Claim resubmitted',
  claim_endorsed: 'Portfolio endorsed for approval',
  claim_returned: 'Returned for correction',
  claim_rejected: 'Claim rejected',
  claim_approved: 'Claim approved',
  claim_paid: 'Claim paid',
  monthly_reconciliation_digest: 'Monthly reconciliation & overdue approvals digest',
  overdue_portfolio_digest: 'Overdue portfolio approvals digest'
});

const DEFAULT_UAT_ALLOWED_DOMAINS = Object.freeze(['muhammadiwelfare.org.au']);
const MAX_DELIVERY_ATTEMPTS = 5;
const WORKER_LEASE_MS = 4 * 60 * 1000;
const BASE_BACKOFF_MS = 60 * 1000;
const MAX_BACKOFF_MS = 16 * 60 * 1000;
const MAX_REVIEWER_RECIPIENTS = 10;

const PORTAL_URLS = Object.freeze({
  volunteer: 'https://refreshed.muhammadiwelfare.org.au/expenses/',
  admin: 'https://refreshed.muhammadiwelfare.org.au/admin-login?module=expenses'
});

const FORBIDDEN_EMAIL_CONTENT_PATTERNS = Object.freeze([
  { label: 'private R2 URL', pattern: /r2\.cloudflarestorage\.com/i },
  { label: 'signed R2 URL', pattern: /X-Amz-Signature/i },
  { label: 'internal R2 API path', pattern: /\/api\/expenses\/documents\//i },
  { label: 'plaintext BSB label', pattern: /\bbsb\s*[:#]\s*\d{3}-?\d{3}\b/i },
  {
    label: 'plaintext bank account label',
    pattern: /\baccount\s*(?:no|num|number)\s*[:#]\s*\d{5,}\b/i
  }
]);

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function buildOutboxDocId({
  template,
  entityType = 'expenses',
  entityId,
  entityVersion = 1,
  audience = 'claimant',
  recipientEmail
}) {
  const email = normalizeEmail(recipientEmail);
  const digest = sha256Hex(
    `${template}|${entityType}|${entityId}|v${Number(entityVersion) || 1}|${audience}|${email}`
  ).slice(0, 24);
  return `out_${digest}`;
}

function computeNextBackoffMs(attempts) {
  const exponent = Math.max(0, Number(attempts || 1) - 1);
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** exponent);
}

function assertSafeEmailContent({ subject, body, payload = null }) {
  if (payload && typeof payload === 'object') {
    assertNoPlaintextBankSecrets(payload, '_expenseOutbox');
  }
  const combined = `${String(subject || '')}\n${String(body || '')}`;
  for (const rule of FORBIDDEN_EMAIL_CONTENT_PATTERNS) {
    if (rule.pattern.test(combined)) {
      const err = new Error(
        `Blocked email content containing forbidden ${rule.label}. Emails must never leak bank numbers or private R2 URLs.`
      );
      err.code = 'forbidden-email-content';
      err.permanent = true;
      throw err;
    }
  }
}

function settlementModeLabel(mode) {
  if (mode === 'direct_supplier_invoice') return 'Direct Supplier Invoice';
  if (mode === 'already_paid_acquittal') return 'Already Paid (Acquittal)';
  return 'Personal Reimbursement';
}

function renderExpenseEmail({ template, audience = 'claimant', payload = {}, isUat = true }) {
  const claimNumber = String(payload.claimNumber || 'EXP-CLAIM').trim();
  const description = String(payload.description || 'Expense claim')
    .trim()
    .slice(0, 180);
  const totalFormatted = formatAudCents(Number(payload.totalAmountCents ?? 0));
  const modeText = settlementModeLabel(payload.settlementMode);
  const portfolioLabel = String(
    payload.portfolioName || payload.portfolioId || 'Assigned portfolio'
  );
  const claimantName = String(payload.claimantDisplayName || payload.claimantEmail || 'Claimant');
  const reasonNote =
    typeof payload.note === 'string' && payload.note.trim() ? payload.note.trim() : '';
  const isReviewer = audience === 'reviewer';

  let rawSubject = `MWA Expenses — ${claimNumber} update`;
  const lines = [];

  if (template === NOTIFICATION_TEMPLATES.CLAIM_SUBMITTED) {
    if (isReviewer) {
      rawSubject = `MWA Expenses — New claim submitted for review (${claimNumber})`;
      lines.push(
        `A new expense claim has been submitted for ${portfolioLabel} and is ready for review.`,
        '',
        `Claim number: ${claimNumber}`,
        `Claimant: ${claimantName}`,
        `Settlement mode: ${modeText}`,
        `Total amount: ${totalFormatted}`,
        `Summary: ${description}`,
        '',
        `Review in MWA Expenses Administration: ${PORTAL_URLS.admin}`
      );
    } else {
      rawSubject = `MWA Expenses — Claim submitted (${claimNumber})`;
      lines.push(
        `Assalamu Alaikum ${claimantName},`,
        '',
        `Your expense claim ${claimNumber} has been submitted to Muhammadi Welfare Association.`,
        '',
        `Portfolio: ${portfolioLabel}`,
        `Settlement mode: ${modeText}`,
        `Total amount: ${totalFormatted}`,
        `Summary: ${description}`,
        '',
        `Track live status and activity at: ${PORTAL_URLS.volunteer}`
      );
    }
  } else if (template === NOTIFICATION_TEMPLATES.CLAIM_RESUBMITTED) {
    if (isReviewer) {
      rawSubject = `MWA Expenses — Claim resubmitted after correction (${claimNumber})`;
      lines.push(
        `Expense claim ${claimNumber} has been updated and resubmitted for ${portfolioLabel}.`,
        '',
        `Claimant: ${claimantName}`,
        `Settlement mode: ${modeText}`,
        `Total amount: ${totalFormatted}`,
        `Summary: ${description}`,
        '',
        `Review in MWA Expenses Administration: ${PORTAL_URLS.admin}`
      );
    } else {
      rawSubject = `MWA Expenses — Claim resubmitted (${claimNumber})`;
      lines.push(
        `Assalamu Alaikum ${claimantName},`,
        '',
        `Your updated expense claim ${claimNumber} has been resubmitted for review.`,
        '',
        `Portfolio: ${portfolioLabel}`,
        `Settlement mode: ${modeText}`,
        `Total amount: ${totalFormatted}`,
        `Summary: ${description}`,
        '',
        `Track live status and activity at: ${PORTAL_URLS.volunteer}`
      );
    }
  } else if (template === NOTIFICATION_TEMPLATES.CLAIM_ENDORSED) {
    rawSubject = `MWA Expenses — Portfolio endorsed for Office Bearer approval (${claimNumber})`;
    lines.push(
      `Expense claim ${claimNumber} (${totalFormatted}) has been endorsed by the Portfolio Manager for ${portfolioLabel} and is awaiting Office Bearer approval.`,
      '',
      `Claimant: ${claimantName}`,
      `Settlement mode: ${modeText}`,
      `Total amount: ${totalFormatted}`,
      `Summary: ${description}`,
      ...(reasonNote ? [`Endorsement note: ${reasonNote}`] : []),
      '',
      `Review in MWA Expenses Pending Approvals: ${PORTAL_URLS.admin}&tab=pending-approvals`
    );
  } else if (template === NOTIFICATION_TEMPLATES.CLAIM_RETURNED) {
    rawSubject = `MWA Expenses — Action required: claim returned for correction (${claimNumber})`;
    lines.push(
      `Assalamu Alaikum ${claimantName},`,
      '',
      `Your expense claim ${claimNumber} (${totalFormatted}) has been returned for correction.`,
      ...(reasonNote ? ['', `Reviewer note: ${reasonNote}`] : []),
      '',
      `Please review the feedback, update your claim or supporting documents, and resubmit at: ${PORTAL_URLS.volunteer}`
    );
  } else if (template === NOTIFICATION_TEMPLATES.CLAIM_REJECTED) {
    rawSubject = `MWA Expenses — Claim not approved (${claimNumber})`;
    lines.push(
      `Assalamu Alaikum ${claimantName},`,
      '',
      `Your expense claim ${claimNumber} (${totalFormatted}) was not approved.`,
      ...(reasonNote ? ['', `Reason: ${reasonNote}`] : []),
      '',
      `View claim details at: ${PORTAL_URLS.volunteer}`
    );
  } else if (template === NOTIFICATION_TEMPLATES.CLAIM_APPROVED) {
    rawSubject = `MWA Expenses — Claim approved (${claimNumber})`;
    lines.push(
      `Assalamu Alaikum ${claimantName},`,
      '',
      `Your expense claim ${claimNumber} (${totalFormatted}) has been approved.`,
      `Settlement mode: ${modeText}`,
      '',
      `Track payment status at: ${PORTAL_URLS.volunteer}`
    );
  } else if (template === NOTIFICATION_TEMPLATES.CLAIM_PAID) {
    rawSubject = `MWA Expenses — Claim paid (${claimNumber})`;
    lines.push(
      `Assalamu Alaikum ${claimantName},`,
      '',
      `Your expense claim ${claimNumber} (${totalFormatted}) has been marked as paid.`,
      ...(reasonNote ? ['', `Reference note: ${reasonNote}`] : []),
      '',
      `Note: For your security, bank account details are never included in emails. View your claim receipt and status at: ${PORTAL_URLS.volunteer}`
    );
  } else if (template === DIGEST_NOTIFICATION_TEMPLATES.MONTHLY_RECONCILIATION_DIGEST) {
    const periodLabel = String(
      payload.priorMonthLabel || payload.periodKey || 'prior month'
    ).trim();
    const unmatchedCount = Number(payload.priorMonthUnmatchedCount ?? 0);
    const unmatchedCents = Number(payload.priorMonthUnmatchedCents ?? 0);
    const paidUnreconciledCount = Number(payload.paidUnreconciledCount ?? 0);
    const paidUnreconciledCents = Number(payload.paidUnreconciledCents ?? 0);
    const overdueCount = Number(payload.overdueApprovalsCount ?? 0);
    const overdueCents = Number(payload.overdueApprovalsCents ?? 0);
    const totalActionItems = unmatchedCount + paidUnreconciledCount + overdueCount;
    const overdueDays = Number(payload.overdueApprovalDays ?? 7);
    const graceDays = Number(payload.paidUnreconciledGraceDays ?? 14);
    const sampleClaims = Array.isArray(payload.sampleClaimNumbers)
      ? payload.sampleClaimNumbers.filter(Boolean).slice(0, 8)
      : [];

    rawSubject =
      totalActionItems > 0
        ? `MWA Expenses — Monthly Reconciliation & Approvals Digest (${periodLabel}: ${totalActionItems} item${totalActionItems === 1 ? '' : 's'})`
        : `MWA Expenses — Monthly Reconciliation Health: All Clear (${periodLabel})`;

    lines.push(
      `Assalamu Alaikum,`,
      '',
      totalActionItems > 0
        ? `Monthly Expenses reconciliation and approval health summary for ${periodLabel} (evaluated on the 1st business day, Australia/Sydney):`
        : `All monthly Expenses reconciliation and approval health checks for ${periodLabel} are clear (evaluated on the 1st business day, Australia/Sydney):`,
      '',
      `• Prior-month unmatched / partially matched bank debits (${periodLabel}): ${unmatchedCount} (${formatAudCents(unmatchedCents)})`,
      `• Paid / initiated claims unreconciled > ${graceDays}d: ${paidUnreconciledCount} (${formatAudCents(paidUnreconciledCents)})`,
      `• Overdue pending approvals (> ${overdueDays}d): ${overdueCount} (${formatAudCents(overdueCents)})`
    );
    if (sampleClaims.length > 0) {
      lines.push('', `Highlighted claims: ${sampleClaims.join(', ')}`);
    }
    lines.push(
      '',
      `Open Bank Reconciliation: ${PORTAL_URLS.admin}&tab=bank-reconciliation`,
      `Open Pending Approvals: ${PORTAL_URLS.admin}&tab=pending-approvals`,
      '',
      `Note: For security, bank account details and receipt URLs are never included in emails.`
    );
  } else if (template === DIGEST_NOTIFICATION_TEMPLATES.OVERDUE_PORTFOLIO_DIGEST) {
    const periodLabel = String(
      payload.priorMonthLabel || payload.periodKey || 'current month'
    ).trim();
    const overdueCount = Number(payload.overdueApprovalsCount ?? 0);
    const overdueCents = Number(payload.overdueApprovalsCents ?? 0);
    const overdueDays = Number(payload.overdueApprovalDays ?? 7);
    const portfolioNames = Array.isArray(payload.portfolioNames)
      ? payload.portfolioNames.filter(Boolean)
      : [];
    const sampleClaims = Array.isArray(payload.sampleClaimNumbers)
      ? payload.sampleClaimNumbers.filter(Boolean).slice(0, 8)
      : [];

    rawSubject = `MWA Expenses — ${overdueCount} overdue portfolio claim${overdueCount === 1 ? '' : 's'} awaiting review (${periodLabel})`;
    lines.push(
      `Assalamu Alaikum,`,
      '',
      `You have ${overdueCount} expense claim${overdueCount === 1 ? '' : 's'} (${formatAudCents(overdueCents)}) waiting for Portfolio Manager review for more than ${overdueDays} days.`,
      ...(portfolioNames.length > 0 ? [`Portfolios: ${portfolioNames.join(', ')}`] : []),
      ...(sampleClaims.length > 0 ? [`Claims: ${sampleClaims.join(', ')}`] : []),
      '',
      `Review in MWA Expenses Pending Approvals: ${PORTAL_URLS.admin}&tab=pending-approvals`
    );
  } else {
    lines.push(
      `Expense claim ${claimNumber} (${totalFormatted}) has an update.`,
      '',
      `View details at: ${PORTAL_URLS.volunteer}`
    );
  }

  const subject =
    isUat && !rawSubject.startsWith('[UAT TEST]') ? `[UAT TEST] ${rawSubject}` : rawSubject;
  const bodyLines = isUat
    ? [
        '*** UAT TEST ENVIRONMENT — Muhammadi Welfare Association ***',
        'This is an automated UAT preview email. No live financial payout has occurred.',
        '',
        ...lines
      ]
    : lines;

  const body = bodyLines.join('\n');
  assertSafeEmailContent({ subject, body, payload });
  return { subject, body };
}

function buildSafeClaimNotificationPayload(claim, { portfolioName = '', note = '' } = {}) {
  const payload = {
    claimId: claim.id || '',
    claimNumber: claim.claimNumber || '',
    claimantEmail: normalizeEmail(claim.claimantEmail || ''),
    claimantDisplayName:
      typeof claim.claimantDisplayName === 'string' ? claim.claimantDisplayName : '',
    portfolioId: claim.portfolioId || '',
    portfolioName:
      typeof portfolioName === 'string' && portfolioName.trim()
        ? portfolioName.trim()
        : claim.portfolioId || '',
    settlementMode: claim.settlementMode || 'personal_reimbursement',
    status: claim.status || 'submitted',
    totalAmountCents: Number(claim.totalAmountCents ?? 0),
    description: typeof claim.description === 'string' ? claim.description.slice(0, 180) : '',
    note: typeof note === 'string' ? note.trim().slice(0, 300) : ''
  };
  assertNoPlaintextBankSecrets(payload, '_expenseOutbox');
  return payload;
}

function enqueueClaimNotificationInTx(
  tx,
  db,
  {
    template,
    claim,
    recipientEmail,
    audience = 'claimant',
    portfolioName = '',
    note = '',
    now = null,
    env = process.env
  }
) {
  const cleanRecipient = normalizeEmail(recipientEmail);
  const nextAttemptIso = now instanceof Date ? now.toISOString() : new Date().toISOString();
  const serverNow = FieldValue.serverTimestamp();
  const id = buildOutboxDocId({
    template,
    entityType: 'expenses',
    entityId: claim.id,
    entityVersion: claim.version ?? 1,
    audience,
    recipientEmail: cleanRecipient
  });

  const payload = buildSafeClaimNotificationPayload(claim, { portfolioName, note });
  const isUat = isUatEnvironment(env);
  const preview = renderExpenseEmail({ template, audience, payload, isUat });

  const validated = validateOutboxRecord({
    id,
    template,
    entityType: 'expenses',
    entityId: claim.id,
    recipientEmail: cleanRecipient,
    state: 'pending',
    attempts: 0,
    nextAttempt: nextAttemptIso,
    lastError: null,
    version: 1
  });

  const record = {
    ...validated,
    audience: audience === 'reviewer' ? 'reviewer' : 'claimant',
    entityVersion: Number(claim.version ?? 1),
    environment: isUat ? 'uat' : 'production',
    subjectPreview: preview.subject.slice(0, 160),
    payload,
    leaseId: null,
    leaseUntil: null,
    gmailId: null,
    redirectedTo: null,
    suppressedInUat: false,
    sentAt: null,
    completedAt: null,
    createdAt: serverNow,
    updatedAt: serverNow
  };

  const outboxCol = expensesCollection('outbox', env);
  tx.set(db.doc(`${outboxCol}/${id}`), record);
  return record;
}

function enqueueDigestNotificationInTx(
  tx,
  db,
  {
    template,
    periodKey,
    recipientEmail,
    audience = 'office_bearer',
    payload = {},
    now = null,
    env = process.env
  }
) {
  const cleanRecipient = normalizeEmail(recipientEmail);
  const safePeriodKey = String(periodKey || '').trim();
  const nextAttemptIso = now instanceof Date ? now.toISOString() : new Date().toISOString();
  const serverNow = FieldValue.serverTimestamp();
  const id = buildOutboxDocId({
    template,
    entityType: 'monthly_reminder',
    entityId: safePeriodKey,
    entityVersion: 1,
    audience,
    recipientEmail: cleanRecipient
  });

  assertNoPlaintextBankSecrets(payload, '_expenseOutbox');
  const isUat = isUatEnvironment(env);
  const preview = renderExpenseEmail({ template, audience, payload, isUat });

  const validated = validateOutboxRecord({
    id,
    template,
    entityType: 'monthly_reminder',
    entityId: safePeriodKey,
    recipientEmail: cleanRecipient,
    state: 'pending',
    attempts: 0,
    nextAttempt: nextAttemptIso,
    lastError: null,
    version: 1
  });

  const record = {
    ...validated,
    audience,
    entityVersion: 1,
    environment: isUat ? 'uat' : 'production',
    subjectPreview: preview.subject.slice(0, 160),
    payload,
    leaseId: null,
    leaseUntil: null,
    gmailId: null,
    redirectedTo: null,
    suppressedInUat: false,
    sentAt: null,
    completedAt: null,
    createdAt: serverNow,
    updatedAt: serverNow
  };

  const outboxCol = expensesCollection('outbox', env);
  tx.set(db.doc(`${outboxCol}/${id}`), record);
  return record;
}

async function resolveSubmitReviewerRecipients(
  db,
  { portfolioId, excludeEmail = '', env = process.env }
) {
  const excluded = normalizeEmail(excludeEmail);
  const accessCol = expensesCollection('access', env);
  const snap = await db.collection(accessCol).get();
  const portfolioManagers = [];
  const treasurers = [];

  snap.forEach((docSnap) => {
    const data = docSnap.data() || {};
    if (data.status !== 'active') return;
    const email = normalizeEmail(data.email || docSnap.id);
    if (!email || email === excluded) return;
    const roles = Array.isArray(data.roles) ? data.roles : [];
    const portfolioIds = Array.isArray(data.portfolioIds) ? data.portfolioIds : [];
    if (roles.includes('portfolio_manager') && portfolioId && portfolioIds.includes(portfolioId)) {
      portfolioManagers.push(email);
    } else if (roles.includes('treasurer')) {
      treasurers.push(email);
    }
  });

  const chosen = portfolioManagers.length > 0 ? portfolioManagers : treasurers;
  return [...new Set(chosen)].sort().slice(0, MAX_REVIEWER_RECIPIENTS);
}

async function resolveOfficeBearerRecipients(db, { excludeEmails = [], env = process.env } = {}) {
  const excluded = new Set(
    (Array.isArray(excludeEmails) ? excludeEmails : [excludeEmails])
      .map((e) => normalizeEmail(e || ''))
      .filter(Boolean)
  );
  const accessCol = expensesCollection('access', env);
  const snap = await db.collection(accessCol).get();
  const officeBearers = [];

  snap.forEach((docSnap) => {
    const data = docSnap.data() || {};
    if (data.status !== 'active') return;
    const email = normalizeEmail(data.email || docSnap.id);
    if (!email || excluded.has(email)) return;
    const roles = Array.isArray(data.roles) ? data.roles : [];
    if (roles.includes('treasurer') || roles.includes('president') || roles.includes('secretary')) {
      officeBearers.push(email);
    }
  });

  return [...new Set(officeBearers)].sort().slice(0, MAX_REVIEWER_RECIPIENTS);
}

async function loadNotificationSettings(db, { env = process.env } = {}) {
  const settingsCol = expensesCollection('settings', env);
  try {
    const snap = await db.doc(`${settingsCol}/notifications`).get();
    const data = snap.exists ? snap.data() || {} : {};
    const rawDomains = Array.isArray(data.uatAllowedDomains)
      ? data.uatAllowedDomains
      : DEFAULT_UAT_ALLOWED_DOMAINS;
    const uatAllowedDomains = rawDomains
      .map((d) =>
        String(d || '')
          .trim()
          .toLowerCase()
          .replace(/^@/, '')
      )
      .filter(Boolean);
    const uatSinkEmail =
      typeof data.uatSinkEmail === 'string' &&
      /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(data.uatSinkEmail.trim())
        ? normalizeEmail(data.uatSinkEmail)
        : null;
    return {
      enabled: data.enabled !== false,
      uatAllowedDomains:
        uatAllowedDomains.length > 0 ? uatAllowedDomains : [...DEFAULT_UAT_ALLOWED_DOMAINS],
      uatSinkEmail
    };
  } catch {
    return {
      enabled: true,
      uatAllowedDomains: [...DEFAULT_UAT_ALLOWED_DOMAINS],
      uatSinkEmail: null
    };
  }
}

function resolveDeliveryTarget(recipientEmail, { isUat, settings }) {
  const cleanRecipient = normalizeEmail(recipientEmail);
  if (!isUat) {
    return { action: 'send', targetEmail: cleanRecipient, redirected: false };
  }
  const domain = cleanRecipient.split('@')[1] || '';
  const allowedDomains = Array.isArray(settings?.uatAllowedDomains)
    ? settings.uatAllowedDomains
    : DEFAULT_UAT_ALLOWED_DOMAINS;
  if (domain && allowedDomains.includes(domain)) {
    return { action: 'send', targetEmail: cleanRecipient, redirected: false };
  }
  if (settings?.uatSinkEmail) {
    return { action: 'send', targetEmail: settings.uatSinkEmail, redirected: true };
  }
  return {
    action: 'suppress',
    reason: `Suppressed in UAT: recipient domain "${domain || 'unknown'}" is outside allowed UAT domains (${allowedDomains.join(', ')}) and no uatSinkEmail is configured.`
  };
}

async function sendExpensesGmailMessage(db, { outboxId, to, subject, body, isUat }) {
  const token = await enquiriesGmail.tokenFor(db);
  const messageId = enquiriesCore.rfcId(
    `expenses-${isUat ? 'uat-' : 'prod-'}${enquiriesCore.hash(outboxId)}`
  );

  const searchRes = await fetch(
    'https://gmail.googleapis.com/gmail/v1/users/me/messages?' +
      new URLSearchParams({ q: `rfc822msgid:${messageId}`, maxResults: '1' }),
    {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(25000)
    }
  );
  const searchBody = await searchRes.json().catch(() => ({}));
  if (!searchRes.ok) {
    throw Object.assign(new Error('Gmail deduplication lookup failed.'), {
      googleStatus: searchRes.status
    });
  }
  if (Array.isArray(searchBody.messages) && searchBody.messages.length > 0) {
    return { gmailId: searchBody.messages[0].id, reconciled: true };
  }

  const raw = enquiriesCore.rawEmail({ to, subject, body, messageId });
  const sendRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw }),
    signal: AbortSignal.timeout(25000)
  });
  const sendBody = await sendRes.json().catch(() => ({}));
  if (!sendRes.ok || !sendBody.id) {
    throw Object.assign(new Error('Gmail send request failed.'), {
      googleStatus: sendRes.status,
      deliveryUncertain: sendRes.status >= 500
    });
  }
  return { gmailId: sendBody.id, reconciled: false };
}

async function deliverOutboxJob(
  db,
  ref,
  {
    sendEmail = sendExpensesGmailMessage,
    nowMs = Date.now(),
    env = process.env,
    settings = null
  } = {}
) {
  const nowIso = new Date(nowMs).toISOString();
  const leaseId = randomUUID();
  const leaseUntilIso = new Date(nowMs + WORKER_LEASE_MS).toISOString();

  let leasedJob = null;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const current = snap.data() || {};
    if (!['pending', 'processing'].includes(current.state)) return;
    if (typeof current.nextAttempt === 'string' && current.nextAttempt > nowIso) return;
    if (
      current.state === 'processing' &&
      typeof current.leaseUntil === 'string' &&
      current.leaseUntil > nowIso
    ) {
      return;
    }

    const nextAttempts = Number(current.attempts ?? 0) + 1;
    leasedJob = { ...current, id: snap.id, attempts: nextAttempts };
    tx.update(ref, {
      state: 'processing',
      leaseId,
      leaseUntil: leaseUntilIso,
      nextAttempt: leaseUntilIso,
      attempts: nextAttempts,
      version: Number(current.version ?? 1) + 1,
      updatedAt: FieldValue.serverTimestamp()
    });
  });

  if (!leasedJob) {
    return { status: 'ignored' };
  }

  const resolvedSettings = settings || (await loadNotificationSettings(db, { env }));
  const isUat = isUatEnvironment(env);

  if (resolvedSettings.enabled === false) {
    const deferIso = new Date(nowMs + 5 * 60 * 1000).toISOString();
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = snap.data() || {};
      if (current.leaseId !== leaseId) return;
      tx.update(ref, {
        state: 'pending',
        leaseId: null,
        leaseUntil: null,
        attempts: Math.max(0, Number(current.attempts ?? 1) - 1),
        nextAttempt: deferIso,
        lastError: 'Notification delivery is currently paused in settings.',
        updatedAt: FieldValue.serverTimestamp()
      });
    });
    return { status: 'paused' };
  }

  try {
    const target = resolveDeliveryTarget(leasedJob.recipientEmail, {
      isUat,
      settings: resolvedSettings
    });

    if (target.action === 'suppress') {
      const completedIso = new Date(nowMs).toISOString();
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const current = snap.data() || {};
        if (current.leaseId !== leaseId) return;
        tx.update(ref, {
          state: 'cancelled',
          leaseId: null,
          leaseUntil: null,
          suppressedInUat: true,
          lastError: target.reason.slice(0, 500),
          completedAt: completedIso,
          version: Number(current.version ?? 1) + 1,
          updatedAt: FieldValue.serverTimestamp()
        });
      });
      return { status: 'suppressed', reason: target.reason };
    }

    const rendered = renderExpenseEmail({
      template: leasedJob.template,
      audience: leasedJob.audience || 'claimant',
      payload: leasedJob.payload || {},
      isUat
    });

    const finalBody = target.redirected
      ? `Original UAT recipient (redirected): ${leasedJob.recipientEmail}\n\n${rendered.body}`
      : rendered.body;

    assertSafeEmailContent({
      subject: rendered.subject,
      body: finalBody,
      payload: leasedJob.payload
    });

    const result = await sendEmail(db, {
      outboxId: leasedJob.id,
      to: target.targetEmail,
      subject: rendered.subject,
      body: finalBody,
      isUat
    });

    const sentIso = new Date(nowMs).toISOString();
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = snap.data() || {};
      if (current.leaseId !== leaseId) return;
      tx.update(ref, {
        state: 'sent',
        leaseId: null,
        leaseUntil: null,
        gmailId: result?.gmailId || null,
        redirectedTo: target.redirected ? target.targetEmail : null,
        lastError: null,
        sentAt: sentIso,
        completedAt: sentIso,
        version: Number(current.version ?? 1) + 1,
        updatedAt: FieldValue.serverTimestamp()
      });
    });

    return {
      status: 'sent',
      gmailId: result?.gmailId || null,
      reconciled: Boolean(result?.reconciled)
    };
  } catch (err) {
    const attempts = Number(leasedJob.attempts ?? 1);
    const isTerminal = Boolean(err?.permanent) || attempts >= MAX_DELIVERY_ATTEMPTS;
    const nextState = isTerminal ? 'failed' : 'pending';
    const nextAttemptIso = new Date(nowMs + computeNextBackoffMs(attempts)).toISOString();
    const safeError = String(err?.message || 'Email delivery delayed; retry scheduled.').slice(
      0,
      480
    );

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = snap.data() || {};
      if (current.leaseId !== leaseId) return;
      tx.update(ref, {
        state: nextState,
        leaseId: null,
        leaseUntil: null,
        nextAttempt: nextAttemptIso,
        lastError: safeError,
        ...(isTerminal ? { completedAt: new Date(nowMs).toISOString() } : {}),
        version: Number(current.version ?? 1) + 1,
        updatedAt: FieldValue.serverTimestamp()
      });
    });

    return { status: isTerminal ? 'failed' : 'retry', error: safeError };
  }
}

async function runExpensesWorker(
  db,
  { sendEmail = sendExpensesGmailMessage, nowMs = Date.now(), limit = 20, env = process.env } = {}
) {
  const settings = await loadNotificationSettings(db, { env });
  if (settings.enabled === false) {
    return { disabled: true, processed: 0, sent: 0, suppressed: 0, retried: 0, failed: 0 };
  }

  const outboxCol = expensesCollection('outbox', env);
  const nowIso = new Date(nowMs).toISOString();
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);

  const [pendingSnap, staleProcessingSnap] = await Promise.all([
    db
      .collection(outboxCol)
      .where('state', '==', 'pending')
      .where('nextAttempt', '<=', nowIso)
      .orderBy('nextAttempt', 'asc')
      .limit(safeLimit)
      .get(),
    db
      .collection(outboxCol)
      .where('state', '==', 'processing')
      .where('nextAttempt', '<=', nowIso)
      .orderBy('nextAttempt', 'asc')
      .limit(Math.min(safeLimit, 10))
      .get()
  ]);

  const seen = new Set();
  const refs = [];
  for (const snap of [pendingSnap, staleProcessingSnap]) {
    snap.forEach((docSnap) => {
      if (!seen.has(docSnap.id) && refs.length < safeLimit) {
        seen.add(docSnap.id);
        refs.push(docSnap.ref);
      }
    });
  }

  const stats = { processed: 0, sent: 0, suppressed: 0, retried: 0, failed: 0, ignored: 0 };
  for (const ref of refs) {
    const outcome = await deliverOutboxJob(db, ref, { sendEmail, nowMs, env, settings });
    stats.processed += 1;
    if (outcome.status === 'sent') stats.sent += 1;
    else if (outcome.status === 'suppressed') stats.suppressed += 1;
    else if (outcome.status === 'retry') stats.retried += 1;
    else if (outcome.status === 'failed') stats.failed += 1;
    else stats.ignored += 1;
  }

  return stats;
}

function mapOutboxDeliveryStatus(state) {
  if (state === 'sent') return { deliveryStatus: 'sent', deliveryLabel: 'Sent' };
  if (state === 'failed') {
    return { deliveryStatus: 'action_required', deliveryLabel: 'Action required' };
  }
  if (state === 'cancelled') {
    return { deliveryStatus: 'suppressed', deliveryLabel: 'Suppressed' };
  }
  return { deliveryStatus: 'queued', deliveryLabel: 'Queued' };
}

function serializeOutboxNotification(docData = {}) {
  const state = docData.state || 'pending';
  const mapped = mapOutboxDeliveryStatus(state);
  return {
    id: docData.id || '',
    template: docData.template || '',
    templateLabel: TEMPLATE_LABELS[docData.template] || docData.template || 'Notification',
    audience: docData.audience || 'claimant',
    entityType: docData.entityType || 'expenses',
    entityId: docData.entityId || '',
    entityVersion: docData.entityVersion ?? null,
    recipientEmail: docData.recipientEmail || '',
    redirectedTo: docData.redirectedTo || null,
    suppressedInUat: Boolean(docData.suppressedInUat),
    state,
    deliveryStatus: mapped.deliveryStatus,
    deliveryLabel: mapped.deliveryLabel,
    attempts: Number(docData.attempts ?? 0),
    maxAttempts: MAX_DELIVERY_ATTEMPTS,
    nextAttempt: serializeTimestamp(docData.nextAttempt),
    sentAt: serializeTimestamp(docData.sentAt),
    completedAt: serializeTimestamp(docData.completedAt),
    lastError: docData.lastError || null,
    subjectPreview: docData.subjectPreview || '',
    createdAt: serializeTimestamp(docData.createdAt),
    updatedAt: serializeTimestamp(docData.updatedAt)
  };
}

module.exports = {
  NOTIFICATION_TEMPLATES,
  DIGEST_NOTIFICATION_TEMPLATES,
  TEMPLATE_LABELS,
  DEFAULT_UAT_ALLOWED_DOMAINS,
  MAX_DELIVERY_ATTEMPTS,
  WORKER_LEASE_MS,
  buildOutboxDocId,
  computeNextBackoffMs,
  assertSafeEmailContent,
  renderExpenseEmail,
  buildSafeClaimNotificationPayload,
  enqueueClaimNotificationInTx,
  enqueueDigestNotificationInTx,
  resolveSubmitReviewerRecipients,
  resolveOfficeBearerRecipients,
  loadNotificationSettings,
  resolveDeliveryTarget,
  sendExpensesGmailMessage,
  deliverOutboxJob,
  runExpensesWorker,
  mapOutboxDeliveryStatus,
  serializeOutboxNotification
};
