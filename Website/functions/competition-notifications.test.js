'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const N = require('./competition-notifications');
const id = 'contest',
  form = 'form',
  entry = 'a'.repeat(64),
  email = 'entrant@example.org';
function fixture() {
  const rows = new Map(),
    snap = (path) => ({
      id: path.split('/').at(-1),
      ref: db.doc(path),
      exists: rows.has(path),
      data: () => rows.get(path)
    });
  const db = {
    doc: (path) => ({
      path,
      get: async () => snap(path),
      create: async (value) => {
        if (rows.has(path)) throw Object.assign(Error('exists'), { code: 6 });
        rows.set(path, value);
      }
    }),
    collection: (path) => ({ doc: (key = 'audit-' + Math.random()) => db.doc(path + '/' + key) }),
    runTransaction: async (callback) =>
      callback({
        get: async (ref) => snap(ref.path),
        set: (ref, value) => rows.set(ref.path, value),
        update: (ref, value) => rows.set(ref.path, { ...rows.get(ref.path), ...value }),
        create: (ref, value) => {
          assert(!rows.has(ref.path));
          rows.set(ref.path, value);
        }
      })
  };
  rows.set('competitions/' + id, {
    config: { name: 'MWA Art Competition' },
    slug: 'mwa-art-contest',
    adminUids: ['admin']
  });
  rows.set('registrationForms/' + form, { competitionId: id });
  rows.set(`registrationForms/${form}/responses/${entry}`, {
    competitionId: id,
    competitionPhase: 'submission',
    reference: 'MWA-123',
    createdAt: new Date(Date.now() + 1000).toISOString(),
    contactVerification: { method: 'email', contact: email }
  });
  return { db, rows };
}
const settings = {
  enabled: true,
  entryConfirmation: true,
  eligibilityDecision: true,
  certificateAvailable: true,
  deliverableReview: true,
  revision: 1,
  enabledAt: new Date(Date.now() - 60000).toISOString()
};
test('disabled settings never queue a new entry or retroactive notice', async () => {
  const { db, rows } = fixture(),
    row = rows.get(`registrationForms/${form}/responses/${entry}`);
  await N.queueEntry(db, form, entry, undefined, row);
  assert.equal(
    [...rows.keys()].filter((key) => key.startsWith('competitionNotificationOutbox/')).length,
    0
  );
  rows.set('competitionNotificationSettings/' + id, {
    ...settings,
    enabledAt: new Date(Date.now() + 60000).toISOString()
  });
  await N.queueEntry(db, form, entry, undefined, row);
  assert.equal(
    [...rows.keys()].filter((key) => key.startsWith('competitionNotificationOutbox/')).length,
    0
  );
});
test('entry confirmation queues once and delivers through stable Gmail key', async () => {
  const { db, rows } = fixture(),
    row = rows.get(`registrationForms/${form}/responses/${entry}`);
  rows.set('competitionNotificationSettings/' + id, settings);
  await N.queueEntry(db, form, entry, undefined, row);
  await N.queueEntry(db, form, entry, undefined, row);
  const [path] = [...rows.keys()].filter((key) => key.startsWith('competitionNotificationOutbox/'));
  assert(path);
  let calls = 0;
  const result = await N.deliverJob(db, db.doc(path), async (_db, notice) => {
    calls++;
    assert.equal(notice.to, email);
    assert.match(notice.body, /MWA-123/);
    assert.match(notice.key, /^competition:/);
    return { gmailId: 'gmail-1' };
  });
  assert.equal(result.sent, true);
  assert.equal(calls, 1);
  assert.equal(rows.get(path).state, 'sent');
  assert.equal(
    (
      await N.deliverJob(db, db.doc(path), async () => {
        throw Error('duplicate');
      })
    ).ignored,
    true
  );
});
test('changed eligibility decision suppresses an old queued notice', async () => {
  const { db, rows } = fixture(),
    path = `registrationForms/${form}/responses/${entry}`,
    before = rows.get(path),
    decidedAt = new Date().toISOString(),
    after = { ...before, eligibilityReview: { status: 'eligible', revision: 1, decidedAt } };
  rows.set('competitionNotificationSettings/' + id, settings);
  rows.set(path, after);
  await N.queueEntry(db, form, entry, before, after);
  const [jobPath] = [...rows.keys()].filter((key) =>
    key.startsWith('competitionNotificationOutbox/')
  );
  assert(jobPath);
  rows.set(path, {
    ...after,
    eligibilityReview: {
      status: 'ineligible',
      revision: 2,
      decidedAt: new Date().toISOString(),
      reason: 'Review changed'
    }
  });
  assert.equal(
    (
      await N.deliverJob(db, db.doc(jobPath), async () => {
        throw Error('must not send');
      })
    ).suppressed,
    true
  );
});
test('certificate notice requires active reference and keeps uncertain Gmail outcome for attention', async () => {
  const { db, rows } = fixture();
  rows.set('competitionNotificationSettings/' + id, settings);
  const cert = {
    competitionId: id,
    formId: form,
    entryId: entry,
    kind: 'participation',
    reference: 'MWA-C-AAAAAAAAAAAAAAAAAAAAAAAA',
    issuedAt: new Date().toISOString(),
    status: 'valid'
  };
  await N.queueCertificate(db, id, entry, 'participation', undefined, cert);
  const [path] = [...rows.keys()].filter((key) => key.startsWith('competitionNotificationOutbox/'));
  assert(path);
  rows.set(`competitionCertificates/${id}/entries/${entry}/items/participation`, cert);
  const delayed = await N.deliverJob(db, db.doc(path), async () => {
    throw Object.assign(Error('outcome unknown'), { deliveryUncertain: true });
  });
  assert.equal(delayed.delayed, true);
  assert.equal(rows.get(path).state, 'attention');
});
test('winner-file review notice is opt-in, idempotent and suppresses a superseded revision request', async () => {
  const { db, rows } = fixture(),
    at = new Date().toISOString(),
    before = {
      competitionId: id,
      entryId: entry,
      deliverableId: 'artwork',
      version: 1,
      status: 'submitted'
    };
  rows.get('competitions/' + id).config.deliverables = [{ id: 'artwork', name: 'Artwork master' }];
  rows.set(`competitionJudgingPackets/${id}/entries/${entry}`, { formId: form });
  const after = {
    ...before,
    status: 'revision-requested',
    reviewedAt: at,
    reviewNote: 'Please supply a clearer image.'
  };
  assert.equal(
    (await N.queueDeliverable(db, id, entry, 'artwork', before, after)).suppressed,
    true
  );
  rows.set('competitionNotificationSettings/' + id, settings);
  await N.queueDeliverable(db, id, entry, 'artwork', before, after);
  await N.queueDeliverable(db, id, entry, 'artwork', before, after);
  const jobs = [...rows.keys()].filter((key) => key.startsWith('competitionNotificationOutbox/'));
  assert.equal(jobs.length, 1);
  rows.set(`competitionDeliverables/${id}/entries/${entry}/items/artwork`, after);
  const stale = { ...after, status: 'submitted', version: 2, reviewedAt: null };
  rows.set(`competitionDeliverables/${id}/entries/${entry}/items/artwork`, stale);
  assert.equal(
    (
      await N.deliverJob(db, db.doc(jobs[0]), async () => {
        throw Error('stale notice sent');
      })
    ).suppressed,
    true
  );
  const approved = {
    ...stale,
    status: 'approved',
    reviewedAt: new Date(Date.now() + 1000).toISOString(),
    reviewNote: 'Accepted'
  };
  rows.set(`competitionDeliverables/${id}/entries/${entry}/items/artwork`, approved);
  await N.queueDeliverable(db, id, entry, 'artwork', stale, approved);
  const next = [...rows.keys()].filter(
    (key) => key.startsWith('competitionNotificationOutbox/') && key !== jobs[0]
  );
  assert.equal(next.length, 1);
  const sent = await N.deliverJob(db, db.doc(next[0]), async (_db, notice) => {
    assert.equal(notice.to, email);
    assert.match(notice.body, /Artwork master.*approved/);
    return { gmailId: 'winner-file-email' };
  });
  assert.equal(sent.sent, true);
});
test('only Super Admin can enable notices and revision is checked', async () => {
  const { db } = fixture(),
    input = {
      enabled: true,
      entryConfirmation: true,
      eligibilityDecision: false,
      certificateAvailable: false,
      deliverableReview: false,
      revision: 0
    };
  await assert.rejects(
    N.saveSettings(db, { uid: 'admin', email: 'other@example.org' }, id, input, () => true),
    (error) => error.status === 403
  );
  await assert.rejects(
    N.saveSettings(
      db,
      { uid: 'admin', email: require('./adminAccess').OWNER_EMAIL },
      id,
      { ...input, revision: 5 },
      () => true
    ),
    (error) => error.status === 409
  );
});
