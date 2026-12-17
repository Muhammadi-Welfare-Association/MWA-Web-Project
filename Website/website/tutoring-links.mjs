// Tutoring enquiry destinations. The CMS stores a Form Builder link (or bare form ID);
// only the form's UUID is kept, so the result is always a same-origin registrations URL.
const FORM_ID =
  /(?:^|[^a-f0-9-])([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?![a-f0-9-])/i;
export const TUTORING_PAGE = '/tutoring/';
export const TUTORING_FALLBACK = '/?topic=Tutoring#contact';

export function tutoringFormId(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return '';
  const match = (' ' + value.trim()).match(FORM_ID);
  return match ? match[1].toLowerCase() : '';
}

export function tutoringEnquiryHref(value) {
  const id = tutoringFormId(value);
  return id ? '/registrations/?form=' + id + '&from=tutoring' : TUTORING_FALLBACK;
}

// Back destinations a registration form may return to when opened with ?from=.
const RETURN_ROUTES = {
  tutoring: { href: TUTORING_PAGE, label: 'Back to MWA Tutoring' }
};
export function registrationReturn(from) {
  return Object.hasOwn(RETURN_ROUTES, from) ? RETURN_ROUTES[from] : null;
}

// Lines of CMS text become list items; leading bullets or numbers are removed.
export function listLines(value) {
  return String(value ?? '')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-•*]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);
}
