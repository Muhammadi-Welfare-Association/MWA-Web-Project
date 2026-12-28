// A person's own activity in My MWA (#294). A record is shown only while the name on it matches
// their profile and its email or mobile is one they have verified in My MWA. This is checked
// against the original record every time; anything else is left out.
'use strict';
const M = require('./community-identity'),
  Own = require('./my-mwa-history'),
  R = require('./community-recording-model'),
  Recording = require('./community-recording'),
  Source = require('./community-source-review');
const LIMIT = 200,
  LABELS = {
    'niaz-sponsor': 'Niaz sponsorship',
    'niaz-eoi': 'Niaz application',
    'registration-response': 'Registration form',
    'event-contact': 'Venue booking request',
    'sandbox-donation': 'Test donation'
  },
  // These records can also be linked by an officer, so their contact is read without the rules
  // that decide whether one is recorded automatically.
  DIRECT = ['niaz-sponsor', 'event-contact', 'sandbox-donation'];
const title = (value) =>
  typeof value === 'string' && value.trim() && value.length <= 160 && !M.hasControl(value)
    ? value.trim()
    : '';
function date(value) {
  const at = value?.toDate ? value.toDate() : new Date(value || NaN);
  return Number.isFinite(at.getTime())
    ? require('./membership-fees-model').sydneyDate(at.getTime())
    : null;
}
/** The original record and the contact on it, or null when it can no longer be relied on. */
async function original(db, reader, link) {
  const { sourceType: kind, sourceId } = link,
    config = typeof kind === 'string' && Object.hasOwn(Source.kinds, kind) && Source.kinds[kind];
  if (!config || link.module !== config.module || link.role !== config.role) return null;
  if (!M.validId(sourceId)) return null;
  if (kind === 'sandbox-donation') {
    const source = (await reader.get(db.doc(config.collection + '/' + sourceId))).data();
    return source ? { source, info: Source.sourceContact(kind, source) } : null;
  }
  const { source, info } = await Recording.readSource(db, reader, kind, sourceId);
  if (!source) return null;
  return { source, info: DIRECT.includes(kind) ? Source.sourceContact(kind, source) : info };
}
async function row(db, reader, doc, own) {
  const link = doc.data(),
    kind = link.sourceType;
  if (link.personId !== own.personId || link.status !== 'reviewed') return null;
  // Reciters see only events they are approved for, never a bare offer (#453, #455).
  // Volunteers see their own jobs under Volunteering instead (#473).
  if (kind === 'reciter' || kind === 'volunteer') return null;
  let found;
  try {
    found = await original(db, reader, link);
  } catch (error) {
    if ([400, 404, 409].includes(error.status)) return null;
    throw error;
  }
  const info = found?.info;
  if (
    !info?.name ||
    M.normalName(info.name) !== own.name ||
    !((info.email && info.email === own.email) || (info.mobile && info.mobile === own.mobile))
  )
    return null;
  const { source } = found;
  let label = LABELS[kind],
    name = '';
  if (!label) {
    const topic = title(source.topic);
    label = !topic || /enquiry$/i.test(topic) ? topic || 'Enquiry' : topic + ' enquiry';
  }
  if (kind === 'event-contact') name = title(source.title);
  if (kind === 'registration-response') {
    const { formId } = R.splitResponse(link.sourceId);
    name = title((await reader.get(db.doc('registrationForms/' + formId))).data()?.title);
  }
  return { id: doc.id, kind, label, title: name, date: date(source.createdAt) };
}
async function list(
  db,
  who,
  v = {},
  { enabled = process.env.MWA_MEMBERSHIP_OWN_ACTIVITY_ENABLED === 'true', now = Date.now() } = {}
) {
  if (!enabled) M.fail(503, 'Own activity history is not enabled.');
  if (v.accountUid !== who?.uid) M.fail(409, 'Your session changed. Sign in again.');
  return db.runTransaction(async (tx) => {
    const { personId } = await Own.context(db, tx, who),
      account = (await tx.get(db.doc('_communityAccountLinks/' + who.uid))).data(),
      person = (await tx.get(db.doc('communityPeople/' + personId))).data(),
      own = {
        personId,
        name: R.fullName(person.profile),
        email: M.email(account.verifiedContacts?.email),
        mobile: M.mobile(account.verifiedContacts?.mobile)
      },
      found = await tx.get(
        db
          .collection('_communitySourceLinks')
          .where('personId', '==', personId)
          .orderBy('__name__')
          .limit(LIMIT + 1)
      ),
      links = own.name ? found.docs.slice(0, LIMIT) : [],
      reader = Recording.txReader(tx),
      items = [];
    for (let i = 0; i < links.length; i += 20)
      items.push(
        ...(
          await Promise.all(links.slice(i, i + 20).map((doc) => row(db, reader, doc, own)))
        ).filter(Boolean)
      );
    items.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.id.localeCompare(b.id));
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.own_activity_viewed',
      userId: who.uid,
      personId,
      count: items.length,
      timestamp: new Date(now).toISOString()
    });
    return {
      accountUid: who.uid,
      items,
      // Only for an unusually long history, so nobody reads this list as complete.
      incomplete: found.size > LIMIT,
      checkedAt: new Date(now).toISOString()
    };
  });
}
module.exports = { list };
