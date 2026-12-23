import { formBuilderId } from './learning-links.mjs';

// The four services: page id → enquiry topic. The server keeps the same topics for aalim@.
export const SERVICE_TOPICS = {
  counselling: 'Counselling',
  'community-support': 'Community support',
  'cemetery-services': 'Cemetery services',
  'resident-aalim': 'Resident Aalim'
};
// Basic details asked for service enquiries only (#398). The server accepts exactly these choices.
export const CONTACT_WAYS = ['Phone or email', 'Phone', 'Email'];
export const CALL_TIMES = ['Any time', 'Morning', 'Afternoon', 'Evening'];
// At least eight digits, with the usual spacing and an optional country code.
export const MOBILE_PATTERN = '\\+?[0-9](?:[ \\(\\)\\-]*[0-9]){7,14}';

// Wording of each service page's button and the heading above its contact panel (#402).
export const SERVICE_REQUESTS = {
  counselling: { button: 'Request Counselling', eyebrow: 'REQUEST SUPPORT' },
  'community-support': { button: 'Request Community Support', eyebrow: 'REQUEST SUPPORT' },
  'cemetery-services': { button: 'Request Cemetery Services', eyebrow: 'REQUEST ASSISTANCE' },
  'resident-aalim': { button: 'Contact the Resident Aalim', eyebrow: 'RELIGIOUS GUIDANCE' }
};

export const isServiceTopic = (topic) => Object.values(SERVICE_TOPICS).includes(topic);
export const serviceFormKey = (id) => 'service_' + id.replaceAll('-', '_') + '_enquiry_form';

/** The Form Builder form linked in Website CMS, or the contact form with the topic chosen. */
export function serviceEnquiryHref(id, value) {
  if (!Object.hasOwn(SERVICE_TOPICS, id)) return '/#contact';
  const formId = formBuilderId(value);
  return formId
    ? '/registrations/?form=' + formId + '&from=' + id
    : '/?' + new URLSearchParams({ topic: SERVICE_TOPICS[id] }) + '#contact';
}
/** Where a service's form returns to when opened with ?from=. */
export function serviceReturn(from) {
  return Object.hasOwn(SERVICE_TOPICS, from)
    ? { href: '/services/' + from + '/', label: 'Back to ' + SERVICE_TOPICS[from] }
    : null;
}
