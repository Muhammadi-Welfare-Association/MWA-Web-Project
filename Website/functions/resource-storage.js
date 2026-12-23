'use strict';
// Resources Library PDFs (#411), kept in the same private Cloudflare R2 bucket as MWA's website images.
const { PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { configuration } = require('./registration-poster');
const MAX_BYTES = 20 * 1024 * 1024;
function storage(env = process.env) {
  const { bucket, client } = configuration(env);
  const request = async (command) => {
    try {
      return await client.send(command);
    } catch (error) {
      console.error('R2 document storage request failed:', error.name);
      throw Object.assign(Error('Document storage is temporarily unavailable. Please try again.'), {
        status: 503
      });
    }
  };
  return {
    put: (key, body) =>
      request(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: 'application/pdf'
        })
      ),
    async get(key) {
      const result = await request(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (result.ContentLength > MAX_BYTES)
        throw Object.assign(Error('The stored document is too large.'), { status: 503 });
      return Buffer.from(await result.Body.transformToByteArray());
    },
    remove: (key) => request(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
  };
}
module.exports = { storage };
