'use strict';

// Monthly Reconciliation & Overdue-Approval Reminder Engine (#187 / VS-14).
// - Evaluates 1st-business-day schedule in Australia/Sydney (DST-safe AEST/AEDT, skips Sat/Sun
//   and fixed Jan 1 New Year's Day so Jan 1 rolls to the next weekday).
// - Computes live role-scoped Reconciliation & Overdue-Approvals Health across 3 signals:
//     1. Prior-month unmatched / partially matched bank debits
//     2. Paid / initiated claims unreconciled past `paidUnreconciledGraceDays`
//     3. Overdue pending approvals past `overdueApprovalDays`
// - Persists configurable reminder thresholds in `settings/reminders` (audited in `financeAudit`)
//   and per-month idempotency state in `settings/reminderState`.
// - Enqueues deterministic `_expenseOutbox` digest emails for Office Bearers (Treasurer,
//   President, Secretary) and scoped Portfolio Managers — zero mail secrets required on this worker.

const { FieldValue } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection } = require('./expensesNamespace');
const { CAPABILITIES, canPerform } = require('./expensesRbac');
const { assertCapability, httpError } = require('./expensesAccess');
const { extractSydneyCalendarDate } = require('./expensesSchema');
const { writeFinanceAuditInTx } = require('./expensesAudit');
const {
  DIGEST_NOTIFICATION_TEMPLATES,
  enqueueDigestNotificationInTx,
  renderExpenseEmail
} = require('./expensesNotifications');
const { isUatEnvironment } = require('./expensesNamespace');

const SETTINGS_REMINDERS_DOC_ID = 'reminders';
const SETTINGS_REMINDER_STATE_DOC_ID = 'reminderState';

const DEFAULT_REMINDER_SETTINGS = Object.freeze({
  id: SETTINGS_REMINDERS_DOC_ID,
  enabled: true,
  overdueApprovalDays: 7,
  paidUnreconciledGraceDays: 14,
  sendHealthyDigest: false,
  version: 0
});

const MONTH_NAMES = Object.freeze([
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
]);

const UNMATCHED_BANK_STATUSES = new Set(['unmatched', 'suggested', 'partially_matched']);
const PAID_UNRECONCILED_CLAIM_STATUSES = new Set(['payment_initiated', 'partially_paid', 'paid']);
const OVERDUE_APPROVAL_CLAIM_STATUSES = new Set([
  'submitted',
  'under_portfolio_review',
  'pending_approval'
]);
const PORTFOLIO_REVIEW_STATUSES = new Set(['submitted', 'under_portfolio_review']);

const MAX_DIGEST_RECIPIENTS = 15;
const MAX_SAMPLE_ITEMS = 10;

function serializeTimestamp(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function toMs(value) {
  if (!value) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value.toDate === 'function') {
    const ms = value.toDate().getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function formatIsoDate(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatMonthKey(year, month) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

function formatMonthLabel(monthKey) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(monthKey || '').trim());
  if (!m) return String(monthKey || '');
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  if (monthIdx < 0 || monthIdx > 11) return String(monthKey || '');
  return `${MONTH_NAMES[monthIdx]} ${year}`;
}

/**
 * Pure Gregorian business-day check for Sydney operational reminders:
 * - Excludes Saturday (6) and Sunday (0).
 * - Excludes fixed Jan 1 (New Year's Day) so Jan 1 rolls to the next weekday.
 */
function isSydneyBusinessDay(year, month, day) {
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (dow === 0 || dow === 6) return false;
  if (month === 1 && day === 1) return false;
  return true;
}

function getFirstBusinessDayOfMonth(year, month) {
  for (let day = 1; day <= 7; day += 1) {
    if (isSydneyBusinessDay(year, month, day)) {
      return { year, month, day, isoDate: formatIsoDate(year, month, day) };
    }
  }
  return { year, month, day: 1, isoDate: formatIsoDate(year, month, 1) };
}

function getPriorMonthKey(year, month) {
  if (month === 1) return formatMonthKey(year - 1, 12);
  return formatMonthKey(year, month - 1);
}

function getNextMonthYearMonth(year, month) {
  if (month === 12) return { year: year + 1, month: 1 };
  return { year, month: month + 1 };
}

function evaluateSydneyScheduleContext(now = new Date()) {
  const dateObj = now instanceof Date ? now : new Date(now);
  const { year, month, day } = extractSydneyCalendarDate(dateObj);
  const todaySydneyIso = formatIsoDate(year, month, day);
  const firstBiz = getFirstBusinessDayOfMonth(year, month);
  const isFirstBusinessDay = day === firstBiz.day;
  const priorMonthKey = getPriorMonthKey(year, month);
  const nextYm = getNextMonthYearMonth(year, month);
  const nextMonthFirstBiz = getFirstBusinessDayOfMonth(nextYm.year, nextYm.month);
  const nextScheduledRunDate =
    todaySydneyIso <= firstBiz.isoDate ? firstBiz.isoDate : nextMonthFirstBiz.isoDate;

  return {
    timeZone: 'Australia/Sydney',
    todaySydneyIso,
    year,
    month,
    day,
    firstBusinessDayIso: firstBiz.isoDate,
    isFirstBusinessDay,
    priorMonthKey,
    priorMonthLabel: formatMonthLabel(priorMonthKey),
    nextScheduledRunDate
  };
}

function normalizeReminderSettings(raw = {}) {
  const overdueDays = Number(raw.overdueApprovalDays);
  const graceDays = Number(raw.paidUnreconciledGraceDays);
  return {
    id: SETTINGS_REMINDERS_DOC_ID,
    enabled: raw.enabled !== false,
    overdueApprovalDays:
      Number.isInteger(overdueDays) && overdueDays >= 1 && overdueDays <= 60
        ? overdueDays
        : DEFAULT_REMINDER_SETTINGS.overdueApprovalDays,
    paidUnreconciledGraceDays:
      Number.isInteger(graceDays) && graceDays >= 0 && graceDays <= 90
        ? graceDays
        : DEFAULT_REMINDER_SETTINGS.paidUnreconciledGraceDays,
    sendHealthyDigest: Boolean(raw.sendHealthyDigest),
    version: Number.isInteger(Number(raw.version)) ? Number(raw.version) : 0,
    note: typeof raw.note === 'string' ? raw.note : '',
    updatedByEmail: raw.updatedByEmail || null,
    updatedAt: serializeTimestamp(raw.updatedAt)
  };
}

function serializeReminderState(raw = null) {
  if (!raw || typeof raw !== 'object') {
    return {
      lastEvaluatedPeriodKey: null,
      lastEvaluatedPeriodLabel: null,
      lastRunAt: null,
      lastRunSydneyDate: null,
      lastRunOutcome: null,
      lastEnqueuedCount: 0,
      lastSummary: null
    };
  }
  return {
    lastEvaluatedPeriodKey: raw.lastEvaluatedPeriodKey || null,
    lastEvaluatedPeriodLabel: raw.lastEvaluatedPeriodKey
      ? formatMonthLabel(raw.lastEvaluatedPeriodKey)
      : null,
    lastRunAt: serializeTimestamp(raw.lastRunAt),
    lastRunSydneyDate: raw.lastRunSydneyDate || null,
    lastRunOutcome: raw.lastRunOutcome || null,
    lastEnqueuedCount: Number(raw.lastEnqueuedCount ?? 0),
    lastSummary: raw.lastSummary || null
  };
}

async function loadReminderSettings(db, { env = process.env } = {}) {
  const settingsCol = expensesCollection('settings', env);
  try {
    const snap = await db.doc(`${settingsCol}/${SETTINGS_REMINDERS_DOC_ID}`).get();
    if (!snap.exists) return normalizeReminderSettings(DEFAULT_REMINDER_SETTINGS);
    return normalizeReminderSettings(snap.data() || {});
  } catch {
    return normalizeReminderSettings(DEFAULT_REMINDER_SETTINGS);
  }
}

async function loadReminderState(db, { env = process.env } = {}) {
  const settingsCol = expensesCollection('settings', env);
  try {
    const snap = await db.doc(`${settingsCol}/${SETTINGS_REMINDER_STATE_DOC_ID}`).get();
    if (!snap.exists) return serializeReminderState(null);
    return serializeReminderState(snap.data() || {});
  } catch {
    return serializeReminderState(null);
  }
}

function validateReminderSettingsInput(input = {}) {
  if (typeof input.enabled !== 'boolean') {
    throw httpError(400, 'enabled must be a boolean.', 'invalid-reminder-settings');
  }
  if (typeof input.sendHealthyDigest !== 'boolean') {
    throw httpError(400, 'sendHealthyDigest must be a boolean.', 'invalid-reminder-settings');
  }
  const overdueApprovalDays = Number(input.overdueApprovalDays);
  if (
    !Number.isInteger(overdueApprovalDays) ||
    overdueApprovalDays < 1 ||
    overdueApprovalDays > 60
  ) {
    throw httpError(
      400,
      'overdueApprovalDays must be a whole number between 1 and 60.',
      'invalid-reminder-settings'
    );
  }
  const paidUnreconciledGraceDays = Number(input.paidUnreconciledGraceDays);
  if (
    !Number.isInteger(paidUnreconciledGraceDays) ||
    paidUnreconciledGraceDays < 0 ||
    paidUnreconciledGraceDays > 90
  ) {
    throw httpError(
      400,
      'paidUnreconciledGraceDays must be a whole number between 0 and 90.',
      'invalid-reminder-settings'
    );
  }
  const note =
    typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 300) : '';
  return {
    enabled: input.enabled,
    overdueApprovalDays,
    paidUnreconciledGraceDays,
    sendHealthyDigest: input.sendHealthyDigest,
    note
  };
}

async function saveReminderSettings(
  db,
  {
    actor,
    enabled,
    overdueApprovalDays,
    paidUnreconciledGraceDays,
    sendHealthyDigest,
    expectedVersion = null,
    note = '',
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.SETTINGS_MANAGE);
  const validated = validateReminderSettingsInput({
    enabled,
    overdueApprovalDays,
    paidUnreconciledGraceDays,
    sendHealthyDigest,
    note
  });

  const settingsCol = expensesCollection('settings', env);
  const docRef = db.doc(`${settingsCol}/${SETTINGS_REMINDERS_DOC_ID}`);
  const actorEmail = normalizeEmail(actor.email);

  const saved = await db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    const current = snap.exists
      ? normalizeReminderSettings(snap.data() || {})
      : normalizeReminderSettings(DEFAULT_REMINDER_SETTINGS);

    if (expectedVersion !== null && expectedVersion !== undefined) {
      if (Number(expectedVersion) !== current.version) {
        throw httpError(
          409,
          'Reminder settings were modified by another administrator. Refresh and try again.',
          'version-conflict'
        );
      }
    }

    const nextVersion = current.version + 1;
    const serverNow = FieldValue.serverTimestamp();
    const record = {
      id: SETTINGS_REMINDERS_DOC_ID,
      enabled: validated.enabled,
      overdueApprovalDays: validated.overdueApprovalDays,
      paidUnreconciledGraceDays: validated.paidUnreconciledGraceDays,
      sendHealthyDigest: validated.sendHealthyDigest,
      note: validated.note,
      version: nextVersion,
      updatedByUid: actor.uid || null,
      updatedByEmail: actorEmail,
      updatedAt: serverNow
    };

    tx.set(docRef, record, { merge: true });
    writeFinanceAuditInTx(tx, db, {
      entityType: 'settings',
      entityId: SETTINGS_REMINDERS_DOC_ID,
      entityVersion: nextVersion,
      action: 'reminderSettings.updated',
      actor,
      before: {
        enabled: current.enabled,
        overdueApprovalDays: current.overdueApprovalDays,
        paidUnreconciledGraceDays: current.paidUnreconciledGraceDays,
        sendHealthyDigest: current.sendHealthyDigest,
        version: current.version
      },
      after: {
        enabled: record.enabled,
        overdueApprovalDays: record.overdueApprovalDays,
        paidUnreconciledGraceDays: record.paidUnreconciledGraceDays,
        sendHealthyDigest: record.sendHealthyDigest,
        version: nextVersion
      },
      note:
        validated.note || 'Updated monthly reconciliation & overdue-approval reminder thresholds',
      env
    });

    return {
      ...record,
      updatedAt: new Date().toISOString()
    };
  });

  return normalizeReminderSettings(saved);
}

function ageDaysSince(value, nowMs) {
  const ms = toMs(value);
  if (ms === null) return 0;
  return Math.max(0, Math.floor((nowMs - ms) / (24 * 60 * 60 * 1000)));
}

async function evaluateReconciliationHealth(
  db,
  { principal = null, now = new Date(), settings = null, env = process.env } = {}
) {
  const dateObj = now instanceof Date ? now : new Date(now);
  const nowMs = dateObj.getTime();
  const schedule = evaluateSydneyScheduleContext(dateObj);
  const resolvedSettings = settings || (await loadReminderSettings(db, { env }));
  const reminderState = await loadReminderState(db, { env });

  const isSystem = principal === null;
  const canSeeBankSignals =
    isSystem ||
    canPerform(principal, CAPABILITIES.BANK_IMPORT_RECONCILE).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_ALL).allowed ||
    canPerform(principal, CAPABILITIES.AUDIT_READ).allowed;
  const canSeePortfolioApprovals =
    isSystem ||
    canSeeBankSignals ||
    canPerform(principal, CAPABILITIES.CLAIMS_REVIEW_PORTFOLIO).allowed ||
    canPerform(principal, CAPABILITIES.CLAIMS_READ_PORTFOLIO).allowed;

  if (!canSeeBankSignals && !canSeePortfolioApprovals) {
    return {
      visible: false,
      scope: 'none',
      status: 'healthy',
      totalActionItems: 0,
      schedule,
      thresholds: {
        enabled: resolvedSettings.enabled,
        overdueApprovalDays: resolvedSettings.overdueApprovalDays,
        paidUnreconciledGraceDays: resolvedSettings.paidUnreconciledGraceDays,
        sendHealthyDigest: resolvedSettings.sendHealthyDigest
      },
      lastRun: reminderState,
      priorMonthUnmatchedDebits: null,
      paidUnreconciledClaims: null,
      overdueApprovals: null
    };
  }

  const allowedPortfolios = new Set(
    Array.isArray(principal?.portfolioIds) ? principal.portfolioIds : []
  );

  const expensesCol = expensesCollection('expenses', env);
  const bankTxCol = expensesCollection('bankTransactions', env);

  const [claimsSnap, bankTxSnap] = await Promise.all([
    db.collection(expensesCol).get(),
    canSeeBankSignals ? db.collection(bankTxCol).get() : Promise.resolve(null)
  ]);

  // Signal 1: Prior-month unmatched / partially matched bank debits
  let priorMonthUnmatchedDebits = null;
  if (canSeeBankSignals) {
    let priorCount = 0;
    let priorRemainingCents = 0;
    let allUnmatchedCount = 0;
    let allUnmatchedRemainingCents = 0;
    const priorItems = [];
    const prefix = `${schedule.priorMonthKey}-`;

    if (bankTxSnap) {
      bankTxSnap.forEach((docSnap) => {
        const tx = docSnap.data() || {};
        if (tx.direction !== 'debit') return;
        const status = tx.reconciliationStatus || 'unmatched';
        if (!UNMATCHED_BANK_STATUSES.has(status)) return;
        const absCents = Math.abs(Number(tx.amountCents ?? 0));
        const allocatedCents = Number(tx.allocatedAmountCents ?? 0);
        const remainingCents = Math.max(0, absCents - allocatedCents);
        if (remainingCents <= 0) return;

        allUnmatchedCount += 1;
        allUnmatchedRemainingCents += remainingCents;

        const txDate = String(tx.transactionDate || '').trim();
        if (txDate.startsWith(prefix)) {
          priorCount += 1;
          priorRemainingCents += remainingCents;
          priorItems.push({
            id: docSnap.id,
            transactionDate: txDate,
            reconciliationStatus: status,
            remainingCents,
            narrative: String(tx.narrative || '').slice(0, 90)
          });
        }
      });
    }

    priorItems.sort((a, b) => a.transactionDate.localeCompare(b.transactionDate));
    priorMonthUnmatchedDebits = {
      periodKey: schedule.priorMonthKey,
      periodLabel: schedule.priorMonthLabel,
      count: priorCount,
      totalCents: priorRemainingCents,
      allUnmatchedCount,
      allUnmatchedCents: allUnmatchedRemainingCents,
      items: priorItems.slice(0, MAX_SAMPLE_ITEMS)
    };
  }

  // Signals 2 & 3: Paid-but-unreconciled claims & overdue pending approvals
  let paidUnreconciledCount = 0;
  let paidUnreconciledCents = 0;
  const paidUnreconciledItems = [];

  let overdueCount = 0;
  let overdueCents = 0;
  let overduePortfolioReviewCount = 0;
  let overdueOfficeBearerCount = 0;
  const overdueItems = [];
  const overdueByPortfolio = {};

  claimsSnap.forEach((docSnap) => {
    const c = docSnap.data() || {};
    const status = String(c.status || '');
    const totalCents = Number(c.totalAmountCents ?? 0);
    const portfolioId = String(c.portfolioId || '');

    // Signal 2: Paid / initiated claims unreconciled past grace window (bank-visible scope only)
    if (canSeeBankSignals && PAID_UNRECONCILED_CLAIM_STATUSES.has(status)) {
      const reconciledCents = Number(c.reconciledAmountCents ?? 0);
      const unreconciledCents = Math.max(0, totalCents - reconciledCents);
      if (unreconciledCents > 0) {
        const refTs = c.paidAt || c.updatedAt || c.submittedAt || c.createdAt;
        const ageDays = ageDaysSince(refTs, nowMs);
        if (ageDays >= resolvedSettings.paidUnreconciledGraceDays) {
          paidUnreconciledCount += 1;
          paidUnreconciledCents += unreconciledCents;
          paidUnreconciledItems.push({
            id: docSnap.id,
            claimNumber: c.claimNumber || docSnap.id,
            status,
            unreconciledCents,
            ageDays,
            portfolioId
          });
        }
      }
    }

    // Signal 3: Overdue pending approvals
    if (OVERDUE_APPROVAL_CLAIM_STATUSES.has(status)) {
      if (!canSeeBankSignals) {
        // Portfolio Manager scope: only portfolio-review statuses in their assigned portfolios
        if (!PORTFOLIO_REVIEW_STATUSES.has(status)) return;
        if (!portfolioId || !allowedPortfolios.has(portfolioId)) return;
      }
      const refTs = c.submittedAt || c.updatedAt || c.createdAt;
      const ageDays = ageDaysSince(refTs, nowMs);
      if (ageDays >= resolvedSettings.overdueApprovalDays) {
        overdueCount += 1;
        overdueCents += totalCents;
        if (PORTFOLIO_REVIEW_STATUSES.has(status)) {
          overduePortfolioReviewCount += 1;
          if (portfolioId) {
            if (!overdueByPortfolio[portfolioId]) {
              overdueByPortfolio[portfolioId] = {
                portfolioId,
                count: 0,
                totalCents: 0,
                claimNumbers: []
              };
            }
            overdueByPortfolio[portfolioId].count += 1;
            overdueByPortfolio[portfolioId].totalCents += totalCents;
            overdueByPortfolio[portfolioId].claimNumbers.push(c.claimNumber || docSnap.id);
          }
        } else {
          overdueOfficeBearerCount += 1;
        }
        overdueItems.push({
          id: docSnap.id,
          claimNumber: c.claimNumber || docSnap.id,
          status,
          totalAmountCents: totalCents,
          ageDays,
          portfolioId
        });
      }
    }
  });

  paidUnreconciledItems.sort((a, b) => b.ageDays - a.ageDays);
  overdueItems.sort((a, b) => b.ageDays - a.ageDays);

  const paidUnreconciledClaims = canSeeBankSignals
    ? {
        graceDays: resolvedSettings.paidUnreconciledGraceDays,
        count: paidUnreconciledCount,
        totalCents: paidUnreconciledCents,
        items: paidUnreconciledItems.slice(0, MAX_SAMPLE_ITEMS)
      }
    : null;

  const overdueApprovals = {
    thresholdDays: resolvedSettings.overdueApprovalDays,
    count: overdueCount,
    totalCents: overdueCents,
    portfolioReviewCount: overduePortfolioReviewCount,
    officeBearerCount: overdueOfficeBearerCount,
    byPortfolio: overdueByPortfolio,
    items: overdueItems.slice(0, MAX_SAMPLE_ITEMS)
  };

  const totalActionItems =
    (priorMonthUnmatchedDebits?.count ?? 0) +
    (paidUnreconciledClaims?.count ?? 0) +
    overdueApprovals.count;

  return {
    visible: true,
    scope: canSeeBankSignals ? 'organization' : 'portfolio',
    status: totalActionItems > 0 ? 'attention_required' : 'healthy',
    totalActionItems,
    schedule,
    thresholds: {
      enabled: resolvedSettings.enabled,
      overdueApprovalDays: resolvedSettings.overdueApprovalDays,
      paidUnreconciledGraceDays: resolvedSettings.paidUnreconciledGraceDays,
      sendHealthyDigest: resolvedSettings.sendHealthyDigest
    },
    lastRun: reminderState,
    priorMonthUnmatchedDebits,
    paidUnreconciledClaims,
    overdueApprovals
  };
}

async function resolveDigestRecipients(db, { env = process.env } = {}) {
  const accessCol = expensesCollection('access', env);
  const snap = await db.collection(accessCol).get();
  const officeBearers = [];
  const portfolioManagers = [];

  snap.forEach((docSnap) => {
    const data = docSnap.data() || {};
    if (data.status !== 'active') return;
    const email = normalizeEmail(data.email || docSnap.id);
    if (!email) return;
    const roles = Array.isArray(data.roles) ? data.roles : [];
    const portfolioIds = Array.isArray(data.portfolioIds) ? data.portfolioIds.filter(Boolean) : [];
    const isOfficeBearer =
      roles.includes('treasurer') || roles.includes('president') || roles.includes('secretary');
    if (isOfficeBearer) {
      officeBearers.push(email);
    } else if (roles.includes('portfolio_manager') && portfolioIds.length > 0) {
      portfolioManagers.push({ email, portfolioIds });
    }
  });

  const uniqueOb = [...new Set(officeBearers)].sort().slice(0, MAX_DIGEST_RECIPIENTS);
  portfolioManagers.sort((a, b) => a.email.localeCompare(b.email));

  return {
    officeBearers: uniqueOb,
    portfolioManagers: portfolioManagers.slice(0, MAX_DIGEST_RECIPIENTS)
  };
}

async function loadPortfolioNameMap(db) {
  const map = new Map();
  try {
    const snap = await db.collection('departments').get();
    snap.forEach((docSnap) => {
      const data = docSnap.data() || {};
      map.set(
        docSnap.id,
        typeof data.name === 'string' && data.name.trim() ? data.name.trim() : docSnap.id
      );
    });
  } catch {
    // Non-fatal fallback to portfolio IDs.
  }
  return map;
}

function buildPlannedDigests({ health, settings, recipients, portfolioNameMap, isUat }) {
  const planned = [];
  const periodKey = health.schedule.priorMonthKey;
  const periodLabel = health.schedule.priorMonthLabel;

  const shouldSendOb = health.totalActionItems > 0 || settings.sendHealthyDigest;
  if (shouldSendOb && recipients.officeBearers.length > 0) {
    const sampleClaimNumbers = [
      ...(health.overdueApprovals?.items || []).map((i) => i.claimNumber),
      ...(health.paidUnreconciledClaims?.items || []).map((i) => i.claimNumber)
    ].slice(0, 8);

    const payload = {
      periodKey,
      priorMonthLabel: periodLabel,
      priorMonthUnmatchedCount: health.priorMonthUnmatchedDebits?.count ?? 0,
      priorMonthUnmatchedCents: health.priorMonthUnmatchedDebits?.totalCents ?? 0,
      paidUnreconciledCount: health.paidUnreconciledClaims?.count ?? 0,
      paidUnreconciledCents: health.paidUnreconciledClaims?.totalCents ?? 0,
      overdueApprovalsCount: health.overdueApprovals?.count ?? 0,
      overdueApprovalsCents: health.overdueApprovals?.totalCents ?? 0,
      overdueApprovalDays: settings.overdueApprovalDays,
      paidUnreconciledGraceDays: settings.paidUnreconciledGraceDays,
      sampleClaimNumbers
    };

    const preview = renderExpenseEmail({
      template: DIGEST_NOTIFICATION_TEMPLATES.MONTHLY_RECONCILIATION_DIGEST,
      audience: 'office_bearer',
      payload,
      isUat
    });

    for (const email of recipients.officeBearers) {
      planned.push({
        template: DIGEST_NOTIFICATION_TEMPLATES.MONTHLY_RECONCILIATION_DIGEST,
        audience: 'office_bearer',
        recipientEmail: email,
        periodKey,
        payload,
        subjectPreview: preview.subject,
        bodyPreview: preview.body
      });
    }
  }

  const byPortfolio = health.overdueApprovals?.byPortfolio || {};
  for (const pm of recipients.portfolioManagers) {
    let pmCount = 0;
    let pmCents = 0;
    const pmPortfolios = [];
    const pmClaims = [];

    for (const pid of pm.portfolioIds) {
      const bucket = byPortfolio[pid];
      if (!bucket || bucket.count <= 0) continue;
      pmCount += bucket.count;
      pmCents += bucket.totalCents;
      pmPortfolios.push(portfolioNameMap.get(pid) || pid);
      pmClaims.push(...bucket.claimNumbers);
    }

    if (pmCount <= 0) continue;

    const payload = {
      periodKey,
      priorMonthLabel: periodLabel,
      overdueApprovalsCount: pmCount,
      overdueApprovalsCents: pmCents,
      overdueApprovalDays: settings.overdueApprovalDays,
      portfolioNames: [...new Set(pmPortfolios)],
      sampleClaimNumbers: [...new Set(pmClaims)].slice(0, 8)
    };

    const preview = renderExpenseEmail({
      template: DIGEST_NOTIFICATION_TEMPLATES.OVERDUE_PORTFOLIO_DIGEST,
      audience: 'portfolio_manager',
      payload,
      isUat
    });

    planned.push({
      template: DIGEST_NOTIFICATION_TEMPLATES.OVERDUE_PORTFOLIO_DIGEST,
      audience: 'portfolio_manager',
      recipientEmail: pm.email,
      periodKey,
      payload,
      subjectPreview: preview.subject,
      bodyPreview: preview.body
    });
  }

  return planned;
}

async function runExpensesMonthlyReminder(
  db,
  { now = new Date(), force = false, dryRun = false, env = process.env } = {}
) {
  const dateObj = now instanceof Date ? now : new Date(now);
  const schedule = evaluateSydneyScheduleContext(dateObj);
  const settings = await loadReminderSettings(db, { env });
  const isUat = isUatEnvironment(env);

  if (!dryRun && !settings.enabled) {
    return {
      skipped: true,
      reason: 'disabled',
      periodKey: schedule.priorMonthKey,
      schedule,
      settings,
      enqueuedCount: 0
    };
  }

  if (!dryRun && !force && !schedule.isFirstBusinessDay) {
    return {
      skipped: true,
      reason: 'not_first_business_day',
      periodKey: schedule.priorMonthKey,
      schedule,
      settings,
      enqueuedCount: 0
    };
  }

  const [health, recipients, portfolioNameMap] = await Promise.all([
    evaluateReconciliationHealth(db, { principal: null, now: dateObj, settings, env }),
    resolveDigestRecipients(db, { env }),
    loadPortfolioNameMap(db)
  ]);

  const plannedDigests = buildPlannedDigests({
    health,
    settings,
    recipients,
    portfolioNameMap,
    isUat
  });

  if (dryRun) {
    return {
      dryRun: true,
      skipped: false,
      periodKey: schedule.priorMonthKey,
      schedule,
      settings,
      health,
      plannedDigests: plannedDigests.map((d) => ({
        template: d.template,
        audience: d.audience,
        recipientEmail: d.recipientEmail,
        subject: d.subjectPreview,
        body: d.bodyPreview
      })),
      enqueuedCount: 0
    };
  }

  const settingsCol = expensesCollection('settings', env);
  const stateRef = db.doc(`${settingsCol}/${SETTINGS_REMINDER_STATE_DOC_ID}`);

  const txResult = await db.runTransaction(async (tx) => {
    const stateSnap = await tx.get(stateRef);
    const currentState = stateSnap.exists ? stateSnap.data() || {} : {};
    if (!force && currentState.lastEvaluatedPeriodKey === schedule.priorMonthKey) {
      return {
        skipped: true,
        reason: 'already_evaluated',
        enqueuedCount: 0,
        outboxIds: []
      };
    }

    const outboxIds = [];
    for (const digest of plannedDigests) {
      const rec = enqueueDigestNotificationInTx(tx, db, {
        template: digest.template,
        periodKey: digest.periodKey,
        recipientEmail: digest.recipientEmail,
        audience: digest.audience,
        payload: digest.payload,
        now: dateObj,
        env
      });
      outboxIds.push(rec.id);
    }

    const outcome =
      plannedDigests.length > 0
        ? 'enqueued'
        : health.totalActionItems === 0
          ? 'healthy_quiet'
          : 'no_recipients';

    const compactSummary = {
      priorMonthUnmatchedCount: health.priorMonthUnmatchedDebits?.count ?? 0,
      priorMonthUnmatchedCents: health.priorMonthUnmatchedDebits?.totalCents ?? 0,
      paidUnreconciledCount: health.paidUnreconciledClaims?.count ?? 0,
      paidUnreconciledCents: health.paidUnreconciledClaims?.totalCents ?? 0,
      overdueApprovalsCount: health.overdueApprovals?.count ?? 0,
      overdueApprovalsCents: health.overdueApprovals?.totalCents ?? 0,
      totalActionItems: health.totalActionItems
    };

    const nextVersion = Number(currentState.version ?? 0) + 1;
    tx.set(
      stateRef,
      {
        id: SETTINGS_REMINDER_STATE_DOC_ID,
        lastEvaluatedPeriodKey: schedule.priorMonthKey,
        lastRunSydneyDate: schedule.todaySydneyIso,
        lastRunAt: FieldValue.serverTimestamp(),
        lastRunOutcome: outcome,
        lastEnqueuedCount: outboxIds.length,
        lastSummary: compactSummary,
        version: nextVersion,
        updatedAt: FieldValue.serverTimestamp()
      },
      { merge: true }
    );

    writeFinanceAuditInTx(tx, db, {
      entityType: 'settings',
      entityId: SETTINGS_REMINDER_STATE_DOC_ID,
      entityVersion: nextVersion,
      action: 'monthlyReminder.evaluated',
      actor: { uid: 'system', email: 'system@muhammadiwelfare.org.au', roles: ['system'] },
      before: {
        lastEvaluatedPeriodKey: currentState.lastEvaluatedPeriodKey || null,
        lastRunOutcome: currentState.lastRunOutcome || null
      },
      after: {
        lastEvaluatedPeriodKey: schedule.priorMonthKey,
        lastRunSydneyDate: schedule.todaySydneyIso,
        lastRunOutcome: outcome,
        lastEnqueuedCount: outboxIds.length,
        totalActionItems: health.totalActionItems
      },
      note: `Monthly reconciliation reminder evaluated for ${schedule.priorMonthLabel} (${outcome}, ${outboxIds.length} digest email(s) queued).`,
      env
    });

    return {
      skipped: false,
      reason: outcome,
      enqueuedCount: outboxIds.length,
      outboxIds
    };
  });

  return {
    ...txResult,
    periodKey: schedule.priorMonthKey,
    schedule,
    settings,
    health
  };
}

module.exports = {
  SETTINGS_REMINDERS_DOC_ID,
  SETTINGS_REMINDER_STATE_DOC_ID,
  DEFAULT_REMINDER_SETTINGS,
  isSydneyBusinessDay,
  getFirstBusinessDayOfMonth,
  getPriorMonthKey,
  formatMonthLabel,
  evaluateSydneyScheduleContext,
  normalizeReminderSettings,
  serializeReminderState,
  loadReminderSettings,
  loadReminderState,
  validateReminderSettingsInput,
  saveReminderSettings,
  evaluateReconciliationHealth,
  resolveDigestRecipients,
  runExpensesMonthlyReminder
};
