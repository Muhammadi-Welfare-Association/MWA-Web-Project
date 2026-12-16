const test = require('node:test'),
  assert = require('node:assert/strict'),
  { initializeApp, deleteApp } = require('firebase-admin/app'),
  { getFirestore } = require('firebase-admin/firestore'),
  { randomUUID } = require('node:crypto'),
  M = require('./community-identity'),
  I = require('./membership-invitations');
const FLAGS = ['MWA_MEMBERSHIP_INVITATIONS_ENABLED', 'MWA_COMMUNITY_MEMBERSHIP_CLAIM_ENABLED'],
  DAY = 24 * 60 * 60000,
  START = Date.parse('2027-02-01T01:00:00Z'),
  bad = (status) => ({ status });
test(
  'existing members are checked, invited in confirmed groups, reminded twice, then phoned',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 120000 },
  async (t) => {
    const before = FLAGS.map((k) => process.env[k]);
    FLAGS.forEach((k) => (process.env[k] = 'true'));
    const app = initializeApp(
        { projectId: 'demo-mwa-invite-' + randomUUID().slice(0, 8) },
        'invite-' + randomUUID()
      ),
      db = getFirestore(app),
      sent = [];
    t.after(async () => {
      FLAGS.forEach((k, i) => {
        if (before[i] === undefined) delete process.env[k];
        else process.env[k] = before[i];
      });
      await db.terminate();
      await deleteApp(app);
    });
    async function officer(office) {
      const email = office + '@example.invalid';
      await db.doc('users/' + office).set({ role: 'admin', email });
      await db.doc('adminAllowlist/' + email).set({
        uid: office,
        modules: ['membership-admin'],
        ...(office === 'helper' ? {} : { membershipOffice: office })
      });
      return {
        uid: office,
        token: {
          uid: office,
          email,
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' }
        }
      };
    }
    async function member(id, { status = 'active', account = false, ...profile } = {}) {
      const details = {
        firstName: id,
        lastName: 'Synthetic',
        email: id + '@example.invalid',
        mobile: '',
        ...profile
      };
      await db.doc('communityPeople/p-' + id).set({ personId: 'p-' + id, profile: details });
      await db
        .doc('memberships/' + id)
        .set({ personId: 'p-' + id, membershipNumber: 'N-' + id, category: 'ordinary', status });
      for (const hash of M.contactHashes(details)) {
        const ref = db.doc('_communityContactIndex/' + hash),
          old = (await ref.get()).data()?.personIds || [];
        await ref.set({ personIds: [...old, 'p-' + id] });
      }
      if (account) await join(id);
    }
    const join = (id) => db.doc('_communityPersonAccounts/p-' + id).set({ uid: 'u-' + id });
    const secretary = await officer('secretary'),
      president = await officer('president'),
      treasurer = await officer('treasurer'),
      helper = await officer('helper');
    await Promise.all([
      member('ann', { mobile: '+61400000001' }),
      member('bob'),
      member('cat', { mobile: '+61400000003' }),
      member('joined', { account: true }),
      member('paper', { email: '', mobile: '+61400000004' }),
      member('ended', { status: 'ceased' })
    ]);
    await member('wife', { email: 'home@example.invalid', mobile: '+61400000005' });
    await member('husband', { email: 'home@example.invalid', mobile: '+61400000005' });
    await member('twin', { firstName: 'bob' });
    const see = async (now, actor = secretary) => {
        const data = await I.list(db, actor, { now });
        return { ...data, by: Object.fromEntries(data.items.map((i) => [i.membershipId, i])) };
      },
      send = (kind, membershipIds, now, { actor = secretary, ...extra } = {}) =>
        I.confirm(
          db,
          actor,
          {
            kind,
            membershipIds,
            count: membershipIds.length,
            confirmed: true,
            requestId: randomUUID(),
            ...extra
          },
          { now }
        ),
      run = (now, mail = async (_db, m) => sent.push(m)) => I.run(db, { now, send: mail });

    // The check: who is left out, and who may need the Secretary's help.
    const first = await see(START);
    assert.equal(first.items.length, 8, 'ended memberships are not invited');
    assert.equal(first.by.joined.state, 'joined');
    assert.deepEqual(
      [first.by.paper.state, first.by.paper.emailIssue, first.by.paper.mobile],
      ['cannot-email', 'no-email', '+61400000004']
    );
    assert.equal(first.by.wife.emailIssue, 'shared-email');
    assert.equal(first.by.wife.mobileIssue, 'shared-mobile');
    assert.equal(first.by.bob.mobileIssue, 'no-mobile');
    assert.ok(first.by.bob.sameName && first.by.twin.sameName && !first.by.ann.sameName);
    assert.equal(first.by.ann.mobile, null, 'a number is shown only where a call is needed');
    assert.equal((await see(START, treasurer)).canSend, false);
    await assert.rejects(see(START, helper), bad(403));

    // Nothing goes out unless an allowed officer confirms exactly the people shown.
    await assert.rejects(send('pilot', ['ann'], START, { actor: treasurer }), bad(403));
    await assert.rejects(send('pilot', ['ann'], START, { confirmed: false }), bad(400));
    await assert.rejects(send('pilot', ['ann'], START, { count: 2 }), bad(400));
    await assert.rejects(send('pilot', ['ann', 'paper'], START), bad(409));
    await assert.rejects(send('pilot', ['joined'], START), bad(409));
    await assert.rejects(send('invite', ['ann'], START), bad(409), 'the pilot comes first');
    process.env.MWA_COMMUNITY_MEMBERSHIP_CLAIM_ENABLED = 'false';
    await assert.rejects(send('pilot', ['ann'], START), bad(503));
    assert.deepEqual(await run(START), { disabled: true });
    process.env.MWA_COMMUNITY_MEMBERSHIP_CLAIM_ENABLED = 'true';
    const requestId = randomUUID();
    assert.equal((await send('pilot', ['ann'], START, { requestId })).queued, 1);
    assert.equal((await send('pilot', ['ann'], START, { requestId })).replayed, true);
    await assert.rejects(send('pilot', ['bob'], START, { requestId }), bad(409));
    await assert.rejects(send('pilot', ['bob'], START), bad(409), 'there is one pilot');
    await run(START);
    await run(START);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'ann@example.invalid');
    assert.match(sent[0].body, /Dear ann,[^]*\/my-mwa[^]*nothing to pay/);
    assert.doesNotMatch(JSON.stringify(sent[0]), /N-ann|\+614/);

    // Two officers confirming at the same moment send once. Each person is checked again.
    const both = await Promise.allSettled([
      send('invite', ['bob', 'cat', 'twin'], START),
      send('invite', ['bob', 'cat', 'twin'], START, { actor: president })
    ]);
    assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
    await join('twin');
    await run(START, async (_db, m) => {
      if (m.to.startsWith('cat')) throw Object.assign(Error('lost'), { deliveryUncertain: true });
      sent.push(m);
    });
    assert.deepEqual(
      sent.map((m) => m.to),
      ['ann@example.invalid', 'bob@example.invalid'],
      'someone who joined in the meantime is not emailed'
    );
    const after = await see(START + DAY);
    assert.equal(after.by.cat.uncertain, true);
    assert.equal(after.by.cat.state, 'invited', 'an uncertain email is not repeated');
    assert.equal(after.by.twin.state, 'joined');

    // Reminders: two weeks apart, two at most, each confirmed, never to someone who has joined.
    await assert.rejects(send('reminder', ['ann'], START + 13 * DAY), bad(409));
    let now = START + 14 * DAY;
    await join('bob');
    assert.equal((await see(now)).by.ann.state, 'reminder-due');
    await assert.rejects(send('reminder', ['bob'], now), bad(409));
    await send('reminder', ['ann', 'cat'], now);
    await run(now);
    assert.equal(sent.length, 4);
    assert.match(sent[3].subject, /^Reminder/);
    // A returned email moves the person to the phone list.
    await db
      .doc('_membershipEmailProblems/' + M.hash(['email', 'cat@example.invalid']))
      .set({ at: new Date(now).toISOString() });
    assert.deepEqual(
      [(await see(now)).by.cat.emailIssue, (await see(now)).by.cat.mobile],
      ['undeliverable', '+61400000003']
    );
    now += 14 * DAY;
    await send('reminder', ['ann'], now);
    await run(now);
    assert.equal((await see(now + 13 * DAY)).by.ann.state, 'invited');
    now += 14 * DAY;
    assert.equal((await see(now)).by.ann.state, 'no-response');
    assert.equal((await see(now)).by.ann.mobile, '+61400000001');
    await assert.rejects(send('reminder', ['ann'], now), bad(409));
    assert.equal(sent.length, 5);

    // Calls: only the Secretary records them, once, and a "no" ends the contact.
    const call = (actor, membershipId, result, id = randomUUID()) =>
        I.recordCall(
          db,
          actor,
          { membershipId, result, calledOn: '2027-03-15', requestId: id },
          { now }
        ),
      callId = randomUUID();
    await assert.rejects(call(president, 'ann', 'spoke'), bad(403));
    assert.equal((await call(secretary, 'ann', 'declined', callId)).replayed, false);
    assert.equal((await call(secretary, 'ann', 'declined', callId)).replayed, true);
    await assert.rejects(call(secretary, 'ann', 'spoke', callId), bad(409));
    const last = await see(now);
    assert.equal(last.by.ann.state, 'declined');
    assert.equal(last.by.ann.mobile, null);
  }
);
test('an email that never left can be confirmed again, and a temporary failure is retried', () => {
  const now = START + DAY,
    state = (emails) => I.progress({ emails, calls: [], now }).state;
  assert.equal(state([{ round: 0, state: 'not-sent' }]), 'ready');
  assert.equal(state([{ round: 0, state: 'retry' }]), 'sending');
  assert.equal(
    I.progress({ reason: 'identity-review-required', emails: [], calls: [], now }).phone,
    false
  );
});
