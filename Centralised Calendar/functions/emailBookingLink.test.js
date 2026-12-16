const test = require('node:test'),
  assert = require('node:assert/strict');
const { issueLink, service, register, hash } = require('./emailBookingLink');
const notify = require('./notifications');
function fixture() {
  let id = 0,
    conflicts = [];
  const docs = new Map(),
    sent = [];
  const ref = (path) => ({
    path,
    create: async (data) => {
      assert.ok(!docs.has(path));
      docs.set(path, data);
    },
    get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }),
    update: async (data) => docs.set(path, { ...docs.get(path), ...data })
  });
  const db = {
    doc: ref,
    collection: (path) => ({ doc: () => ref(path + '/' + ++id) }),
    runTransaction: async (fn) => {
      const writes = [];
      await fn({
        get: (r) => r.get(),
        update: (r, v) => writes.push(() => r.update(v)),
        set: (r, v) => writes.push(() => docs.set(r.path, v))
      });
      for (const write of writes) await write();
    }
  };
  const deps = {
    db,
    FieldValue: { serverTimestamp: () => new Date() },
    findOverlaps: async (...args) => {
      assert.ok(args[4]);
      return conflicts;
    },
    recomputeVenueConflicts: async () => {},
    refreshConflictNeighborhood: async () => {},
    sendAll: async (messages) => {
      sent.push(...messages);
      return [{ sent: true }];
    },
    notify,
    getHijriOverrides: async () => [],
    hijriInfoFor: () => null,
    dateKeyOf: () => '',
    logger: { error: () => {} },
    onRequest: (opts, fn) => fn,
    emailSecrets: []
  };
  const event = {
    title: 'Test request',
    status: 'pending',
    venueId: 'hall',
    venueName: 'Main Hall',
    startAt: '2026-12-10T01:00:00Z',
    endAt: '2026-12-10T03:00:00Z',
    updatedAt: 'revision1',
    contactEmail: 'requester@example.invalid'
  };
  docs.set('events/event1', event);
  return {
    docs,
    deps,
    event,
    sent,
    api: service(deps),
    conflict: () => (conflicts = [{ id: 'other' }])
  };
}
async function issued(f) {
  const links = await issueLink(f.deps.db, 'event1', f.event);
  return { links, token: new URL(links.approve).searchParams.get('t') };
}
test('tokens are hashed, scoped and expire; inspect/GET never decides', async () => {
  const f = fixture(),
    { token, links } = await issued(f);
  assert.equal(token.length, 64);
  assert.ok(f.docs.has('_bookingEmailActions/' + hash(token)));
  assert.ok(!JSON.stringify([...f.docs.values()]).includes(token));
  await f.api.inspect(token, 'approve');
  assert.equal(f.docs.get('events/event1').status, 'pending');
  assert.equal(f.sent.length, 0);
  const mail = notify.submissionAdmin({ ...f.event, id: 'event1', emailActions: links }, null, []);
  assert.ok(mail.html.includes('/booking-response?t='));
  const conflict = notify.submissionAdmin(
    { ...f.event, id: 'event1', emailActions: links, hasConflict: true },
    null,
    []
  );
  assert.ok(!conflict.html.includes('decision=approve'));
  assert.ok(conflict.html.includes('decision=reject'));
});
test('approval consumes once, audits email identity honestly and sends confirmation + ICS', async () => {
  const f = fixture(),
    { token } = await issued(f);
  assert.deepEqual(await f.api.decide(token, 'approve'), { status: 'confirmed', sent: true });
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].to, f.event.contactEmail);
  assert.equal(f.sent[0].attachments.length, 1);
  assert.equal(f.docs.get('auditLog/1').authMethod, 'email-link');
  assert.equal(f.docs.get('auditLog/1').userEmail, null);
  await assert.rejects(() => f.api.decide(token, 'approve'), /already been used/);
  assert.equal(f.sent.length, 1);
});
test('current conflicts block approval without consuming token; rejection still works', async () => {
  const f = fixture(),
    { token } = await issued(f);
  f.conflict();
  await assert.rejects(() => f.api.decide(token, 'approve'), /conflicts/);
  assert.equal(f.sent.length, 0);
  assert.equal(f.docs.get('events/event1').status, 'pending');
  assert.equal((await f.api.decide(token, 'reject')).status, 'rejected');
  assert.equal(f.sent.length, 1);
});
test('invalid, expired, stale and decided links cannot mutate bookings', async () => {
  for (const kind of ['invalid', 'expired', 'stale', 'decided']) {
    const f = fixture(),
      { token } = await issued(f);
    if (kind === 'expired')
      f.docs.get('_bookingEmailActions/' + hash(token)).expiresAt = new Date(0);
    if (kind === 'stale') f.docs.get('events/event1').updatedAt = 'changed';
    if (kind === 'decided') f.docs.get('events/event1').status = 'confirmed';
    await assert.rejects(() => f.api.decide(kind === 'invalid' ? 'bad' : token, 'approve'));
    assert.equal(f.sent.length, 0);
  }
});
test('HTTP GET is read-only; POST requires explicit confirmation and accepted origin', async () => {
  const f = fixture(),
    { token } = await issued(f),
    handler = register(f.deps).bookingEmailAction;
  let html = '',
    code;
  const res = {
    set: () => {},
    status: (n) => {
      code = n;
      return res;
    },
    send: (s) => {
      html = s;
      return res;
    }
  };
  await handler({ method: 'GET', query: { t: token, decision: 'approve' } }, res);
  assert.equal(code, 200);
  assert.match(html, /Confirm approval/);
  assert.equal(f.sent.length, 0);
  for (const body of [
    { t: token, decision: 'approve' },
    { t: token, decision: 'approve', confirm: 'yes' }
  ]) {
    await handler({ method: 'POST', body, get: () => 'https://untrusted.example' }, res);
    assert.equal(code, 400);
  }
  for (const missingOrNullOrigin of [undefined, '', 'null']) {
    await handler(
      {
        method: 'POST',
        body: { t: token, decision: 'approve', confirm: 'yes' },
        get: () => missingOrNullOrigin
      },
      res
    );
    assert.equal(code, 400);
  }
  assert.equal(f.sent.length, 0);
  await handler(
    {
      method: 'POST',
      body: { t: token, decision: 'approve', confirm: 'yes' },
      get: () => 'https://refreshed.muhammadiwelfare.org.au'
    },
    res
  );
  assert.equal(code, 200);
  assert.match(html, /Booking approved/);
  assert.equal(f.sent.length, 1);
});
