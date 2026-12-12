const test = require('node:test'),
  assert = require('node:assert/strict');
const { handle } = require('./site-images');
function database() {
  const data = new Map();
  const doc = (path) => ({
    get: async () => ({ exists: data.has(path), data: () => data.get(path) }),
    set: async (value) => data.set(path, value),
    update: async (value) => data.set(path, { ...data.get(path), ...value })
  });
  return {
    data,
    doc,
    collection: () => ({ add: async (value) => data.set('audit', value) }),
    runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, v) => r.set(v) })
  };
}
function response() {
  return {
    code: 200,
    headers: {},
    status(c) {
      this.code = c;
      return this;
    },
    set(k, v) {
      this.headers[k] = v;
      return this;
    },
    json(v) {
      this.body = v;
      return this;
    },
    send(v) {
      this.body = v;
      return this;
    }
  };
}
const request = (patch = {}) => ({
  path: '/api/site-images',
  method: 'POST',
  get: () => 'https://mwa.test',
  is: () => true,
  body: { slot: 'photo_home', image: {} },
  ...patch
});
test('CMS image writes require allowed origin, editor permission and a known photo slot', async () => {
  for (const [req, editor, code] of [
    [request({ get: () => 'https://evil.test' }), {}, 403],
    [request(), null, 401],
    [request({ body: { slot: 'secret' } }), { uid: 'a' }, 400]
  ]) {
    const db = database(),
      res = response();
    await handle(req, res, {
      db,
      origins: new Set(['https://mwa.test']),
      editorFor: async () => editor
    });
    assert.equal(res.code, code);
    assert.equal(db.data.size, 0);
  }
});
test('image upload stores bytes only in R2 and returns a reusable URL; public read never exposes metadata', async () => {
  const db = database(),
    files = new Map(),
    store = { put: async (k, v) => files.set(k, v), get: async (k) => files.get(k) };
  const res = response();
  await handle(request(), res, {
    db,
    editorFor: async () => ({ uid: 'a', email: 'editor@example.org' }),
    origins: new Set(['https://mwa.test']),
    storage: store,
    validateImage: async () => Buffer.from('decoded raster')
  });
  assert.equal(res.code, 201);
  assert.match(res.body.url, /^\/api\/site-images\/[a-f0-9-]{36}$/);
  assert.equal(files.size, 1);
  assert(!JSON.stringify([...db.data.values()]).includes('decoded raster'));
  const read = response();
  await handle(request({ path: res.body.url, method: 'GET' }), read, { db, storage: store });
  assert.equal(read.headers['Content-Type'], 'image/webp');
  assert.equal(read.body.toString(), 'decoded raster');
  assert.match(read.headers['Cache-Control'], /immutable/);
});
test('failed decoding never reaches storage and missing images are 404', async () => {
  const db = database(),
    res = response();
  await handle(request(), res, {
    db,
    editorFor: async () => ({ uid: 'a' }),
    origins: new Set(['https://mwa.test']),
    validateImage: async () => {
      throw Object.assign(Error('Invalid poster'), { status: 400 });
    }
  });
  assert.equal(res.code, 400);
  assert.equal(db.data.size, 0);
  const read = response();
  await handle(
    request({ path: '/api/site-images/00000000-0000-4000-8000-000000000000', method: 'GET' }),
    read,
    { db }
  );
  assert.equal(read.code, 404);
});
