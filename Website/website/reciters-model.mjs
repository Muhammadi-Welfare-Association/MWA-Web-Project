// Reciters (#453): shared lists and sums for the public form and the coordinator's screen.
// RECITATIONS is kept in step with functions/reciters-model.js (checked by a test).
export const RECITATIONS = [
  'Soz',
  'Salam',
  'Marsiya',
  'Noha',
  'Manqabat',
  'Naat',
  'Quran Recitation',
  'Hadis-e-Kisa',
  'Dua e Kumail',
  'Dua e Tawassul',
  'Dua e Nudba',
  'Other'
];
export const STATUS_LABELS = {
  pending: 'EOI pending',
  approved: 'Approved, awaiting reply',
  going: 'Going',
  not_going: 'Not going',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  cancelled: 'Event cancelled'
};
export const AFTER_NOTE =
  "We'll send you a message if a place is available. If you don't hear from us before the event, places were not available this time.";
export const recitationText = (list, other) =>
  (list || []).map((item) => (item === 'Other' && other ? other : item)).join(', ');
export const eventWhen = (startAt) =>
  new Date(startAt).toLocaleString('en-AU', {
    timeZone: 'Australia/Sydney',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
const MAIL_ABOUT = {
  approved: 'Request to confirm',
  moved: 'New time',
  moved_pending: 'New time',
  venue: 'New venue',
  cancelled: 'Cancellation',
  reply: 'Reminder'
};
const SMS = {
    sent: 'SMS sent',
    delivered: 'SMS accepted by the phone company',
    failed: 'SMS not delivered',
    check: 'SMS may not have arrived',
    limit: 'SMS not sent, monthly limit reached',
    'no-mobile': 'no Australian mobile for SMS'
  },
  EMAIL = {
    sent: 'email sent',
    'no-email': 'no email on record',
    check: 'email may not have arrived'
  };
/** How the last message went, and whether the coordinator should call. */
export function mailNote({ mailState, mailAbout, smsState }) {
  const about = MAIL_ABOUT[mailAbout];
  if (!about) return '';
  if (SMS[smsState]) {
    const reached = ['sent', 'delivered'].includes(smsState) || mailState === 'sent';
    return (
      `${about}: ${[SMS[smsState], EMAIL[mailState]].filter(Boolean).join(', ')}` +
      (reached && smsState !== 'failed' ? '' : ': please call')
    );
  }
  if (mailState === 'no-email') return about + ' not sent, no email on record: please call';
  return mailState === 'check' ? about + ' email may not have arrived: please call' : '';
}
/** 0412 345 678 for an Australian mobile; other numbers unchanged. */
export const mobileText = (value) =>
  /^\+614\d{8}$/.test(value || '')
    ? ('0' + value.slice(3)).replace(/(\d{4})(\d{3})(\d{3})/, '$1 $2 $3')
    : value || '';
/** An Australian mobile has a known length, so it can be looked up as soon as it is complete. */
export const completeMobile = (digits) => /^(04\d{8}|614\d{8})$/.test(digits);
export function filterEois(eois, { eventId = '', status = '', recitation = '', query = '' } = {}) {
  const text = query.trim().toLowerCase(),
    digits = text.replace(/\D/g, '').replace(/^0/, '');
  return eois.filter(
    (eoi) =>
      (!eventId || eoi.eventId === eventId) &&
      (!status || eoi.status === status) &&
      (!recitation || eoi.offered.includes(recitation) || eoi.approved.includes(recitation)) &&
      (!text ||
        eoi.name.toLowerCase().includes(text) ||
        (digits.length > 2 && eoi.mobile.includes(digits)))
  );
}
export function byReciter(eois, events) {
  const starts = new Map(events.map((event) => [event.id, event.startAt])),
    people = new Map();
  for (const eoi of eois) {
    if (!people.has(eoi.key))
      people.set(eoi.key, { key: eoi.key, name: eoi.name, mobile: eoi.mobile, eois: [] });
    people.get(eoi.key).eois.push(eoi);
  }
  for (const person of people.values())
    person.eois.sort((a, b) =>
      (starts.get(a.eventId) || '').localeCompare(starts.get(b.eventId) || '')
    );
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}
/** What is still short, counting only reciters who said they are going. */
export function shortage(needed, eois) {
  const going = eois.filter((eoi) => eoi.status === 'going'),
    short = [];
  for (const [type, count] of Object.entries(needed?.byType || {})) {
    const have = going.filter((eoi) => eoi.approved.includes(type)).length;
    if (have < count) short.push(`${count - have} ${type}`);
  }
  const total = (needed?.total || 0) - going.length;
  if (total > 0) short.push(`${total} reciter${total === 1 ? '' : 's'} in total`);
  return short;
}
/** Standby after a drop-out: who else offered a recitation this event has now lost. */
export function standby(event, eois, history = {}) {
  const active = eois.filter((eoi) => ['approved', 'going'].includes(eoi.status)),
    count = (key) => history[key]?.count || 0;
  return eois
    .filter((eoi) => eoi.status === 'not_going')
    .flatMap((gone) =>
      gone.approved.map((type) => ({ gone, type, text: recitationText([type], gone.other) }))
    )
    .filter(({ type }) => {
      const wanted = event.needed?.byType?.[type] || 0;
      return !wanted || active.filter((eoi) => eoi.approved.includes(type)).length < wanted;
    })
    .map(({ gone, type, text }) => ({
      id: gone.id + type,
      name: gone.name,
      type: text,
      others: eois
        .filter(
          (eoi) =>
            eoi.key !== gone.key &&
            eoi.offered.includes(type) &&
            (type !== 'Other' || eoi.other === gone.other) &&
            ['pending', 'rejected', 'approved', 'going'].includes(eoi.status) &&
            !eoi.approved.includes(type)
        )
        // Someone still waiting for an answer comes first, then whoever has recited least.
        .sort(
          (a, b) =>
            (b.status === 'pending') - (a.status === 'pending') ||
            count(a.key) - count(b.key) ||
            a.name.localeCompare(b.name)
        )
    }));
}
/** How often and how recently someone recited, so opportunities are shared fairly. */
export function recitedText(item) {
  if (!item) return '';
  if (!item.count) return 'Has not recited in the last 12 months';
  const day = new Date(item.last).toLocaleDateString('en-AU', {
    timeZone: 'Australia/Sydney',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  });
  return `Recited ${item.count === 1 ? 'once' : item.count + ' times'} in the last 12 months, last on ${day}`;
}
export function inviteLinks(origin, invite) {
  const url = new URL('/reciters/', origin);
  url.searchParams.set('invite', invite.id);
  return {
    url: url.href,
    whatsapp: 'https://wa.me/?text=' + encodeURIComponent(invite.title + '\n' + url.href)
  };
}
