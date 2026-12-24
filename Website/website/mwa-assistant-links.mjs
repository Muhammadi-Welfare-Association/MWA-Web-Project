// The one other site Khadim links to, for religious answers (#432).
export function safeSourceHref(href) {
  return (
    typeof href === 'string' &&
    /^https:\/\/www\.sistani\.org\/(?:english|urdu)\/(?:qa|book)\/[\d/]+(?:#[\w:~=%.-]+)?$/.test(
      href
    )
  );
}
// Only same-origin absolute paths from the server-owned catalogue are actionable.
export function safeAssistantHref(href) {
  return (
    typeof href === 'string' &&
    href.startsWith('/') &&
    !href.startsWith('//') &&
    !/[\\\r\n]/.test(href)
  );
}
