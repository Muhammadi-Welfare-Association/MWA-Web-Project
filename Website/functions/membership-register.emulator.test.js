const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  Register = require('./membership-register');
test(
  'the register is searched as a whole and shows only what each person may see',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 120000 },
  async (t) => {
    const app = initializeApp(
        { projectId: 'demo-mwa-register-' + randomUUID().slice(0, 8) },
        'register-' + randomUUID()
      ),
      db = getFirestore(app);
    t.after(async () => {
      await db.terminate();
      await deleteApp(app);
    });
    const email = 'officer@example.invalid',
      actor = {
        uid: 'officer',
        token: {
          uid: 'officer',
          email,
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      },
      grant = (modules, membershipOffice = '') =>
        db.doc('adminAllowlist/' + email).set({ uid: 'officer', modules, membershipOffice });
    await db.doc('users/officer').set({ role: 'admin', email });
    const batch = db.batch();
    for (let n = 1; n <= 60; n++) {
      const id = String(n).padStart(3, '0');
      batch.set(db.doc('memberships/m' + id), {
        personId: 'p' + id,
        membershipNumber: '0' + id,
        category: n === 60 ? 'honorary' : 'ordinary',
        status: n === 58 ? 'suspended' : n === 59 ? 'ceased' : 'active',
        joinedAt: '2001-02-03',
        ...(n === 59 ? { admissionDecisionId: 'ended' } : {})
      });
      batch.set(db.doc('communityPeople/p' + id), {
        profile: {
          firstName: n === 57 ? 'Zoë' : 'Member',
          lastName: 'Synthetic' + id,
          email: id + '@example.invalid',
          mobile: '+61400000' + id,
          privateNotes: 'must not leave server'
        }
      });
    }
    batch.set(db.doc('memberships/broken'), { status: 'unknown' });
    batch.set(db.doc('_communityPersonAccounts/p057'), { uid: 'u57' });
    batch.set(db.doc('_membershipDecisions/ended'), {
      membershipId: 'm059',
      effectiveDate: '2026-10-01'
    });
    batch.set(db.doc('membershipPeriods/old'), {
      membershipId: 'm057',
      feeSnapshot: { purpose: 'new-member', period: { label: '2025–26' } },
      endDate: '2026-06-30',
      paymentStatus: 'verified',
      verifiedPaidCents: 14000
    });
    batch.set(db.doc('membershipPeriods/new'), {
      membershipId: 'm057',
      feeSnapshot: { purpose: 'renewal', period: { label: '2026–27' } },
      endDate: '2027-06-30',
      paymentStatus: 'awaiting-payment',
      verifiedPaidCents: 0
    });
    await batch.commit();
    const find = (input) => Register.search(db, actor, input),
      open = (membershipId) => Register.detail(db, actor, { membershipId });

    await grant(['membership-community']);
    await assert.rejects(find({}), { status: 403 });
    await assert.rejects(open('m057'), { status: 403 });

    await grant(['membership-admin']);
    const first = await find({}),
      second = await find({ page: first.next });
    assert.deepEqual([first.total, first.matched, first.items.length], [61, 61, 50]);
    assert.deepEqual([second.items.length, second.next], [11, null]);
    assert.equal(
      new Set([...first.items, ...second.items].map((i) => i.membershipId)).size,
      61,
      'every member appears once'
    );
    // Someone outside the first page is found, with accents ignored and words in any order.
    for (const q of ['zoe', 'SYNTHETIC057 zoë', '0057'])
      assert.deepEqual(
        (await find({ q })).items.map((i) => i.membershipId),
        ['m057'],
        q
      );
    assert.equal((await find({ q: 'nobody' })).matched, 0);
    assert.equal((await find({ standing: 'suspended' })).items[0].membershipId, 'm058');
    assert.equal((await find({ standing: 'review-required' })).items[0].membershipId, 'broken');
    assert.equal((await find({ category: 'honorary' })).items[0].membershipId, 'm060');
    assert.equal((await find({ account: 'yes' })).items[0].membershipId, 'm057');
    assert.equal((await find({ account: 'yes', standing: 'ceased' })).matched, 0);
    await assert.rejects(find({ standing: 'everyone' }), { status: 400 });
    await assert.rejects(find({ page: -1 }), { status: 400 });
    assert.doesNotMatch(JSON.stringify(first), /@example|\+614|privateNotes|must not/);

    const basic = await open('m057');
    assert.equal(basic.joinedOn, '2001-02-03');
    assert.deepEqual([basic.contact, basic.fees, basic.hasAccount], [null, null, true]);
    assert.doesNotMatch(JSON.stringify(basic), /@example|\+614|14000|must not/);
    assert.equal((await open('m059')).endedOn, '2026-10-01');
    assert.equal((await open('broken')).status, 'review-required');
    await assert.rejects(open('missing'), { status: 404 });

    await grant(['membership-admin', 'membership-community']);
    assert.deepEqual((await open('m057')).contact, {
      email: '057@example.invalid',
      mobile: '+61400000057'
    });
    // Finance access without an office is not enough anywhere in Membership.
    await grant(['membership-admin', 'membership-finance']);
    assert.equal((await open('m057')).fees, null);
    await grant(['membership-admin', 'membership-finance'], 'treasurer');
    const paid = await open('m057');
    assert.equal(paid.contact, null);
    assert.deepEqual(
      paid.fees.map((f) => [f.period, f.state, f.paidCents, f.dueCents]),
      [
        ['2026–27', 'unpaid', 0, null],
        ['2025–26', 'paid', 14000, null]
      ],
      'an amount that cannot be confirmed is not guessed'
    );
    const logs = await db
      .collection('auditLog')
      .where('action', '==', 'membership.register_member_viewed')
      .get();
    assert.ok(logs.size >= 6);
    assert.doesNotMatch(JSON.stringify(logs.docs.map((d) => d.data())), /Zo|@example\.invalid/);
  }
);
