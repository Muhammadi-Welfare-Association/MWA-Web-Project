// A verified mobile, and a verified email or a deliberate "I don't have an email", before anyone offers
// to recite or volunteers (#490). Both forms use this one check. Codes come from the booking service.
//
// What these forms verify is kept on the person as `formVerified`, never as `contactVerification`:
// that one belongs to My MWA accounts and stops the office from correcting a contact.
'use strict';
const { Timestamp } = require('firebase-admin/firestore');
const R = require('./reciters-model'),
  M = require('./community-identity'),
  Names = require('./community-recording-model');
const MODULES = { reciter: 'reciterProfiles', volunteer: 'volunteerProfiles' };
const SHARED =
    'This mobile number is on more than one MWA record, so we can’t use it here yet. Please contact ' +
    'the MWA office and we will sort it out.',
  VERIFY = 'Verify your mobile number with a code first.',
  EMAIL = 'Add your email, or choose “I don’t have an email”.',
  TAKEN =
    'This email can’t be used here because it is on another MWA record. If you have a My MWA account, ' +
    'sign in to it first. Otherwise contact the MWA office, or choose “I don’t have an email”.',
  NAME =
    'This name doesn’t match our record, so we can’t add the email. Please check the spelling, contact ' +
    'the MWA office, or choose “I don’t have an email”.',
  ACCOUNT =
    'You have a My MWA account. Please sign in there to add your email, or choose “I don’t have an email”.';
const iso = () => new Date().toISOString();
const data = (snap) => (snap.exists ? { id: snap.id, ...snap.data() } : null);
const contactRef = (db, field, value) => db.doc('_communityContactIndex/' + M.hash([field, value])),
  loginRef = (db, field, value) => db.doc('_communityLoginIdentifiers/' + M.hash([field, value])),
  personRef = (db, id) => db.doc('communityPeople/' + id),
  profileRef = (db, module, phone) => db.doc(`${MODULES[module]}/${R.hash('mobile:' + phone)}`);

// ── People ──────────────────────────────────────────────────────────────────
/** Community people with exactly this contact, following merged records once. */
async function peopleBy(db, field, value) {
  const index = await contactRef(db, field, value).get(),
    ids = (index.data()?.personIds || []).filter(M.validId).slice(0, 20),
    found = new Map();
  if (!ids.length) return [];
  for (const snap of await db.getAll(...ids.map((id) => personRef(db, id)))) {
    const person = data(snap),
      kept =
        person?.mergedInto && M.validId(person.mergedInto)
          ? data(await personRef(db, person.mergedInto).get())
          : person;
    if (kept && !kept.mergedInto && Names.fullName(kept.profile)) found.set(kept.id, kept);
  }
  return [...found.values()];
}
const peopleWith = (db, phone) => peopleBy(db, 'mobile', phone);
const displayName = (person) =>
  [person.profile.firstName, person.profile.lastName].filter(Boolean).join(' ').trim();
/** The email this person has proved is theirs, or ''. An office correction made since then ends it. */
function verifiedEmail(person) {
  const recorded = M.email(person?.profile?.email) || '',
    proved = person?.formVerified?.email;
  if (recorded && person.contactVerification?.email === true) return recorded;
  return proved?.value && [proved.value, proved.instead || ''].includes(recorded)
    ? proved.value
    : '';
}
/** Whether the mobile and email on the record are proved, for the office's list. */
function verifiedContacts(person) {
  const email = M.email(person?.profile?.email) || '',
    mobile = M.mobile(person?.profile?.mobile) || '';
  return {
    email: !!email && verifiedEmail(person) === email,
    mobile:
      !!mobile &&
      (person.contactVerification?.mobile === true || person.formVerified?.mobile?.value === mobile)
  };
}
/** Everything known about one mobile: the person, or what a form kept when there is no person yet. */
async function find(db, phone) {
  const people = await peopleWith(db, phone),
    shared = people.length > 1,
    person = people.length === 1 ? people[0] : null,
    kept = (await db.getAll(...Object.keys(MODULES).map((module) => profileRef(db, module, phone))))
      .map(data)
      // A form profile proves the number only for the name that was given with it.
      .filter(
        (row) => row?.name && (!person || M.normalName(row.name) === Names.fullName(person.profile))
      ),
    profile = kept.find((row) => row.email) || kept[0] || null;
  return {
    phone,
    people,
    shared,
    person,
    profile,
    verified:
      !shared &&
      (kept.some((row) => row.verified === true) ||
        (!!person &&
          (person.contactVerification?.mobile === true ||
            person.formVerified?.mobile?.value === phone))),
    email: person
      ? verifiedEmail(person)
      : (profile?.emailVerified === true && M.email(profile.email)) || ''
  };
}

// ── Codes ───────────────────────────────────────────────────────────────────
async function proof(db, verification) {
  return require('./niaz-api').identity({ get: () => '', body: { verification } }, db, () => null);
}
async function verifiedMobile(db, verification, phone) {
  if ((await proof(db, verification)).phone !== phone)
    throw R.fault(401, 'Verify the same mobile number you entered, then submit again.');
}
/**
 * A booking proof lasts ten minutes. Someone new has a second code and the form still to fill in, so
 * theirs lasts half an hour. It still works only with the secret kept by that one page.
 */
const longer = (db, verification) =>
  db
    .doc('_bookingVerificationChallenges/' + verification.challengeId)
    .update({ expiresAt: Timestamp.fromMillis(Date.now() + 30 * 60000) });
async function provedEmail(db, verification) {
  const email = M.email((await proof(db, verification)).email);
  if (!email) throw R.fault(401, 'Verify your email with a code first.');
  return email;
}

// ── Records ─────────────────────────────────────────────────────────────────
function audit(tx, db, action, personId, details = {}) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action: 'membership.' + action,
    userId: null,
    personId,
    timestamp: iso(),
    ...details
  });
}
async function markMobile(db, person, phone) {
  if (person.formVerified?.mobile?.value === phone) return;
  await db.runTransaction(async (tx) => {
    const ref = personRef(db, person.id),
      now = data(await tx.get(ref));
    if (!now || now.mergedInto || M.mobile(now.profile?.mobile) !== phone) return;
    tx.update(ref, { 'formVerified.mobile': { value: phone, at: iso() } });
    audit(tx, db, 'form_mobile_verified', person.id);
  });
}
/** Puts a number that several records hold on the office's review list, once. */
async function reportShared(db, module, phone, people) {
  const id = 'shared-' + R.hash('mobile:' + phone),
    source = db.doc(`${MODULES[module]}/${id}`),
    item = db.doc('_communityReviewQueue/' + Names.sourceKey(module, id)),
    cfg = Names.SOURCES[module];
  await db.runTransaction(async (tx) => {
    const old = (await tx.get(item)).data(),
      stamp = iso();
    if (old?.status === 'open') return;
    // No name: this profile only gives the review list something to point to.
    tx.set(source, { shared: true, mobile: phone, createdAt: stamp });
    tx.set(item, {
      kind: module,
      sourceId: id,
      module: cfg.module,
      grants: cfg.grants,
      reason: 'shared-contact',
      status: 'open',
      contact: { name: '', email: '', mobile: phone, suburb: '' },
      topic: null,
      sourceDate: stamp,
      candidates: people.map((person) => person.id).sort(),
      personId: null,
      suggestion: null,
      revision: (old?.revision || 0) + 1,
      createdAt: stamp,
      updatedAt: stamp
    });
    audit(tx, db, 'community_review_queued', null, {
      sourceType: module,
      reason: 'shared-contact'
    });
  });
}
/** Reads who else holds a contact. Merged records that now lead to `personId` do not count. */
async function heldByOthers(db, tx, field, value, personId) {
  const [bucket, login] = [
    await tx.get(contactRef(db, field, value)),
    await tx.get(loginRef(db, field, value))
  ];
  if (login.exists && login.data().personId !== personId) return true;
  for (const id of bucket.data()?.personIds || []) {
    if (id === personId || !M.validId(id)) continue;
    const other = (await tx.get(personRef(db, id))).data();
    if (other && other.mergedInto !== personId) return true;
  }
  return false;
}
async function hasAccount(db, tx, personId) {
  const [owner, links] = [
    await tx.get(db.doc('_communityPersonAccounts/' + personId)),
    await tx.get(db.collection('_communityAccountLinks').where('personId', '==', personId).limit(1))
  ];
  return owner.exists || links.size > 0;
}
/**
 * Saves a proved email for a person whose mobile was proved on the same visit. A missing email is
 * filled in. A different one is left for the office to change. Either needs the person's own name,
 * because a phone company can give an old number to somebody else.
 */
async function saveEmail(db, module, person, email, name) {
  const outcome = await db.runTransaction(async (tx) => {
    const ref = personRef(db, person.id),
      now = data(await tx.get(ref));
    if (!now || now.mergedInto) return { fault: [409, 'Your record changed. Please try again.'] };
    const recorded = M.email(now.profile?.email) || '',
      state = db.doc('_communityState/identity'),
      stamp = iso();
    if (recorded !== email) {
      if (await hasAccount(db, tx, person.id)) return { fault: [409, ACCOUNT] };
      if (await heldByOthers(db, tx, 'email', email, person.id)) return { fault: [409, TAKEN] };
      if (!name) return { needName: true };
      if (M.normalName(name) !== Names.fullName(now.profile)) return { fault: [409, NAME] };
    }
    // An officer's own email also signs in to the admin pages, so it is not written to a record.
    const officer = (await tx.get(db.doc('adminAllowlist/' + email))).exists,
      fill = !recorded && !officer,
      generation = fill ? (await tx.get(state)).data()?.generation || 0 : 0,
      queueId = Names.sourceKey(module, 'contact-' + person.id),
      item = db.doc('_communityReviewQueue/' + queueId),
      suggest = !!recorded && recorded !== email && !officer,
      old = suggest ? (await tx.get(item)).data() : null;
    tx.update(ref, {
      'formVerified.email': {
        value: email,
        at: stamp,
        ...(recorded === email || fill ? {} : { instead: recorded })
      },
      ...(fill
        ? { 'profile.email': email, revision: (now.revision || 0) + 1, updatedAt: stamp }
        : {})
    });
    if (fill) {
      tx.set(contactRef(db, 'email', email), { personIds: [person.id] });
      tx.set(state, { generation: generation + 1 });
    }
    if (suggest)
      tx.set(item, {
        kind: module,
        sourceId: 'contact-' + person.id,
        module: Names.SOURCES[module].module,
        grants: Names.SOURCES[module].grants,
        reason: 'new-contact',
        status: 'open',
        contact: {
          name: displayName(now),
          email,
          mobile: M.mobile(now.profile.mobile) || '',
          suburb: ''
        },
        topic: null,
        sourceDate: stamp,
        candidates: [],
        personId: person.id,
        suggestion: { email },
        revision: (old?.revision || 0) + 1,
        createdAt: stamp,
        updatedAt: stamp
      });
    audit(tx, db, 'form_email_verified', person.id, { recorded: fill });
    return { email };
  });
  if (outcome.fault) throw R.fault(...outcome.fault);
  return outcome;
}
/** The one person already known by this proved email, when only their mobile is missing. */
async function byEmail(db, email, name) {
  const people = await peopleBy(db, 'email', email),
    login = await loginRef(db, 'email', email).get();
  if (!people.length && !login.exists) return null;
  const [person] = people;
  if (
    people.length === 1 &&
    !login.exists &&
    !M.mobile(person.profile.mobile) &&
    (!name || M.normalName(name) === Names.fullName(person.profile))
  )
    return person;
  throw R.fault(409, TAKEN);
}
/** Completes a record that had only an email. False if anything about it changed meanwhile. */
async function saveMobile(db, person, phone, email, name) {
  return db.runTransaction(async (tx) => {
    const ref = personRef(db, person.id),
      now = data(await tx.get(ref));
    if (
      !now ||
      now.mergedInto ||
      M.mobile(now.profile?.mobile) ||
      M.email(now.profile?.email) !== email ||
      M.normalName(name) !== Names.fullName(now.profile) ||
      (await hasAccount(db, tx, person.id)) ||
      (await heldByOthers(db, tx, 'mobile', phone, person.id))
    )
      return false;
    const state = db.doc('_communityState/identity'),
      generation = (await tx.get(state)).data()?.generation || 0,
      stamp = iso();
    tx.update(ref, {
      'profile.mobile': phone,
      formVerified: { mobile: { value: phone, at: stamp }, email: { value: email, at: stamp } },
      revision: (now.revision || 0) + 1,
      updatedAt: stamp
    });
    tx.set(contactRef(db, 'mobile', phone), { personIds: [person.id] });
    tx.set(state, { generation: generation + 1 });
    audit(tx, db, 'form_mobile_added', person.id);
    return true;
  });
}

// ── What the forms call ─────────────────────────────────────────────────────
/** Before a code: only whether one is needed. A number already verified also says if an email is. */
async function lookup(db, input) {
  const found = await find(db, R.mobile(input.mobile));
  return found.verified
    ? { mobile: found.phone, verified: true, email: !!found.email }
    : { mobile: found.phone, verified: false };
}
const hint = (email) => (email ? email[0] + '•••@' + email.split('@')[1] : '');
/** After the mobile code: what is still missing. Only now is anything said about the record. */
async function details(db, input, module) {
  const phone = R.mobile(input.mobile);
  await verifiedMobile(db, input.verification, phone);
  const found = await find(db, phone);
  if (found.shared) {
    await reportShared(db, module, phone, found.people);
    throw R.fault(409, SHARED);
  }
  const isNew = !found.person && !found.profile;
  if (found.person) await markMobile(db, found.person, phone);
  if (isNew) await longer(db, input.verification);
  return {
    mobile: phone,
    verified: true,
    isNew,
    email: !!found.email,
    hint: found.email ? '' : hint(M.email((found.person?.profile || found.profile)?.email))
  };
}
/** After the email code. Someone new is saved only when they send the form, with their name. */
async function email(db, input, module) {
  const phone = R.mobile(input.mobile);
  await verifiedMobile(db, input.verification, phone);
  const address = await provedEmail(db, input.emailVerification),
    name = R.text(input.name || '', 'your full name', 160),
    found = await find(db, phone);
  if (found.shared) throw R.fault(409, SHARED);
  if (found.person) {
    await markMobile(db, found.person, phone);
    const saved = await saveEmail(db, module, found.person, address, name);
    return saved.needName ? { needName: true } : { saved: true };
  }
  if (!found.profile) {
    await byEmail(db, address, '');
    await longer(db, input.emailVerification);
    return { saved: false };
  }
  // Known only from a form, such as an under-18 volunteer.
  if (M.email(found.profile.email) !== address) {
    if ((await peopleBy(db, 'email', address)).length) throw R.fault(409, TAKEN);
    if (!name) return { needName: true };
    if (M.normalName(name) !== M.normalName(found.profile.name)) throw R.fault(409, NAME);
  }
  await keepProfile(db, phone, address);
  return { saved: true };
}
async function keepProfile(db, phone, address) {
  const refs = Object.keys(MODULES).map((module) => profileRef(db, module, phone));
  for (const snap of await db.getAll(...refs))
    if (snap.data()?.name) await snap.ref.update({ email: address, emailVerified: true });
}
/**
 * Runs when a form is sent, so nothing depends on what the page checked. Returns who is sending it:
 * { phone, person, profile, email, noEmail, names? }. `names` is set for someone new, whose record is
 * made by `add` once the rest of the form is known to be right.
 */
async function ready(db, input, account, module) {
  if (account && !account.mobile)
    throw R.fault(409, 'Add your mobile number in My MWA first, then come back to this page.');
  const phone = account ? account.mobile : R.mobile(input.mobile),
    found = await find(db, phone);
  let proved = false;
  if (!account && input.verification) {
    await verifiedMobile(db, input.verification, phone);
    proved = true;
  }
  if (found.shared) {
    // Said only to someone who has shown that the number is theirs.
    if (!proved && !account) throw R.fault(401, VERIFY);
    await reportShared(db, module, phone, found.people);
    throw R.fault(409, SHARED);
  }
  if (!found.verified && !proved) throw R.fault(401, VERIFY);
  const isNew = !found.person && !found.profile;
  let address = found.email,
    names = null;
  if (isNew) {
    names = {
      first: R.text(input.firstName || '', 'your first name', 80, true),
      last: R.text(input.lastName || '', 'your last name', 80, true)
    };
    if (input.emailVerification) address = await provedEmail(db, input.emailVerification);
  }
  if (!address && input.noEmail !== true) throw R.fault(400, EMAIL);
  if (proved && found.person) await markMobile(db, found.person, phone);
  return {
    phone,
    people: found.people,
    person: found.person,
    profile: found.profile,
    names,
    email: address,
    noEmail: !address
  };
}
/**
 * Keeps someone new, then adds them to the Community Database, or completes the record that already
 * has their email. An under-18 stays in this module alone (`only`).
 */
async function add(db, module, who, { only = false } = {}) {
  const { phone, names } = who,
    ref = profileRef(db, module, phone);
  let profile = who.profile;
  if (names) {
    const name = names.first + ' ' + names.last,
      known = who.email ? await byEmail(db, who.email, only ? '' : name) : null;
    // A child cannot use an email that is on somebody's record, such as a parent's.
    if (known && only) throw R.fault(409, TAKEN);
    profile = {
      name,
      mobile: phone,
      email: who.email,
      emailVerified: !!who.email,
      verified: true,
      createdAt: iso()
    };
    await ref.set(profile);
    if (known && !(await saveMobile(db, known, phone, who.email, name))) throw R.fault(409, TAKEN);
  }
  if (only) return { name: profile.name, person: null };
  // Known from the other form: this module needs its own source record to be listed under.
  if (!names && !(await ref.get()).exists) {
    const { id: _, ...copy } = profile;
    await ref.set(copy);
  }
  try {
    await require('./community-recording').record(db, module, ref.id, { enabled: true });
  } catch (error) {
    // What they sent still counts. The next time this number is used, it is tried again.
    console.error('A new person could not be added to the Community Database.', error);
  }
  const [person] = await peopleWith(db, phone);
  if (person) {
    await markMobile(db, person, phone);
    if (who.email && !verifiedEmail(person))
      await saveEmail(db, module, person, who.email, profile.name).catch((error) => {
        if (!error.status) throw error;
      });
  }
  return { name: profile.name, person: person || null };
}
/** A My MWA account on this device: whether its mobile and email are verified. */
async function member(db, account) {
  if (!account.mobile) return { name: account.name, mobile: '', verified: false, email: false };
  const found = await find(db, account.mobile);
  return {
    name: account.name,
    mobile: account.mobile,
    verified: found.verified && found.person?.id === account.personId,
    email: !!found.email
  };
}
/** What a sign-up keeps about email: an address only when the record does not already have it. */
const mailFields = (who, person) => ({
  noEmail: who.noEmail,
  email: who.email && who.email !== M.email(person?.profile?.email) ? who.email : ''
});
/** For someone who said they have no email, only one they have verified since then is used. */
const laterEmail = async (db, personId) =>
  personId ? verifiedEmail(data(await personRef(db, personId).get())) : '';

module.exports = {
  SHARED,
  peopleWith,
  displayName,
  verifiedEmail,
  verifiedContacts,
  find,
  lookup,
  details,
  email,
  ready,
  add,
  member,
  mailFields,
  laterEmail
};
