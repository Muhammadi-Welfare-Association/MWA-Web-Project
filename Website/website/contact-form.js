import { appCheckHeaders } from './app-check-headers.js';
import { addConsentBox } from './membership-consent-prompt.js';
import { MOBILE_PATTERN, isServiceTopic } from './service-contact.mjs';
const form = document.querySelector('#contact-form');
if (form) {
  // Links such as /?topic=Tutoring#contact preselect a listed enquiry topic.
  // Links saved before #425 still say Cemetery services.
  const requestedTopic = new URLSearchParams(location.search)
    .get('topic')
    ?.replace(/^Cemetery services$/i, 'Funeral Services');
  const topicSelect = form.querySelector('#topic');
  if (
    requestedTopic &&
    topicSelect &&
    [...topicSelect.options].some((o) => o.value === requestedTopic)
  )
    topicSelect.value = requestedTopic;
  // Service enquiries also ask how to reach the person (#398); other topics stay as they were.
  const details = form.querySelector('#service-contact'),
    mobile = form.querySelector('#mobile');
  mobile.pattern = MOBILE_PATTERN;
  function showDetails() {
    const on = isServiceTopic(topicSelect.value);
    details.hidden = !on;
    mobile.required = on;
    for (const input of details.querySelectorAll('input,select')) input.disabled = !on;
    form.querySelector('#reply-note').textContent = on
      ? 'We will contact you the way you choose.'
      : 'We will respond by email.';
  }
  topicSelect.addEventListener('change', showDetails);
  form.addEventListener('reset', () => setTimeout(showDetails));
  showDetails();
  // Optional membership consent box (#282), shown only while switched on.
  const readConsent = addConsentBox(form.querySelector('button[type="submit"],button'));
  let requestId = '',
    signature = '';
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"],button'),
      status = document.querySelector('#contact-status');
    const value = {
      name: form.querySelector('#name').value,
      email: form.querySelector('#email').value,
      topic: form.querySelector('#topic').value,
      message: form.querySelector('#message').value,
      website: form.querySelector('[name="website"]')?.value || '',
      ...(isServiceTopic(topicSelect.value)
        ? {
            mobile: mobile.value,
            contactWay: form.querySelector('#contact-way').value,
            callTime: form.querySelector('#call-time').value
          }
        : {}),
      ...readConsent()
    };
    const next = JSON.stringify(value);
    if (next !== signature) {
      signature = next;
      requestId = crypto.randomUUID();
    }
    button.disabled = true;
    status.textContent = 'Sending your enquiry…';
    try {
      const response = await fetch('/api/enquiries/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await appCheckHeaders()) },
        body: JSON.stringify({ ...value, requestId })
      });
      const data = await response.json();
      if (!response.ok)
        throw Error(data.error || 'Your enquiry could not be sent. Please try again.');
      status.textContent = `Thank you. Your enquiry has been received. Reference: ${data.reference}. ${value.mobile ? 'Our team will contact you.' : 'Our team will respond by email.'}`;
      form.reset();
      requestId = '';
      signature = '';
    } catch (error) {
      status.textContent =
        error.message ||
        'Could not connect. Please try again or email info@muhammadiwelfare.org.au.';
    } finally {
      button.disabled = false;
    }
  };
}
