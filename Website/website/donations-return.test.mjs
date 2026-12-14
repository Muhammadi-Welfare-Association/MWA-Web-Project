import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const source = fs.readFileSync(new URL('./donations.js', import.meta.url), 'utf8');
class Element {
  constructor() {
    this.children = [];
    this.nodes = new Map();
    this.listeners = {};
    this.dataset = {};
    this.open = false;
  }
  setAttribute() {}
  append(e) {
    this.children.push(e);
  }
  querySelector(s) {
    if (!this.nodes.has(s)) this.nodes.set(s, new Element());
    return this.nodes.get(s);
  }
  addEventListener(n, f) {
    this.listeners[n] = f;
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.listeners.close?.();
  }
  remove() {
    this.removed = true;
  }
}
function page(search, store = new Map(), { pathname = '/', hash = '#donate' } = {}) {
  const body = new Element(),
    form = new Element();
  let finish;
  const pending = new Promise((r) => (finish = r));
  const timers = [];
  const replaced = [];
  const fetches = [];
  const context = {
    document: { body, getElementById: () => form, createElement: () => new Element() },
    location: { search, pathname, hash },
    history: { replaceState: (_state, _title, url) => replaced.push(url) },
    URLSearchParams,
    URL,
    Date,
    JSON,
    AbortSignal,
    sessionStorage: {
      getItem: (k) => store.get(k) || null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k)
    },
    setTimeout: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => {},
    fetch: (url, opts) => {
      fetches.push({ url, method: opts?.method || 'GET', body: opts?.body || null });
      return pending;
    }
  };
  vm.runInNewContext(source, context);
  return {
    body,
    form,
    store,
    timers,
    replaced,
    fetches,
    finish: async (d) => {
      finish({ ok: true, json: async () => d });
      await new Promise((r) => setImmediate(r));
    }
  };
}
const result = '?donation_result=462f6162-2e5e-419b-b692-e7b36a061249';
test('open return dialog shows success without extra toast', async () => {
  const p = page(result),
    dialog = p.body.children[0];
  assert.equal(dialog.open, true);
  await p.finish({ status: 'paid', recurring: null, fulfillmentPending: false });
  assert.match(dialog.querySelector('h2').textContent, /payment confirmed/);
  assert.equal(p.body.children.length, 1);
});
test('closing pending dialog delivers nonblocking confirmation toast', async () => {
  const p = page(result),
    dialog = p.body.children[0];
  dialog.close();
  await p.finish({ status: 'paid', recurring: null, fulfillmentPending: false });
  assert.equal(dialog.open, false);
  assert.equal(p.body.children[1].className, 'donation-confirmed-toast');
  assert.equal(JSON.parse(p.store.get('mwa-donation-watch')).paid, true);
});
test('navigation resumes pending check without reopening dialog', async () => {
  const p = page(result);
  p.body.children[0].close();
  const next = page('', p.store);
  assert.equal(next.body.children[0].open, false);
  await next.finish({ status: 'paid', recurring: 'not_started', fulfillmentPending: true });
  assert.equal(next.body.children[1].className, 'donation-confirmed-toast');
  const again = page('', p.store);
  await again.finish({ status: 'paid', recurring: 'scheduled', fulfillmentPending: false });
  assert.equal(again.body.children[1].className, 'donation-confirmed-toast');
});

test('Continue browsing after already confirmed shows notification', async () => {
  const p = page(result);
  await p.finish({ status: 'paid', recurring: null, fulfillmentPending: false });
  p.body.children[0].close();
  assert.equal(p.body.children[1].className, 'donation-confirmed-toast');
});
test('explicitly dismissed notification stays dismissed on next page', async () => {
  const p = page(result);
  p.body.children[0].close();
  await p.finish({ status: 'paid', recurring: null, fulfillmentPending: false });
  p.body.children[1].querySelector('button').onclick();
  const next = page('', p.store);
  await next.finish({ status: 'paid', recurring: null, fulfillmentPending: false });
  assert.equal(next.body.children.length, 1);
});

test('recurring-only confirmation does not announce payment success', async () => {
  const p = page(result);
  await p.finish({
    status: 'setup_complete',
    donationMode: 'recurring_only',
    recurring: 'scheduled',
    firstDate: '2026-12-01',
    fulfillmentPending: false
  });
  const dialog = p.body.children[0];
  assert.match(dialog.querySelector('h2').textContent, /Recurring donation set up/);
  assert.match(dialog.querySelector('[role="status"]').textContent, /No one-off payment/);
  dialog.close();
  assert.match(p.body.children[1].querySelector('strong').textContent, /Recurring donation set up/);
});

test('donation return scrubs donation_result and donation_cancelled while preserving hash and other params', () => {
  const p = page(`${result}&utm_source=email`, new Map(), { pathname: '/', hash: '#donate' });
  assert.deepEqual(p.replaced, ['/?utm_source=email#donate']);

  const cancelled = page('?donation_cancelled=1', new Map(), { pathname: '/', hash: '#donate' });
  assert.deepEqual(cancelled.replaced, ['/#donate']);

  const plain = page('?utm_source=email', new Map(), { pathname: '/', hash: '#donate' });
  assert.deepEqual(plain.replaced, []);
});

test('initial return and Check again POST /api/donations/reconcile while resumed polling uses read-only GET status', async () => {
  const p = page(result);
  assert.equal(p.fetches[0].url, '/api/donations/reconcile');
  assert.equal(p.fetches[0].method, 'POST');
  assert.deepEqual(JSON.parse(p.fetches[0].body), { id: '462f6162-2e5e-419b-b692-e7b36a061249' });

  await p.finish({ status: 'awaiting_payment', recurring: null, fulfillmentPending: true });
  p.body.children[0].querySelector('#donation-result-retry').onclick();
  assert.equal(p.fetches[1].url, '/api/donations/reconcile');
  assert.equal(p.fetches[1].method, 'POST');

  const resumed = page('', p.store);
  assert.equal(
    resumed.fetches[0].url,
    '/api/donations/status?id=462f6162-2e5e-419b-b692-e7b36a061249'
  );
  assert.equal(resumed.fetches[0].method, 'GET');
});
