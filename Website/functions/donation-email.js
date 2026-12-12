// Match the existing booking emails: Segoe UI, green header, white card and address footer.
const { emailAddress, SITE, TEST_EMAIL } = require('./donations');
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const titleCase = (s) =>
  s.replace(/^MWA sandbox /i, '').replace(/\b[a-z]/g, (c) => c.toUpperCase());
function renderHtml({ subject, text, manageUrl }) {
  return `<!doctype html><html><body style="margin:0;background:#f4f6f5;font-family:Segoe UI,Arial,sans-serif;color:#1d1d1b"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f5;padding:20px 0"><tr><td align="center"><table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#fff;border-radius:8px;overflow:hidden"><tr><td style="background:#1c8f45;color:#fff;padding:20px 24px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="padding-right:16px"><img src="cid:mwa-logo" width="64" alt="MWA logo" style="display:block;border-radius:6px;background:white"></td><td style="font-size:18px;font-weight:800">MUHAMMADI WELFARE ASSOCIATION<br><span style="font-size:12px;font-weight:400">Faith · Knowledge · Community</span><br><span style="font-size:12px">DONATIONS · SANDBOX</span></td></tr></table></td></tr><tr><td style="padding:24px"><h2 style="margin:0 0 16px;font-size:22px;color:#1c8f45">${esc(titleCase(subject))}</h2>${text
    .split(/\n\s*\n/)
    .map(
      (p) =>
        `<p style="margin:0 0 16px;line-height:1.6;font-size:15px">${esc(p).replace(/\n/g, '<br>')}</p>`
    )
    .join(
      ''
    )}${manageUrl ? `<p><a href="${esc(manageUrl)}" style="display:inline-block;background:#176446;color:white;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:600">Manage recurring donation</a></p><p style="font-size:12px;color:#6d6d6d">This private link lets you cancel future recurring donations. Keep it private; no sign-in is required. Opening it does not cancel anything.</p>` : ''}<p style="margin:22px 0"><a href="${SITE}/#donate" style="display:inline-block;background:#176446;color:white;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:600">Visit MWA website</a></p></td></tr><tr><td style="padding:18px 24px 22px;font-size:12px;color:#6d6d6d;border-top:2px solid #1c8f45">Muhammadi Welfare Association<br>81–89 Clifton Avenue, Kemps Creek NSW 2178<br>Questions? <a href="mailto:${TEST_EMAIL}" style="color:#176446">${TEST_EMAIL}</a><br>This is a sandbox notification, not a receipt for a real donation.</td></tr></table></td></tr></table></body></html>`;
}
function buildRaw({ to, subject, text, messageId, manageUrl }) {
  if (
    manageUrl &&
    !/^https:\/\/refreshed\.muhammadiwelfare\.org\.au\/#donation-manage=[a-f0-9-]{36}\.[a-f0-9]{64}$/.test(
      manageUrl
    )
  )
    throw Error('Invalid management URL');
  if (manageUrl && !text.includes('Donation reference:'))
    text +=
      '\n\nDonation reference: ' +
      require('./donation-records').reference(manageUrl.split('donation-manage=')[1].split('.')[0]);
  subject = 'MWA Sandbox ' + titleCase(subject);
  to = emailAddress(to);
  if (/[\r\n]/.test(subject) || !/^[-A-Za-z0-9_@.]+$/.test(messageId))
    throw Error('Invalid mail headers');
  const related = 'mwa_related_' + messageId.split('@')[0],
    alt = 'mwa_alt_' + messageId.split('@')[0];
  const b64 = (s) =>
    Buffer.from(s)
      .toString('base64')
      .match(/.{1,76}/g)
      .join('\r\n');
  const logo = require('./content-model.json').defaults.logo;
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(logo || '');
  const parts = [
    `From: Muhammadi Welfare Association <${TEST_EMAIL}>`,
    `To: ${to}`,
    `Reply-To: ${TEST_EMAIL}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
    `Message-ID: <${messageId}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/related; boundary="${related}"`,
    '',
    `--${related}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    '',
    `--${alt}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(text + (manageUrl ? '\n\nManage or cancel recurring donation: ' + manageUrl : '')),
    `--${alt}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(renderHtml({ subject, text, manageUrl })),
    `--${alt}--`
  ];
  if (match)
    parts.push(
      `--${related}`,
      `Content-Type: image/${match[1]}`,
      'Content-ID: <mwa-logo>',
      'Content-Disposition: inline; filename="mwa-logo.' + match[1] + '"',
      'Content-Transfer-Encoding: base64',
      '',
      match[2].match(/.{1,76}/g).join('\r\n')
    );
  parts.push(`--${related}--`, '');
  return Buffer.from(parts.join('\r\n')).toString('base64url');
}
module.exports = { renderHtml, buildRaw };
