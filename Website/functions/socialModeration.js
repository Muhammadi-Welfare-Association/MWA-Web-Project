const { createHash } = require('node:crypto');
const sources = [
  {
    name: 'Facebook',
    url: 'https://www.facebook.com/MWA51214/',
    status: 'Account authorisation required for automatic posts'
  },
  {
    name: 'Instagram',
    url: 'https://www.instagram.com/muhammadiwelfareassociation/',
    status: 'Professional account authorisation required for automatic posts'
  },
  {
    name: 'YouTube',
    url: 'https://www.youtube.com/@mwa51214',
    status: 'Channel linked · automatic feed connection pending'
  },
  {
    name: 'TikTok',
    url: 'https://www.tiktok.com/@muhammadiwelfare',
    status: 'Account authorisation required for automatic posts'
  }
];
function postKey(url) {
  const u = new URL(url);
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    ![
      'facebook.com',
      'www.facebook.com',
      'instagram.com',
      'www.instagram.com',
      'youtube.com',
      'www.youtube.com',
      'youtu.be',
      'www.tiktok.com',
      'tiktok.com'
    ].includes(u.hostname)
  )
    throw new Error('Unsupported social post link.');
  for (const key of [...u.searchParams.keys()])
    if (/^utm_/i.test(key) || ['fbclid', 'igsh', 'igshid', 'si', '_r', '_t'].includes(key))
      u.searchParams.delete(key);
  u.searchParams.sort();
  u.hash = '';
  u.pathname = u.pathname.replace(/\/$/, '');
  return createHash('sha256').update(u.href.replace(/\/$/, '')).digest('hex');
}
function selectedPosts(content = {}) {
  return [1, 2].flatMap((n) => {
    const url = content[`panel_news_url_${n}`];
    try {
      return [
        {
          id: postKey(url),
          url,
          title: content[`panel_news_item_${n}`] || 'MWA community update',
          summary: content[`panel_news_excerpt_${n}`] || '',
          source: 'Facebook'
        }
      ];
    } catch {
      return [];
    }
  });
}
function cleanVisibility(input) {
  if (
    !input ||
    typeof input.id !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.id) ||
    typeof input.hidden !== 'boolean'
  )
    throw new Error('Choose a valid post and visibility.');
  return { id: input.id, hidden: input.hidden };
}
async function setVisibility(db, actor, input) {
  const { id, hidden } = cleanVisibility(input);
  const ref = db.doc('calendarSettings/socialModeration');
  await db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    const before = current.exists ? current.data().hiddenPostIds || [] : [];
    const after = hidden ? [...new Set([...before, id])] : before.filter((key) => key !== id);
    if (after.length > 5000) throw new Error('The moderation list is full.');
    tx.set(ref, { hiddenPostIds: after }, { merge: true });
    tx.set(db.collection('auditLog').doc(), {
      module: 'tools-automation',
      entityType: 'socialPost',
      entityId: id,
      action: hidden ? 'social.post_hidden' : 'social.post_restored',
      userId: actor.uid,
      userEmail: (actor.email || '').toLowerCase(),
      timestamp: new Date().toISOString(),
      note: hidden ? 'Hidden from website only' : 'Restored on website',
      diff: { hidden: { before: before.includes(id), after: hidden } }
    });
  });
  return { ok: true };
}
module.exports = { sources, postKey, selectedPosts, cleanVisibility, setVisibility };
