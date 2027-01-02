// Authenticated client helpers for `expensesDocumentsApi` (`/api/expenses/documents/**`).
// Uses raw binary bodies (`application/octet-stream`) to avoid Base64 inflation and
// streams authenticated previews/originals into revocable `blob:` URLs (#177 / VS-4).

import { inferClientMimeType } from './expenses-model.mjs';

export async function uploadExpenseDocument({
  getIdToken,
  claimId,
  file,
  kind = 'receipt',
  lineItemId = '',
  idempotencyKey = ''
}) {
  if (typeof getIdToken !== 'function') {
    throw new Error('Sign in again to upload documents.');
  }
  const token = await getIdToken();
  const mimeType = inferClientMimeType(file) || 'application/octet-stream';
  const headers = {
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/octet-stream',
    'X-Expense-Claim-Id': String(claimId || ''),
    'X-Expense-File-Name': encodeURIComponent(file?.name || 'receipt'),
    'X-Expense-Mime-Type': mimeType,
    'X-Expense-Kind': kind || 'receipt'
  };
  if (lineItemId) headers['X-Expense-Line-Item-Id'] = String(lineItemId);
  if (idempotencyKey) headers['X-Idempotency-Key'] = String(idempotencyKey);

  const response = await fetch('/api/expenses/documents/upload', {
    method: 'POST',
    headers,
    body: file
  });

  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const err = new Error(data.error || 'Could not upload receipt document.');
    err.status = response.status;
    err.code = data.code || null;
    throw err;
  }
  return data;
}

export async function fetchExpenseDocumentBlob({
  getIdToken,
  attachmentId,
  variant = 'original',
  download = false
}) {
  if (typeof getIdToken !== 'function') {
    throw new Error('Sign in again to view documents.');
  }
  const token = await getIdToken();
  const params = new URLSearchParams();
  if (variant === 'preview') params.set('variant', 'preview');
  if (download) params.set('download', '1');
  const qs = params.toString();
  const url = `/api/expenses/documents/${encodeURIComponent(attachmentId)}${qs ? '?' + qs : ''}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: 'Bearer ' + token
    }
  });

  if (!response.ok) {
    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    const err = new Error(data.error || 'Could not load document from secure storage.');
    err.status = response.status;
    err.code = data.code || null;
    throw err;
  }

  const blob = await response.blob();
  const contentType =
    response.headers.get('Content-Type') || blob.type || 'application/octet-stream';
  const sha256 = response.headers.get('X-Expense-Sha256') || '';
  return { blob, contentType, sha256 };
}

export function triggerBlobDownload({ blob, fileName }) {
  const blobUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = fileName || 'document.pdf';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
  }
}

export async function triggerAuthenticatedDownload({ getIdToken, attachment }) {
  const { blob } = await fetchExpenseDocumentBlob({
    getIdToken,
    attachmentId: attachment.id,
    variant: 'original',
    download: true
  });
  triggerBlobDownload({
    blob,
    fileName: attachment.originalFileName || `${attachment.id}`
  });
}

export async function removeExpenseDocument({
  getIdToken,
  attachmentId,
  reason = '',
  expectedClaimVersion = null
}) {
  if (typeof getIdToken !== 'function') {
    throw new Error('Sign in again to update attachments.');
  }
  const token = await getIdToken();
  const response = await fetch(
    `/api/expenses/documents/${encodeURIComponent(attachmentId)}/remove`,
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        reason,
        expectedClaimVersion
      })
    }
  );
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const err = new Error(data.error || 'Could not remove attachment.');
    err.status = response.status;
    err.code = data.code || null;
    throw err;
  }
  return data;
}

export async function fetchDeclarationTemplates({ getIdToken }) {
  if (typeof getIdToken !== 'function') {
    throw new Error('Sign in again to load declaration templates.');
  }
  const token = await getIdToken();
  const response = await fetch('/api/expenses/documents/declaration-templates', {
    method: 'GET',
    headers: {
      Authorization: 'Bearer ' + token
    }
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const err = new Error(data.error || 'Could not load declaration templates.');
    err.status = response.status;
    err.code = data.code || null;
    throw err;
  }
  return data;
}

export async function generateNoReceiptCertificate({
  getIdToken,
  claimId,
  reasonCode,
  explanation,
  vendorName = '',
  paymentMethodNote = '',
  declarantName = '',
  attested = false,
  expectedClaimVersion = null,
  idempotencyKey = ''
}) {
  if (typeof getIdToken !== 'function') {
    throw new Error('Sign in again to generate a Certificate of Expense.');
  }
  const token = await getIdToken();
  const headers = {
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json'
  };
  if (idempotencyKey) headers['X-Idempotency-Key'] = String(idempotencyKey);

  const response = await fetch('/api/expenses/documents/no-receipt-certificate', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      claimId,
      reasonCode,
      explanation,
      vendorName,
      paymentMethodNote,
      declarantName,
      attested: attested === true,
      expectedClaimVersion,
      idempotencyKey: idempotencyKey || null
    })
  });

  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const err = new Error(data.error || 'Could not generate Certificate of Expense PDF.');
    err.status = response.status;
    err.code = data.code || null;
    throw err;
  }
  return data;
}

export async function requestTransferStatementPdf({
  getIdToken,
  claimIds = null,
  portfolioId = null,
  settlementMode = null,
  note = '',
  idempotencyKey = ''
}) {
  if (typeof getIdToken !== 'function') {
    throw new Error('Sign in again to generate a Bank Transfer Statement PDF.');
  }
  const token = await getIdToken();
  const response = await fetch('/api/expenses/transfer-statements', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      claimIds: Array.isArray(claimIds) && claimIds.length > 0 ? claimIds : null,
      portfolioId: portfolioId || null,
      settlementMode: settlementMode || null,
      note: note || '',
      idempotencyKey: idempotencyKey || null
    })
  });

  if (!response.ok) {
    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    const err = new Error(data.error || 'Could not generate Bank Transfer Statement PDF.');
    err.status = response.status;
    err.code = data.code || null;
    throw err;
  }

  const blob = await response.blob();
  const statementId = response.headers.get('X-Transfer-Statement-Id') || '';
  const sha256 = response.headers.get('X-Expense-Sha256') || '';
  const payableCount = Number(response.headers.get('X-Payable-Count') || 0);
  const excludedCount = Number(response.headers.get('X-Excluded-Count') || 0);
  const disposition = response.headers.get('Content-Disposition') || '';
  const fnMatch = /filename="([^"]+)"/i.exec(disposition);
  const fileName = fnMatch?.[1] || `MWA-Bank-Transfer-Statement-${statementId || 'latest'}.pdf`;

  return {
    blob,
    fileName,
    statementId,
    sha256,
    payableCount,
    excludedCount
  };
}

export async function requestExpensesReportExport({
  getIdToken,
  format = 'pdf',
  filters = {},
  presetId = null,
  columnsOverride = null,
  idempotencyKey = ''
}) {
  if (typeof getIdToken !== 'function') {
    throw new Error('Sign in again to export operational reports.');
  }
  const token = await getIdToken();
  const response = await fetch('/api/expenses/reports/export', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      format,
      filters,
      presetId: presetId || null,
      columnsOverride:
        Array.isArray(columnsOverride) && columnsOverride.length ? columnsOverride : null,
      idempotencyKey: idempotencyKey || null
    })
  });

  if (!response.ok) {
    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    const err = new Error(data.error || `Could not export ${String(format).toUpperCase()} report.`);
    err.status = response.status;
    err.code = data.code || null;
    throw err;
  }

  const blob = await response.blob();
  const reportId = response.headers.get('X-Report-Id') || '';
  const sha256 = response.headers.get('X-Expense-Sha256') || '';
  const rowCount = Number(response.headers.get('X-Report-Row-Count') || 0);
  const resolvedFormat = response.headers.get('X-Report-Format') || format;
  const disposition = response.headers.get('Content-Disposition') || '';
  const fnMatch = /filename="([^"]+)"/i.exec(disposition);
  const fileName = fnMatch?.[1] || `MWA-Expenses-Report-${reportId || 'latest'}.${resolvedFormat}`;

  return {
    blob,
    fileName,
    reportId,
    format: resolvedFormat,
    rowCount,
    sha256
  };
}

export async function fetchExpensesBackupJobs({ getIdToken, limit = 30 }) {
  if (typeof getIdToken !== 'function') {
    throw new Error('Sign in again to load backup history.');
  }
  const token = await getIdToken();
  const response = await fetch(`/api/expenses/backups?limit=${encodeURIComponent(String(limit))}`, {
    method: 'GET',
    headers: {
      Authorization: 'Bearer ' + token
    }
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const err = new Error(data.error || 'Could not load backup jobs.');
    err.status = response.status;
    err.code = data.code || null;
    throw err;
  }
  return data;
}

export async function runExpensesBackupJob({
  getIdToken,
  scopeType = 'financial_year',
  financialYear = null,
  dateFrom = null,
  dateTo = null,
  includeSuperseded = true,
  includeDraftsWithdrawn = false,
  idempotencyKey = ''
}) {
  if (typeof getIdToken !== 'function') {
    throw new Error('Sign in again to run a backup job.');
  }
  const token = await getIdToken();
  const headers = {
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json'
  };
  if (idempotencyKey) headers['X-Idempotency-Key'] = String(idempotencyKey);

  const response = await fetch('/api/expenses/backups', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      scopeType,
      financialYear,
      dateFrom,
      dateTo,
      includeSuperseded,
      includeDraftsWithdrawn,
      idempotencyKey: idempotencyKey || null
    })
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const err = new Error(data.error || 'Could not create R2 ZIP backup archive.');
    err.status = response.status;
    err.code = data.code || null;
    throw err;
  }
  return data;
}

export async function downloadExpensesBackupZip({ getIdToken, jobId }) {
  if (typeof getIdToken !== 'function') {
    throw new Error('Sign in again to download backup archives.');
  }
  const token = await getIdToken();
  const response = await fetch(`/api/expenses/backups/${encodeURIComponent(jobId)}/download`, {
    method: 'GET',
    headers: {
      Authorization: 'Bearer ' + token
    }
  });
  if (!response.ok) {
    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    const err = new Error(data.error || 'Could not download backup ZIP archive.');
    err.status = response.status;
    err.code = data.code || null;
    throw err;
  }
  const blob = await response.blob();
  const disposition = response.headers.get('Content-Disposition') || '';
  const fnMatch = /filename="([^"]+)"/i.exec(disposition);
  const fileName = fnMatch?.[1] || `MWA-Expenses-Backup-${jobId}.zip`;
  const zipSha256 = response.headers.get('X-Expense-Sha256') || '';
  const manifestSha256 = response.headers.get('X-Backup-Manifest-Sha256') || '';
  return { blob, fileName, zipSha256, manifestSha256 };
}

export async function purgeExpiredExpensesBackups({ getIdToken }) {
  if (typeof getIdToken !== 'function') {
    throw new Error('Sign in again to clean up expired backups.');
  }
  const token = await getIdToken();
  const response = await fetch('/api/expenses/backups/purge-expired', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({})
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const err = new Error(data.error || 'Could not purge expired backup archives.');
    err.status = response.status;
    err.code = data.code || null;
    throw err;
  }
  return data;
}
