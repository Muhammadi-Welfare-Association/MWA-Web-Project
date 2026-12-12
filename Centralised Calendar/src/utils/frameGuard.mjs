export function isSameOriginEmbedded(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false;
  try {
    if (win.self === win.top) return false;
    const parentOrigin = win.parent?.location?.origin;
    const currentOrigin = win.location?.origin;
    return Boolean(parentOrigin && currentOrigin && parentOrigin === currentOrigin);
  } catch {
    return false;
  }
}

export function redirectTopOrSelf(url = '/', win = typeof window !== 'undefined' ? window : null) {
  if (!win) return;
  try {
    if (win.top && win.top !== win && win.top.location?.origin === win.location?.origin) {
      win.top.location.replace(url);
      return;
    }
  } catch {
    // Cross-origin top frame: fall back to navigating the current window safely.
  }
  win.location?.replace(url);
}
