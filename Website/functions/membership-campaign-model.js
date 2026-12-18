'use strict';
// Membership Drive campaigns (#284, B7 part 2): rules with no database access.
const M = require('./community-identity'),
  Directory = require('./community-directory-model');
const DAY = 24 * 60 * 60000,
  SITE = 'https://refreshed.muhammadiwelfare.org.au',
  UNSUBSCRIBE = SITE + '/api/membership-unsubscribe?t=',
  RULES = {
    inviteEvery: 90 * DAY,
    reminderAfter: 14 * DAY,
    credit: 180 * DAY,
    // A prepared list is checked again rather than sent from memory after this long.
    preparedFor: 7 * DAY,
    maxRecipients: 400
  },
  // Campaigns are for people who are not members.
  AUDIENCE = ['never', 'former'],
  REASONS = {
    'no-consent': 'No email consent',
    'not-adult': 'Not confirmed as 18 or over',
    'do-not-contact': 'Do not contact',
    declined: 'Declined',
    member: 'Already a member',
    applying: 'Application in progress',
    'shared-email': 'Email is also on another person’s record',
    'contact-changed': 'Contact details changed since they agreed',
    'review-required': 'Identity or consent record needs review',
    undeliverable: 'Last email could not be delivered',
    'sent-recently': 'Invited in the last 90 days, or an invitation is waiting to go',
    'not-invited': 'Invitation was not sent',
    'too-soon': 'Less than 14 days since the invitation',
    'already-reminded': 'Already reminded',
    'newer-invitation': 'Invited again by a later campaign',
    'officer-follow-up': 'An officer is already following up'
  };
function clean(input, seen) {
  const name = typeof input?.name === 'string' ? input.name.trim().replace(/\s+/g, ' ') : '';
  if (name.length < 3 || name.length > 80)
    M.fail(400, 'Give the campaign a short name, from 3 to 80 characters.');
  return { name, filters: filters(input?.filters, seen) };
}
function filters(input, seen) {
  if (input?.membership && !AUDIENCE.includes(input.membership))
    M.fail(400, 'A campaign can only choose people who are not members.');
  const { suburb, tags, membership, activity } = Directory.clean(
    {
      suburb: input?.suburb ?? '',
      tags: input?.tags ?? [],
      membership: input?.membership ?? '',
      activity: input?.activity ?? ''
    },
    seen
  );
  return { suburb, tags, membership, activity };
}
const matched = (rows, f, today) =>
  rows.filter(
    (r) => AUDIENCE.includes(r.membership) && Directory.matches(r, { ...f, q: '' }, today)
  );
const sentMs = (send) => Date.parse(send.sentAt || send.completedAt || send.createdAt);
// Anything that left, may have left, or is about to leave counts as an invitation.
const REACHED = ['sent', 'attention', 'sending'],
  WAITING = ['pending', 'retry'];
function invitedRecently(sends, { now, except, waiting = true }) {
  return sends.some(
    (s) =>
      s.round === 'invite' &&
      s.id !== except &&
      ((REACHED.includes(s.state) && now - sentMs(s) < RULES.inviteEvery) ||
        (waiting && WAITING.includes(s.state)))
  );
}
// Why one person cannot get this campaign's reminder, or null when it is due.
function reminderReason(sends, { campaignId, now, stage, except }) {
  const own = sends.find((s) => s.campaignId === campaignId && s.round === 'invite');
  if (own?.state !== 'sent') return 'not-invited';
  if (now - sentMs(own) < RULES.reminderAfter) return 'too-soon';
  if (
    sends.some(
      (s) =>
        s.campaignId === campaignId &&
        s.round === 'reminder' &&
        s.id !== except &&
        s.state !== 'not-sent'
    )
  )
    return 'already-reminded';
  if (
    sends.some(
      (s) =>
        s.campaignId !== campaignId &&
        s.round === 'invite' &&
        [...REACHED, ...WAITING].includes(s.state) &&
        sentMs(s) > sentMs(own)
    )
  )
    return 'newer-invitation';
  return stage === 'invitation-sent' ? null : 'officer-follow-up';
}
function tally(results) {
  const leftOut = {};
  for (const r of results) if (r.reason) leftOut[r.reason] = (leftOut[r.reason] || 0) + 1;
  return {
    matched: results.length,
    leftOut,
    willReceive: results.filter((r) => !r.reason).length
  };
}
function message(profile, round, token) {
  const first = profile?.preferredName || profile?.firstName || 'friend',
    reminder = round === 'reminder';
  return {
    subject: reminder
      ? 'Reminder: you are invited to become an MWA member'
      : 'You are invited to become an MWA member',
    body: [
      `Assalamu Alaikum ${first},`,
      reminder
        ? 'We recently invited you to become a member of Muhammadi Welfare Association (MWA). This is a short reminder in case you missed it. We will not send another reminder for this invitation.'
        : 'You told us you would like to hear about becoming a member of Muhammadi Welfare Association (MWA). We would be glad to have you with us.',
      `See who can join, the fees and how to apply:\n${SITE}/membership`,
      'You apply online in My MWA. There is nothing to pay until your application is approved.',
      'If you have questions, reply to this email or write to info@muhammadiwelfare.org.au.',
      'MWA will never ask for your password, verification codes or card details by email or phone.',
      'Muhammadi Welfare Association\nKemps Creek, Sydney NSW\ninfo@muhammadiwelfare.org.au',
      `You are receiving this because you agreed to emails about MWA membership. To stop them, unsubscribe here:\n${UNSUBSCRIBE}${token}`
    ].join('\n\n')
  };
}
/**
 * Counts for each campaign. An application is credited to the latest invitation or reminder that
 * reached the person in the 180 days before they applied; each person counts once per campaign.
 * `canonical` gives the retained person for a merged record.
 */
function results({ campaigns, sends, applications, canonical = (id) => id }) {
  const rows = new Map(
    campaigns.map((c) => [
      c.id,
      {
        id: c.id,
        name: c.name,
        confirmedAt: c.confirmedAt || null,
        sent: 0,
        failed: 0,
        uncertain: 0,
        waiting: 0,
        skipped: 0,
        reminders: 0,
        unsubscribed: new Set(),
        applied: new Set(),
        admitted: new Set()
      }
    ])
  );
  const delivered = new Map();
  for (const s of sends) {
    const row = rows.get(s.campaignId);
    if (!row) continue;
    const person = canonical(s.personId);
    if (s.unsubscribedAt) row.unsubscribed.add(person);
    const good = s.state === 'sent' && !s.returned;
    if (good) {
      if (!delivered.has(person)) delivered.set(person, []);
      delivered.get(person).push(s);
    }
    if (s.round === 'reminder') {
      if (good) row.reminders++;
    } else if (good) row.sent++;
    else if (s.state === 'sent' || (s.state === 'not-sent' && s.reason === 'could-not-send'))
      row.failed++;
    else if (s.state === 'attention') row.uncertain++;
    else if (s.state === 'not-sent') row.skipped++;
    else row.waiting++;
  }
  const uncredited = { applied: new Set(), admitted: new Set() };
  for (const a of applications) {
    const at = Date.parse(a.submittedAt);
    if (!Number.isFinite(at) || !a.applicantPersonId) continue;
    const person = canonical(a.applicantPersonId),
      last = (delivered.get(person) || [])
        .filter((s) => sentMs(s) <= at && at - sentMs(s) <= RULES.credit)
        .sort((x, y) => sentMs(y) - sentMs(x))[0],
      row = last ? rows.get(last.campaignId) : uncredited;
    row.applied.add(person);
    if (a.state === 'approved') row.admitted.add(person);
  }
  const rate = (n, of) => (of ? n / of : null);
  return {
    campaigns: [...rows.values()].map((r) => ({
      ...r,
      unsubscribed: r.unsubscribed.size,
      applied: r.applied.size,
      admitted: r.admitted.size,
      unsubscribeRate: rate(r.unsubscribed.size, r.sent),
      appliedRate: rate(r.applied.size, r.sent),
      admittedRate: rate(r.admitted.size, r.sent)
    })),
    notFromCampaign: { applied: uncredited.applied.size, admitted: uncredited.admitted.size }
  };
}
module.exports = {
  RULES,
  REASONS,
  AUDIENCE,
  SITE,
  UNSUBSCRIBE,
  clean,
  filters,
  matched,
  invitedRecently,
  reminderReason,
  tally,
  message,
  results
};
