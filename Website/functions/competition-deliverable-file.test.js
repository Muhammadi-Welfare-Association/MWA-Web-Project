'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const File = require('./competition-deliverable-file');
const encoded = (name, type, text) => ({ name, type, data: Buffer.from(text).toString('base64') });
test('private source files accept self-contained SVG, EPS, AI and ICO only in configured slots', async () => {
  const svg = await File.prepare(
    { formats: ['svg'] },
    encoded(
      'master.svg',
      'image/svg+xml',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="3"/></svg>'
    )
  );
  assert.equal(svg.type, 'application/octet-stream');
  assert.equal(svg.name, 'master.svg');
  const eps = await File.prepare(
    { formats: ['eps'] },
    encoded('master.eps', 'application/postscript', '%!PS-Adobe-3.0 EPSF-3.0\n%%EOF')
  );
  assert.equal(eps.type, 'application/octet-stream');
  const ai = await File.prepare(
    { formats: ['ai'] },
    encoded('master.ai', 'application/pdf', '%PDF-1.4\n%%EOF')
  );
  assert.equal(ai.type, 'application/octet-stream');
  const ico = Buffer.alloc(22);
  ico.set([0, 0, 1, 0, 1, 0]);
  ico.writeUInt32LE(1, 14);
  ico.writeUInt32LE(22, 18);
  // A directory entry must point to bytes inside the file.
  await assert.rejects(
    File.prepare(
      { formats: ['ico'] },
      { name: 'favicon.ico', type: 'image/x-icon', data: ico.toString('base64') }
    ),
    (error) => error.status === 400
  );
  const complete = Buffer.concat([ico, Buffer.from([1])]);
  assert.equal(
    (
      await File.prepare(
        { formats: ['ico'] },
        { name: 'favicon.ico', type: 'image/x-icon', data: complete.toString('base64') }
      )
    ).type,
    'application/octet-stream'
  );
});
test('private source validator rejects active SVG, forged types and unsafe names', async () => {
  const task = { formats: ['svg'] };
  for (const markup of [
    '<svg><script>alert(1)</script></svg>',
    '<!DOCTYPE svg><svg></svg>',
    '<svg><image href="https://example.org/a"/></svg>'
  ]) {
    await assert.rejects(
      File.prepare(task, encoded('master.svg', 'image/svg+xml', markup)),
      (error) => error.status === 400
    );
  }
  await assert.rejects(
    File.prepare(task, encoded('../master.svg', 'image/svg+xml', '<svg></svg>')),
    (error) => error.status === 400
  );
  await assert.rejects(
    File.prepare(task, encoded('master.svg', 'application/pdf', '<svg></svg>')),
    (error) => error.status === 400
  );
});
