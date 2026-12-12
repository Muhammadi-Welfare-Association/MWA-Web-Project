const test = require('node:test');
const assert = require('node:assert/strict');
const { validateContent } = require('./validateContent');
const source = require('./content-model.json').defaults;
test('current published content survives validation unchanged', () =>
  assert.deepEqual(validateContent(structuredClone(source)), source));
test('unsafe links and invalid email addresses cannot be published', () => {
  assert.equal(
    require('./content-model.json').fields.find((field) => field.key === 'resource_url_0').kind,
    'url'
  );
  const a = structuredClone(source);
  a.content.resource_url_0 = 'javascript:alert(1)';
  assert.equal(validateContent(a), null);
  const b = structuredClone(source);
  b.content.contact_email = 'invalid';
  assert.equal(validateContent(b), null);
});
test('old social news fields are accepted and dropped when saving', () => {
  const a = structuredClone(source);
  for (const key of [
    'title',
    'body',
    'item_1',
    'item_2',
    'excerpt_1',
    'excerpt_2',
    'url_1',
    'url_2'
  ])
    a.content['panel_news_' + key] = 'legacy content';
  assert.deepEqual(validateContent(a), source);
});
test('rejects unsupported palettes and custom colours', () => {
  for (const patch of [
    { palette: 'invalid' },
    { mode: 'invalid' },
    { customPrimary: 'red' },
    { useCustomPrimary: 'yes' }
  ])
    assert.equal(validateContent({ ...source, ...patch }), null);
});
test('a logo must contain raster bytes with the declared signature', () => {
  const a = structuredClone(source);
  a.logo = 'data:image/png;base64,' + Buffer.from('<svg></svg>').toString('base64');
  assert.equal(validateContent(a), null);
});
test('empty or oversized page fields are rejected', () => {
  for (const value of ['', 'x'.repeat(2001)]) {
    const a = structuredClone(source);
    a.content.copy_2 = value;
    assert.equal(validateContent(a), null);
  }
});

test('older CMS sessions receive defaults for newly introduced tutoring fields', () => {
  const a = structuredClone(source);
  for (const key of Object.keys(a.content)) if (key.startsWith('tutoring_')) delete a.content[key];
  assert.deepEqual(validateContent(a), source);
});

test('old content backups acquire public service and photo defaults', () => {
  const v = structuredClone(source);
  for (const key of Object.keys(v.content))
    if (key.startsWith('service_') || key.startsWith('photo_')) delete v.content[key];
  assert.deepEqual(validateContent(v), source);
});
test('photo URLs reject executable/data/traversal destinations and accept safe uploads', () => {
  for (const url of [
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    '//evil.test/img',
    '/images/../secret',
    'https://user:password@example.org/a.jpg'
  ]) {
    const v = structuredClone(source);
    v.content.photo_home = url;
    assert.equal(validateContent(v), null);
  }
  for (const url of [
    '/images/front-mwa.jpg',
    '/api/site-images/00000000-0000-4000-8000-000000000000',
    'https://example.org/a.jpg'
  ]) {
    const v = structuredClone(source);
    v.content.photo_home = url;
    assert(validateContent(v));
  }
});
test('optional service photos/contact fields can be blank while home photographs remain required', () => {
  const v = structuredClone(source);
  v.content.service_resident_aalim_photo = '';
  v.content.service_resident_aalim_email = '';
  assert(validateContent(v));
  v.content.photo_home = '';
  assert.equal(validateContent(v), null);
});
