'use strict';
// #357: each new Form Builder response is emailed in full to the addresses set on its form.
// Sent through the MWA mailbox by the same service as membership notices: one message per
// address per response, reconciled by its own key, so a retry never sends it twice.
const C = require('./enquiries-core');
const Family = require('./registration-family');

const FORM_BUILDER_URL =
  'https://refreshed.muhammadiwelfare.org.au/admin-login?module=form-builder';

function sydneyTime(iso) {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Sydney',
    dateStyle: 'long',
    timeStyle: 'short'
  }).format(new Date(time));
}
function displayDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return String(value);
  return new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', dateStyle: 'long' }).format(
    new Date(value + 'T00:00:00Z')
  );
}
function fileSize(bytes) {
  if (!Number.isFinite(bytes)) return '';
  return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.ceil(bytes / 1024) + ' KB';
}
/** One answer as plain text lines (no HTML). */
function answerText(field, value) {
  if (value == null || value === '' || (Array.isArray(value) && !value.length)) return '';
  if (field.type === 'consent') return value === true ? 'Agreed' : 'Not agreed';
  if (field.type === 'image' || field.type === 'document') {
    if (!value || typeof value !== 'object') return '';
    const size = fileSize(value.size);
    return `File: ${value.name || 'uploaded file'}${size ? ' (' + size + ')' : ''}. Download it from Form Builder.`;
  }
  if (Array.isArray(value)) return value.map(String).join('\n');
  if (field.type === 'date') return displayDate(value);
  return String(value);
}
/** Questions and answers in form order, from the response's own copy of the fields. */
function rows(response) {
  const fields = Array.isArray(response.fields) ? response.fields : [],
    answers = response.answers || {};
  return fields.map((field) => ({
    label: String(field.label || field.id || 'Question'),
    answer: answerText(field, answers[field.id])
  }));
}
/** A family's email: the questions answered once, then each child under a heading of their own. */
function familyRows(responses, names = []) {
  const [first] = responses,
    { children, fee, total, feeNote } = first.family,
    only = (response, each) =>
      rows({ ...response, fields: response.fields.filter((field) => !!field.perChild === each) }),
    amount = (value) => '$' + (Number.isInteger(value) ? value : value.toFixed(2));
  return [
    { heading: 'Family details' },
    ...only(first, false),
    ...responses.flatMap((response, index) => [
      { heading: `Child ${index + 1}${names[index] ? ': ' + names[index] : ''}` },
      { label: 'Reference for this child', answer: String(response.reference || '') },
      ...only(response, true)
    ]),
    ...(fee
      ? [
          { heading: 'Fee' },
          {
            label: 'Family total',
            answer: `${children} × ${amount(fee)} = ${amount(total)}${feeNote ? ', ' + feeNote : ''}`
          }
        ]
      : [])
  ];
}
/** What the email says about its PDFs; `attached` is how many there are, or null for no attempt. */
function attachmentNote(attached, family) {
  if (attached == null) return '';
  if (!attached)
    return 'The PDF could not be attached this time. Download it from Form Builder: open the response and press Download PDF.';
  if (!family) return 'Attached: the completed form as a PDF.';
  return attached === 1
    ? 'Attached: the completed form as a PDF.'
    : `Attached: ${attached} PDF forms, one for each child.`;
}
function compose(form, response, formId, family = null, attached = null) {
  const title = String(response.formTitle || form.title || 'MWA form'),
    reference = String((family && response.family?.reference) || response.reference || ''),
    submitted = sydneyTime(response.createdAt),
    list = family || rows(response),
    note = attachmentNote(attached, family),
    esc = C.escapeHtml;
  const subject = `New response: ${title}${reference ? ' (' + reference + ')' : ''}`;
  const text = [
    `A new response was submitted to "${title}".`,
    '',
    `Reference: ${reference}`,
    `Submitted: ${submitted} (Sydney time)`,
    ...(note ? [note] : []),
    '',
    ...list.flatMap((row) =>
      row.heading ? [row.heading.toUpperCase(), ''] : [row.label, row.answer || '(no answer)', '']
    ),
    `View all responses in Form Builder: ${FORM_BUILDER_URL}`,
    '',
    'This email holds personal information. Keep it private and delete it when no longer needed.',
    '',
    'Muhammadi Welfare Association'
  ].join('\n');
  let number = 0;
  const cell = 'padding:12px 16px;border-bottom:1px solid #e3ebe7;vertical-align:top;';
  const html = `<!doctype html><html><body style="margin:0;background:#f3f7f5;font-family:Arial,Helvetica,sans-serif;color:#173a30">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f7f5;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;background:#ffffff;border:1px solid #dce7e2;border-radius:14px;overflow:hidden">
<tr><td style="background:#16604a;color:#ffffff;padding:20px 24px">
<div style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;opacity:.85">Muhammadi Welfare Association · Form Builder</div>
<div style="font-size:22px;font-weight:bold;margin-top:6px">${esc(title)}</div>
<div style="font-size:13px;margin-top:6px;opacity:.9">New response</div>
</td></tr>
<tr><td style="padding:16px 24px;background:#f7faf9;border-bottom:1px solid #e3ebe7;font-size:14px">
<strong>Reference:</strong> ${esc(reference)}<br><strong>Submitted:</strong> ${esc(submitted)} (Sydney time)${note ? `<br><strong>${esc(note)}</strong>` : ''}
</td></tr>
<tr><td style="padding:4px 8px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;line-height:1.5">
${list
  .map((row) =>
    row.heading
      ? `<tr><td colspan="2" style="padding:20px 16px 8px;font-size:17px;font-weight:bold;color:#16604a">${esc(row.heading)}</td></tr>`
      : `<tr><td style="${cell}width:38%;color:#4a6b61;font-weight:bold">${++number}. ${esc(row.label)}</td><td style="${cell}white-space:pre-wrap">${row.answer ? esc(row.answer) : '<span style="color:#8aa39b">No answer</span>'}</td></tr>`
  )
  .join('\n')}
</table></td></tr>
<tr><td style="padding:18px 24px 22px;font-size:13px;color:#4a6b61">
<a href="${FORM_BUILDER_URL}" style="display:inline-block;background:#16604a;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:999px;font-weight:bold">Open Form Builder</a>
<p style="margin:14px 0 0">This email holds personal information. Keep it private and delete it when it is no longer needed. Files uploaded with the form are not attached; download them from Form Builder.</p>
</td></tr>
</table></td></tr></table></body></html>`;
  return { subject, body: text, html, key: `registration-response:${formId}:` };
}
/**
 * Sends the response to each address on its form. Returns what happened per address.
 * A delivery that may already have gone out is never repeated: it is logged for a check.
 */
async function deliver(
  db,
  formId,
  responseId,
  {
    send = require('./enquiries-gmail').sendServiceNotice,
    makePdfs = async (title, responses) =>
      (await import('./registration-response-pdf.mjs')).responseAttachments(title, responses)
  } = {}
) {
  const [formSnap, responseSnap] = await Promise.all([
    db.doc('registrationForms/' + formId).get(),
    db.doc('registrationForms/' + formId + '/responses/' + responseId).get()
  ]);
  const form = formSnap.data(),
    response = responseSnap.data();
  if (!form || !response) return { skipped: 'missing' };
  if (form.competitionId || response.competitionId) return { skipped: 'competition' };
  // Brought back from the Super Admin's bin (#458): its email was already sent.
  if (response.restoredAt) return { skipped: 'restored' };
  const recipients = Array.isArray(form.notifyEmails)
    ? form.notifyEmails.filter((address) => typeof address === 'string' && address.includes('@'))
    : [];
  if (!recipients.length) return { skipped: 'no-recipients' };
  // A family sends one email, from its first child's response.
  if (response.family?.child > 1) return { skipped: 'family' };
  let family = null,
    all = [response];
  if (response.family) {
    const others = await Promise.all(
        Array.from({ length: response.family.children - 1 }, (_, index) =>
          db
            .doc(`registrationForms/${formId}/responses/${Family.rowId(responseId, index + 2)}`)
            .get()
        )
      ),
      { childName } = await import('./registration-model.mjs');
    all = [response, ...others.map((snap) => snap.data()).filter(Boolean)];
    family = familyRows(
      all,
      all.map((item) => childName(item.fields, item.answers))
    );
  }
  // The answers matter more than the PDF, so the email still goes if one cannot be made (#449).
  let attachments = [];
  try {
    attachments = await makePdfs(String(response.formTitle || form.title || 'MWA form'), all);
  } catch (error) {
    console.error('Registration response PDF could not be made:', formId, responseId, error);
  }
  const message = compose(form, response, formId, family, attachments.length),
    results = [];
  let retry = null;
  for (const to of recipients) {
    try {
      const sent = await send(db, {
        to,
        subject: message.subject,
        body: message.body,
        html: message.html,
        attachments,
        key: message.key + responseId + ':' + C.email(to),
        service: 'registrations'
      });
      results.push({ to, state: sent?.reconciled ? 'already-sent' : 'sent' });
    } catch (error) {
      if (error.deliveryUncertain) {
        console.error('Registration response email needs a mailbox check:', formId, responseId);
        results.push({ to, state: 'check' });
      } else {
        retry = retry || error;
        results.push({ to, state: 'retry' });
      }
    }
  }
  // Nothing uncertain is resent: a retry only repeats addresses whose send never started.
  if (retry) throw retry;
  return { results };
}
module.exports = { compose, rows, familyRows, answerText, deliver, FORM_BUILDER_URL };
