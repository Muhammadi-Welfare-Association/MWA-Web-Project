const test = require('node:test'),
  assert = require('node:assert/strict'),
  P = require('./community-password'),
  M = require('./community-identity');
function setup() {
  const docs = new Map(),
    calls = [],
    user = {
      uid: 'u',
      email: 'test@example.invalid',
      emailVerified: true,
      phoneNumber: '+61412345678'
    };
  docs.set('_communityLoginIdentifiers/' + M.hash(['mobile', user.phoneNumber]), { uid: 'u' });
  const ref = (path) => ({
    path,
    get: async () => ({ exists: docs.has(path), data: () => docs.get(path) })
  });
  const db = {
    doc: ref,
    runTransaction: async (fn) =>
      fn({ get: (r) => r.get(), set: (r, value) => docs.set(r.path, value) })
  };
  const auth = {
    getUserByEmail: async (email) => {
      if (email !== user.email) throw Error('unknown');
      return user;
    },
    getUser: async () => user,
    verifyIdToken: async (_, revoked) => {
      assert.equal(revoked, true);
      return { uid: 'u', email: user.email, firebase: { sign_in_provider: 'password' } };
    },
    createCustomToken: async (uid, claims) => {
      assert.equal(uid, 'u');
      assert.equal(claims.mwaPasswordLogin, true);
      assert.equal(Number.isSafeInteger(claims.mwaPasswordVerifiedAt), true);
      return 'synthetic-custom-token';
    }
  };
  const options = {
    enabled: true,
    apiKey: 'local-test-key',
    network: 'test-network',
    fetchImpl: async (url, input) => {
      calls.push({ url, body: JSON.parse(input.body) });
      return { ok: true, json: async () => ({ idToken: 'synthetic-id-token' }) };
    }
  };
  return { db, docs, user, auth, calls, options };
}
test('email and verified indexed mobile resolve the same managed password and UID without exposing aliases', async () => {
  for (const identifier of ['test@example.invalid', '0412345678']) {
    const e = setup(),
      result = await P.login(
        e.db,
        e.auth,
        { identifier, password: 'synthetic-password' },
        e.options
      );
    assert.deepEqual(result, { customToken: 'synthetic-custom-token' });
    assert.equal(e.calls[0].body.email, e.user.email);
    assert.equal(
      [...e.docs.values()].some((value) => JSON.stringify(value).includes('synthetic-password')),
      false
    );
    assert.equal(JSON.stringify(result).includes(e.user.email), false);
  }
});
test('missing/changed identifiers, wrong-password and disabled accounts use generic failure and never mint a session', async () => {
  for (const mode of ['unknown', 'changed-phone', 'wrong-password', 'disabled', 'unverified']) {
    const e = setup();
    let issued = false;
    e.auth.createCustomToken = async () => {
      issued = true;
      return 'bad';
    };
    let identifier = e.user.email;
    if (mode === 'unknown') identifier = 'unknown@example.invalid';
    if (mode === 'changed-phone') {
      identifier = '0412345678';
      e.user.phoneNumber = '+61499999999';
    }
    if (mode === 'disabled') e.user.disabled = true;
    if (mode === 'unverified') e.user.emailVerified = false;
    if (mode === 'wrong-password')
      e.options.fetchImpl = async () => ({
        ok: false,
        json: async () => ({ error: 'INVALID_PASSWORD' })
      });
    await assert.rejects(P.login(e.db, e.auth, { identifier, password: 'wrong' }, e.options), {
      status: 401,
      message: P.GENERIC
    });
    assert.equal(issued, false);
  }
});
test('an admin email signs in to My MWA as an ordinary user, with a session Admin refuses', async () => {
  const e = setup(),
    { resolveAdmin } = require('./moduleAccess');
  let claims;
  e.docs.set('users/u', { role: 'admin', email: e.user.email });
  e.docs.set('adminAllowlist/' + e.user.email, { uid: 'u', modules: ['membership-admin'] });
  e.auth.createCustomToken = async (_, value) => {
    claims = value;
    return 'ordinary';
  };
  const result = await P.login(
    e.db,
    e.auth,
    { identifier: e.user.email, password: 'synthetic-password' },
    e.options
  );
  assert.deepEqual(result, { customToken: 'ordinary' });
  const token = (provider, extra) => ({
    email: e.user.email,
    email_verified: true,
    firebase: { sign_in_provider: provider },
    ...extra
  });
  assert.equal(await resolveAdmin(e.db, 'u', token('custom', claims)), null);
  assert.equal(await resolveAdmin(e.db, 'u', token('custom')), null);
  assert.equal(await resolveAdmin(e.db, 'u', token('phone')), null);
  // Control: the registered Google sign-in still works, and password sign-in stays off.
  assert.equal((await resolveAdmin(e.db, 'u', token('google.com'))).uid, 'u');
  e.docs.set('calendarSettings/auth', { passwordLoginDisabled: true });
  assert.equal(await resolveAdmin(e.db, 'u', token('password')), null);
  assert.equal(
    await resolveAdmin(e.db, 'u', { ...token('google.com'), email: 'other@example.invalid' }),
    null
  );
});
test('password gateway is off without configuration; attempt buckets limit guessing', async () => {
  const e = setup();
  await assert.rejects(
    P.login(
      e.db,
      e.auth,
      { identifier: e.user.email, password: 'x' },
      { ...e.options, enabled: false }
    ),
    { status: 503 }
  );
  for (let i = 0; i < 5; i++) await P.rateLimit(e.db, 'identifier', 'network', 100);
  await assert.rejects(P.rateLimit(e.db, 'identifier', 'network', 100), { status: 429 });
  await P.rateLimit(e.db, 'identifier', 'network', 1000000);
});
test('community custom sessions cannot access the owner/admin module boundary', async () => {
  const { resolveAdmin } = require('./moduleAccess'),
    { decideSignIn, sessionAllowed } = require('./adminAccess');
  const token = {
    uid: 'owner',
    email: 'admin@muhammadiwelfare.org.au',
    email_verified: true,
    mwaPasswordLogin: true,
    firebase: { sign_in_provider: 'custom' }
  };
  assert.equal(
    await resolveAdmin(
      {
        doc() {
          throw Error('must reject before admin data reads');
        }
      },
      token.uid,
      token,
      'membership-admin'
    ),
    null
  );
  assert.equal(sessionAllowed({ provider: 'custom', passwordLoginDisabled: false }), false);
  assert.equal(sessionAllowed({ provider: 'phone', passwordLoginDisabled: false }), false);
  assert.equal(
    decideSignIn({
      email: token.email,
      provider: 'custom',
      emailVerified: true,
      allowlisted: true,
      uid: 'owner'
    }).action,
    'deny'
  );
});

test('only contact and trusted network identifiers reach lookup/rate hashes; credentials stay in the Firebase provider request', async () => {
  const e = setup(),
    original = M.hash,
    hashed = [];
  M.hash = (value) => {
    hashed.push(value);
    return original(value);
  };
  try {
    await P.login(
      e.db,
      e.auth,
      { identifier: '0412345678', password: 'RAW-CREDENTIAL-DO-NOT-HASH' },
      { ...e.options, apiKey: 'CONFIG-KEY-DO-NOT-HASH' }
    );
    assert.ok(hashed.length >= 3);
    assert.doesNotMatch(JSON.stringify(hashed), /RAW-CREDENTIAL|CONFIG-KEY/);
    assert.deepEqual(hashed, [
      ['identifier', '+61412345678'],
      ['network', 'test-network'],
      ['mobile', '+61412345678']
    ]);
    assert.doesNotMatch(JSON.stringify([...e.docs.values()]), /RAW-CREDENTIAL|CONFIG-KEY/);
    assert.equal(e.calls[0].body.password, 'RAW-CREDENTIAL-DO-NOT-HASH');
  } finally {
    M.hash = original;
  }
});
