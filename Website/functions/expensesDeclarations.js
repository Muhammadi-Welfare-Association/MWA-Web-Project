'use strict';

// 3-Variant No-Receipt Declaration Service & Server-Side Vector Certificate of Expense PDF (#178 / VS-5).
// Auto-seeds versioned `v1` templates in `expenseSettings/declarationTemplates`, renders branded A4
// pure vector PDFs via `pdf-lib` (matching MWA pdfBranding geometry), persists them to private R2 +
// `expenseAttachments` (`kind: 'no_receipt_certificate'`), and records template version & declarant
// attestation in immutable `financeAudit`.

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { normalizeEmail } = require('./adminAccess');
const { expensesCollection, expensesEnvironment } = require('./expensesNamespace');
const { CAPABILITIES } = require('./expensesRbac');
const { assertCapability, httpError } = require('./expensesAccess');
const {
  SCHEMA_VERSION,
  SETTLEMENT_MODES,
  computeAustralianFinancialYear,
  computeStatutoryRetentionUntil,
  validateAttachmentRecord,
  validateExpenseRecord
} = require('./expensesSchema');
const {
  buildIdempotencyDocId,
  hashIdempotencyPayload,
  validateIdempotencyKey,
  writeFinanceAuditInTx
} = require('./expensesAudit');
const {
  buildAttachmentObjectKeys,
  loadUploadPolicy,
  serializeAttachment
} = require('./expensesDocuments');

const DECLARATION_TEMPLATES_DOC_ID = 'declarationTemplates';
const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const EDITABLE_CLAIM_STATUSES = new Set(['draft', 'returned_for_correction']);

const DEFAULT_DECLARATION_TEMPLATES_V1 = Object.freeze({
  id: DECLARATION_TEMPLATES_DOC_ID,
  schemaVersion: SCHEMA_VERSION,
  version: 1,
  templateVersion: 'v1',
  variants: {
    personal_reimbursement: {
      variant: 'personal_reimbursement',
      templateVersion: 'v1',
      title: 'Certificate of Expense — Personal Reimbursement',
      shortLabel: 'Personal Reimbursement (No Receipt)',
      subtitle: 'Declaration for personal out-of-pocket expenditure without a supplier receipt',
      legalNotice:
        'I solemnly declare that I personally incurred and paid the exact Australian Dollar (AUD) expenditure detailed on this Certificate wholly and exclusively for the authorised charitable and operational activities of Muhammadi Welfare Association (MWA). I confirm that a tax invoice or supplier receipt was genuinely lost, damaged, or could not reasonably be obtained for the reason stated below, that this expense has not been and will not be claimed more than once, and that I understand making a false or misleading declaration is a serious breach of MWA governance and financial accountability policies.',
      reasonOptions: [
        'Lost or damaged receipt',
        'Supplier does not issue receipts (e.g. cash market / stall)',
        'Parking, toll, or unattended machine without receipt',
        'Small cash purchase / community incidental without receipt',
        'Other genuine circumstance'
      ],
      requireVendorName: true,
      requirePaymentMethod: true,
      paymentMethodLabel: 'How you paid personally (e.g. Personal debit card, Cash)'
    },
    direct_supplier_invoice: {
      variant: 'direct_supplier_invoice',
      templateVersion: 'v1',
      title: 'Certificate of Expense — Direct Supplier Obligation',
      shortLabel: 'Direct Supplier Obligation (No Tax Invoice)',
      subtitle: 'Declaration for an unpaid supplier obligation without a formal tax invoice',
      legalNotice:
        'I solemnly declare that the goods or services detailed on this Certificate were genuinely supplied and delivered to Muhammadi Welfare Association (MWA) by the named supplier/payee for authorised charitable or operational purposes. I confirm that a formal supplier tax invoice is unavailable for the reason stated below, that MWA has not yet paid this obligation, and that the stated AUD amount is true, accurate, and ready for independent Office Bearer review and constitutional authorisation prior to payment.',
      reasonOptions: [
        'Individual / community provider who does not issue formal tax invoices',
        'Invoice lost or unavailable (goods/services delivery independently confirmed)',
        'Small local tradesperson / casual service without formal invoice',
        'Other genuine circumstance'
      ],
      requireVendorName: true,
      requirePaymentMethod: false,
      paymentMethodLabel: 'Payment reference or delivery verification note (optional)'
    },
    already_paid_acquittal: {
      variant: 'already_paid_acquittal',
      templateVersion: 'v1',
      title: 'Certificate of Expense — MWA Paid / Petty Cash Acquittal',
      shortLabel: 'MWA Paid / Petty Cash Acquittal (No Receipt)',
      subtitle: 'Acquittal declaration for funds already disbursed from MWA accounts or petty cash',
      legalNotice:
        'I solemnly declare that the exact Australian Dollar (AUD) amount detailed on this Certificate was disbursed directly from Muhammadi Welfare Association (MWA) funds (MWA bank card, petty cash float, or direct MWA account) wholly and exclusively for authorised charitable or operational purposes. I confirm that a supplier receipt could not reasonably be obtained or was genuinely lost for the reason stated below, that no personal reimbursement is sought, and that this acquittal accurately accounts for the MWA funds expended.',
      reasonOptions: [
        'Lost or damaged receipt after MWA card / petty cash purchase',
        'Cash market / community stall with no receipt issued',
        'Parking, toll, or petty cash incidental without receipt',
        'Other genuine circumstance'
      ],
      requireVendorName: true,
      requirePaymentMethod: true,
      paymentMethodLabel: 'MWA payment source (e.g. MWA Debit Card, Petty Cash Float)'
    }
  }
});

// Brand colours aligned with Centralised Calendar/src/services/pdfBranding.js green theme.
const PDF_COLORS = Object.freeze({
  primary: rgb(0.067, 0.376, 0.247), // #11603f
  ink: rgb(0.086, 0.141, 0.114), // #16241d
  muted: rgb(0.294, 0.365, 0.325), // #4b5d53
  softBg: rgb(0.949, 0.969, 0.957), // #f2f7f4
  line: rgb(0.824, 0.875, 0.847), // #d2dfd8
  white: rgb(1, 1, 1),
  uatBg: rgb(1, 0.965, 0.898), // #fff6e5
  uatInk: rgb(0.604, 0.353, 0) // #9a5a00
});

let cachedLogoBytes;
function loadMwaLogoBytes() {
  if (cachedLogoBytes !== undefined) return cachedLogoBytes;
  const candidates = [
    path.join(__dirname, 'assets', 'mwa-logo.png'),
    path.join(__dirname, '..', 'website', 'public', 'images', 'mwa-logo.png')
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        cachedLogoBytes = fs.readFileSync(candidate);
        return cachedLogoBytes;
      }
    } catch {
      // Ignore unreadable candidate and try next.
    }
  }
  cachedLogoBytes = null;
  return null;
}

// pdf-lib StandardFonts use WinAnsi (Windows-1252). Normalize common punctuation and strip
// unsupported code points cleanly so user text never crashes PDF rendering.
function sanitizeWinAnsi(raw) {
  const normalized = String(raw ?? '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/\u00a0/g, ' ')
    .replace(/\u2022/g, '*')
    .replace(/\r\n?/g, '\n');

  let out = '';
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    if (code === 10 || (code >= 32 && code <= 126) || (code >= 160 && code <= 255)) {
      out += normalized[i];
    } else if (code === 9) {
      out += ' ';
    } else {
      out += '?';
    }
  }
  return out;
}

function formatAudCents(cents) {
  const n = Number.isSafeInteger(cents) ? cents : Number(cents || 0);
  const neg = n < 0;
  const abs = Math.abs(Math.round(n));
  const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}$${whole}.${frac}`;
}

function formatSydneyTimestamp(dateObj = new Date()) {
  try {
    return (
      new Intl.DateTimeFormat('en-AU', {
        timeZone: 'Australia/Sydney',
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
      }).format(dateObj) + ' (Australia/Sydney)'
    );
  } catch {
    return dateObj.toISOString();
  }
}

function wrapTextToLines(text, font, fontSize, maxWidth) {
  const safe = sanitizeWinAnsi(text);
  const paragraphs = safe.split('\n');
  const lines = [];
  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      if (lines.length > 0) lines.push('');
      continue;
    }
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) {
        lines.push(current);
        current = '';
      }
      if (font.widthOfTextAtSize(word, fontSize) <= maxWidth) {
        current = word;
      } else {
        let piece = '';
        for (const ch of word) {
          if (piece && font.widthOfTextAtSize(piece + ch, fontSize) > maxWidth) {
            lines.push(piece);
            piece = ch;
          } else {
            piece += ch;
          }
        }
        current = piece;
      }
    }
    if (current) lines.push(current);
  }
  return lines.length ? lines : ['—'];
}

function mergeTemplatesWithDefaults(rawDoc = null) {
  const baseVariants = DEFAULT_DECLARATION_TEMPLATES_V1.variants;
  const mergedVariants = {};
  for (const mode of SETTLEMENT_MODES) {
    const fallback = baseVariants[mode];
    const override = rawDoc?.variants?.[mode] || {};
    mergedVariants[mode] = {
      variant: mode,
      templateVersion:
        typeof override.templateVersion === 'string' && override.templateVersion.trim()
          ? override.templateVersion.trim()
          : fallback.templateVersion,
      title:
        typeof override.title === 'string' && override.title.trim()
          ? override.title.trim()
          : fallback.title,
      shortLabel:
        typeof override.shortLabel === 'string' && override.shortLabel.trim()
          ? override.shortLabel.trim()
          : fallback.shortLabel,
      subtitle:
        typeof override.subtitle === 'string' && override.subtitle.trim()
          ? override.subtitle.trim()
          : fallback.subtitle,
      legalNotice:
        typeof override.legalNotice === 'string' && override.legalNotice.trim()
          ? override.legalNotice.trim()
          : fallback.legalNotice,
      reasonOptions:
        Array.isArray(override.reasonOptions) && override.reasonOptions.length > 0
          ? override.reasonOptions.map((x) => String(x || '').trim()).filter(Boolean)
          : [...fallback.reasonOptions],
      requireVendorName:
        typeof override.requireVendorName === 'boolean'
          ? override.requireVendorName
          : fallback.requireVendorName,
      requirePaymentMethod:
        typeof override.requirePaymentMethod === 'boolean'
          ? override.requirePaymentMethod
          : fallback.requirePaymentMethod,
      paymentMethodLabel:
        typeof override.paymentMethodLabel === 'string' && override.paymentMethodLabel.trim()
          ? override.paymentMethodLabel.trim()
          : fallback.paymentMethodLabel
    };
  }
  return {
    id: DECLARATION_TEMPLATES_DOC_ID,
    schemaVersion: SCHEMA_VERSION,
    version: Number(rawDoc?.version ?? 1),
    templateVersion:
      typeof rawDoc?.templateVersion === 'string' && rawDoc.templateVersion.trim()
        ? rawDoc.templateVersion.trim()
        : DEFAULT_DECLARATION_TEMPLATES_V1.templateVersion,
    variants: mergedVariants
  };
}

async function loadDeclarationTemplates(db, { env = process.env, autoSeed = true } = {}) {
  const settingsCol = expensesCollection('settings', env);
  const ref = db.doc(`${settingsCol}/${DECLARATION_TEMPLATES_DOC_ID}`);
  try {
    const snap = await ref.get();
    if (snap.exists) {
      return mergeTemplatesWithDefaults(snap.data());
    }
    const seeded = mergeTemplatesWithDefaults(null);
    if (autoSeed && typeof ref.set === 'function') {
      await ref.set({
        ...seeded,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
    }
    return seeded;
  } catch {
    return mergeTemplatesWithDefaults(null);
  }
}

function validateDeclarationInput(input = {}, variantTemplate, claim = {}) {
  const reasonCode = typeof input.reasonCode === 'string' ? input.reasonCode.trim() : '';
  if (reasonCode.length < 2 || reasonCode.length > 160) {
    throw httpError(
      400,
      'Select a valid reason why a receipt or tax invoice is unavailable.',
      'invalid-declaration-reason'
    );
  }

  const explanation = typeof input.explanation === 'string' ? input.explanation.trim() : '';
  if (explanation.length < 15 || explanation.length > 2000) {
    throw httpError(
      400,
      'Provide a clear explanation of the expense and missing receipt (15 to 2,000 characters).',
      'invalid-declaration-explanation'
    );
  }

  const rawVendor =
    typeof input.vendorName === 'string' && input.vendorName.trim()
      ? input.vendorName.trim()
      : typeof claim.supplierName === 'string'
        ? claim.supplierName.trim()
        : '';
  if (variantTemplate.requireVendorName && (rawVendor.length < 2 || rawVendor.length > 140)) {
    throw httpError(
      400,
      'Enter the vendor, merchant, or payee name (2 to 140 characters).',
      'invalid-declaration-vendor'
    );
  }

  const rawPaymentMethod =
    typeof input.paymentMethodNote === 'string' && input.paymentMethodNote.trim()
      ? input.paymentMethodNote.trim()
      : typeof claim.paymentMethodNote === 'string'
        ? claim.paymentMethodNote.trim()
        : '';
  if (
    variantTemplate.requirePaymentMethod &&
    (rawPaymentMethod.length < 2 || rawPaymentMethod.length > 140)
  ) {
    throw httpError(
      400,
      'Enter the payment method or funding source (2 to 140 characters).',
      'invalid-declaration-payment-method'
    );
  }

  const declarantName = typeof input.declarantName === 'string' ? input.declarantName.trim() : '';
  if (declarantName.length < 2 || declarantName.length > 120) {
    throw httpError(
      400,
      'Type your full legal name to electronically attest this declaration.',
      'invalid-declarant-name'
    );
  }

  if (input.attested !== true) {
    throw httpError(
      400,
      'You must tick the declaration attestation box before generating a Certificate of Expense.',
      'declaration-attestation-required'
    );
  }

  return {
    reasonCode,
    explanation,
    vendorName: rawVendor.slice(0, 140),
    paymentMethodNote: rawPaymentMethod.slice(0, 140),
    declarantName
  };
}

function isClaimOwner(actor, claim) {
  if (!actor || !claim) return false;
  return (
    claim.claimantUid === actor.uid ||
    normalizeEmail(claim.claimantEmail) === normalizeEmail(actor.email)
  );
}

// Pure server-side A4 vector PDF renderer via pdf-lib (zero canvas/browser rasterisation).
async function renderCertificateOfExpensePdf({
  claim,
  lineItems = [],
  portfolioName = '',
  template,
  declaration,
  environment = 'uat',
  generatedAt = new Date()
}) {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizeWinAnsi(`${template.title} - ${claim.claimNumber || claim.id}`));
  pdfDoc.setAuthor('Muhammadi Welfare Association');
  pdfDoc.setSubject('Certificate of Expense (No-Receipt Declaration)');
  pdfDoc.setCreator('MWA Expenses Management');
  pdfDoc.setProducer('MWA Expenses Management (pdf-lib vector)');
  pdfDoc.setCreationDate(generatedAt);
  pdfDoc.setModificationDate(generatedAt);

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontOblique = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);

  let embeddedLogo = null;
  const logoBytes = loadMwaLogoBytes();
  if (logoBytes) {
    try {
      embeddedLogo = await pdfDoc.embedPng(logoBytes);
    } catch {
      embeddedLogo = null;
    }
  }

  const PAGE_W = 595.28; // A4 width in pt
  const PAGE_H = 841.89; // A4 height in pt
  const MARGIN = 42;
  const CONTENT_W = PAGE_W - MARGIN * 2;
  const FOOTER_Y = 54;
  const MIN_Y = FOOTER_Y + 26;

  const pages = [];

  function drawHeaderOnPage(page, isContinuation = false) {
    const topY = PAGE_H - 36;
    let textStartX = MARGIN;

    if (embeddedLogo) {
      const logoH = 42;
      const logoW = (logoH * embeddedLogo.width) / embeddedLogo.height;
      page.drawImage(embeddedLogo, {
        x: MARGIN,
        y: topY - logoH,
        width: logoW,
        height: logoH
      });
      textStartX = MARGIN + logoW + 10;
    }

    page.drawText('Muhammadi Welfare Association', {
      x: textStartX,
      y: topY - 17,
      size: 16,
      font: fontBold,
      color: PDF_COLORS.ink
    });
    page.drawText('FAITH  ·  KNOWLEDGE  ·  COMMUNITY', {
      x: textStartX,
      y: topY - 31,
      size: 7.5,
      font: fontRegular,
      color: PDF_COLORS.muted
    });

    const right1 = 'KEMPS CREEK · NSW';
    const right2 = 'NSW 2178 · Australia';
    page.drawText(sanitizeWinAnsi(right1), {
      x: PAGE_W - MARGIN - fontBold.widthOfTextAtSize(sanitizeWinAnsi(right1), 7.5),
      y: topY - 15,
      size: 7.5,
      font: fontBold,
      color: PDF_COLORS.muted
    });
    page.drawText(sanitizeWinAnsi(right2), {
      x: PAGE_W - MARGIN - fontRegular.widthOfTextAtSize(sanitizeWinAnsi(right2), 7.5),
      y: topY - 27,
      size: 7.5,
      font: fontRegular,
      color: PDF_COLORS.muted
    });

    const ruleY = topY - 50;
    page.drawLine({
      start: { x: MARGIN, y: ruleY },
      end: { x: PAGE_W - MARGIN, y: ruleY },
      thickness: 1,
      color: PDF_COLORS.line
    });

    if (environment !== 'production') {
      const badgeLabel = 'UAT TEST ENVIRONMENT';
      const badgeW = fontBold.widthOfTextAtSize(badgeLabel, 7.2) + 14;
      const badgeX = PAGE_W - MARGIN - badgeW;
      const badgeY = ruleY + 6;
      page.drawRectangle({
        x: badgeX,
        y: badgeY,
        width: badgeW,
        height: 15,
        color: PDF_COLORS.uatBg,
        borderColor: PDF_COLORS.uatInk,
        borderWidth: 0.6
      });
      page.drawText(badgeLabel, {
        x: badgeX + 7,
        y: badgeY + 4.5,
        size: 7.2,
        font: fontBold,
        color: PDF_COLORS.uatInk
      });
    }

    if (isContinuation) {
      const contText = sanitizeWinAnsi(
        `Certificate of Expense (continued) · ${claim.claimNumber || claim.id}`
      );
      page.drawText(contText, {
        x: MARGIN,
        y: ruleY - 18,
        size: 9.5,
        font: fontBold,
        color: PDF_COLORS.primary
      });
      return ruleY - 30;
    }

    // Primary title banner box
    const bannerH = 62;
    const bannerY = ruleY - 10 - bannerH;
    page.drawRectangle({
      x: MARGIN,
      y: bannerY,
      width: CONTENT_W,
      height: bannerH,
      color: PDF_COLORS.softBg,
      borderColor: PDF_COLORS.line,
      borderWidth: 0.8
    });

    page.drawText('CERTIFICATE OF EXPENSE  ·  NO-RECEIPT DECLARATION', {
      x: MARGIN + 12,
      y: bannerY + bannerH - 16,
      size: 7.8,
      font: fontBold,
      color: PDF_COLORS.primary
    });
    page.drawText(sanitizeWinAnsi(template.title), {
      x: MARGIN + 12,
      y: bannerY + bannerH - 34,
      size: 13.5,
      font: fontBold,
      color: PDF_COLORS.ink
    });
    page.drawText(sanitizeWinAnsi(template.subtitle || ''), {
      x: MARGIN + 12,
      y: bannerY + 12,
      size: 8.5,
      font: fontRegular,
      color: PDF_COLORS.muted
    });

    const refLabel = sanitizeWinAnsi(claim.claimNumber || claim.id);
    const verLabel = sanitizeWinAnsi(
      `Template ${template.templateVersion || 'v1'} · ${claim.financialYear || ''}`
    );
    page.drawText(refLabel, {
      x: PAGE_W - MARGIN - 12 - fontBold.widthOfTextAtSize(refLabel, 11),
      y: bannerY + bannerH - 28,
      size: 11,
      font: fontBold,
      color: PDF_COLORS.primary
    });
    page.drawText(verLabel, {
      x: PAGE_W - MARGIN - 12 - fontRegular.widthOfTextAtSize(verLabel, 7.8),
      y: bannerY + 12,
      size: 7.8,
      font: fontRegular,
      color: PDF_COLORS.muted
    });

    return bannerY - 16;
  }

  function addPage(isContinuation = false) {
    const page = pdfDoc.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    const y = drawHeaderOnPage(page, isContinuation);
    return { page, y };
  }

  let { page, y } = addPage(false);

  function ensureSpace(requiredHeight) {
    if (y - requiredHeight < MIN_Y) {
      const next = addPage(true);
      page = next.page;
      y = next.y;
    }
  }

  function drawSectionTitle(label) {
    ensureSpace(24);
    page.drawText(sanitizeWinAnsi(label.toUpperCase()), {
      x: MARGIN,
      y: y - 10,
      size: 8.2,
      font: fontBold,
      color: PDF_COLORS.primary
    });
    page.drawLine({
      start: { x: MARGIN, y: y - 14 },
      end: { x: PAGE_W - MARGIN, y: y - 14 },
      thickness: 0.7,
      color: PDF_COLORS.line
    });
    y -= 22;
  }

  // 1. Claim & Declarant Summary
  drawSectionTitle('1. Claim & Declarant Summary');

  const summaryRows = [
    ['Claim Number', claim.claimNumber || claim.id, 'Settlement Mode', template.shortLabel],
    [
      'Incurred Date',
      claim.incurredDate || '—',
      'Portfolio',
      portfolioName || claim.portfolioId || '—'
    ],
    [
      'Declarant',
      declaration.declarantName,
      'Declarant Email',
      declaration.declarantEmail || claim.claimantEmail || '—'
    ],
    [
      'Vendor / Payee',
      declaration.vendorName || claim.supplierName || '—',
      'Payment Source',
      declaration.paymentMethodNote || claim.paymentMethodNote || '—'
    ],
    [
      'Total Claimed (AUD)',
      formatAudCents(claim.totalAmountCents),
      'GST Component (AUD)',
      formatAudCents(claim.totalGstCents)
    ]
  ];

  const colW = CONTENT_W / 2;
  const rowH = 19;
  const boxH = summaryRows.length * rowH + 10;
  ensureSpace(boxH + 8);
  page.drawRectangle({
    x: MARGIN,
    y: y - boxH,
    width: CONTENT_W,
    height: boxH,
    borderColor: PDF_COLORS.line,
    borderWidth: 0.7,
    color: PDF_COLORS.white
  });

  let rowY = y - 14;
  for (const [k1, v1, k2, v2] of summaryRows) {
    page.drawText(sanitizeWinAnsi(`${k1}:`), {
      x: MARGIN + 8,
      y: rowY,
      size: 8,
      font: fontBold,
      color: PDF_COLORS.muted
    });
    page.drawText(sanitizeWinAnsi(String(v1 || '—').slice(0, 42)), {
      x: MARGIN + 96,
      y: rowY,
      size: 8.5,
      font: fontRegular,
      color: PDF_COLORS.ink
    });
    page.drawText(sanitizeWinAnsi(`${k2}:`), {
      x: MARGIN + colW + 8,
      y: rowY,
      size: 8,
      font: fontBold,
      color: PDF_COLORS.muted
    });
    page.drawText(sanitizeWinAnsi(String(v2 || '—').slice(0, 42)), {
      x: MARGIN + colW + 96,
      y: rowY,
      size: 8.5,
      font: fontRegular,
      color: PDF_COLORS.ink
    });
    rowY -= rowH;
  }
  y -= boxH + 10;

  // Claim description
  const descLines = wrapTextToLines(
    `Claim Summary: ${claim.description || '—'}`,
    fontRegular,
    8.5,
    CONTENT_W - 12
  );
  ensureSpace(descLines.length * 12 + 12);
  for (const line of descLines) {
    page.drawText(line, {
      x: MARGIN + 4,
      y: y - 9,
      size: 8.5,
      font: fontRegular,
      color: PDF_COLORS.ink
    });
    y -= 12;
  }
  y -= 8;

  // 2. Expense Line Items
  drawSectionTitle('2. Expense Line Items');

  const colIdxX = MARGIN + 6;
  const colCatX = MARGIN + 26;
  const colDescX = MARGIN + 150;
  const colGstRight = PAGE_W - MARGIN - 86;
  const colAmtRight = PAGE_W - MARGIN - 8;
  const descColW = colGstRight - colDescX - 58;

  function drawTableHeader() {
    ensureSpace(22);
    page.drawRectangle({
      x: MARGIN,
      y: y - 18,
      width: CONTENT_W,
      height: 18,
      color: PDF_COLORS.softBg,
      borderColor: PDF_COLORS.line,
      borderWidth: 0.6
    });
    page.drawText('#', { x: colIdxX, y: y - 12, size: 7.8, font: fontBold, color: PDF_COLORS.ink });
    page.drawText('Category', {
      x: colCatX,
      y: y - 12,
      size: 7.8,
      font: fontBold,
      color: PDF_COLORS.ink
    });
    page.drawText('Description', {
      x: colDescX,
      y: y - 12,
      size: 7.8,
      font: fontBold,
      color: PDF_COLORS.ink
    });
    const gstHdr = 'GST (AUD)';
    page.drawText(gstHdr, {
      x: colGstRight - fontBold.widthOfTextAtSize(gstHdr, 7.8),
      y: y - 12,
      size: 7.8,
      font: fontBold,
      color: PDF_COLORS.ink
    });
    const amtHdr = 'Amount (AUD)';
    page.drawText(amtHdr, {
      x: colAmtRight - fontBold.widthOfTextAtSize(amtHdr, 7.8),
      y: y - 12,
      size: 7.8,
      font: fontBold,
      color: PDF_COLORS.ink
    });
    y -= 18;
  }

  drawTableHeader();

  for (let i = 0; i < lineItems.length; i += 1) {
    const li = lineItems[i] || {};
    const wrappedDesc = wrapTextToLines(li.description || '—', fontRegular, 8.2, descColW);
    const wrappedCat = wrapTextToLines(li.category || 'Other', fontRegular, 8.2, 118);
    const lineCount = Math.max(wrappedDesc.length, wrappedCat.length);
    const itemH = Math.max(18, lineCount * 11 + 8);

    if (y - itemH < MIN_Y) {
      const next = addPage(true);
      page = next.page;
      y = next.y;
      drawTableHeader();
    }

    page.drawRectangle({
      x: MARGIN,
      y: y - itemH,
      width: CONTENT_W,
      height: itemH,
      borderColor: PDF_COLORS.line,
      borderWidth: 0.4,
      color: i % 2 === 1 ? rgb(0.985, 0.992, 0.988) : PDF_COLORS.white
    });

    page.drawText(String(i + 1), {
      x: colIdxX,
      y: y - 12,
      size: 8.2,
      font: fontRegular,
      color: PDF_COLORS.muted
    });

    wrappedCat.forEach((cl, idx) => {
      page.drawText(cl, {
        x: colCatX,
        y: y - 12 - idx * 11,
        size: 8.2,
        font: fontRegular,
        color: PDF_COLORS.ink
      });
    });

    wrappedDesc.forEach((dl, idx) => {
      page.drawText(dl, {
        x: colDescX,
        y: y - 12 - idx * 11,
        size: 8.2,
        font: fontRegular,
        color: PDF_COLORS.ink
      });
    });

    const gstStr = formatAudCents(li.gstCents ?? 0);
    const amtStr = formatAudCents(li.amountCents ?? 0);
    page.drawText(gstStr, {
      x: colGstRight - fontRegular.widthOfTextAtSize(gstStr, 8.2),
      y: y - 12,
      size: 8.2,
      font: fontRegular,
      color: PDF_COLORS.muted
    });
    page.drawText(amtStr, {
      x: colAmtRight - fontBold.widthOfTextAtSize(amtStr, 8.2),
      y: y - 12,
      size: 8.2,
      font: fontBold,
      color: PDF_COLORS.ink
    });

    y -= itemH;
  }

  // Totals bar
  ensureSpace(28);
  page.drawRectangle({
    x: MARGIN,
    y: y - 20,
    width: CONTENT_W,
    height: 20,
    color: PDF_COLORS.softBg,
    borderColor: PDF_COLORS.line,
    borderWidth: 0.7
  });
  page.drawText('TOTAL DECLARED EXPENDITURE (AUD)', {
    x: colCatX,
    y: y - 13,
    size: 8.2,
    font: fontBold,
    color: PDF_COLORS.primary
  });
  const totalGstStr = formatAudCents(claim.totalGstCents ?? 0);
  const totalAmtStr = formatAudCents(claim.totalAmountCents ?? 0);
  page.drawText(totalGstStr, {
    x: colGstRight - fontBold.widthOfTextAtSize(totalGstStr, 8.5),
    y: y - 13,
    size: 8.5,
    font: fontBold,
    color: PDF_COLORS.ink
  });
  page.drawText(totalAmtStr, {
    x: colAmtRight - fontBold.widthOfTextAtSize(totalAmtStr, 9),
    y: y - 13,
    size: 9,
    font: fontBold,
    color: PDF_COLORS.primary
  });
  y -= 32;

  // 3. Reason for Missing Receipt & Explanation
  drawSectionTitle('3. Reason for Missing Receipt & Supporting Explanation');

  const reasonLines = wrapTextToLines(
    `Selected Reason: ${declaration.reasonCode}`,
    fontBold,
    8.8,
    CONTENT_W - 16
  );
  const expLines = wrapTextToLines(declaration.explanation, fontRegular, 8.6, CONTENT_W - 16);
  const reasonBoxH = reasonLines.length * 13 + expLines.length * 12 + 20;
  ensureSpace(reasonBoxH + 10);

  page.drawRectangle({
    x: MARGIN,
    y: y - reasonBoxH,
    width: CONTENT_W,
    height: reasonBoxH,
    borderColor: PDF_COLORS.line,
    borderWidth: 0.7,
    color: PDF_COLORS.white
  });

  let rCursor = y - 14;
  for (const rl of reasonLines) {
    page.drawText(rl, {
      x: MARGIN + 8,
      y: rCursor,
      size: 8.8,
      font: fontBold,
      color: PDF_COLORS.ink
    });
    rCursor -= 13;
  }
  rCursor -= 3;
  for (const el of expLines) {
    page.drawText(el, {
      x: MARGIN + 8,
      y: rCursor,
      size: 8.6,
      font: fontRegular,
      color: PDF_COLORS.ink
    });
    rCursor -= 12;
  }
  y -= reasonBoxH + 14;

  // 4. Formal Declaration & Electronic Attestation
  drawSectionTitle('4. Formal Declaration & Electronic Attestation');

  const legalLines = wrapTextToLines(template.legalNotice, fontRegular, 8.5, CONTENT_W - 20);
  const attestedTimestamp = formatSydneyTimestamp(generatedAt);
  const attBoxH = legalLines.length * 12 + 72;
  ensureSpace(attBoxH + 10);

  page.drawRectangle({
    x: MARGIN,
    y: y - attBoxH,
    width: CONTENT_W,
    height: attBoxH,
    color: PDF_COLORS.softBg,
    borderColor: PDF_COLORS.primary,
    borderWidth: 0.9
  });

  let lCursor = y - 15;
  for (const ll of legalLines) {
    page.drawText(ll, {
      x: MARGIN + 10,
      y: lCursor,
      size: 8.5,
      font: fontRegular,
      color: PDF_COLORS.ink
    });
    lCursor -= 12;
  }

  lCursor -= 10;
  page.drawLine({
    start: { x: MARGIN + 10, y: lCursor + 6 },
    end: { x: PAGE_W - MARGIN - 10, y: lCursor + 6 },
    thickness: 0.6,
    color: PDF_COLORS.line
  });

  // Vector checkbox tick
  page.drawRectangle({
    x: MARGIN + 10,
    y: lCursor - 10,
    width: 10,
    height: 10,
    color: PDF_COLORS.primary
  });
  page.drawText('X', {
    x: MARGIN + 12.2,
    y: lCursor - 8,
    size: 7.5,
    font: fontBold,
    color: PDF_COLORS.white
  });

  page.drawText(
    sanitizeWinAnsi(
      `Electronically attested by ${declaration.declarantName} (${declaration.declarantEmail})`
    ),
    {
      x: MARGIN + 26,
      y: lCursor - 8,
      size: 8.8,
      font: fontBold,
      color: PDF_COLORS.ink
    }
  );
  page.drawText(
    sanitizeWinAnsi(
      `Attested at: ${attestedTimestamp}  ·  Template: ${template.variant} (${template.templateVersion || 'v1'})`
    ),
    {
      x: MARGIN + 26,
      y: lCursor - 22,
      size: 8,
      font: fontRegular,
      color: PDF_COLORS.muted
    }
  );
  page.drawText(
    sanitizeWinAnsi(
      `Authenticated UID: ${declaration.declarantUid}  ·  Statutory retention until: ${claim.retentionUntil || '7 years'}`
    ),
    {
      x: MARGIN + 26,
      y: lCursor - 34,
      size: 7.5,
      font: fontOblique,
      color: PDF_COLORS.muted
    }
  );

  // Draw footers on all pages
  const totalPages = pages.length;
  const genDateLabel = sanitizeWinAnsi(
    `Generated ${generatedAt.toLocaleDateString('en-AU', {
      timeZone: 'Australia/Sydney',
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    })}`
  );

  pages.forEach((p, idx) => {
    p.drawLine({
      start: { x: MARGIN, y: FOOTER_Y + 14 },
      end: { x: PAGE_W - MARGIN, y: FOOTER_Y + 14 },
      thickness: 0.8,
      color: PDF_COLORS.line
    });
    p.drawText('refreshed.muhammadiwelfare.org.au/expenses/', {
      x: MARGIN,
      y: FOOTER_Y,
      size: 8,
      font: fontBold,
      color: PDF_COLORS.primary
    });
    p.drawText(
      sanitizeWinAnsi(
        `81-89 Clifton Avenue, Kemps Creek NSW 2178  ·  Retain until ${claim.retentionUntil || '7 years'} (ACNC Act 2012 s 55-5)`
      ),
      {
        x: MARGIN,
        y: FOOTER_Y - 12,
        size: 7.2,
        font: fontRegular,
        color: PDF_COLORS.muted
      }
    );

    const pageStr = `Page ${idx + 1} of ${totalPages}`;
    p.drawText(pageStr, {
      x: PAGE_W - MARGIN - fontBold.widthOfTextAtSize(pageStr, 8),
      y: FOOTER_Y,
      size: 8,
      font: fontBold,
      color: PDF_COLORS.ink
    });
    p.drawText(genDateLabel, {
      x: PAGE_W - MARGIN - fontRegular.widthOfTextAtSize(genDateLabel, 7.2),
      y: FOOTER_Y - 12,
      size: 7.2,
      font: fontRegular,
      color: PDF_COLORS.muted
    });
  });

  const savedBytes = await pdfDoc.save();
  return Buffer.from(savedBytes);
}

async function generateNoReceiptCertificate(
  db,
  {
    actor,
    claimId,
    reasonCode,
    explanation,
    vendorName = '',
    paymentMethodNote = '',
    declarantName = '',
    attested = false,
    expectedClaimVersion = null,
    idempotencyKey = null,
    store,
    env = process.env
  }
) {
  assertCapability(actor, CAPABILITIES.CLAIMS_SUBMIT);
  if (!store || typeof store.putObject !== 'function') {
    throw httpError(
      503,
      'Expenses document storage is not configured.',
      'expenses-r2-not-configured'
    );
  }

  const cleanClaimId = typeof claimId === 'string' ? claimId.trim() : '';
  if (!cleanClaimId || cleanClaimId.includes('/')) {
    throw httpError(400, 'Valid claimId is required.', 'invalid-claim-id');
  }

  const expensesCol = expensesCollection('expenses', env);
  const lineItemsCol = expensesCollection('lineItems', env);
  const attachmentsCol = expensesCollection('attachments', env);
  const idemCol = expensesCollection('idempotency', env);
  const environment = expensesEnvironment(env);

  const preExpenseSnap = await db.doc(`${expensesCol}/${cleanClaimId}`).get();
  if (!preExpenseSnap.exists) {
    throw httpError(404, 'Expense claim not found.', 'not-found');
  }
  const preExpense = preExpenseSnap.data();
  if (!isClaimOwner(actor, preExpense)) {
    throw httpError(403, 'Forbidden: other-claimant-record', 'other-claimant-record');
  }
  if (!EDITABLE_CLAIM_STATUSES.has(preExpense.status)) {
    throw httpError(
      400,
      `No-Receipt Certificates can only be generated on draft or returned claims (current status: "${preExpense.status}").`,
      'claim-not-editable'
    );
  }

  const templates = await loadDeclarationTemplates(db, { env, autoSeed: true });
  const variantTemplate =
    templates.variants[preExpense.settlementMode] || templates.variants.personal_reimbursement;
  const validatedInput = validateDeclarationInput(
    { reasonCode, explanation, vendorName, paymentMethodNote, declarantName, attested },
    variantTemplate,
    preExpense
  );

  // Load line items and portfolio display name for the PDF.
  const [linesSnap, deptSnap, policy] = await Promise.all([
    db
      .collection(lineItemsCol)
      .where('expenseId', '==', cleanClaimId)
      .orderBy('lineIndex', 'asc')
      .get(),
    preExpense.portfolioId
      ? db
          .doc(`departments/${preExpense.portfolioId}`)
          .get()
          .catch(() => null)
      : Promise.resolve(null),
    loadUploadPolicy(db, env)
  ]);

  const lineItems = [];
  linesSnap.forEach((docSnap) => lineItems.push({ id: docSnap.id, ...docSnap.data() }));
  if (lineItems.length === 0) {
    throw httpError(
      400,
      'Add at least one AUD line item to the claim before generating a Certificate of Expense.',
      'empty-line-items'
    );
  }
  const portfolioName = deptSnap?.exists
    ? deptSnap.data()?.name || preExpense.portfolioId
    : preExpense.portfolioId;

  let cleanIdemKey = null;
  let idemRef = null;
  let payloadHash = null;
  if (idempotencyKey) {
    cleanIdemKey = validateIdempotencyKey(idempotencyKey);
    const scope = 'expenses:declaration.certificate';
    payloadHash = hashIdempotencyPayload({
      claimId: cleanClaimId,
      settlementMode: preExpense.settlementMode,
      totalAmountCents: preExpense.totalAmountCents,
      totalGstCents: preExpense.totalGstCents,
      templateVersion: variantTemplate.templateVersion,
      ...validatedInput
    });
    const idemDocId = buildIdempotencyDocId({
      scope,
      actorUid: actor.uid,
      idempotencyKey: cleanIdemKey
    });
    idemRef = db.doc(`${idemCol}/${idemDocId}`);
    const existingIdem = await idemRef.get();
    if (existingIdem.exists) {
      const prev = existingIdem.data();
      if (prev.payloadHash !== payloadHash) {
        throw httpError(
          409,
          'Idempotency key has already been used with a different declaration payload.',
          'idempotency-payload-mismatch'
        );
      }
      return prev.response;
    }
  }

  const generatedAt = new Date();
  const declarantEmail = normalizeEmail(actor.email);
  const declarationMeta = {
    templateVersion: variantTemplate.templateVersion,
    variant: variantTemplate.variant,
    reasonCode: validatedInput.reasonCode,
    explanation: validatedInput.explanation,
    vendorName: validatedInput.vendorName,
    paymentMethodNote: validatedInput.paymentMethodNote,
    declarantName: validatedInput.declarantName,
    declarantEmail,
    declarantUid: actor.uid,
    attestedAtIso: generatedAt.toISOString(),
    claimTotalAmountCents: Number(preExpense.totalAmountCents ?? 0),
    claimTotalGstCents: Number(preExpense.totalGstCents ?? 0),
    claimSettlementMode: preExpense.settlementMode,
    claimLineItemCount: lineItems.length
  };

  const pdfBytes = await renderCertificateOfExpensePdf({
    claim: preExpense,
    lineItems,
    portfolioName,
    template: variantTemplate,
    declaration: declarationMeta,
    environment,
    generatedAt
  });
  const sha256 = createHash('sha256').update(pdfBytes).digest('hex');

  const attachmentId = `att_${randomBytes(8).toString('hex')}`;
  const { r2Key } = buildAttachmentObjectKeys({
    expenseId: cleanClaimId,
    attachmentId,
    extension: 'pdf',
    hasPreview: false
  });
  const safeClaimToken = String(preExpense.claimNumber || cleanClaimId).replace(
    /[^a-zA-Z0-9_-]/g,
    '_'
  );
  const originalFileName = `Certificate_of_Expense_${safeClaimToken}.pdf`;

  await store.putObject({
    key: r2Key,
    body: pdfBytes,
    contentType: 'application/pdf',
    sha256
  });

  let oldDraftR2KeysToDelete = [];

  try {
    const result = await db.runTransaction(async (tx) => {
      if (idemRef) {
        const idemSnap = await tx.get(idemRef);
        if (idemSnap.exists) {
          const prev = idemSnap.data();
          if (prev.payloadHash !== payloadHash) {
            throw httpError(
              409,
              'Idempotency key has already been used with a different declaration payload.',
              'idempotency-payload-mismatch'
            );
          }
          return { replayed: true, response: prev.response };
        }
      }

      const expenseRef = db.doc(`${expensesCol}/${cleanClaimId}`);
      const expenseSnap = await tx.get(expenseRef);
      if (!expenseSnap.exists) {
        throw httpError(404, 'Expense claim not found.', 'not-found');
      }
      const expense = expenseSnap.data();
      if (!isClaimOwner(actor, expense)) {
        throw httpError(403, 'Forbidden: other-claimant-record', 'other-claimant-record');
      }
      if (!EDITABLE_CLAIM_STATUSES.has(expense.status)) {
        throw httpError(
          400,
          `No-Receipt Certificates can only be generated on draft or returned claims.`,
          'claim-not-editable'
        );
      }

      const currentVersion = Number(expense.version ?? 1);
      if (expectedClaimVersion !== null && expectedClaimVersion !== currentVersion) {
        throw httpError(
          409,
          'Claim changed since you loaded it. Refresh and retry.',
          'version-conflict'
        );
      }

      const existingAttsSnap = await tx.get(
        db.collection(attachmentsCol).where('expenseId', '==', cleanClaimId)
      );

      const priorCertificates = [];
      let otherActiveCount = 0;
      let otherActiveBytes = 0;
      existingAttsSnap.forEach((docSnap) => {
        const data = docSnap.data() || {};
        if ((data.status || 'active') !== 'active') return;
        if (data.kind === 'no_receipt_certificate') {
          priorCertificates.push({ id: docSnap.id, ref: docSnap.ref, data });
        } else {
          otherActiveCount += 1;
          otherActiveBytes += Number(data.sizeBytes ?? 0);
        }
      });

      if (otherActiveCount + 1 > policy.maxFilesPerClaim) {
        throw httpError(
          400,
          `A claim can include at most ${policy.maxFilesPerClaim} active attachments.`,
          'too-many-attachments'
        );
      }
      if (otherActiveBytes + pdfBytes.length > policy.maxTotalBytesPerClaim) {
        throw httpError(
          413,
          `Claim attachments exceed the ${(policy.maxTotalBytesPerClaim / (1024 * 1024)).toFixed(0)} MB per-claim limit.`,
          'claim-attachment-quota-exceeded'
        );
      }

      const serverNow = FieldValue.serverTimestamp();
      const fy = computeAustralianFinancialYear(expense.incurredDate || new Date());
      const retentionUntil = computeStatutoryRetentionUntil(expense.incurredDate || new Date());

      // Replace prior active certificate(s) cleanly:
      // - On unsubmitted `draft`: remove old draft certificate doc & schedule R2 cleanup.
      // - On `returned_for_correction`: mark old certificate `superseded` and retain R2 bytes.
      const keysToCleanup = [];
      for (const prior of priorCertificates) {
        if (expense.status === 'draft') {
          if (typeof tx.delete === 'function') {
            tx.delete(prior.ref);
          }
          if (prior.data.r2Key) keysToCleanup.push(prior.data.r2Key);
        } else {
          const nextPriorVer = Number(prior.data.version ?? 1) + 1;
          const validatedPrior = validateAttachmentRecord({
            ...prior.data,
            id: prior.id,
            status: 'superseded',
            version: nextPriorVer
          });
          tx.set(prior.ref, {
            ...prior.data,
            ...validatedPrior,
            supersededReason: 'Replaced by regenerated No-Receipt Certificate',
            updatedAt: serverNow
          });
        }
      }
      oldDraftR2KeysToDelete = keysToCleanup;

      const validatedAtt = validateAttachmentRecord({
        schemaVersion: SCHEMA_VERSION,
        id: attachmentId,
        expenseId: cleanClaimId,
        lineItemId: null,
        kind: 'no_receipt_certificate',
        status: 'active',
        r2BucketEnv: store.r2BucketEnv,
        r2Key,
        previewR2Key: null,
        originalFileName,
        mimeType: 'application/pdf',
        sizeBytes: pdfBytes.length,
        sha256,
        uploadedByUid: actor.uid,
        uploadedByEmail: declarantEmail,
        incurredDate: expense.incurredDate,
        financialYear: fy.label,
        retentionUntil,
        version: 1
      });

      const attRecord = {
        ...validatedAtt,
        declaration: declarationMeta,
        createdAt: serverNow,
        updatedAt: serverNow
      };

      const nextAttachmentCount = otherActiveCount + 1;
      const nextClaimVersion = currentVersion + 1;
      const validatedExpense = validateExpenseRecord({
        ...expense,
        id: cleanClaimId,
        attachmentCount: nextAttachmentCount,
        version: nextClaimVersion
      });

      tx.set(db.doc(`${attachmentsCol}/${attachmentId}`), attRecord);
      tx.set(expenseRef, {
        ...expense,
        ...validatedExpense,
        updatedAt: serverNow
      });

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'attachments',
          entityId: attachmentId,
          entityVersion: 1,
          action: 'attachment.certificate_generated',
          actor,
          idempotencyKey: cleanIdemKey,
          note: `${originalFileName} (${variantTemplate.variant} ${variantTemplate.templateVersion})`,
          before: null,
          after: {
            expenseId: cleanClaimId,
            kind: 'no_receipt_certificate',
            templateVersion: variantTemplate.templateVersion,
            variant: variantTemplate.variant,
            reasonCode: validatedInput.reasonCode,
            declarantName: validatedInput.declarantName,
            declarantEmail,
            sizeBytes: pdfBytes.length,
            sha256
          },
          timestamp: serverNow
        },
        env
      );

      writeFinanceAuditInTx(
        tx,
        db,
        {
          entityType: 'expenses',
          entityId: cleanClaimId,
          entityVersion: nextClaimVersion,
          action: 'claim.no_receipt_certificate_generated',
          actor,
          idempotencyKey: cleanIdemKey,
          note: `Generated Certificate of Expense (${variantTemplate.variant} ${variantTemplate.templateVersion}) — ${validatedInput.reasonCode}`,
          before: {
            attachmentCount: Number(expense.attachmentCount ?? 0),
            version: currentVersion
          },
          after: {
            status: expense.status,
            attachmentId,
            attachmentCount: nextAttachmentCount,
            templateVersion: variantTemplate.templateVersion,
            declarantName: validatedInput.declarantName,
            version: nextClaimVersion
          },
          timestamp: serverNow
        },
        env
      );

      const response = {
        attachment: serializeAttachment(attRecord),
        claimVersion: nextClaimVersion,
        attachmentCount: nextAttachmentCount,
        replacedCount: priorCertificates.length
      };

      if (idemRef) {
        tx.set(idemRef, {
          scope: 'expenses:declaration.certificate',
          actorUid: actor.uid,
          payloadHash,
          response,
          createdAt: serverNow,
          expiresAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS)
        });
      }

      return { replayed: false, response };
    });

    if (result.replayed) {
      await store.deleteObject({ key: r2Key }).catch(() => {});
      return result.response;
    }

    if (oldDraftR2KeysToDelete.length > 0) {
      await Promise.allSettled(oldDraftR2KeysToDelete.map((key) => store.deleteObject({ key })));
    }

    return result.response;
  } catch (err) {
    await store.deleteObject({ key: r2Key }).catch(() => {});
    throw err;
  }
}

module.exports = {
  DECLARATION_TEMPLATES_DOC_ID,
  DEFAULT_DECLARATION_TEMPLATES_V1,
  sanitizeWinAnsi,
  loadDeclarationTemplates,
  validateDeclarationInput,
  renderCertificateOfExpensePdf,
  generateNoReceiptCertificate
};
