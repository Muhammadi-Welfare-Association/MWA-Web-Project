const test = require('node:test'),
  assert = require('node:assert/strict');
const S = require('./mwa-ai-settings');
const { LIMITS, VOICE_LIMITS, usageDay } = require('./mwa-ai-usage');
const OWNER = 'admin@muhammadiwelfare.org.au';
const token = { uid: 'owner', email: OWNER, email_verified: true };
const actor = { uid: 'owner', token };
function database() {
  const data = new Map([['users/owner', { role: 'admin', email: OWNER }]]),
    audit = [];
  const ref = (path) => ({
    path,
    get: async () => ({ exists: data.has(path), data: () => data.get(path) })
  });
  return {
    data,
    audit,
    doc: ref,
    collection: () => ({ doc: () => ({ audit: true }) }),
    runTransaction: async (fn) =>
      fn({
        get: (r) => r.get(),
        set: (r, value) => data.set(r.path, value),
        create: (r, value) => audit.push(value)
      })
  };
}
function response() {
  const res = { code: 200, set() {} };
  res.status = (code) => ((res.code = code), res);
  res.json = (body) => ((res.body = body), res);
  return res;
}
test('Khadim is on and voice off until changed; a change is saved, audited and protected from stale saves', async () => {
  const db = database(),
    now = Date.now();
  db.data.set('_mwaAiUsage/global', { day: usageDay(now), count: 12 });
  db.data.set('_mwaAiUsage/voice', { day: usageDay(now), replies: 7, recordings: 9 });
  const first = await S.view(db, actor, now);
  assert.deepEqual([first.enabled, first.voiceEnabled, first.revision], [true, false, 0]);
  assert.deepEqual(first.usage, { today: 12, limit: LIMITS.site });
  assert.deepEqual(first.voiceUsage, { today: 7, limit: VOICE_LIMITS.replies });
  const saved = await S.save(db, actor, { enabled: false, voiceEnabled: false, revision: 0 }, now);
  assert.deepEqual([saved.enabled, saved.revision], [false, 1]);
  assert.equal(db.audit.length, 1);
  assert.equal(db.audit[0].action, 'khadim.disabled');
  assert.equal(db.audit[0].userId, 'owner');
  await assert.rejects(
    S.save(db, actor, { enabled: true, voiceEnabled: false, revision: 0 }, now),
    {
      status: 409
    }
  );
  await assert.rejects(S.save(db, actor, { enabled: true, revision: 1 }, now), { status: 400 });
  assert.equal(db.audit.length, 1);
  const voice = await S.save(db, actor, { enabled: false, voiceEnabled: true, revision: 1 }, now);
  assert.deepEqual([voice.enabled, voice.voiceEnabled], [false, true]);
  assert.deepEqual(
    db.audit.map((entry) => entry.action),
    ['khadim.disabled', 'khadim.voice_enabled']
  );
});
test('the OpenAI voice is on and Google off until changed; each switch is saved, audited and kept by older pages (#421)', async () => {
  const db = database();
  const first = await S.view(db, actor);
  assert.deepEqual([first.ashEnabled, first.googleVoiceEnabled], [true, false]);
  assert.equal(first.sistaniEnabled, false);
  assert.equal(first.questionsEnabled, false);
  const base = { enabled: true, voiceEnabled: true };
  const both = await S.save(db, actor, {
    ...base,
    ashEnabled: true,
    googleVoiceEnabled: true,
    revision: 0
  });
  assert.deepEqual([both.ashEnabled, both.googleVoiceEnabled], [true, true]);
  const google = await S.save(db, actor, {
    ...base,
    ashEnabled: false,
    googleVoiceEnabled: true,
    revision: 1
  });
  assert.deepEqual([google.ashEnabled, google.googleVoiceEnabled], [false, true]);
  // Sent by a page opened before these switches existed.
  const older = await S.save(db, actor, { enabled: true, voiceEnabled: false, revision: 2 });
  assert.deepEqual([older.ashEnabled, older.googleVoiceEnabled], [false, true]);
  assert.deepEqual(
    db.audit.map((entry) => entry.action),
    [
      'khadim.voice_enabled',
      'khadim.google_voice_enabled',
      'khadim.openai_voice_disabled',
      'khadim.voice_disabled'
    ]
  );
  await assert.rejects(S.save(db, actor, { ...base, ashEnabled: 'yes', revision: 3 }), {
    status: 400
  });
});
test('people without Tools & Automation access can neither view nor change the switch', async () => {
  const db = database(),
    other = { uid: 'x', token: { uid: 'x', email: 'x@example.org', email_verified: true } };
  await assert.rejects(S.view(db, other), { status: 403 });
  await assert.rejects(S.save(db, other, { enabled: false, voiceEnabled: true, revision: 0 }), {
    status: 403
  });
  assert.equal(db.data.has(S.PATH), false);
});
test('public status returns only on and off, and no voice while Khadim is off; the admin route needs sign-in and the MWA origin', async () => {
  const db = database();
  db.data.set(S.PATH, { enabled: false, voiceEnabled: true, revision: 3, updatedBy: 'owner' });
  assert.deepEqual((await S.status(db, response())).body, {
    enabled: false,
    voice: false,
    questions: false
  });
  db.data.set(S.PATH, { enabled: true, voiceEnabled: true, revision: 4 });
  assert.deepEqual((await S.status(db, response())).body, {
    enabled: true,
    voice: true,
    questions: false
  });
  const request = (method, headers = {}) => ({
    method,
    get: (name) => headers[name],
    is: () => true,
    body: { enabled: true, voiceEnabled: true, revision: 3 }
  });
  const deps = { db, origins: new Set(['https://mwa.test']), getAuth: () => assert.fail('auth') };
  assert.equal((await S.handle(request('GET'), response(), deps)).code, 401);
  const foreign = request('POST', { Origin: 'https://evil.test', Authorization: 'Bearer x' });
  assert.equal((await S.handle(foreign, response(), deps)).code, 403);
});
