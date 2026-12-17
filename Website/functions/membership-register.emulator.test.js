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
test(
  'a member profile shows joining, receipts, contact history, changes and notes',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 120000 },
  async (t) => {
    const Profile = require('./membership-profile'),
      { OWNER_EMAIL } = require('./adminAccess'),
      app = initializeApp(
        { projectId: 'demo-mwa-profile-' + randomUUID().slice(0, 8) },
        'profile-' + randomUUID()
      ),
      db = getFirestore(app);
    t.after(async () => {
      await db.terminate();
      await deleteApp(app);
    });
    const officer = (uid, email) => ({
        uid,
        token: {
          uid,
          email,
          name: 'Officer ' + uid,
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      }),
      actor = officer('officer', 'officer@example.invalid'),
      owner = officer('owner', OWNER_EMAIL),
      grant = (modules, membershipOffice = '') =>
        db
          .doc('adminAllowlist/officer@example.invalid')
          .set({ uid: 'officer', modules, membershipOffice });
    await db.doc('users/officer').set({ role: 'admin', email: 'officer@example.invalid' });
    await db.doc('users/owner').set({ role: 'admin', email: OWNER_EMAIL });
    const set = (path, value) => db.doc(path).set(value);
    await Promise.all([
      set('memberships/m1', {
        personId: 'p1',
        membershipNumber: 'MWA-0002',
        category: 'ordinary',
        status: 'active',
        joinedAt: '2024-03-01',
        applicationId: 'a1'
      }),
      set('memberships/m2', {
        personId: 'p2',
        membershipNumber: 'MWA-0010',
        category: 'ordinary',
        status: 'suspended',
        joinedAt: '2019-05-05'
      }),
      set('memberships/m3', {
        personId: 'p3',
        membershipNumber: 'MWA-0001',
        category: 'ordinary',
        status: 'active'
      }),
      set('communityPeople/p1', {
        profile: {
          firstName: 'Bilal',
          lastName: 'Alpha',
          email: 'bilal@example.invalid',
          mobile: '+61400000001'
        }
      }),
      set('communityPeople/p2', {
        profile: {
          firstName: 'Amina',
          lastName: 'Beta',
          email: 'amina@example.invalid',
          mobile: '+61400000002'
        }
      }),
      set('communityPeople/p3', { profile: { firstName: 'Omar', lastName: 'Gamma' } }),
      set('membershipApplications/a1', {
        submittedAt: '2024-01-10T01:00:00.000Z',
        answers: { secret: 'FORM-ANSWER' },
        decision: { ecResolution: { date: '2024-02-20', reference: 'EC-24/3' } }
      }),
      set('_membershipDecisions/d1', {
        membershipId: 'm1',
        state: 'approved_pending_payment',
        admissionType: 'ordinary-ec-approval',
        reason: 'INTERNAL-REASON',
        referees: [{ name: 'Referee One' }, { name: 'Referee Two' }],
        ecResolution: { date: '2024-02-20', reference: 'EC-24/3' },
        createdAt: '2024-02-21T00:00:00.000Z'
      }),
      set('_membershipDecisions/d2', {
        membershipId: 'm1',
        state: 'approved',
        admissionType: 'ordinary-payment-activation',
        createdAt: '2024-03-01T00:00:00.000Z'
      }),
      set('_membershipDecisions/d3', {
        membershipId: 'm1',
        state: 'suspended',
        effectiveDate: '2025-08-01',
        createdAt: '2025-08-01T00:00:00.000Z'
      }),
      set('_membershipReceipts/r1', {
        membershipId: 'm1',
        personId: 'p1',
        number: 'MR-0001',
        paidOn: '2024-03-01',
        amountCents: 14000,
        kind: 'joining',
        copies: { member: { state: 'sent', at: '2024-03-01T02:00:00.000Z' } },
        createdAt: '2024-03-01T01:00:00.000Z'
      }),
      set('_membershipReceipts/r2', { membershipId: 'm1', number: 'MR-0002', test: true }),
      set('_membershipApplicantEmails/e1', {
        applicationId: 'a1',
        kind: 'received',
        state: 'sent',
        body: 'EMAIL-BODY',
        sentAt: '2024-01-10T02:00:00.000Z'
      }),
      set('_membershipNotificationLog/n1', {
        membershipId: 'm1',
        state: 'sent',
        recipientHash: 'HASH',
        sentAt: '2025-06-01T00:00:00.000Z'
      }),
      set('_membershipFeeCalls/c1', {
        membershipId: 'm1',
        calledOn: '2025-07-15',
        result: 'will-pay',
        recordedBy: 'officer'
      }),
      set('auditLog/x1', {
        personId: 'p1',
        action: 'membership.profile_corrected',
        fields: ['mobile'],
        timestamp: '2025-02-02T00:00:00.000Z'
      }),
      set('auditLog/x2', {
        personId: 'p1',
        action: 'membership.register_viewed',
        timestamp: '2025-02-03T00:00:00.000Z'
      })
    ]);
    await grant(['membership-admin']);
    const basic = await Register.detail(db, actor, { membershipId: 'm1' });
    assert.deepEqual(basic.joining, {
      applicationDate: '2024-01-10',
      referees: ['Referee One', 'Referee Two'],
      ecDate: '2024-02-20',
      ecReference: 'EC-24/3',
      imported: false,
      importedJoinDate: null
    });
    assert.equal(basic.receipts, null, 'receipts need finance access');
    assert.deepEqual(
      basic.timeline.map((x) => [x.on, x.kind]),
      [
        ['2025-08-01', 'suspended'],
        ['2025-02-02', 'contact-corrected'],
        ['2024-03-01', 'joined'],
        ['2024-02-21', 'approved-awaiting-fee']
      ]
    );
    assert.deepEqual(
      basic.emails.map((x) => [x.on, x.kind, x.outcome]),
      [
        ['2025-06-01', 'reminder', 'sent'],
        ['2024-03-01', 'receipt', 'sent'],
        ['2024-01-10', 'application-received', 'sent']
      ]
    );
    assert.deepEqual(basic.calls, [{ kind: 'fee', on: '2025-07-15', outcome: 'will-pay' }]);
    assert.doesNotMatch(
      JSON.stringify(basic),
      /FORM-ANSWER|INTERNAL-REASON|EMAIL-BODY|HASH|@example|MR-0002/
    );
    // Notes: short, factual, permanent; the Super Admin reads but does not write.
    await assert.rejects(
      Profile.addNote(db, actor, { membershipId: 'm1', text: 'x'.repeat(1001), requestId: 'q1' }),
      { status: 400 }
    );
    await assert.rejects(
      Profile.addNote(db, owner, { membershipId: 'm1', text: 'Owner note', requestId: 'q2' }),
      { status: 403 }
    );
    const note = { membershipId: 'm1', text: 'Asked for paper receipts.', requestId: 'q3' };
    assert.equal((await Profile.addNote(db, actor, note)).replayed, false);
    assert.equal((await Profile.addNote(db, actor, note)).replayed, true);
    await assert.rejects(Profile.addNote(db, actor, { ...note, text: 'Changed' }), { status: 409 });
    const withNote = await Register.detail(db, actor, { membershipId: 'm1' });
    assert.deepEqual(
      withNote.notes.map((n) => [n.text, n.byName]),
      [['Asked for paper receipts.', 'Officer officer']]
    );
    assert.equal(withNote.canWriteNotes, true);
    const ownerView = await Register.detail(db, owner, { membershipId: 'm1' });
    assert.equal(ownerView.notes.length, 1);
    assert.equal(ownerView.canWriteNotes, false);
    // Receipts and their PDF need finance access with an office.
    await assert.rejects(Profile.receiptPdf(db, actor, { membershipId: 'm1', receiptId: 'r1' }), {
      status: 403
    });
    await grant(['membership-admin', 'membership-finance'], 'treasurer');
    const finance = await Register.detail(db, actor, { membershipId: 'm1' });
    assert.deepEqual(
      finance.receipts.map((r) => [r.number, r.amountCents]),
      [['MR-0001', 14000]]
    );
    await assert.rejects(Profile.receiptPdf(db, actor, { membershipId: 'm2', receiptId: 'r1' }), {
      status: 404
    });
    // Search: contact search only with community access, year filter and sorting.
    const names = async (input) =>
      (await Register.search(db, actor, input)).items.map((i) => i.membershipNumber);
    assert.deepEqual(await names({ q: 'amina@example.invalid' }), []);
    await grant(['membership-admin', 'membership-community']);
    assert.deepEqual(await names({ q: 'AMINA@example.invalid' }), ['MWA-0010']);
    assert.deepEqual(await names({ q: '0400 000 001' }), ['MWA-0002']);
    assert.deepEqual(await names({ year: '2019' }), ['MWA-0010']);
    assert.deepEqual(await names({}), ['MWA-0002', 'MWA-0010', 'MWA-0001']);
    assert.deepEqual(await names({ sort: 'number' }), ['MWA-0001', 'MWA-0002', 'MWA-0010']);
    assert.deepEqual(await names({ sort: 'joined-newest' }), ['MWA-0002', 'MWA-0010', 'MWA-0001']);
    assert.deepEqual(await names({ sort: 'joined-oldest' }), ['MWA-0010', 'MWA-0002', 'MWA-0001']);
    assert.deepEqual(await names({ sort: 'standing' }), ['MWA-0002', 'MWA-0001', 'MWA-0010']);
    await assert.rejects(Register.search(db, actor, { sort: 'random' }), { status: 400 });
    await assert.rejects(Register.search(db, actor, { year: '19' }), { status: 400 });
    const found = await Register.search(db, actor, { q: 'amina@example.invalid' });
    assert.doesNotMatch(JSON.stringify(found), /@example|\+614/);
  }
);
