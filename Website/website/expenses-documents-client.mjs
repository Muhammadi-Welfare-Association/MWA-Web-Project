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

export async function triggerAuthenticatedDownload({ getIdToken, attachment }) {
  const { blob } = await fetchExpenseDocumentBlob({
    getIdToken,
    attachmentId: attachment.id,
    variant: 'original',
    download: true
  });
  const blobUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = attachment.originalFileName || `${attachment.id}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
  }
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
