import { appCheckHeaders } from './app-check-headers.js';
import { addConsentBox } from './membership-consent-prompt.js';
const form = document.querySelector('#contact-form');
if (form) {
  // Links such as /?topic=Tutoring#contact preselect a listed enquiry topic.
  const requestedTopic = new URLSearchParams(location.search).get('topic');
  const topicSelect = form.querySelector('#topic');
  if (
    requestedTopic &&
    topicSelect &&
    [...topicSelect.options].some((o) => o.value === requestedTopic)
  )
    topicSelect.value = requestedTopic;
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
      status.textContent = `Thank you. Your enquiry has been received. Reference: ${data.reference}. Our team will respond by email.`;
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
