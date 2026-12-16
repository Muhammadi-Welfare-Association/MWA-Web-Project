(() => {
  const $ = (id) => document.getElementById(id);
  const fund = $('fund'),
    scope = $('niaz-scope'),
    date = $('niaz-date'),
    events = $('niaz-event'),
    status = $('niaz-event-status');
  const toggle = (id, on) => {
    const el = $(id);
    el.hidden = !on;
    el.disabled = !on;
  };
  const modes = [...document.querySelectorAll('input[name="donation-mode"]')];
  function sync() {
    const membership = fund.value === 'Membership Fee',
      niaz = fund.value === 'Niaz Contribution',
      specific = niaz && scope.value === 'event';
    toggle('niaz-fields', niaz);
    toggle('niaz-event-fields', specific);
    toggle('khums-fields', fund.value === 'Khums Contribution');
    toggle('fitra-fields', fund.value === 'Fitra');
    toggle('membership-fields', membership);
    for (const id of ['mode', 'mobile', 'notes']) toggle(`donation-${id}-fields`, !membership);
    $('donation-sandbox-note').hidden = membership;
    for (const choice of modes) {
      const locked = specific && choice.value !== 'one_off';
      choice.disabled = locked;
      const pill = choice.closest('label');
      if (pill) {
        if (locked) pill.title = 'Event-specific Niaz donations are one-off only.';
        else pill.removeAttribute('title');
      }
    }
    if (specific || membership) modes.find((c) => c.value === 'one_off').checked = true;
    const mode = modes.find((c) => c.checked)?.value || 'one_off';
    const opt = $('recurring-opt-in');
    opt.checked = mode !== 'one_off';
    opt.disabled = specific;
    opt.closest('.donation-recurring').hidden = !opt.checked;
    toggle('recurring-fields', opt.checked);
    toggle('one-off-fields', !membership && mode !== 'recurring_only');
    $('donation-mode-help').textContent =
      mode === 'recurring_only'
        ? 'Save your payment method securely with Stripe. No one-off donation; recurring charges start on your selected date.'
        : mode === 'both'
          ? 'Choose separate one-off and recurring amounts. Your first recurring charge is due on the date you select.'
          : 'Make a single donation today.';
    const lockNote = $('donation-mode-lock');
    if (lockNote) lockNote.hidden = !specific;
    document.querySelector('#donation-form button[type="submit"]').innerHTML = membership
      ? 'Pay membership fee with Stripe ↗'
      : mode === 'recurring_only'
        ? 'Set up recurring donation with Stripe ↗'
        : 'Continue to Stripe test checkout ↗';
  }
  modes.forEach((choice) => choice.addEventListener('change', sync));
  fund.addEventListener('change', () => {
    sync();
    if (fund.value === '313 Contribution') {
      $('amount').value = '100';
      document.querySelectorAll('[data-amount]').forEach((b) => {
        b.classList.toggle('active', b.dataset.amount === '100');
        b.setAttribute('aria-pressed', String(b.dataset.amount === '100'));
      });
    }
  });
  scope.addEventListener('change', sync);
  const linkedFund = {
    niaz: 'Niaz Contribution',
    general: 'General Donation',
    313: '313 Contribution',
    youth: 'Youth Fund',
    khums: 'Khums Contribution',
    school: 'Donation for MWA School',
    fitra: 'Fitra'
  }[new URLSearchParams(location.search).get('donationFund')];
  if (linkedFund && location.hash === '#donate') {
    // Async calendar/CMS panels above this form can move the initial browser anchor.
    const target = $('donation-form');
    let stopped = false;
    const stop = () => {
      stopped = true;
      observer.disconnect();
      for (const name of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
        window.removeEventListener(name, stop);
    };
    const align = () => {
      if (!stopped && location.hash === '#donate')
        target.scrollIntoView({ block: 'start', behavior: 'instant' });
    };
    const observer = new ResizeObserver(align);
    observer.observe(document.body);
    for (const name of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
      window.addEventListener(name, stop, { once: true, passive: true });
    window.addEventListener('hashchange', stop, { once: true });
    setTimeout(stop, 10000);
    requestAnimationFrame(align);
  }
  if (linkedFund) {
    fund.value = linkedFund;
    fund.dispatchEvent(new Event('change'));
  }
  sync();
  const message = (text) => {
    const p = document.createElement('p');
    p.className = 'tiny';
    p.textContent = text;
    return p;
  };
  let request = 0;
  date.addEventListener('change', async () => {
    const version = ++request;
    date.setCustomValidity('');
    events.replaceChildren(message('Loading events…'));
    status.textContent = '';
    if (!date.value) {
      events.replaceChildren(message('Choose a date to see its events.'));
      return;
    }
    try {
      const r = await fetch('/api/donations/events?date=' + encodeURIComponent(date.value)),
        d = await r.json();
      if (version !== request) return;
      if (!r.ok) throw Error(d.error || 'Events could not be loaded.');
      if (!d.events.length) {
        events.replaceChildren(message('No confirmed public events on this date.'));
      } else {
        const autoSelectSingle = d.events.length === 1;
        events.replaceChildren(
          ...d.events.map((e) => {
            const time = new Date(e.startAt).toLocaleTimeString('en-AU', {
              timeZone: 'Australia/Sydney',
              hour: '2-digit',
              minute: '2-digit'
            });
            const label = document.createElement('label');
            label.className = 'niaz-event-option';
            const input = document.createElement('input');
            input.type = 'radio';
            input.name = 'niaz-event';
            input.value = e.id;
            input.required = true;
            if (autoSelectSingle) input.checked = true;
            input.addEventListener('change', () => date.setCustomValidity(''));
            const text = document.createElement('span'),
              title = document.createElement('strong'),
              meta = document.createElement('small');
            title.textContent = e.title;
            meta.textContent = time + (e.venueName ? ' · ' + e.venueName : '');
            text.append(title, meta);
            label.append(input, text);
            return label;
          })
        );
      }
      status.textContent =
        d.events.length === 1
          ? '1 event found and selected for this date.'
          : d.events.length > 1
            ? 'Choose the event you want to support.'
            : 'Choose another date or select general Niaz.';
    } catch (e) {
      if (version !== request) return;
      events.replaceChildren(message('Could not load events.'));
      status.textContent = e.message;
    }
  });
  const first = $('recurring-first-date');
  function minDate() {
    first.min = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
    first.setCustomValidity(
      first.value && first.value < first.min
        ? 'The first recurring date cannot be earlier than today (Sydney time).'
        : ''
    );
  }
  first.addEventListener('input', minDate);
  first.addEventListener('focus', minDate);
  window.addEventListener('focus', minDate);
  minDate();
  const dateWraps = [...document.querySelectorAll('#donation-form .date-input-wrap')];
  function syncDatePlaceholders() {
    for (const wrap of dateWraps) {
      const input = wrap.querySelector('input[type="date"]');
      if (input) wrap.dataset.empty = String(!input.value);
    }
  }
  for (const wrap of dateWraps) {
    const input = wrap.querySelector('input[type="date"]');
    if (!input) continue;
    input.addEventListener('input', syncDatePlaceholders);
    input.addEventListener('change', syncDatePlaceholders);
  }
  const form = $('donation-form');
  if (form) form.addEventListener('reset', () => setTimeout(syncDatePlaceholders, 0));
  syncDatePlaceholders();
})();
