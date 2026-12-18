'use strict';
// Public page facts for MWA Khadim (#286): membership, school, tutoring and open registrations.
// Every value here is already shown on a public page to visitors who are not signed in.
const Copy = require('./membership-public-copy.json');
const { dateKey, validDate } = require('./donation-records');
const LINKS = {
  membership: { id: 'membership', title: 'Open Membership page', href: '/membership' },
  school: { id: 'school', title: 'Open MWA Saturday School', href: '/saturday-school/' },
  tutoring: { id: 'tutoring', title: 'Open MWA Tutoring', href: '/tutoring/' },
  registrations: { id: 'forms', title: 'Open community registrations', href: '/registrations/' }
};
const money = (cents) =>
  '$' + (cents / 100).toLocaleString('en-AU', { minimumFractionDigits: cents % 100 ? 2 : 0 });
const bullets = (items) => items.map((item) => '• ' + item).join('\n');
const lines = (text) =>
  String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
async function membership(reader) {
  const { benefits, fees } = await reader.membershipInfo();
  const parts = ['Who can join:\n' + bullets(Copy.joinRules)];
  if (fees)
    parts.push(
      'Annual membership fee: ' +
        money(fees.annualFeeCents) +
        '.' +
        (fees.joiningFeeCents > 0
          ? '\nJoining fee, paid once: ' + money(fees.joiningFeeCents) + '.'
          : '') +
        '\nFees are paid after your application is approved.'
    );
  else parts.push('Fees are confirmed when your application is approved.');
  parts.push(Copy.yearLine, 'How to join:\n' + bullets(Copy.steps));
  if (benefits.length)
    parts.push(
      'Member benefits:\n' +
        bullets(benefits.slice(0, 6).map((b) => String(b.title).slice(0, 120))) +
        (benefits.length > 6 ? '\nSee the Membership page for all benefits.' : '')
    );
  return { title: 'Membership', answer: parts.join('\n\n'), links: [LINKS.membership] };
}
function learning(kind, content) {
  const school = kind === 'school',
    prefix = school ? 'saturday_school_page_' : 'tutoring_page_',
    value = (key) => (typeof content[prefix + key] === 'string' ? content[prefix + key] : ''),
    groups = school
      ? [
          ['quran_title', 'quran_topics'],
          ['islamic_title', 'islamic_topics'],
          ['urdu_title', 'urdu_topics']
        ]
      : [
          ['primary_title', 'primary_subjects'],
          ['high_title', 'high_subjects']
        ];
  const parts = [
    ['When', 'when'],
    ['Where', 'where'],
    ['Who', 'who']
  ]
    .filter(([, key]) => value(key))
    .map(([label, key]) => label + ': ' + value(key).slice(0, 300));
  const answer = [
    parts.join('\n'),
    ...groups
      .filter(([, key]) => value(key))
      .map(([title, key]) => value(title) + ':\n' + bullets(lines(value(key)).slice(0, 10))),
    value('how_body') && value('how_title') + ':\n' + bullets(lines(value('how_body'))),
    value('email') && 'Email: ' + value('email')
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 2500);
  const title = school ? 'MWA Saturday School' : 'MWA Tutoring';
  return { title, answer: answer || 'Please open the page for details.', links: [LINKS[kind]] };
}
async function registrations(reader, now) {
  const snap = await reader
    .collection('registrationListings')
    .where('expiresAt', '>', now.toISOString())
    .orderBy('expiresAt')
    .select('title', 'description', 'expiryDate', 'expiresAt')
    .limit(51)
    .get();
  const rows = snap.docs.map((doc) => doc.data()).filter((row) => row.title);
  const closing = (row) =>
    new Intl.DateTimeFormat('en-AU', {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    }).format(
      new Date((validDate(row.expiryDate) ? row.expiryDate : dateKey(row.expiresAt)) + 'T12:00:00Z')
    );
  return {
    title: 'Open registrations',
    answer: rows.length
      ? rows
          .slice(0, 8)
          .map((row) => String(row.title).slice(0, 160) + '\nCloses ' + closing(row))
          .join('\n\n') +
        (rows.length > 8 ? '\n\nShowing the first few. Open the page for all registrations.' : '')
      : 'No community registrations are open at the moment.',
    links: [LINKS.registrations]
  };
}
async function infoAnswer(reader, kind, content, now = new Date()) {
  try {
    if (kind === 'membership') return await membership(reader);
    if (kind === 'registrations') return await registrations(reader, now);
    return learning(kind, content);
  } catch {
    return {
      title: LINKS[kind].title.replace(/^Open /, ''),
      answer: 'I could not refresh this information. Please open the page or try again shortly.',
      links: [LINKS[kind]]
    };
  }
}
module.exports = { infoAnswer };
