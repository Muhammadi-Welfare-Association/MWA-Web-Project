'use strict';
// #458: before go-live the Super Admin can clear test records. A record leaves its module at once,
// with everything that belongs to it, and waits in a bin for 30 days. Nothing here guesses what is
// a test: each record is chosen by a person, and anything tied to real money is refused.
const { createHash } = require('node:crypto');
const { isOwner } = require('./adminAccess');
const { resolveAdmin } = require('./moduleAccess');
const Identity = require('./community-identity');
const Recording = require('./community-recording-model');
const BIN = '_testDataBin',
  STATE = '_testDataState/goLive',
  DAYS = 30,
  MAX_DOCS = 300,
  MAX_PICK = 20,
  MAX_LIST = 500;
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const hash = (value) => createHash('sha256').update(value).digest('hex');
const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const clean = (value, max) =>
  typeof value === 'string' ? value.normalize('NFKC').trim().slice(0, max) : '';
/** Milliseconds from any of the ways the modules keep a time, or null. */
function time(value) {
  if (value == null) return null;
  const ms =
    typeof value.toMillis === 'function'
      ? value.toMillis()
      : typeof value === 'number'
        ? value
        : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}
const iso = (value) => {
  const ms = time(value);
  return ms == null ? '' : new Date(ms).toISOString();
};
// Sandbox donations are linked to people by hand only, so the recording model does not list them.
const linkKey = (kind, id) =>
  kind === 'sandbox-donation' ? Identity.hash([kind, id, 'payer']) : Recording.linkKey(kind, id);
const enquiryJobs = (db, id) => [
  db.collection('enquiryOutbox').where('threadId', '==', id),
  db.collection('_enquiryMailThreads').where('threadId', '==', id),
  db.collection('_enquiryMailMessages').where('threadId', '==', id)
];
/**
 * Each module: `ref` finds a record, `describe` is what the list shows, `related` is what goes
 * with it, and `blockers` are the reasons it cannot go yet.
 */
const MODULES = {
  responses: {
    name: 'Form responses',
    ref(db, id) {
      const at = typeof id === 'string' ? id.indexOf('__') : -1,
        formId = id.slice(0, at),
        responseId = id.slice(at + 2);
      if (at < 1 || !validId(formId) || !validId(responseId)) fail(400, 'Choose a valid record.');
      return db.doc(`registrationForms/${formId}/responses/${responseId}`);
    },
    kinds: ['registration-response'],
    async list(db, { from, to }) {
      const { responseName } = await import('./registration-response-model.mjs'),
        forms = await db.collection('registrationForms').get(),
        rows = [];
      for (const form of forms.docs) {
        if (form.data().competitionId) continue;
        let query = form.ref.collection('responses').orderBy('createdAt', 'desc');
        if (from) query = query.where('createdAt', '>=', from);
        if (to) query = query.where('createdAt', '<', to);
        for (const doc of (await query.limit(MAX_LIST + 1).get()).docs)
          rows.push(this.describe(form.id + '__' + doc.id, doc.data(), responseName));
      }
      return rows;
    },
    describe: (id, data, responseName) => ({
      id,
      name: responseName ? responseName(data) : '',
      detail: data.formTitle || 'Form',
      reference: data.reference || '',
      date: iso(data.createdAt),
      ...(data.family?.children > 1
        ? { group: data.family.reference, groupName: 'the same family' }
        : {})
    }),
    async related(db, get, ref) {
      const [, formId, , responseId] = ref.path.split('/'),
        link = await get(db.doc('_respondentLinks/' + hash(formId + ':' + responseId)));
      return link.exists ? [link] : [];
    },
    blockers: (data, related) => [
      ...(data.competitionId ? ['It belongs to a competition.'] : []),
      ...(related.some((snap) => snap.data().status === 'linked')
        ? ['It is linked to a person in Respondent review. Remove that link first.']
        : [])
    ],
    files: (data) =>
      Object.values(data.attachments || {})
        .map((file) => file?.key)
        .filter((key) => typeof key === 'string' && key.startsWith('registration-attachments/')),
    // Its creation is what sends the response email, so the copy that comes back says so.
    restore: (data) => ({ ...data, restoredAt: new Date().toISOString() })
  },
  enquiries: {
    name: 'Enquiries',
    collection: 'enquiries',
    order: 'createdAt',
    kinds: ['enquiry', 'education-enquiry'],
    describe: (id, data) => ({
      id,
      name: data.name || data.email || '',
      detail: [data.topicLabel || data.topic, data.subject].filter(Boolean).join(' · '),
      reference: data.reference || '',
      date: iso(data.createdAt)
    }),
    async related(db, get, ref) {
      const found = [];
      for (const query of [
        ref.collection('messages'),
        ref.collection('readers'),
        ...enquiryJobs(db, ref.id)
      ])
        found.push(...(await get(query.limit(MAX_DOCS + 1))).docs);
      return found;
    },
    blockers: (data, related) =>
      related.some((snap) => snap.data().status === 'sending')
        ? ['An email for it is being sent. Try again in a few minutes.']
        : []
  },
  bookings: {
    name: 'Bookings',
    collection: 'events',
    order: 'startAt',
    kinds: ['event-contact'],
    describe: (id, data) => ({
      id,
      name: data.title || 'Booking',
      detail: [data.contactName || data.requesterName, data.venueName, data.status]
        .filter(Boolean)
        .join(' · '),
      reference: '',
      date: iso(data.startAt),
      ...(data.seriesId ? { group: data.seriesId, groupName: 'the same series' } : {})
    }),
    async related(db, get, ref) {
      const found = [
        await get(db.doc('_bookingSubmissionJobs/' + ref.id)),
        await get(db.doc('niazEventCoverage/' + ref.id)),
        await get(db.doc('niazAnnualCarryover/' + ref.id))
      ].filter((snap) => snap.exists);
      const keys = await get(
        db.collection('_bookingSubmissionKeys').where('eventId', '==', ref.id).limit(20)
      );
      return [...found, ...keys.docs];
    },
    async links(db, get, ref) {
      const { expensesCollection } = require('./expensesNamespace'),
        checks = [
          [
            db.collection('niazSponsorships').where('eventId', '==', ref.id),
            'It has Niaz assignments. Delete those first.'
          ],
          [
            db.collection('niazEOIs').where('eventIds', 'array-contains', ref.id),
            'It has Niaz offers. Delete those first.'
          ],
          [
            db.collection('reciterEOIs').where('eventId', '==', ref.id),
            'Reciters are connected to it, so it is kept for now.'
          ],
          [
            db.collection('volunteerCalls').where('eventIds', 'array-contains', ref.id),
            'A volunteer call is connected to it, so it is kept for now.'
          ],
          [
            db.collection('_stripeSandboxDonations').where('niaz.eventId', '==', ref.id),
            'It has sandbox donations. Delete those first.'
          ],
          [
            db.collection('registrationForms').where('eventId', '==', ref.id),
            'A form in Form Builder is connected to it. Change that form first.'
          ],
          [
            db.collection(expensesCollection('expenses')).where('eventId', '==', ref.id),
            'An expense claim is linked to it.'
          ],
          [
            db.collection(expensesCollection('purchaseRequests')).where('eventId', '==', ref.id),
            'A purchase request is linked to it.'
          ]
        ],
        found = [];
      for (const [query, message] of checks)
        if (!(await get(query.limit(1))).empty) found.push(message);
      return found;
    },
    blockers: (data) => [
      ...(data.mergeLock ? ['It is being combined with another booking.'] : []),
      ...(data.mergedFrom?.length ? ['It is a combined programme. Cancel it instead.'] : []),
      ...(data.expenses?.length ? ['It has expenses recorded on it.'] : [])
    ]
  },
  'niaz-sponsors': {
    name: 'Niaz sponsors, with their offers and assignments',
    collection: 'niazSponsors',
    order: 'createdAt',
    kinds: ['niaz-sponsor'],
    describe: (id, data) => ({
      id,
      name: data.name || '',
      detail: data.active === false ? 'Archived sponsor' : 'Sponsor',
      reference: '',
      date: iso(data.createdAt)
    }),
    async related(db, get, ref) {
      const found = [];
      for (const name of [
        'niazEOIs',
        'niazSponsorships',
        'niazProgrammeSeries',
        '_niazContacts',
        '_niazOutbox'
      ])
        found.push(
          ...(
            await get(
              db
                .collection(name)
                .where('sponsorId', '==', ref.id)
                .limit(MAX_DOCS + 1)
            )
          ).docs
        );
      const have = new Set(found.map((snap) => snap.ref.path));
      for (const eoi of found.filter((snap) => snap.ref.path.startsWith('niazEOIs/')))
        for (const job of (
          await get(db.collection('_niazOutbox').where('eoiId', '==', eoi.id).limit(50))
        ).docs)
          if (!have.has(job.ref.path)) {
            have.add(job.ref.path);
            found.push(job);
          }
      return found;
    }
  },
  'niaz-offers': {
    name: 'Niaz offers',
    collection: 'niazEOIs',
    order: 'createdAt',
    kinds: ['niaz-eoi'],
    describe: (id, data) => ({
      id,
      name: data.applicantName || '',
      detail: `Offer for ${data.eventIds?.length || 0} programme(s) · ${data.status || ''}`,
      reference: '',
      date: iso(data.createdAt)
    }),
    related: async (db, get, ref) =>
      (
        await get(
          db
            .collection('_niazOutbox')
            .where('eoiId', '==', ref.id)
            .limit(MAX_DOCS + 1)
        )
      ).docs
  },
  'niaz-assignments': {
    name: 'Niaz assignments',
    collection: 'niazSponsorships',
    order: 'createdAt',
    kinds: [],
    describe: (id, data) => ({
      id,
      name: '',
      detail: [data.role, data.type?.replace('_', ' '), data.status].filter(Boolean).join(' · '),
      reference: '',
      date: iso(data.createdAt),
      sponsorId: data.sponsorId,
      eventId: data.eventId
    }),
    related: async (db, get, ref) =>
      (
        await get(
          db
            .collection('_niazOutbox')
            .where('assignmentId', '==', ref.id)
            .limit(MAX_DOCS + 1)
        )
      ).docs
  },
  donations: {
    name: 'Sandbox donations (pretend payments)',
    collection: '_stripeSandboxDonations',
    order: 'createdAt',
    kinds: ['sandbox-donation'],
    describe: (id, data) => ({
      id,
      name: data.name || data.email || '',
      detail: [
        data.fund,
        Number.isFinite(data.amount) ? '$' + (data.amount / 100).toFixed(2) : '',
        data.status
      ]
        .filter(Boolean)
        .join(' · '),
      reference: require('./donation-records').reference(id),
      date: iso(data.createdAt)
    }),
    async related(db, get, ref) {
      const found = [];
      for (const path of [
        '_niazSandboxLedger/' + require('./niaz-model').hash(ref.id),
        '_stripeSandboxMail/confirmation_' + ref.id,
        '_stripeSandboxMail/cancel_' + ref.id
      ]) {
        const snap = await get(db.doc(path));
        if (snap.exists) found.push(snap);
      }
      return found;
    },
    blockers: (data) => [
      ...(data.livemode === true || data.sandbox === false
        ? ['It is a real payment and must be kept.']
        : []),
      ...(data.scheduleId && !['canceled', 'completed', 'aborted'].includes(data.recurringStatus)
        ? ['It is a repeating donation that is still running. Cancel it first.']
        : [])
    ]
  }
};
const moduleFor = (id) =>
  Object.hasOwn(MODULES, id) ? MODULES[id] : fail(400, 'Choose a module from the list.');
function refFor(db, module, id) {
  if (module.ref) return module.ref(db, id);
  if (!validId(id)) fail(400, 'Choose a valid record.');
  return db.doc(module.collection + '/' + id);
}
/** Reads a record and everything that goes with it, through a transaction or directly. */
async function gather(db, get, moduleId, id) {
  const module = moduleFor(moduleId),
    ref = refFor(db, module, id),
    root = await get(ref);
  if (!root.exists) fail(404, 'This record is no longer there. Refresh the list.');
  const data = root.data(),
    related = await module.related(db, get, ref, data);
  for (const kind of module.kinds)
    for (const path of [
      '_communityRecording/' + Recording.sourceKey(kind, id),
      '_communityReviewQueue/' + Recording.sourceKey(kind, id),
      '_communitySourceLinks/' + linkKey(kind, id)
    ]) {
      const snap = await get(db.doc(path));
      if (snap.exists) related.push(snap);
    }
  const liveAt = time((await get(db.doc(STATE))).data()?.liveAt),
    blockers = [
      ...(module.blockers?.(data, related) || []),
      ...((await module.links?.(db, get, ref)) || [])
    ];
  if (related.length > MAX_DOCS) blockers.push('It has too many linked records for this page.');
  if (liveAt != null) {
    const received = time(data.createdAt);
    if (received == null || received >= liveAt)
      blockers.push('It was received after go-live, so it is kept.');
    else if (related.some((snap) => time(snap.data().createdAt) >= liveAt))
      blockers.push('Something linked to it was received after go-live, so it is kept.');
  }
  const docs = [root, ...related];
  return {
    module,
    root,
    docs,
    blockers,
    files: module.files?.(data) || [],
    digest: hash(
      docs
        .map((s) => `${s.ref.path}@${s.updateTime?.seconds}:${s.updateTime?.nanoseconds}`)
        .sort()
        .join('\n')
    )
  };
}
const LABELS = {
  messages: 'message',
  niazEOIs: 'Niaz offer',
  niazSponsorships: 'Niaz assignment',
  niazProgrammeSeries: 'permanent Niaz commitment',
  _communityReviewQueue: 'entry waiting for people review',
  _communitySourceLinks: 'link to a person'
};
function included(docs, files) {
  const counts = new Map();
  for (const snap of docs.slice(1)) {
    const name = LABELS[snap.ref.path.split('/').at(-2)];
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  if (files.length) counts.set('uploaded file', files.length);
  return [...counts].map(([name, count]) => ({ name, count }));
}
async function described(db, moduleId, id, data) {
  const module = moduleFor(moduleId),
    names =
      moduleId === 'responses'
        ? (await import('./registration-response-model.mjs')).responseName
        : undefined,
    row = module.describe(id, data, names);
  if (row.sponsorId || row.eventId) {
    const [sponsor, event] = await Promise.all([
      validId(row.sponsorId) ? db.doc('niazSponsors/' + row.sponsorId).get() : null,
      validId(row.eventId) ? db.doc('events/' + row.eventId).get() : null
    ]);
    row.name = sponsor?.data()?.name || 'Sponsor no longer there';
    row.detail = [event?.data()?.title || 'Programme no longer there', row.detail].join(' · ');
    delete row.sponsorId;
    delete row.eventId;
  }
  return row;
}
const plainGet = (refOrQuery) => refOrQuery.get();
function day(value, name) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(400, `Choose a valid ${name} date.`);
  return require('./donation-records').midnight(value);
}
async function records(db, input) {
  const moduleId = input.module,
    module = moduleFor(moduleId),
    fromMs = day(input.from, 'first'),
    lastMs = day(input.to, 'last'),
    // The day after, worked out from noon so a change of daylight saving cannot skip it.
    toMs =
      lastMs == null
        ? null
        : day(new Date(Date.parse(input.to + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10)),
    search = clean(input.search, 100).toLowerCase();
  let rows;
  if (module.list)
    rows = await module.list(db, {
      from: fromMs == null ? null : new Date(fromMs).toISOString(),
      to: toMs == null ? null : new Date(toMs).toISOString()
    });
  else {
    const at = (ms) => (moduleId === 'donations' ? ms : new Date(ms).toISOString());
    let query = db.collection(module.collection).orderBy(module.order, 'desc');
    if (fromMs != null) query = query.where(module.order, '>=', at(fromMs));
    if (toMs != null) query = query.where(module.order, '<', at(toMs));
    const docs = (await query.limit(MAX_LIST + 1).get()).docs;
    rows = [];
    for (let i = 0; i < docs.length; i += 25)
      rows.push(
        ...(await Promise.all(
          docs.slice(i, i + 25).map((doc) => described(db, moduleId, doc.id, doc.data()))
        ))
      );
  }
  rows.sort((a, b) => b.date.localeCompare(a.date));
  const found = search
    ? rows.filter((row) =>
        [row.name, row.detail, row.reference, row.group]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(search)
      )
    : rows;
  return {
    items: found.slice(0, MAX_LIST),
    more: rows.length > MAX_LIST
  };
}
function picked(input) {
  moduleFor(input?.module);
  if (
    !Array.isArray(input.ids) ||
    !input.ids.length ||
    input.ids.length > MAX_PICK ||
    new Set(input.ids).size !== input.ids.length
  )
    fail(400, `Choose between 1 and ${MAX_PICK} records.`);
  return input.ids;
}
async function preview(db, input) {
  const items = [];
  for (const id of picked(input)) {
    const plan = await gather(db, plainGet, input.module, id);
    items.push({
      ...(await described(db, input.module, id, plan.root.data())),
      includes: included(plan.docs, plan.files),
      blockers: plan.blockers,
      digest: plan.digest
    });
  }
  return { items };
}
function audit(db, tx, actor, action, details) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'test-data',
    entityType: 'test-data',
    action,
    userId: actor.uid,
    userEmail: actor.email,
    timestamp: new Date().toISOString(),
    ...details
  });
}
/** Bookings that clash remember each other, so both sides change together. */
async function neighbours(db, tx, event) {
  const ids = (event.conflictWith || []).filter(validId).slice(0, 100),
    found = [];
  for (const id of ids) {
    const snap = await tx.get(db.doc('events/' + id));
    if (snap.exists) found.push(snap);
  }
  return found;
}
function relink(tx, snaps, id, add) {
  for (const snap of snaps) {
    const others = (snap.data().conflictWith || []).filter((other) => other !== id),
      conflictWith = add ? [...others, id].sort() : others;
    tx.update(snap.ref, { conflictWith, hasConflict: conflictWith.length > 0 });
  }
}
async function remove(db, actor, input, now = Date.now()) {
  const ids = picked(input),
    reason = clean(input.reason, 200);
  if (input.confirm !== 'DELETE') fail(400, 'Type DELETE to confirm.');
  if (reason.length < 3) fail(400, 'Write a short reason.');
  const results = [];
  for (const id of ids)
    try {
      const row = await described(
        db,
        input.module,
        id,
        (await refFor(db, moduleFor(input.module), id).get()).data() || {}
      );
      await db.runTransaction(async (tx) => {
        const plan = await gather(db, (ref) => tx.get(ref), input.module, id);
        if (plan.blockers.length) fail(409, plan.blockers[0]);
        if (plan.digest !== input.digests?.[id])
          fail(409, 'This record changed after you checked it. Check it again.');
        const association = await sandboxAssociation(db, tx, plan),
          linked = input.module === 'bookings' ? await neighbours(db, tx, plan.root.data()) : [],
          bin = db.collection(BIN).doc();
        tx.create(bin, {
          module: input.module,
          recordId: id,
          name: row.name,
          detail: row.detail,
          reference: row.reference,
          group: row.group || '',
          includes: included(plan.docs, plan.files),
          files: plan.files,
          reason,
          count: plan.docs.length,
          deletedAt: new Date(now).toISOString(),
          deletedBy: actor.email,
          purgeAt: new Date(now + DAYS * 86400000).toISOString()
        });
        plan.docs.forEach((snap, index) => {
          tx.create(bin.collection('items').doc(String(index).padStart(4, '0')), {
            path: snap.ref.path,
            data: snap.data()
          });
          tx.delete(snap.ref);
        });
        relink(tx, linked, id, false);
        association?.(tx, -1);
        audit(db, tx, actor, 'test-data.deleted', {
          entityId: bin.id,
          recordModule: input.module,
          recordId: id,
          reference: row.reference,
          documents: plan.docs.length,
          note: reason
        });
      });
      results.push({ id, ok: true });
    } catch (error) {
      if (!error.status) console.error('Test data record could not be deleted:', error);
      results.push({
        id,
        ok: false,
        error: error.status ? error.message : 'It could not be deleted. Nothing was changed.'
      });
    }
  return { results };
}
/** The Niaz test total for a sponsor and programme adds up their sandbox donations. */
async function sandboxAssociation(db, tx, plan) {
  const ledger = plan.docs.find((snap) => snap.ref.path.startsWith('_niazSandboxLedger/'));
  return ledger ? associationChange(db, tx, ledger.data()) : null;
}
async function associationChange(db, tx, ledger) {
  const ref = db.doc(
      '_niazSandboxAssociations/' +
        require('./niaz-model').assignmentKey(ledger.sponsorId, ledger.eventId, 'sandbox-donation')
    ),
    snap = await tx.get(ref);
  return (tx, sign) => {
    const netCents = Math.max(
      0,
      (snap.data()?.netCents || 0) + sign * (ledger.entry?.netCents || 0)
    );
    if (!netCents) {
      if (snap.exists) tx.delete(ref);
      return;
    }
    tx.set(ref, {
      ...(snap.data() || {
        sponsorId: ledger.sponsorId,
        eventId: ledger.eventId,
        origin: 'event_donation',
        sandbox: true
      }),
      netCents,
      status: 'confirmed-test',
      updatedAt: new Date().toISOString()
    });
  };
}
async function bin(db) {
  const snap = await db.collection(BIN).orderBy('deletedAt', 'desc').limit(200).get();
  return {
    items: snap.docs.map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        module: MODULES[data.module]?.name || data.module,
        name: data.name,
        detail: data.detail,
        reference: data.reference,
        reason: data.reason,
        deletedAt: data.deletedAt,
        purgeAt: data.purgeAt
      };
    })
  };
}
/** Mail that was still waiting is not sent by a record that comes back. */
function quiet(path, data) {
  if (/^(enquiryOutbox|_stripeSandboxMail)\//.test(path) && /^(queued|sending)$/.test(data.status))
    return { ...data, status: 'suppressed' };
  if (/^(_niazOutbox|_bookingSubmissionJobs)\//.test(path) && data.state === 'pending')
    return { ...data, state: 'suppressed' };
  return data;
}
async function restore(db, actor, input) {
  if (!validId(input?.id)) fail(400, 'Choose a record from the bin.');
  const ref = db.doc(BIN + '/' + input.id);
  await db.runTransaction(async (tx) => {
    const saved = await tx.get(ref);
    if (!saved.exists) fail(404, 'This record is no longer in the bin.');
    const record = saved.data(),
      module = moduleFor(record.module),
      items = (await tx.get(ref.collection('items').orderBy('__name__'))).docs;
    if (record.purging) fail(409, 'This record is being removed for good.');
    if (items.length !== record.count) fail(409, 'This record is incomplete. Ask for help.');
    for (const item of items)
      if ((await tx.get(db.doc(item.data().path))).exists)
        fail(409, 'A newer record is in its place, so it cannot be restored.');
    const root = items[0].data(),
      linked = record.module === 'bookings' ? await neighbours(db, tx, root.data) : [],
      ledger = items.find((item) => item.data().path.startsWith('_niazSandboxLedger/')),
      association = ledger ? await associationChange(db, tx, ledger.data().data) : null;
    items.forEach((item, index) => {
      const { path, data } = item.data();
      let value = quiet(path, data);
      if (index === 0) {
        value = module.restore ? module.restore(value) : value;
        if (record.module === 'bookings') {
          const conflictWith = linked.map((snap) => snap.id).sort();
          value = { ...value, conflictWith, hasConflict: conflictWith.length > 0 };
        }
      }
      tx.create(db.doc(path), value);
      tx.delete(item.ref);
    });
    relink(tx, linked, record.recordId, true);
    association?.(tx, 1);
    tx.delete(ref);
    audit(db, tx, actor, 'test-data.restored', {
      entityId: ref.id,
      recordModule: record.module,
      recordId: record.recordId,
      reference: record.reference
    });
  });
  return { ok: true };
}
async function goLive(db, actor, input) {
  if (input?.confirm !== 'WE ARE LIVE') fail(400, 'Type WE ARE LIVE to confirm.');
  const ref = db.doc(STATE);
  return db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    if (current.exists) return { liveAt: current.data().liveAt };
    const liveAt = new Date().toISOString();
    tx.create(ref, { liveAt, by: actor.email });
    audit(db, tx, actor, 'test-data.go_live', { entityId: 'goLive', note: liveAt });
    return { liveAt };
  });
}
/** A family shares its uploaded files, so a file goes only with the last child who has it. */
async function sharedFiles(db, doc, record) {
  if (!record.group || !record.files?.length) return new Set();
  const formId = record.recordId.split('__')[0],
    [live, binned] = await Promise.all([
      db
        .collection(`registrationForms/${formId}/responses`)
        .where('family.reference', '==', record.group)
        .get(),
      db.collection(BIN).where('group', '==', record.group).get()
    ]);
  return new Set([
    ...live.docs.flatMap((snap) => MODULES.responses.files(snap.data())),
    ...binned.docs.filter((snap) => snap.id !== doc.id).flatMap((snap) => snap.data().files || [])
  ]);
}
/** Removes records for good once their 30 days are over. Runs with an existing scheduled task. */
async function purge(db, { store, now = Date.now(), limit = 20 } = {}) {
  const due = await db
    .collection(BIN)
    .where('purgeAt', '<=', new Date(now).toISOString())
    .orderBy('purgeAt')
    .limit(limit)
    .get();
  let removed = 0;
  for (const doc of due.docs)
    try {
      // Marked first, so a restore cannot start while its files are being removed.
      const record = await db.runTransaction(async (tx) => {
        const snap = await tx.get(doc.ref);
        if (!snap.exists) return null;
        tx.update(doc.ref, { purging: true });
        return snap.data();
      });
      if (!record) continue;
      const shared = await sharedFiles(db, doc, record);
      for (const key of record.files || [])
        if (!shared.has(key)) await (store ||= filesStore()).remove(key);
      await db.recursiveDelete(doc.ref);
      await db.collection('auditLog').add({
        module: 'test-data',
        entityType: 'test-data',
        entityId: doc.id,
        action: 'test-data.removed_for_good',
        recordModule: record.module,
        recordId: record.recordId,
        reference: record.reference,
        timestamp: new Date(now).toISOString()
      });
      removed++;
    } catch (error) {
      console.error('Test data bin record could not be removed yet:', doc.id, error);
    }
  return { removed };
}
const filesStore = () => require('./registration-attachment').storage();
async function handle(req, res, { db, getAuth, origins }) {
  res.set('Cache-Control', 'no-store');
  try {
    if (!['GET', 'POST'].includes(req.method)) fail(405, 'Method not allowed.');
    if (req.method === 'POST' && (!origins.has(req.get('Origin')) || !req.is('application/json')))
      fail(403, 'Use the MWA website and JSON requests.');
    const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!bearer) fail(401, 'Sign in as the Super Admin.');
    let token;
    try {
      token = await getAuth().verifyIdToken(bearer[1], true);
    } catch {
      fail(401, 'Your session expired. Please sign in again.');
    }
    const actor = await resolveAdmin(db, token.uid, token);
    if (!actor || !isOwner(actor.email)) fail(403, 'Only the MWA Super Admin can use this page.');
    const route =
      req.method + ' ' + (req.path.replace(/^\/api\/test-data/, '').replace(/\/$/, '') || '/');
    if (route === 'GET /')
      return res.json({
        modules: Object.entries(MODULES).map(([id, { name }]) => ({ id, name })),
        liveAt: (await db.doc(STATE).get()).data()?.liveAt || null,
        days: DAYS,
        maxPick: MAX_PICK
      });
    if (route === 'GET /bin') return res.json(await bin(db));
    // Searches can hold a name, so they travel in the request body and not in the address.
    if (route === 'POST /records') return res.json(await records(db, req.body || {}));
    if (route === 'POST /preview') return res.json(await preview(db, req.body));
    if (route === 'POST /delete') return res.json(await remove(db, actor, req.body));
    if (route === 'POST /restore') return res.json(await restore(db, actor, req.body));
    if (route === 'POST /go-live') return res.json(await goLive(db, actor, req.body));
    fail(404, 'Page not found.');
  } catch (error) {
    if (!error.status) console.error('Test data service failed', error);
    return res.status(error.status || 503).json({
      error: error.status
        ? error.message
        : 'This page is temporarily unavailable. Please try again.'
    });
  }
}
module.exports = {
  MODULES,
  DAYS,
  gather,
  records,
  preview,
  remove,
  bin,
  restore,
  goLive,
  purge,
  handle
};
