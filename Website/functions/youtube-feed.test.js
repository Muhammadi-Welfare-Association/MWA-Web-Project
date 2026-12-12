const test = require('node:test'),
  assert = require('node:assert/strict');
const { completed, fetchFeed } = require('./youtube-feed');
const video = (id, date, extra = {}) => ({
  id,
  snippet: { title: id },
  status: { privacyStatus: 'public', embeddable: true },
  liveStreamingDetails: { actualEndTime: date },
  ...extra
});
test('feed selects five completed public broadcasts in actual completion order', () => {
  const list = Array.from({ length: 7 }, (_, i) =>
    video('abcdefghij' + i, `2026-10-${10 + i}T10:00:00Z`)
  );
  list.push(
    video('private0001', '2026-11-01T00:00:00Z', { status: { privacyStatus: 'private' } }),
    video('upcoming001', null),
    video('bad/id', '2026-11-01T00:00:00Z')
  );
  assert.deepEqual(
    completed(list).map((v) => v.id),
    ['abcdefghij6', 'abcdefghij5', 'abcdefghij4', 'abcdefghij3', 'abcdefghij2']
  );
});
test('fetch validates metadata and follows uploads pages behind ordinary uploads', async () => {
  let pages = 0;
  const result = await fetchFeed('fixture', async (url) => ({
    ok: true,
    json: async () => {
      if (url.pathname.endsWith('/channels'))
        return {
          items: [{ id: 'channel', contentDetails: { relatedPlaylists: { uploads: 'uploads' } } }]
        };
      if (url.pathname.endsWith('/playlistItems')) {
        pages++;
        assert.equal(url.searchParams.get('playlistId'), 'uploads');
        return {
          items: [{ contentDetails: { videoId: 'abcdefghij' + pages } }],
          ...(pages === 1 ? { nextPageToken: 'next' } : {})
        };
      }
      return { items: [video(url.searchParams.get('id'), '2026-10-12T10:00:00Z')] };
    }
  }));
  assert.equal(result.items.length, 2);
  assert.equal(pages, 2);
  assert.equal(result.scanLimited, false);
});

test('partial channel scans never publish an inaccurate top five', async () => {
  await assert.rejects(
    () =>
      fetchFeed('fixture', async (url) => ({
        ok: true,
        json: async () =>
          url.pathname.endsWith('/channels')
            ? { items: [{ id: 'c', contentDetails: { relatedPlaylists: { uploads: 'u' } } }] }
            : { items: [], nextPageToken: 'more' }
      })),
    /scan limit/
  );
});
