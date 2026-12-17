import defaults from '../shared/tutoring-page.json';
import { listLines, tutoringEnquiryHref } from './tutoring-links.mjs';
import './service-pages.css';
import './tutoring-page.css';

const content = () => window.MWA_PUBLIC_CONTENT || {};
const value = (key) => {
  const text = content()[key];
  return typeof text === 'string' ? text : (defaults[key] ?? '');
};

// Every "Enquire about tutoring" link (home panel and this page) follows the CMS form link.
function updateEnquiryLinks() {
  const href = tutoringEnquiryHref(value('tutoring_enquiry_form'));
  for (const link of document.querySelectorAll('a[data-tutoring-enquire]'))
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
}
window.addEventListener('mwa-content-rendered', updateEnquiryLinks);
window.addEventListener('mwa-content-load-finished', updateEnquiryLinks);
if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', updateEnquiryLinks, { once: true });
else updateEnquiryLinks();

const route = location.pathname.replace(/\/+$/, '');
if (route === '/tutoring') {
  const main = document.createElement('main');
  main.id = 'tutoring-main';
  main.className = 'service-page tutoring-page wrap';
  main.tabIndex = -1;
  // Markup is static; all CMS content is assigned with textContent, never interpreted as HTML.
  main.innerHTML = `<a class="service-back" href="/#school" aria-label="Back to Learning" title="Back to Learning">←</a>
 <nav class="service-breadcrumb" aria-label="Breadcrumb"><a href="/">Home</a><span aria-hidden="true">/</span><a href="/#school">Learning</a></nav>
 <section class="service-hero tutoring-hero"><div><div class="eyebrow" data-tutoring="tutoring_page_eyebrow"></div><h1 data-tutoring="tutoring_title"></h1><p class="service-lead" data-tutoring="tutoring_page_intro"></p><a class="btn" data-tutoring-enquire href="/?topic=Tutoring#contact">Enquire about tutoring <span aria-hidden="true">↗</span></a></div>
 <dl class="tutoring-facts"><div><dt>When</dt><dd data-tutoring="tutoring_page_when"></dd></div><div><dt>Where</dt><dd data-tutoring="tutoring_page_where"></dd></div><div><dt>Who</dt><dd data-tutoring="tutoring_page_who"></dd></div></dl></section>
 <section class="tutoring-subjects" aria-labelledby="tutoring-subjects-title"><div class="tutoring-subjects-head"><h2 id="tutoring-subjects-title" data-tutoring="tutoring_page_subjects_title"></h2><p data-tutoring="tutoring_page_subjects_intro"></p></div>
 <div class="tutoring-subject-grid"><article class="tutoring-subject-card"><div class="eyebrow">PRIMARY</div><h3 data-tutoring="tutoring_page_primary_title"></h3><ul data-tutoring-list="tutoring_page_primary_subjects"></ul></article><article class="tutoring-subject-card"><div class="eyebrow">HIGH SCHOOL</div><h3 data-tutoring="tutoring_page_high_title"></h3><ul data-tutoring-list="tutoring_page_high_subjects"></ul></article></div></section>
 <div class="service-body-grid"><article class="service-prose"><p class="service-opening" data-tutoring="tutoring_page_body"></p><h2 data-tutoring="tutoring_page_how_title"></h2><ol class="tutoring-steps" data-tutoring-list="tutoring_page_how_body"></ol></article><aside class="service-contact"><div class="eyebrow">GET IN TOUCH</div><h2 data-tutoring="tutoring_page_contact_title"></h2><p data-tutoring="tutoring_page_contact_body"></p><a class="service-email"></a><a class="btn alt" data-tutoring-enquire href="/?topic=Tutoring#contact">Enquire about tutoring <span aria-hidden="true">↗</span></a></aside></div>
 <section class="service-more"><h2>Explore learning at MWA</h2><div class="service-siblings"><a href="/#school">MWA Saturday School ↗</a><a href="/registrations/">Open registrations ↗</a><a href="/#services">Community services ↗</a></div></section>`;
  const home = document.querySelector('#main');
  home.hidden = true;
  home.after(main);
  document.querySelector('.skip')?.setAttribute('href', '#tutoring-main');
  let ready = false;
  function render() {
    for (const el of main.querySelectorAll('[data-tutoring]')) {
      el.textContent = value(el.dataset.tutoring);
      el.dataset.cms = el.dataset.tutoring;
    }
    for (const list of main.querySelectorAll('[data-tutoring-list]')) {
      const items = listLines(value(list.dataset.tutoringList)).map((line) => {
        const item = document.createElement('li');
        item.textContent = line;
        return item;
      });
      list.replaceChildren(...items);
    }
    const email = main.querySelector('.service-email');
    const rawEmail = String(value('tutoring_page_email') || '').trim();
    const validEmail = /^[^\s<>@"'\\?#]+@[^\s<>@"'\\?#]+\.[^\s<>@"'\\?#]+$/.test(rawEmail)
      ? rawEmail
      : '';
    email.hidden = !validEmail;
    email.textContent = validEmail;
    if (validEmail) email.href = 'mailto:' + validEmail;
    else email.removeAttribute('href');
    updateEnquiryLinks();
    document.title = value('tutoring_title') + ' | Muhammadi Welfare Association';
    if (!ready && window.mwaContentLoadFinished === true) {
      ready = true;
      window.mwaPageReady?.();
    }
  }
  window.addEventListener('mwa-content-rendered', render);
  window.addEventListener('mwa-content-load-finished', render);
  render();
}
