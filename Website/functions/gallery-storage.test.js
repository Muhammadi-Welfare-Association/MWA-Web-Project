const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  sharp = require('sharp');
const gallery = require('./gallery-storage');
test('gallery storage rejects arbitrary bucket and object keys', () => {
  assert.throws(() => gallery.configuration({}), /not configured/);
  assert.throws(() => gallery.objectKey('../original', 'preview'), /Invalid/);
  assert.throws(() => gallery.objectKey('a'.repeat(64), 'arbitrary'), /Invalid/);
  assert.equal(
    gallery.objectKey('a'.repeat(64), 'preview'),
    'previews/' + 'a'.repeat(64) + '.webp'
  );
});
test('gallery validates real bytes and produces bounded watermarked derivatives', async () => {
  const bytes = await sharp({
    create: { width: 1900, height: 1200, channels: 3, background: '#ffffff' }
  })
    .jpeg()
    .toBuffer();
  const image = await gallery.prepare(bytes, 'image/jpeg');
  assert.equal(image.original, bytes);
  assert.match(image.id, /^[a-f0-9]{64}$/);
  assert.equal(image.width, 1600);
  const thumb = await sharp(image.thumb).metadata();
  assert.equal(thumb.width, 480);
  const { data, info } = await sharp(image.preview).raw().toBuffer({ resolveWithObject: true });
  const index = ((info.height - 3) * info.width + 5) * info.channels;
  assert.ok(data[index] < 150, 'watermark bar is baked into pixels');
  assert.equal((await sharp(image.preview).metadata()).exif, undefined);
});
test('gallery rejects SVG, corrupt bytes and mismatched content types', async () => {
  await assert.rejects(gallery.prepare(Buffer.from('<svg/>'), 'image/svg+xml'));
  await assert.rejects(gallery.prepare(Buffer.from('bad'), 'image/jpeg'));
  const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#fff' } })
    .png()
    .toBuffer();
  await assert.rejects(gallery.prepare(png, 'image/jpeg'));
  await assert.rejects(gallery.prepare(Buffer.alloc(gallery.MAX_BYTES + 1), 'image/jpeg'));
});
