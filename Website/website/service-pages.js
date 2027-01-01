import pages from '../shared/service-pages.json';
import {
  SERVICE_REQUESTS,
  SERVICE_TOPICS,
  serviceEnquiryHref,
  serviceFormKey
} from './service-contact.mjs';
import './service-pages.css';
import './aalim-board.css';
const route = location.pathname.replace(/\/+$/, '');
const page = pages.find((p) => route === '/services/' + p.id);
if (page) {
  const request = SERVICE_REQUESTS[page.id];
  const prefix = 'service_' + page.id.replaceAll('-', '_') + '_';
  const main = document.createElement('main');
  main.id = 'service-main';
  main.className = 'service-page wrap';
  main.tabIndex = -1;
  // Markup is static; all CMS content is assigned with textContent, never interpreted as HTML.
  main.innerHTML = `<a class="service-back" href="/#services" aria-label="Back to services" title="Back to services">←</a>
 <nav class="service-breadcrumb" aria-label="Breadcrumb"><a href="/">Home</a><span aria-hidden="true">/</span><a href="/#services">Services</a></nav>
 <section class="service-hero"><div><div class="eyebrow" data-service="eyebrow"></div><h1 data-service="title"></h1><p class="service-lead" data-service="intro"></p><a class="btn service-enquire">${request.button} <span aria-hidden="true">↗</span></a></div><figure class="service-page-photo"><img loading="eager"><figcaption data-service="photo_alt"></figcaption></figure></section>
 <div class="service-body-grid"><article class="service-prose"><p class="service-opening" data-service="body"></p><h2 data-service="section_title"></h2><p data-service="section_body"></p></article><aside class="service-contact"><div class="eyebrow">${request.eyebrow}</div><h2 data-service="contact_title"></h2><p data-service="contact_body"></p><a class="service-email"></a><a class="service-phone"></a><a class="btn alt service-enquire">${request.button} <span aria-hidden="true">↗</span></a></aside></div>
 <section class="service-more"><h2>Explore our services</h2><div class="service-siblings"></div></section>`;
  document.querySelector('#main').hidden = true;
  document.querySelector('#main').after(main);
  document.querySelector('.skip')?.setAttribute('href', '#service-main');
  const image = main.querySelector('figure img');
  let ready = false,
    photoWait;
  function showPage() {
    if (ready) return;
    ready = true;
    clearTimeout(photoWait);
    window.mwaPageReady?.();
  }
  for (const other of pages.filter((p) => p.id !== page.id)) {
    const a = document.createElement('a');
    a.href = '/services/' + other.id + '/';
    a.textContent = other.title + ' ↗';
    main.querySelector('.service-siblings').append(a);
  }
  for (const link of main.querySelectorAll('.service-enquire'))
    link.dataset.serviceEnquire = page.id;
  // The public Q&A board while it is switched on, and the Resident Aalim's own sign-in (#509).
  if (page.id === 'resident-aalim') {
    const more = main.querySelector('.service-more');
    more.insertAdjacentHTML(
      'beforebegin',
      `<section class="service-board" hidden><div><h2>Questions and answers</h2><p>Send a religious question, or read what the Resident Aalim has answered.</p></div><div class="service-board-actions"><a class="btn" href="/aalim-board/ask/">Ask Resident Aalim</a><a class="btn alt" href="/aalim-board/">Open the Q&amp;A board</a></div></section>`
    );
    more.insertAdjacentHTML(
      'afterend',
      `<p class="service-aalim-sign-in"><a href="/aalim-board/answers/">Resident Aalim sign-in</a></p>`
    );
  }
  function render() {
    const content = window.MWA_PUBLIC_CONTENT || {};
    const value = (key) => content[prefix + key] ?? page[key] ?? '';
    for (const el of main.querySelectorAll('[data-service]')) {
      el.textContent = value(el.dataset.service);
      el.dataset.cms = prefix + el.dataset.service;
    }
    const safePhoto = (() => {
      const raw = value('photo');
      if (!raw) return '';
      const candidate =
        typeof window.mwaSafePhotoUrl === 'function' ? window.mwaSafePhotoUrl(raw) : raw;
      if (!candidate) return '';
      try {
        const parsed = new URL(candidate, location.origin);
        if (
          parsed.protocol === 'https:' ||
          (parsed.origin === location.origin &&
            /^\/(?:images\/|assets\/|api\/site-images\/)/.test(parsed.pathname))
        )
          return parsed.href;
      } catch {
        return '';
      }
      return '';
    })();
    const loaded = window.mwaContentLoadFinished === true;
    main.querySelector('figure').hidden = loaded && !safePhoto;
    main.querySelector('.service-hero').classList.toggle('without-photo', loaded && !safePhoto);
    // Without a photo, the page shows the same icon panel as its card on the home page (#376).
    if (loaded && !safePhoto && !main.querySelector('.service-hero-art')) {
      const art = document.querySelectorAll('#services .service-art')[pages.indexOf(page)];
      if (art) {
        const copy = art.cloneNode(true);
        copy.classList.add('service-hero-art');
        copy.setAttribute('aria-hidden', 'true');
        main.querySelector('.service-hero').append(copy);
      }
    }
    if (loaded && safePhoto) {
      image.alt = value('photo_alt');
      if (image.getAttribute('src') !== safePhoto) image.src = safePhoto;
      if (image.complete) showPage();
      else if (!ready) {
        image.addEventListener('load', showPage, { once: true });
        image.addEventListener('error', showPage, { once: true });
        photoWait = setTimeout(showPage, 8000);
      }
    } else if (loaded) showPage();
    const email = main.querySelector('.service-email'),
      phone = main.querySelector('.service-phone');
    const rawEmail = String(value('email') || '').trim();
    const validEmail = /^[^\s<>@"'\\?#]+@[^\s<>@"'\\?#]+\.[^\s<>@"'\\?#]+$/.test(rawEmail)
      ? rawEmail
      : '';
    email.hidden = !validEmail;
    email.textContent = validEmail;
    if (validEmail) email.href = 'mailto:' + validEmail;
    else email.removeAttribute('href');
    phone.hidden = !value('phone');
    phone.textContent = value('phone');
    phone.href = 'tel:' + value('phone').replace(/[^+0-9]/g, '');
    document.title = value('title') + ' | Muhammadi Welfare Association';
  }
  window.addEventListener('mwa-content-rendered', render);
  window.addEventListener('mwa-content-load-finished', render);
  render();
}

// Every service enquiry button opens the form linked in Website CMS, or the enquiry pop-up
// with its topic chosen (#398, #402).
function updateServiceLinks() {
  const content = window.MWA_PUBLIC_CONTENT || {};
  for (const link of document.querySelectorAll('a[data-service-enquire]')) {
    const id = link.dataset.serviceEnquire;
    if (Object.hasOwn(SERVICE_TOPICS, id))
      link.setAttribute('href', serviceEnquiryHref(id, content[serviceFormKey(id)]));
  }
}
window.addEventListener('mwa-content-rendered', updateServiceLinks);
window.addEventListener('mwa-content-load-finished', updateServiceLinks);
updateServiceLinks();

// "Ask Resident Aalim" on his card and on his page, only while the Q&A board is switched on (#509).
const aalimBoard = document.querySelector('.service-board'),
  aalimCard = [...document.querySelectorAll('#services .service-card-actions')].find((actions) =>
    actions.querySelector('a[href="/services/resident-aalim/"]')
  );
if (aalimBoard || (aalimCard && location.pathname === '/'))
  fetch('/api/aalim-board/status', { cache: 'no-store' })
    .then((response) => (response.ok ? response.json() : null))
    .then((board) => {
      if (!board?.enabled) return;
      if (aalimBoard) aalimBoard.hidden = false;
      if (aalimCard) {
        const ask = document.createElement('a');
        ask.className = 'btn alt small';
        ask.href = '/aalim-board/ask/';
        ask.textContent = 'Ask Resident Aalim ↗';
        aalimCard.append(ask);
      }
    })
    .catch(() => {});
