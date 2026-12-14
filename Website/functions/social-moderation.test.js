const test = require('node:test'),
  assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { postKey, cleanVisibility, setVisibility } = require('./socialModeration');
const { buildWebsiteCorsOrigins } = require('./corsOrigins');
test('post identities ignore tracking parameters but reject external or unsafe URLs', () => {
  assert.equal(
    postKey('https://www.facebook.com/123/?utm_source=a'),
    postKey('https://www.facebook.com/123')
  );
  for (const url of [
    'javascript:alert(1)',
    'https://facebook.com.evil.test/1',
    'https://user:password@facebook.com/1'
  ])
    assert.throws(() => postKey(url));
});
test('visibility changes require a stable ID and a real boolean', () => {
  assert.throws(() => cleanVisibility({ id: 'test', hidden: true }));
  assert.throws(() => cleanVisibility({ id: 'a'.repeat(64), hidden: 'true' }));
});
test('hiding and restoring preserve other hidden posts and atomically audit the authenticated actor', async () => {
  let state = { hiddenPostIds: ['b'.repeat(64)] };
  let audit;
  const ref = {};
  const db = {
    doc: () => ref,
    collection: () => ({ doc: () => ({ audit: true }) }),
    runTransaction: async (work) =>
      work({
        get: async () => ({ exists: true, data: () => state }),
        set: (target, value) => {
          if (target === ref) state = value;
          else audit = value;
        }
      })
  };
  const actor = { uid: 'verified-user', email: 'ADMIN@example.test' };
  const id = 'a'.repeat(64);
  await setVisibility(db, actor, { id, hidden: true, userId: 'forged' });
  assert.deepEqual(state.hiddenPostIds, ['b'.repeat(64), id]);
  assert.equal(audit.userId, 'verified-user');
  assert.equal(audit.userEmail, 'admin@example.test');
  assert.equal(audit.module, 'social-media');
  assert.equal(audit.action, 'social.post_hidden');
  await setVisibility(db, actor, { id, hidden: false });
  assert.deepEqual(state.hiddenPostIds, ['b'.repeat(64)]);
  assert.equal(audit.diff.hidden.before, true);
  assert.equal(audit.diff.hidden.after, false);
});

test('distinct YouTube video IDs remain independently moderatable', () => {
  assert.notEqual(
    postKey('https://www.youtube.com/watch?v=abc'),
    postKey('https://www.youtube.com/watch?v=def')
  );
  assert.equal(
    postKey('https://www.youtube.com/watch?v=abc&si=tracking'),
    postKey('https://www.youtube.com/watch?v=abc')
  );
});

test('Website CORS allowlist excludes localhost in production and includes it only in emulator', () => {
  const prod = buildWebsiteCorsOrigins({});
  assert.equal(prod.has('https://refreshed.muhammadiwelfare.org.au'), true);
  assert.equal(prod.has('http://localhost:5174'), false);
  assert.equal(prod.has('http://127.0.0.1:5174'), false);

  const emu = buildWebsiteCorsOrigins({ FUNCTIONS_EMULATOR: 'true' });
  assert.equal(emu.has('https://refreshed.muhammadiwelfare.org.au'), true);
  assert.equal(emu.has('http://localhost:5174'), true);
  assert.equal(emu.has('http://127.0.0.1:5174'), true);

  const indexSource = readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  assert.match(indexSource, /buildWebsiteCorsOrigins\(\)/);
  assert.doesNotMatch(indexSource, /http:\/\/(?:localhost|127\.0\.0\.1):5174/);
  assert.match(indexSource, /editorFor\(req,\s*'social-media'\)/);
});
