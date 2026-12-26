const crypto = require('node:crypto');
const OWNER = 'admin@muhammadiwelfare.org.au',
  DEFAULT_MAILBOX = 'admin@muhammadiwelfare.org.au',
  INFO = 'info@muhammadiwelfare.org.au',
  SITE = 'https://mwa-community-web.web.app';
function mailboxAddress() {
  const configured = String(process.env.MWA_MAILBOX_ADDRESS || '')
    .trim()
    .toLowerCase();
  return /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(configured) ? configured : DEFAULT_MAILBOX;
}
const STATES = ['new', 'in_progress', 'awaiting_visitor', 'resolved', 'spam'];
const TOPICS = [
  'General enquiry',
  'Community feedback',
  'Volunteering',
  'Membership',
  'Tutoring',
  'Saturday School',
  'Counselling',
  'Community support',
  'Funeral Services',
  'Resident Aalim'
];
// Renamed in #425. Past enquiries keep the old name, and pages or links opened earlier still send it.
const currentTopic = (topic) => (topic === 'Cemetery services' ? 'Funeral Services' : topic);
const teamFor = (topic) =>
  TEAM_MAILBOXES.find((m) => m.topics.includes(currentTopic(topic))) || TEAM_MAILBOXES[0];
// Each topic's team alert goes to the team mailbox that handles it (#378).
const DOMAIN = 'muhammadiwelfare.org.au';
const TEAM_MAILBOXES = [
  {
    key: 'info',
    address: INFO,
    team: 'General',
    topics: ['General enquiry', 'Community feedback', 'Volunteering']
  },
  { key: 'tutoring', address: 'tutoring@' + DOMAIN, team: 'Tutoring', topics: ['Tutoring'] },
  {
    key: 'school',
    address: 'school@' + DOMAIN,
    team: 'Saturday School',
    topics: ['Saturday School']
  },
  { key: 'secretary', address: 'secretary@' + DOMAIN, team: 'Secretary', topics: ['Membership'] },
  {
    key: 'aalim',
    address: 'aalim@' + DOMAIN,
    team: 'Resident Aalim and services',
    topics: ['Counselling', 'Community support', 'Funeral Services', 'Resident Aalim']
  }
];
function teamMailbox(topic) {
  return teamFor(topic).address;
}
/** Recipient group in Notification Settings that a topic's alerts follow (#384). */
function recipientGroup(topic) {
  return 'enquiries-' + teamFor(topic).key;
}
function isTeamAddress(address) {
  return TEAM_MAILBOXES.some((m) => m.address === address);
}
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
function fault(status, message) {
  return Object.assign(new Error(message), { status });
}
function text(value, label, max, min = 1) {
  if (
    typeof value !== 'string' ||
    value.trim().length < min ||
    value.length > max ||
    // eslint-disable-next-line no-control-regex
    /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)
  )
    throw fault(400, `Check ${label}.`);
  return value.trim();
}
function email(value) {
  const e = text(value, 'your email address', 254).toLowerCase();
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(e)) throw fault(400, 'Enter a valid email address.');
  return e;
}
const SERVICE_TOPICS = TEAM_MAILBOXES.find((m) => m.key === 'aalim').topics,
  CONTACT_WAYS = ['Phone or email', 'Phone', 'Email'],
  CALL_TIMES = ['Any time', 'Morning', 'Afternoon', 'Evening'];
/** Basic details on service enquiries (#398), added below the message so every reader sees them.
 * A page opened before this release sends none, and its enquiry is still accepted. */
function contactDetails(topic, input) {
  if (!SERVICE_TOPICS.includes(topic) || !input.mobile) return '';
  const mobile = text(input.mobile, 'your mobile number', 25);
  if (!/^\+?[0-9](?:[ ()-]*[0-9]){7,14}$/.test(mobile))
    throw fault(400, 'Enter a valid mobile number.');
  const way = CONTACT_WAYS.includes(input.contactWay) ? input.contactWay : CONTACT_WAYS[0],
    time = CALL_TIMES.includes(input.callTime) ? input.callTime : CALL_TIMES[0];
  return `\n\nMobile: ${mobile}\nPreferred contact: ${way}\nBest time to call: ${time}`;
}
function submission(input = {}) {
  if (input.website) throw fault(400, 'The form could not be submitted.');
  const name = text(input.name, 'your name', 120),
    address = email(input.email),
    chosen = currentTopic(input.topic),
    topic = TOPICS.includes(chosen) ? chosen : 'General enquiry',
    body = text(input.message, 'your message', 10000, 5) + contactDetails(topic, input),
    key = text(input.requestId, 'the submission reference', 64);
  if (!/^[a-zA-Z0-9_-]{16,64}$/.test(key)) throw fault(400, 'Reload the form and try again.');
  return { name, email: address, topic, body, key };
}
function messageInput(input = {}) {
  const kind = input.kind === 'note' ? 'note' : 'reply';
  return {
    kind,
    body: text(input.body, 'the message', 10000),
    requestId: text(input.requestId, 'the message reference', 64)
  };
}
function headers(payload, name) {
  return (payload.headers || [])
    .filter((h) => h.name?.toLowerCase() === name.toLowerCase())
    .map((h) => String(h.value || ''));
}
function header(payload, name) {
  return headers(payload, name)[0] || '';
}
function sender(value) {
  const match = value.match(/<([^<>]+)>/);
  try {
    return email(match ? match[1] : value);
  } catch {
    return '';
  }
}
function recipients(payload) {
  return ['To', 'Cc']
    .flatMap((name) => headers(payload, name))
    .join(',')
    .split(',')
    .map(sender)
    .filter(Boolean);
}
function decode(data) {
  try {
    return Buffer.from(data || '', 'base64url').toString('utf8');
  } catch {
    return '';
  }
}
function stripHtmlBlock(source, openPattern, closePattern) {
  let out = source;
  for (;;) {
    const start = out.search(openPattern);
    if (start === -1) break;
    const tail = out.slice(start),
      endMatch = tail.match(closePattern);
    if (!endMatch) {
      out = out.slice(0, start);
      break;
    }
    out = out.slice(0, start) + tail.slice(endMatch.index + endMatch[0].length);
  }
  return out;
}
function stripHtmlTags(raw) {
  const s = String(raw || '');
  let out = '',
    i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, lt);
    const gt = s.indexOf('>', lt + 1);
    if (gt < 0) break;
    const tag = s
      .slice(lt + 1, gt)
      .trim()
      .toLowerCase();
    if (/^(?:br(?:\s*\/)?|\/p|\/div)$/.test(tag)) out += '\n';
    i = gt + 1;
  }
  return out;
}
function htmlToPlainText(raw) {
  let out = String(raw || ''),
    prev;
  do {
    prev = out;
    out = stripHtmlBlock(out, /<!--/, /--!?>/);
    out = stripHtmlBlock(out, /<script(?:\s|>|\/|$)/i, /<\/script[^>]*>/i);
    out = stripHtmlBlock(out, /<style(?:\s|>|\/|$)/i, /<\/style[^>]*>/i);
    out = stripHtmlTags(out);
  } while (out !== prev);
  return out
    .replace(/[<>]/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/gi, '&');
}
function mailText(payload) {
  let plain = [],
    html = [],
    files = [];
  function walk(part) {
    if (part.filename) files.push(String(part.filename).slice(0, 200));
    else if (part.mimeType === 'text/plain' && part.body?.data) plain.push(decode(part.body.data));
    else if (part.mimeType === 'text/html' && part.body?.data) html.push(decode(part.body.data));
    for (const child of part.parts || []) walk(child);
  }
  walk(payload);
  const original = (plain.join('\n') || htmlToPlainText(html.join('\n'))).slice(0, 50000);
  const short = original
    .split(/\nOn [^\n]{0,250}wrote:\s*\n|\n-{2,}\s*Original Message\s*-{2,}\n/i)[0]
    .split('\n')
    .filter((line) => !/^\s*>/.test(line))
    .join('\n')
    .trim();
  return {
    body: short || original.trim() || '(No text content. This email may contain attachments.)',
    originalText: original,
    attachments: files
  };
}
function hasTrustedAlignedDmarc(payload, address) {
  const results = headers(payload, 'Authentication-Results');
  if (results.length !== 1) return false;
  const [receiver, ...checks] = results[0].split(';');
  if (receiver.trim().toLowerCase() !== 'mx.google.com') return false;
  const dmarc = checks.find((check) => /^\s*dmarc=pass\b/i.test(check));
  const aligned = dmarc?.match(/\bheader\.from=([a-z0-9.-]+)\b/i)?.[1]?.toLowerCase();
  return !!aligned && aligned === address.split('@')[1];
}
// `staff` holds the addresses the Super Admin saved in the enquiry Send to lists (#384).
function inboundDecision(thread, message, staff = []) {
  const p = message.payload || {},
    from = sender(header(p, 'From'));
  if (
    from === mailboxAddress() ||
    from === OWNER ||
    message.labelIds?.includes('SENT') ||
    message.labelIds?.includes('DRAFT')
  )
    return 'ignore';
  if (header(p, 'Auto-Submitted') && header(p, 'Auto-Submitted').toLowerCase() !== 'no')
    return 'ignore';
  if (/bulk|list|junk/i.test(header(p, 'Precedence'))) return 'ignore';
  // A team member answering from their own mailbox with the service mailbox copied (#378).
  // Only trusted when Google confirms the message really came from our domain.
  if (isTeamAddress(from) || (staff.includes(from) && from !== thread.email)) {
    if (!hasTrustedAlignedDmarc(p, from)) return 'review';
    return recipients(p).includes(thread.email) ? 'team' : 'team_internal';
  }
  if (from !== thread.email || !hasTrustedAlignedDmarc(p, from)) return 'review';
  if (thread.status === 'spam') return 'suppressed';
  return 'accept';
}
function rfcId(jobId) {
  return `<mwa-enquiry-${hash(jobId).slice(0, 40)}@muhammadiwelfare.org.au>`;
}
function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
}
function rawEmail({
  to,
  subject,
  body,
  messageId,
  inReplyTo,
  references,
  buttonUrl,
  from,
  html,
  unsubscribeUrl,
  replyTo,
  attachments = []
}) {
  const safe = (s) => String(s || '').replace(/[\r\n]/g, '');
  const senderAddress = from ? email(from) : mailboxAddress();
  const lines = [
    `From: Muhammadi Welfare Association <${senderAddress}>`,
    `To: ${[to].flat().map(email).join(', ')}`,
    `Reply-To: ${[...new Set((replyTo?.length ? replyTo : [senderAddress]).map(email))].join(', ')}`,
    `Subject: =?UTF-8?B?${Buffer.from(safe(subject)).toString('base64')}?=`,
    `Message-ID: ${safe(messageId)}`,
    'MIME-Version: 1.0'
  ];
  // Lets mail apps show their own one-click unsubscribe button (RFC 8058).
  if (unsubscribeUrl) {
    if (
      !/^https:\/\/refreshed\.muhammadiwelfare\.org\.au\/api\/membership-unsubscribe\?t=[A-Za-z0-9_-]{20,100}$/.test(
        unsubscribeUrl
      )
    )
      throw fault(400, 'Unsupported unsubscribe link.');
    lines.push(
      `List-Unsubscribe: <${unsubscribeUrl}>`,
      'List-Unsubscribe-Post: List-Unsubscribe=One-Click'
    );
  }
  if (inReplyTo) lines.push('In-Reply-To: ' + safe(inReplyTo));
  if (references) lines.push('References: ' + safe(references));
  const encode = (value) =>
    (
      Buffer.from(value)
        .toString('base64')
        .match(/.{1,76}/g) || []
    ).join('\r\n');
  let content;
  if (buttonUrl && buttonUrl.startsWith(SITE + '/enquiries/?thread=')) {
    const boundary = 'mwa_' + hash(messageId).slice(0, 24);
    lines.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    const html = `<html><body style="font-family:Arial,sans-serif;color:#173b30;padding:24px"><h2>Muhammadi Welfare Association</h2><div style="white-space:pre-wrap">${escapeHtml(body)}</div><p><a style="background:#173b30;color:white;padding:14px 22px;display:inline-block;border-radius:8px;text-decoration:none" href="${escapeHtml(buttonUrl)}">Open enquiry &amp; respond</a></p><p>Approved Admin Team sign-in required.</p></body></html>`;
    content = `--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${encode(body)}\r\n--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${encode(html)}\r\n--${boundary}--`;
  } else if (html) {
    // Branded message: a plain-text version, the HTML version and the MWA logo it shows.
    const id = hash(messageId).slice(0, 24),
      part = (type, value, extra = '') =>
        `Content-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\n${extra}\r\n${encode(value)}\r\n`,
      logo = require('node:fs').readFileSync(
        require('node:path').join(__dirname, 'assets/mwa-logo.png')
      );
    const related = `Content-Type: multipart/related; boundary="rel_${id}"`;
    content =
      `--rel_${id}\r\nContent-Type: multipart/alternative; boundary="alt_${id}"\r\n\r\n` +
      `--alt_${id}\r\n${part('text/plain; charset=UTF-8', body)}` +
      `--alt_${id}\r\n${part('text/html; charset=UTF-8', html)}--alt_${id}--\r\n` +
      `--rel_${id}\r\n${part('image/png', logo, 'Content-ID: <mwa-logo>\r\nContent-Disposition: inline; filename="mwa-logo.png"\r\n')}--rel_${id}--`;
    if (attachments.length) {
      lines.push(`Content-Type: multipart/mixed; boundary="mix_${id}"`);
      content =
        `--mix_${id}\r\n${related}\r\n\r\n${content}\r\n` +
        attachments
          .map(({ name, type, data }) => {
            if (!/^[A-Za-z0-9._-]{1,120}$/.test(name) || !/^[a-z]+\/[a-z0-9.+-]+$/.test(type))
              throw fault(400, 'Unsupported email attachment.');
            return `--mix_${id}\r\n${part(type, data, `Content-Disposition: attachment; filename="${name}"\r\n`)}`;
          })
          .join('') +
        `--mix_${id}--`;
    } else lines.push(related);
  } else {
    lines.push('Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64');
    content = encode(body);
  }
  return Buffer.from(lines.join('\r\n') + '\r\n\r\n' + content).toString('base64url');
}
function audit(db, tx, actor, id, action, note = '', diff = null) {
  tx.set(db.collection('auditLog').doc(), {
    module: 'enquiries',
    entityType: 'enquiry',
    entityId: id,
    action,
    userId: actor?.uid || null,
    userEmail: actor?.email || null,
    note,
    diff,
    timestamp: new Date().toISOString()
  });
}
function notifyJob(thread, id, reason, message = '') {
  const link = SITE + '/enquiries/?thread=' + id,
    said = String(message || '').trim();
  return {
    threadId: id,
    kind: 'notification',
    buttonUrl: link,
    to: teamMailbox(thread.topic),
    subject: `${reason}: ${thread.reference}`,
    body:
      `${reason}\n\nReference: ${thread.reference}\nFrom: ${thread.name} <${thread.email}>\nTopic: ${thread.topic}` +
      (said ? `\n\nMessage:\n${said}` : '') +
      `\n\nTo answer by email, press Reply: it goes to ${thread.name} and keeps a copy for the MWA enquiries record. Please keep ${mailboxAddress()} in the reply so it is saved.` +
      `\n\nOr open the enquiry in the dashboard (approved admin sign-in required):\n${link}`,
    status: 'queued',
    attempts: 0,
    nextAttemptAt: new Date().toISOString(),
    createdAt: new Date().toISOString()
  };
}
module.exports = {
  OWNER,
  DEFAULT_MAILBOX,
  mailboxAddress,
  INFO,
  SITE,
  STATES,
  TOPICS,
  SERVICE_TOPICS,
  CONTACT_WAYS,
  CALL_TIMES,
  TEAM_MAILBOXES,
  teamMailbox,
  recipientGroup,
  isTeamAddress,
  recipients,
  hash,
  fault,
  text,
  email,
  submission,
  messageInput,
  headers,
  header,
  sender,
  mailText,
  hasTrustedAlignedDmarc,
  inboundDecision,
  rfcId,
  rawEmail,
  escapeHtml,
  audit,
  notifyJob
};
