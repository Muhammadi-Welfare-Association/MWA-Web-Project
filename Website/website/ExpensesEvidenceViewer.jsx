import React, { useEffect, useState } from 'react';
import { Download, FileText, ShieldCheck, X } from 'lucide-react';
import { ATTACHMENT_KIND_META, formatFileBytes, inferClientMimeType } from './expenses-model.mjs';
import {
  fetchExpenseDocumentBlob,
  triggerAuthenticatedDownload,
  triggerBlobDownload
} from './expenses-documents-client.mjs';

export default function ExpensesEvidenceViewer({ item, getIdToken, onClose }) {
  // `item` can be `{ type: 'stored', attachment }`, `{ type: 'staged', file, kind }`,
  // or `{ type: 'ephemeral_pdf', blob, fileName, sha256, kind }` (#182 / VS-9).
  const [blobUrl, setBlobUrl] = useState('');
  const [viewerMime, setViewerMime] = useState('');
  const [verifiedSha256, setVerifiedSha256] = useState('');
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape') onClose?.();
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }
    return undefined;
  }, [onClose]);

  useEffect(() => {
    if (!item) return undefined;
    let cancelled = false;
    let activeUrl = '';

    async function load() {
      setLoading(true);
      setError('');
      setBlobUrl('');
      setVerifiedSha256('');

      if (item.type === 'ephemeral_pdf' && item.blob) {
        setViewerMime('application/pdf');
        setVerifiedSha256(item.sha256 || '');
        activeUrl = URL.createObjectURL(item.blob);
        setBlobUrl(activeUrl);
        setLoading(false);
        return;
      }

      if (item.type === 'staged' && item.file) {
        const mime = inferClientMimeType(item.file);
        setViewerMime(mime);
        if (mime === 'image/heic' || mime === 'image/heif') {
          setLoading(false);
          return;
        }
        activeUrl = URL.createObjectURL(item.file);
        setBlobUrl(activeUrl);
        setLoading(false);
        return;
      }

      const att = item.attachment;
      if (!att?.id) {
        setError('Attachment metadata is missing.');
        setLoading(false);
        return;
      }

      const isHeif = att.mimeType === 'image/heic' || att.mimeType === 'image/heif';
      const variant = isHeif && att.hasPreview ? 'preview' : 'original';

      try {
        const res = await fetchExpenseDocumentBlob({
          getIdToken,
          attachmentId: att.id,
          variant
        });
        if (cancelled) return;
        activeUrl = URL.createObjectURL(res.blob);
        setBlobUrl(activeUrl);
        setViewerMime(res.contentType);
        setVerifiedSha256(res.sha256 || att.sha256 || '');
      } catch (err) {
        if (!cancelled) {
          setError(err?.message || 'Could not load document preview.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [item, getIdToken]);

  if (!item) return null;

  const isStored = item.type === 'stored';
  const isEphemeralPdf = item.type === 'ephemeral_pdf';
  const att = isStored ? item.attachment : null;
  const title = isStored
    ? att.originalFileName
    : isEphemeralPdf
      ? item.fileName || 'MWA-Bank-Transfer-Statement.pdf'
      : item.file?.name || 'Queued Receipt';
  const sizeBytes = isStored
    ? att.sizeBytes
    : isEphemeralPdf
      ? item.blob?.size || 0
      : item.file?.size || 0;
  const kindKey = isStored
    ? att.kind
    : isEphemeralPdf
      ? item.kind || 'bank_transfer_statement'
      : item.kind || 'receipt';
  const kindLabel = ATTACHMENT_KIND_META[kindKey]?.label || kindKey;
  const originalMime = isStored
    ? att.mimeType
    : isEphemeralPdf
      ? 'application/pdf'
      : inferClientMimeType(item.file);
  const isHeifOriginal = originalMime === 'image/heic' || originalMime === 'image/heif';
  const displaySha256 = String(verifiedSha256 || att?.sha256 || '');

  async function handleDownloadOriginal() {
    if (isEphemeralPdf && item.blob) {
      triggerBlobDownload({ blob: item.blob, fileName: title });
      return;
    }
    if (!isStored || !att || downloading) return;
    setDownloading(true);
    setError('');
    try {
      await triggerAuthenticatedDownload({ getIdToken, attachment: att });
    } catch (err) {
      setError(err?.message || 'Could not download original file.');
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div
      className="expenses-viewer-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className="expenses-viewer-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="expenses-evidence-viewer-title"
      >
        <div className="expenses-viewer-head">
          <div>
            <h2 id="expenses-evidence-viewer-title">{title}</h2>
            <div className="expenses-pill-row" style={{ marginTop: '6px' }}>
              <span className="expenses-badge">{kindLabel}</span>
              <span className="expenses-badge is-inactive">{formatFileBytes(sizeBytes)}</span>
              {isStored && isHeifOriginal && att.hasPreview && (
                <span className="expenses-badge is-active">
                  WebP Preview · Original HEIC preserved
                </span>
              )}
              {(isStored || isEphemeralPdf) && displaySha256 && (
                <span className="expenses-badge is-inactive" title={`SHA-256: ${displaySha256}`}>
                  <ShieldCheck size={12} aria-hidden="true" /> SHA-256 {displaySha256.slice(0, 12)}…
                </span>
              )}
            </div>
          </div>

          <div className="expenses-row-actions">
            {(isStored || isEphemeralPdf) && (
              <button
                type="button"
                className="expenses-btn-sm"
                onClick={handleDownloadOriginal}
                disabled={downloading}
              >
                <Download size={15} aria-hidden="true" />{' '}
                {downloading
                  ? 'Downloading…'
                  : isEphemeralPdf
                    ? 'Download Statement PDF'
                    : isHeifOriginal
                      ? 'Download Original HEIC'
                      : originalMime === 'application/pdf'
                        ? 'Download Untouched PDF'
                        : 'Download Original'}
              </button>
            )}
            <button
              type="button"
              className="expenses-btn-sm"
              onClick={onClose}
              aria-label="Close document preview"
            >
              <X size={16} aria-hidden="true" /> Close
            </button>
          </div>
        </div>

        {error && (
          <div className="expenses-alert" role="alert" style={{ margin: '12px 18px 0' }}>
            <span>{error}</span>
          </div>
        )}

        <div className="expenses-viewer-body">
          {loading ? (
            <div className="expenses-empty" role="status">
              Loading authenticated document preview…
            </div>
          ) : !isStored && isHeifOriginal ? (
            <div className="expenses-empty">
              <FileText size={28} aria-hidden="true" style={{ marginBottom: '8px' }} />
              <div>
                <strong>HEIC / HEIF photo queued for upload</strong>
              </div>
              <p style={{ maxWidth: '48ch', margin: '6px auto 0' }}>
                When you save or submit this claim, MWA’s private R2 document service stores your
                original <code>.heic</code> file untouched and automatically generates an inline
                WebP preview.
              </p>
            </div>
          ) : blobUrl && viewerMime === 'application/pdf' ? (
            <iframe title={title} src={blobUrl} className="expenses-viewer-frame" />
          ) : blobUrl && viewerMime.startsWith('image/') ? (
            <div className="expenses-viewer-image-wrap">
              <img src={blobUrl} alt={title} className="expenses-viewer-image" />
            </div>
          ) : (
            <div className="expenses-empty">
              Preview unavailable for this file format. Use Download Original above.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
