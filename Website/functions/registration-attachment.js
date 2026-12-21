'use strict';
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand
} = require('@aws-sdk/client-s3');
const { randomUUID, createHash } = require('node:crypto');
const sharp = require('sharp');
const MAX_BYTES = 5 * 1024 * 1024;
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
function configuration(env = process.env) {
  const account = env.MWA_R2_ACCOUNT_ID,
    bucket = env.MWA_R2_POSTER_BUCKET,
    accessKeyId = env.MWA_R2_ACCESS_KEY_ID,
    secretAccessKey = env.MWA_R2_SECRET_ACCESS_KEY;
  if (
    !/^[a-f0-9]{32}$/.test(account || '') ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket || '') ||
    !accessKeyId ||
    !secretAccessKey
  )
    fail(503, 'Private attachment storage is not configured.');
  return {
    bucket,
    client: new S3Client({
      region: 'auto',
      endpoint: `https://${account}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey }
    })
  };
}
function key(formId, responseId, fieldId) {
  if (
    !/^[a-f0-9-]{36}$/.test(formId) ||
    !/^[a-f0-9]{64}$/.test(responseId) ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(fieldId)
  )
    fail(400, 'Invalid attachment reference.');
  return `registration-attachments/${formId}/${responseId}/${fieldId}/${randomUUID()}`;
}
async function prepare(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.data !== 'string' ||
    value.data.length > Math.ceil(MAX_BYTES / 3) * 4 + 4 ||
    !['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(value.type) ||
    typeof value.name !== 'string' ||
    value.name.length > 160 ||
    !value.name.trim() ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value.data)
  )
    fail(400, 'Choose a supported image or PDF up to 5 MB.');
  const bytes = Buffer.from(value.data, 'base64');
  if (!bytes.length || bytes.length > MAX_BYTES || bytes.toString('base64') !== value.data)
    fail(400, 'Choose a supported image or PDF up to 5 MB.');
  if (value.type === 'application/pdf') {
    if (
      !/\.pdf$/i.test(value.name) ||
      !bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) ||
      !bytes.subarray(-1024).includes(Buffer.from('%%EOF'))
    )
      fail(400, 'Choose a valid PDF document up to 5 MB.');
    return {
      bytes,
      type: value.type,
      // eslint-disable-next-line no-control-regex -- Strip control bytes and path separators from the original filename.
      name: value.name.trim().replace(/[\\/\x00-\x1f]/g, '_'),
      size: bytes.length,
      digest: createHash('sha256').update(bytes).digest('hex')
    };
  }
  try {
    const image = sharp(bytes, { limitInputPixels: 40000000, failOn: 'error' }),
      meta = await image.metadata();
    if (
      meta.format !== value.type.slice(6) ||
      (meta.pages || 1) !== 1 ||
      !meta.width ||
      !meta.height ||
      meta.width * meta.height > 40000000
    )
      fail(400, 'Choose a valid single image under 40 megapixels.');
    return {
      bytes,
      type: value.type,
      // eslint-disable-next-line no-control-regex -- Strip control bytes and path separators from the original filename.
      name: value.name.trim().replace(/[\\/\x00-\x1f]/g, '_'),
      size: bytes.length,
      digest: createHash('sha256').update(bytes).digest('hex'),
      width: meta.width,
      height: meta.height
    };
  } catch (error) {
    if (error.status) throw error;
    fail(400, 'The image could not be decoded.');
  }
}
function storage(env = process.env, maxBytes = MAX_BYTES) {
  const { bucket, client } = configuration(env);
  async function send(command) {
    try {
      return await client.send(command);
    } catch (error) {
      console.error('R2 attachment request failed:', error.name);
      fail(503, 'Attachment storage is temporarily unavailable.');
    }
  }
  return {
    async put(objectKey, prepared) {
      await send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: prepared.bytes,
          ContentType: prepared.type,
          CacheControl: 'private, no-store'
        })
      );
    },
    async get(objectKey) {
      const result = await send(new GetObjectCommand({ Bucket: bucket, Key: objectKey }));
      if (result.ContentLength > maxBytes) fail(503, 'Stored attachment exceeds its size limit.');
      const parts = [];
      let size = 0;
      for await (const chunk of result.Body) {
        size += chunk.length;
        if (size > maxBytes) fail(503, 'Stored attachment exceeds its size limit.');
        parts.push(chunk);
      }
      return Buffer.concat(parts, size);
    },
    async remove(objectKey) {
      await send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
    }
  };
}
module.exports = { MAX_BYTES, configuration, key, prepare, storage };
