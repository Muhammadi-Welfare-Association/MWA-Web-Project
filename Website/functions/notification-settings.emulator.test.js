const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  Settings = require('./notification-settings'),
  Runtime = require('./notification-runtime-policy');
test(
  'central notification rules require Tools plus the exact module/finance management permission',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp(
        { projectId: 'demo-mwa-notification-settings' },
        'notification-' + randomUUID()
      ),
      db = getFirestore(app),
      actors = {};
    async function actor(key, modules, office) {
      const token = {
          uid: key,
          email: key === 'owner' ? 'admin@muhammadiwelfare.org.au' : key + '@example.invalid',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        },
        a = { uid: key, token };
      await db.doc('users/' + key).set({ role: 'admin', email: token.email });
      if (key !== 'owner')
        await db
          .doc('adminAllowlist/' + token.email)
          .set({ uid: key, modules, ...(office ? { membershipOffice: office } : {}) });
      actors[key] = a;
      return a;
    }
    try {
      const niaz = await actor('niaz', ['tools-automation', 'niaz']),
        read = await actor('read', ['tools-automation', 'niaz-read']),
        tools = await actor('tools', ['tools-automation']),
        noTools = await actor('no-tools', ['niaz']),
        finance = await actor('finance', ['tools-automation', 'membership-finance'], 'treasurer'),
        fake = await actor('fake-finance', ['tools-automation', 'membership-finance']),
        owner = await actor('owner', []);
      await db.doc('_niazPrivate/settings').set({
        notificationEnabled: true,
        threeDayFollowup: true,
        coordinatorEmails: ['private@example.invalid']
      });
      const list = await Settings.list(db, niaz);
      assert.equal(list.rules.length, 4);
      assert.equal(
        list.rules.every((r) => r.module === 'niaz' && r.canManage),
        true
      );
      assert.equal(JSON.stringify(list).includes('private@example.invalid'), false);
      assert.equal(
        (await Settings.list(db, read)).rules.every((r) => !r.canManage),
        true
      );
      assert.equal((await Settings.list(db, tools)).rules.length, 0);
      assert.equal((await Settings.list(db, fake)).rules.length, 0);
      assert.equal((await Settings.list(db, finance)).rules.length, 5);
      assert.ok((await Settings.list(db, owner)).rules.length > 20);
      await assert.rejects(Settings.list(db, noTools), { status: 403 });
      const rule = list.rules.find((r) => r.id === 'niaz.coordinator-reminder'),
        input = {
          ruleId: rule.id,
          revision: 0,
          requestId: randomUUID(),
          value: { ...rule.value, schedule: { ...rule.value.schedule, offsetDays: 10 } }
        };
      await assert.rejects(Settings.save(db, niaz, input, { enabled: false }), { status: 503 });
      await assert.rejects(Settings.save(db, read, input, { enabled: true }), { status: 403 });
      await assert.rejects(Settings.save(db, noTools, input, { enabled: true }), { status: 403 });
      await assert.rejects(
        Settings.save(db, niaz, { ...input, ruleId: 'membership.renewal-90' }, { enabled: true }),
        { status: 403 }
      );
      await assert.rejects(
        Settings.save(
          db,
          niaz,
          { ...input, value: { ...input.value, channels: ['sms'] } },
          { enabled: true }
        ),
        { status: 400 }
      );
      const results = await Promise.all([
        Settings.save(db, niaz, input, { enabled: true }),
        Settings.save(db, niaz, input, { enabled: true })
      ]);
      assert.equal(results[0].revision, 1);
      assert.equal(results[1].revision, 1);
      assert.equal((await db.collection('_notificationRuleHistory').get()).size, 1);
      assert.equal((await Runtime.read(db, rule.id)).schedule.offsetDays, 10);
      await assert.rejects(
        Settings.save(db, niaz, { ...input, requestId: randomUUID() }, { enabled: true }),
        { status: 409 }
      );
      await assert.rejects(
        Settings.save(
          db,
          niaz,
          { ...input, value: { ...input.value, enabled: false } },
          { enabled: true }
        ),
        { status: 409 }
      );
      await db.doc('adminAllowlist/' + niaz.token.email).update({ modules: ['tools-automation'] });
      await assert.rejects(
        Settings.save(
          db,
          niaz,
          { ...input, revision: 1, requestId: randomUUID() },
          { enabled: true }
        ),
        { status: 403 }
      );
      const f = (await Settings.list(db, finance)).rules[0];
      await Settings.save(
        db,
        finance,
        {
          ruleId: f.id,
          revision: 0,
          requestId: randomUUID(),
          value: { ...f.value, enabled: false }
        },
        { enabled: true }
      );
      assert.equal((await Runtime.read(db, f.id)).enabled, false);
      await db.doc('adminAllowlist/' + finance.token.email).update({ membershipOffice: '' });
      assert.equal((await Settings.list(db, finance)).rules.length, 0);
      await assert.rejects(
        Settings.save(
          db,
          finance,
          { ruleId: f.id, revision: 1, requestId: randomUUID(), value: f.value },
          { enabled: true }
        ),
        { status: 403 }
      );
      // The table of emails and texts (#490): the Super Admin changes it, module admins only see it.
      const reciters = await actor('reciters', ['tools-automation', 'speakers-reciters']),
        seen = await Settings.list(db, reciters),
        table = seen.matrix[0],
        values = Object.fromEntries(table.messages.map((row) => [row.id, row.value]));
      assert.deepEqual(
        seen.matrix.map((row) => [row.id, row.canManage, row.smsOn]),
        [['reciters', false, false]]
      );
      assert.equal((await Settings.list(db, tools)).matrix.length, 0);
      assert.equal((await Settings.list(db, owner)).matrix.length, 2);
      const change = {
        matrix: 'reciters',
        revision: 0,
        values: { ...values, soon: { ...values.soon, text: 'late' } }
      };
      await assert.rejects(Settings.saveMatrix(db, reciters, change), { status: 403 });
      await assert.rejects(Settings.saveMatrix(db, noTools, change), { status: 403 });
      for (const bad of [
        { matrix: 'niaz' },
        { values: {} },
        { values: { ...values, soon: { ...values.soon, text: 'day-before' } } },
        { values: { ...values, dropout: { ...values.dropout, noEmail: 'yes' } } }
      ])
        await assert.rejects(Settings.saveMatrix(db, owner, { ...change, ...bad }), {
          status: 400
        });
      await Settings.saveMatrix(db, owner, change);
      await assert.rejects(Settings.saveMatrix(db, owner, change), { status: 409 });
      const [after] = (await Settings.list(db, owner)).matrix;
      assert.deepEqual(
        [after.revision, after.messages.find((row) => row.id === 'soon').value.text],
        [1, 'late']
      );
      const logged = (await db.collection('auditLog').get()).docs
        .map((doc) => doc.data())
        .filter((log) => log.action === 'notification.matrix_updated');
      assert.deepEqual(
        logged.map((log) => log.diff),
        [{ 'soon.text': { before: 'no', after: 'late' } }]
      );
      const legacy = (await db.doc('_niazPrivate/settings').get()).data();
      assert.deepEqual(legacy.coordinatorEmails, ['private@example.invalid']);
      for (const log of (await db.collection('auditLog').get()).docs)
        assert.equal(JSON.stringify(log.data()).includes('private@example.invalid'), false);
    } finally {
      await db.terminate();
      await deleteApp(app);
    }
  }
);
