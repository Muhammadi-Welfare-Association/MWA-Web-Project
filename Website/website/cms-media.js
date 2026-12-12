// Shared static-photo rendering. URLs are constrained again on publication by the server.
const SAFE_LOCAL_PHOTO = /^\/(?:images|assets)\/[a-zA-Z0-9_./-]+$/;
const SAFE_SITE_IMAGE = /^\/api\/site-images\/[a-f0-9-]{36}$/;
export function safePhotoUrl(value) {
  if (typeof value !== 'string' || /[\r\n\\]/.test(value)) return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (SAFE_LOCAL_PHOTO.test(trimmed) && !trimmed.includes('..')) return encodeURI(trimmed);
  if (SAFE_SITE_IMAGE.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' && !u.username && !u.password) return u.href;
  } catch {}
  return '';
}
export function validPhoto(value) {
  if (typeof value !== 'string' || /[\r\n\\]/.test(value)) return false;
  if (value === '') return true;
  return safePhotoUrl(value) !== '';
}
if (typeof window !== 'undefined') {
  window.mwaSafePhotoUrl = safePhotoUrl;
  window.mwaValidPhoto = validPhoto;
  window.mwaApplyPhotos = (config) => {
    if (config) window.MWA_PUBLIC_CONTENT = config.content;
    const content = window.MWA_PUBLIC_CONTENT || {};
    for (const img of document.querySelectorAll('img[data-cms-photo]')) {
      const value = content[img.dataset.cmsPhoto];
      if (typeof value === 'string' && validPhoto(value)) {
        const safe = safePhotoUrl(value);
        if (safe && img.getAttribute('src') !== safe) img.setAttribute('src', safe);
        if (!safe) img.removeAttribute('src');
        img.hidden = !safe;
      }
      const alt = content[img.dataset.cmsAlt];
      if (typeof alt === 'string') img.alt = alt;
    }
  };
  if (typeof document !== 'undefined' && document.body && typeof MutationObserver !== 'undefined') {
    let scheduled = false;
    new MutationObserver((records) => {
      if (!records.some((r) => r.addedNodes.length) || scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        window.mwaApplyPhotos();
      });
    }).observe(document.body, { childList: true, subtree: true });
  }
}
