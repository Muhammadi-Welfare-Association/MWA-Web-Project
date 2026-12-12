const { isIP } = require('node:net');

function stripPortAndZone(raw) {
  let value = raw.trim();
  if (!value) return '';

  if (value.startsWith('[')) {
    const endBracket = value.indexOf(']');
    if (endBracket === -1) return '';
    value = value.slice(1, endBracket);
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(value)) {
    value = value.slice(0, value.lastIndexOf(':'));
  }

  const zoneIndex = value.indexOf('%');
  if (zoneIndex !== -1) value = value.slice(0, zoneIndex);
  return value.trim();
}

function normalizeIp(value) {
  if (typeof value !== 'string') return '';
  let candidate = stripPortAndZone(value);
  if (!candidate) return '';

  if (/^::ffff:/i.test(candidate)) {
    const mapped = candidate.slice(7);
    if (isIP(mapped) === 4) candidate = mapped;
  }

  const version = isIP(candidate);
  if (version === 4) return candidate;
  if (version === 6) return candidate.toLowerCase();
  return '';
}

function readHeader(target, name) {
  if (!target) return '';
  if (typeof target.get === 'function') {
    const value = target.get(name);
    if (value) return value;
  }
  const headers = target.headers;
  if (!headers || typeof headers !== 'object') return '';
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (direct != null) return direct;
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key];
  }
  return '';
}

function extractForwardedClientIp(forwardedFor) {
  const combined = Array.isArray(forwardedFor)
    ? forwardedFor.join(',')
    : typeof forwardedFor === 'string'
      ? forwardedFor
      : '';
  if (!combined.trim()) return '';

  const hops = combined.split(',');
  for (let i = hops.length - 1; i >= 0; i -= 1) {
    const normalized = normalizeIp(hops[i]);
    if (normalized) return normalized;
  }
  return '';
}

function normalizeFallbackCandidate(value, allowSynthetic) {
  if (typeof value !== 'string') return '';
  const normalized = normalizeIp(value);
  if (normalized) return normalized;
  if (!allowSynthetic) return '';
  const trimmed = value.trim();
  return /^[a-zA-Z0-9._:-]{1,64}$/.test(trimmed) ? trimmed : '';
}

function extractClientIp(request, { fallback = 'unknown' } = {}) {
  const target = request?.rawRequest || request;
  if (!target || typeof target !== 'object') return fallback;

  const forwardedHeader = readHeader(target, 'x-forwarded-for');
  const hasForwardedHeader = Array.isArray(forwardedHeader)
    ? forwardedHeader.some((entry) => typeof entry === 'string' && entry.trim())
    : typeof forwardedHeader === 'string' && Boolean(forwardedHeader.trim());

  if (hasForwardedHeader) {
    const forwardedIp = extractForwardedClientIp(forwardedHeader);
    if (forwardedIp) return forwardedIp;
  }

  const fallbackCandidates = [
    target.socket?.remoteAddress,
    target.connection?.remoteAddress,
    target.ip,
    request !== target ? request.ip : ''
  ];

  for (const candidate of fallbackCandidates) {
    const resolved = normalizeFallbackCandidate(candidate, !hasForwardedHeader);
    if (resolved) return resolved;
  }

  return fallback;
}

module.exports = {
  normalizeIp,
  extractForwardedClientIp,
  extractClientIp
};
