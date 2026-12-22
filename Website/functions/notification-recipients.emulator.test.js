const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  Settings = require('./notification-settings'),
  Recipients = require('./notification-recipients'),
  Staff = require('./membership-staff-alert');
const options = { skip: !process.env.FIRESTORE_EMULATOR_HOST };
async function withDb(run) {
  const app = initializeApp({ projectId: 'demo-mwa-recipients' }, 'recipients-' + randomUUID()),
    db = getFirestore(app);
  try {
    await run(db);
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
}
async function actor(db, key, modules) {
  const token = {
    uid: key,
    email: key === 'owner' ? 'admin@muhammadiwelfare.org.au' : key + '@example.invalid',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' }
  };
  await db.doc('users/' + key).set({ role: 'admin', email: token.email });
  if (key !== 'owner') await db.doc('adminAllowlist/' + token.email).set({ uid: key, modules });
  return { uid: key, token };
}
test('only the Super Admin sees and changes Send to lists; the switches stay locked', options, () =>
  withDb(async (db) => {
    const owner = await actor(db, 'owner', []),
      niaz = await actor(db, 'niaz-admin', ['tools-automation', 'niaz']),
      group = async (who, id) =>
        (await Settings.list(db, who)).recipientGroups.find((g) => g.id === id),
      input = {
        recipientGroup: 'niaz',
        revision: 0,
        requestId: randomUUID(),
        emails: ['Niaz@muhammadiwelfare.org.au', 'helper@example.org']
      };
    assert.equal((await Settings.list(db, owner)).editingEnabled, false);
    await assert.rejects(Settings.saveRecipients(db, niaz, input), { status: 403 });
    const both = await Promise.all([
      Settings.saveRecipients(db, owner, input),
      Settings.saveRecipients(db, owner, input)
    ]);
    assert.deepEqual([both[0].revision, both[1].revision], [1, 1]);
    assert.deepEqual((await Recipients.read(db, 'niaz')).emails, [
      'niaz@muhammadiwelfare.org.au',
      'helper@example.org'
    ]);
    const seen = await group(niaz, 'niaz');
    assert.deepEqual([seen.emails, seen.count, seen.canManage], [null, 2, false]);
    assert.equal(JSON.stringify(await Settings.list(db, niaz)).includes('helper@'), false);
    assert.equal(await group(niaz, 'donations'), undefined);
    assert.equal((await group(owner, 'niaz')).emails.length, 2);
    for (const [change, status] of [
      [{ requestId: randomUUID() }, 409],
      [{ emails: ['other@example.org'] }, 409],
      [{ requestId: randomUUID(), revision: 1, emails: ['bad'] }, 400],
      [{ requestId: randomUUID(), revision: 1, recipientGroup: 'nope' }, 400]
    ])
      await assert.rejects(Settings.saveRecipients(db, owner, { ...input, ...change }), { status });
    await Settings.saveRecipients(db, owner, {
      ...input,
      requestId: randomUUID(),
      revision: 1,
      emails: []
    });
    assert.equal((await Recipients.read(db, 'niaz')).custom, false);
    const logs = (await db.collection('auditLog').get()).docs
      .map((d) => d.data())
      .filter((d) => d.action === 'notification.recipients_updated');
    assert.equal(logs.length, 2);
    assert.equal(JSON.stringify(logs).includes('helper@'), false);
    assert.equal((await db.collection('_notificationRecipientHistory').get()).size, 2);
  })
);
test('a new application emails the Membership list once, only after launch', options, () =>
  withDb(async (db) => {
    const sent = [],
      send = async (_db, message) => (sent.push(message), { gmailId: 'g' }),
      queue = (id) => db.runTransaction(async (tx) => Staff.queue(db, tx, id));
    delete process.env.MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED;
    await queue('before');
    assert.equal((await db.collection(Staff.COLLECTION).get()).size, 0);
    process.env.MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED = 'true';
    try {
      await db.doc('membershipApplications/a1').set({
        state: 'pending_referral_verification',
        profileSnapshot: { firstName: 'Private' }
      });
      await db.doc('membershipApplications/a2').set({ state: 'withdrawn' });
      await queue('a1');
      await queue('a2');
      await Staff.run(db, { send });
      await Staff.run(db, { send });
      assert.deepEqual(
        sent.map((m) => m.to),
        ['secretary@muhammadiwelfare.org.au']
      );
      assert.equal(sent[0].body.includes('Private'), false);
      assert.equal((await db.doc(Staff.COLLECTION + '/a1').get()).data().state, 'sent');
      assert.equal((await db.doc(Staff.COLLECTION + '/a2').get()).data().state, 'suppressed');
      // A failed send is tried again later, not lost.
      await db.doc('membershipApplications/a3').set({ state: 'ready_for_approval' });
      await queue('a3');
      await Staff.run(db, { send: async () => Promise.reject(Error('offline')) });
      assert.equal((await db.doc(Staff.COLLECTION + '/a3').get()).data().state, 'pending');
      await Staff.run(db, { send, now: Date.now() + 600000 });
      assert.equal((await db.doc(Staff.COLLECTION + '/a3').get()).data().state, 'sent');
    } finally {
      delete process.env.MWA_MEMBERSHIP_NOTIFICATIONS_ENABLED;
    }
  })
);
