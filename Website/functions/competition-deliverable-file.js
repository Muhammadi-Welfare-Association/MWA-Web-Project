'use strict';
const { createHash } = require('node:crypto');
const sharp = require('sharp');
const MAX_BYTES = 15 * 1024 * 1024;
const allowed = new Set(['png', 'jpg', 'jpeg', 'pdf', 'svg', 'ai', 'eps', 'ico']);
const fail = (message) => {
  throw Object.assign(new Error(message), { status: 400 });
};

async function prepare(task, file) {
  if (
    !file ||
    typeof file !== 'object' ||
    Array.isArray(file) ||
    typeof file.data !== 'string' ||
    typeof file.name !== 'string' ||
    typeof file.type !== 'string' ||
    file.data.length > Math.ceil(MAX_BYTES / 3) * 4 + 4
  )
    fail('Choose a supported file up to 15 MB.');
  const name = file.name.normalize('NFKC').trim(),
    extension = name.toLowerCase().split('.').at(-1);
  if (
    !name ||
    name.length > 160 ||
    name.startsWith('.') ||
    name.includes('..') ||
    // eslint-disable-next-line no-control-regex -- Check filenames for control bytes before accepting a private file.
    /[\\/:\x00-\x1f\x7f]/.test(name) ||
    !allowed.has(extension) ||
    !task.formats.includes(extension)
  )
    fail('Choose a file in a format listed for this deliverable.');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(file.data)) fail('The file data is invalid.');
  const bytes = Buffer.from(file.data, 'base64');
  if (!bytes.length || bytes.length > MAX_BYTES || bytes.toString('base64') !== file.data)
    fail('Choose a supported file up to 15 MB.');
  const types = {
    png: ['image/png'],
    jpg: ['image/jpeg'],
    jpeg: ['image/jpeg'],
    pdf: ['application/pdf'],
    svg: ['image/svg+xml'],
    ai: [
      'application/pdf',
      'application/postscript',
      'application/illustrator',
      'application/octet-stream'
    ],
    eps: ['application/postscript', 'application/eps', 'application/octet-stream'],
    ico: ['image/x-icon', 'image/vnd.microsoft.icon', 'application/octet-stream']
  };
  if (file.type && !types[extension].includes(file.type))
    fail('The file name and type must agree.');
  if (['png', 'jpg', 'jpeg'].includes(extension)) {
    try {
      const metadata = await sharp(bytes, {
        limitInputPixels: 40000000,
        failOn: 'error'
      }).metadata();
      if (
        metadata.format !== (extension === 'png' ? 'png' : 'jpeg') ||
        (metadata.pages || 1) !== 1 ||
        !metadata.width ||
        !metadata.height ||
        metadata.width * metadata.height > 40000000
      )
        fail('Choose a valid single image under 40 megapixels.');
    } catch (error) {
      if (error.status) throw error;
      fail('The image could not be decoded.');
    }
  } else if (extension === 'pdf' || extension === 'ai') {
    const pdf =
      bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) &&
      bytes.subarray(-1024).includes(Buffer.from('%%EOF'));
    const postscript =
      extension === 'ai' && bytes.subarray(0, 10).toString('ascii') === '%!PS-Adobe';
    if (!pdf && !postscript) fail('Choose a valid PDF-based or PostScript design file.');
  } else if (extension === 'eps') {
    if (bytes.subarray(0, 10).toString('ascii') !== '%!PS-Adobe') fail('Choose a valid EPS file.');
  } else if (extension === 'ico') {
    if (bytes.length < 22 || !bytes.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0])))
      fail('Choose a valid ICO file.');
    const count = bytes.readUInt16LE(4);
    if (!count || count > 100 || bytes.length < 6 + count * 16) fail('Choose a valid ICO file.');
    for (let index = 0; index < count; index++) {
      const offset = 6 + index * 16,
        size = bytes.readUInt32LE(offset + 8),
        position = bytes.readUInt32LE(offset + 12);
      if (!size || position < 6 + count * 16 || position + size > bytes.length)
        fail('Choose a valid ICO file.');
    }
  } else if (extension === 'svg') {
    let markup;
    try {
      markup = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      fail('Choose a UTF-8 SVG file.');
    }
    if (
      !/^\s*(?:<\?xml[^>]*>\s*)?<svg(?:\s|>)/i.test(markup) ||
      !/<\/svg>\s*$/i.test(markup) ||
      /<!DOCTYPE|<!ENTITY|<\s*(?:script|foreignObject|image|use|iframe|object|embed)\b|\bon[a-z]+\s*=|\b(?:xlink:)?href\s*=|url\s*\(|@import|<!\[CDATA\[/i.test(
        markup
      )
    )
      fail('Choose a self-contained SVG without scripts or external resources.');
  }
  return {
    bytes,
    type: ['png', 'jpg', 'jpeg', 'pdf'].includes(extension)
      ? types[extension][0]
      : 'application/octet-stream',
    name,
    size: bytes.length,
    digest: createHash('sha256').update(bytes).digest('hex')
  };
}
module.exports = { MAX_BYTES, prepare };
