// Metadata-only migration. Supply a short-lived gcloud OAuth token on stdin; never write it to disk.
const { indexFields } = require('../donation-records');
const token = require('node:fs').readFileSync(0, 'utf8').trim();
const root =
  'https://firestore.googleapis.com/v1/projects/project-7a4fb531-414f-4ade-88e/databases/(default)/documents';
function decode(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if (v.arrayValue) return (v.arrayValue.values || []).map(decode);
  if (v.mapValue)
    return Object.fromEntries(
      Object.entries(v.mapValue.fields || {}).map(([k, v]) => [k, decode(v)])
    );
  return null;
}
async function request(url, options = {}) {
  const r = await fetch(url, {
    ...options,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  });
  if (!r.ok) throw Error('HTTP ' + r.status);
  return r.json();
}
(async () => {
  let page = '',
    count = 0;
  do {
    const data = await request(
      root +
        '/_stripeSandboxDonations?pageSize=250' +
        (page ? '&pageToken=' + encodeURIComponent(page) : '')
    );
    const writes = (data.documents || []).map((doc) => {
      const d = Object.fromEntries(
        Object.entries(doc.fields || {}).map(([k, v]) => [k, decode(v)])
      );
      const idx = indexFields(d, doc.name.split('/').pop());
      return {
        update: {
          name: doc.name,
          fields: {
            searchKeys: {
              arrayValue: { values: idx.searchKeys.map((stringValue) => ({ stringValue })) }
            },
            recurringMode: { stringValue: idx.recurringMode },
            recordVersion: { integerValue: '2' }
          }
        },
        updateMask: { fieldPaths: ['searchKeys', 'recurringMode', 'recordVersion'] },
        currentDocument: { exists: true }
      };
    });
    if (writes.length)
      await request(root + ':commit', { method: 'POST', body: JSON.stringify({ writes }) });
    count += writes.length;
    page = data.nextPageToken || '';
  } while (page);
  console.log(
    'Search metadata updated for ' + count + ' donations; no contact details invented or printed.'
  );
})().catch((e) => {
  console.error('Metadata migration failed: ' + e.message + '; safe to retry.');
  process.exitCode = 1;
});
