export function normaliseVerifiedContact(method, value) {
  const text = String(value || '').trim();
  if (method === 'email') return text.toLowerCase();
  if (method === 'mobile') {
    const compact = text.replace(/[ ()-]/g, '');
    return /^04\d{8}$/.test(compact) ? '+61' + compact.slice(1) : compact;
  }
  return '';
}

export function verifiedFields(fields, method, value) {
  const type = method === 'mobile' ? 'phone' : method === 'email' ? 'email' : null;
  if (!type || !value) return {};
  return Object.fromEntries(
    fields.filter((field) => field.type === type).map((field) => [field.id, value])
  );
}
