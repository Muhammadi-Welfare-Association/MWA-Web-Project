import './enquiry-popup.css';
import { popupTopic } from './enquiry-popup-links.mjs';

// Enquiry buttons open the real contact form in a pop-up with the topic chosen (#402). The form
// itself is moved into the pop-up and back, so sending, checks and recipients stay in one place.
const form = document.querySelector('#contact-form');
if (form && typeof HTMLDialogElement === 'function') {
  const dialog = document.createElement('dialog');
  dialog.id = 'enquiry-dialog';
  dialog.setAttribute('aria-labelledby', 'enquiry-dialog-title');
  dialog.innerHTML =
    '<button type="button" class="close" aria-label="Close enquiry form">×</button><div class="eyebrow">SEND AN ENQUIRY</div><h2 id="enquiry-dialog-title"></h2>';
  document.body.append(dialog);
  const place = document.createComment('contact form'),
    topic = form.querySelector('#topic'),
    status = form.querySelector('#contact-status');
  form.before(place);
  let opener = null,
    chosen = '';
  const choose = () => {
    topic.value = chosen;
    topic.dispatchEvent(new Event('change'));
  };
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    const link = event.target.closest?.(
      'a[data-enquiry-popup],a[data-learning-enquire],a[data-service-enquire]'
    );
    const wanted = link && popupTopic(link.getAttribute('href'));
    if (!wanted || ![...topic.options].some((o) => o.value === wanted.topic)) return;
    event.preventDefault();
    if (dialog.open) return;
    opener = link;
    chosen = wanted.topic;
    dialog.querySelector('h2').textContent = wanted.title;
    status.textContent = '';
    dialog.append(form);
    choose();
    dialog.showModal();
    dialog.scrollTop = 0;
    form.querySelector('#name').focus({ preventScroll: true });
  });
  // Clearing the form, or sending it, keeps the topic of the button that opened the pop-up.
  form.addEventListener('reset', () => setTimeout(() => dialog.open && choose()));
  // Runs at once when a button closes the pop-up; the browser's own close event can come later,
  // even after the pop-up has been opened again.
  const putBack = () => {
    if (dialog.open || !dialog.contains(form)) return;
    place.after(form);
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  };
  dialog.querySelector('.close').addEventListener('click', () => {
    dialog.close();
    putBack();
  });
  dialog.addEventListener('close', putBack);
}
