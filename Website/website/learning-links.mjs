// Learning page destinations (MWA Tutoring, MWA Saturday School). The CMS stores a Form Builder
// link (or bare form ID); only the form's UUID is kept, so an enquiry link is always a
// same-origin registrations URL.
const FORM_ID =
  /(?:^|[^a-f0-9-])([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?![a-f0-9-])/i;

export const LEARNING_PAGES = {
  tutoring: {
    path: '/tutoring/',
    title: 'MWA Tutoring',
    fallback: '/?topic=Tutoring#contact'
  },
  'saturday-school': {
    path: '/saturday-school/',
    title: 'MWA Saturday School',
    register: 'Register for Saturday School',
    fallback: '/?topic=Saturday+School#contact'
  }
};
const page = (id) => (Object.hasOwn(LEARNING_PAGES, id) ? LEARNING_PAGES[id] : null);

export function formBuilderId(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return '';
  const match = (' ' + value.trim()).match(FORM_ID);
  return match ? match[1].toLowerCase() : '';
}

export function learningEnquiryHref(id, value) {
  const target = page(id);
  if (!target) return '/#contact';
  const formId = formBuilderId(value);
  return formId ? '/registrations/?form=' + formId + '&from=' + id : target.fallback;
}

// The button names the form it opens once one is connected (#385).
export function learningEnquiryLabel(id, value, enquire) {
  return (formBuilderId(value) && page(id)?.register) || enquire;
}

// Back destinations a registration form may return to when opened with ?from=.
export function registrationReturn(from) {
  const target = page(from);
  return target ? { href: target.path, label: 'Back to ' + target.title } : null;
}

// Lines of CMS text become list items; leading bullets or numbers are removed.
export function listLines(value) {
  return String(value ?? '')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-•*]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);
}
