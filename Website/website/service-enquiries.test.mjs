import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as Service from './service-contact.mjs';
import { popupTopic } from './enquiry-popup-links.mjs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const services = JSON.parse(read('../shared/service-pages.json'));
const Core = createRequire(import.meta.url)('../functions/enquiries-core.js'),
  { TOPICS, teamMailbox } = Core;
const home = read('./index.html');

test('every service is a real enquiry topic for the aalim@ team (#397)', () => {
  assert.equal(services.length, 4);
  for (const { title } of services) {
    assert.ok(TOPICS.includes(title), title);
    assert.equal(teamMailbox(title), 'aalim@muhammadiwelfare.org.au');
    const href = '/?' + new URLSearchParams({ topic: title }) + '#contact';
    assert.ok(home.includes(`href="${href}" aria-label="Enquire about ${title}"`), title);
  }
});
test('the contact form, Khadim and the server offer the same topics', () => {
  const select = home.match(/<select id="topic">(.*?)<\/select>/s)[1];
  const options = [...select.matchAll(/<option>(.*?)<\/option>/g)].map((m) => m[1]);
  assert.deepEqual([...options].sort(), [...TOPICS].sort());
  const list = read('./KhadimExtraWorkflows.jsx').match(/CONTACT_TOPICS = \[(.*?)\]/s)[1];
  assert.deepEqual([...list.matchAll(/'(.*?)'/g)].map((m) => m[1]).sort(), [...TOPICS].sort());
});
test('no service button opens the old demo form', () => {
  assert.doesNotMatch(home, /data-action="support"|type==='support'/);
  assert.doesNotMatch(read('./service-pages.js'), /data-action/);
});

test('the page, server and form offer the same details and services (#398)', () => {
  assert.deepEqual(Object.values(Service.SERVICE_TOPICS), Core.SERVICE_TOPICS);
  assert.deepEqual(
    services.map((s) => [s.id, s.title]),
    Object.entries(Service.SERVICE_TOPICS)
  );
  assert.deepEqual(Service.CONTACT_WAYS, Core.CONTACT_WAYS);
  assert.deepEqual(Service.CALL_TIMES, Core.CALL_TIMES);
  for (const [id, list] of [
    ['contact-way', Core.CONTACT_WAYS],
    ['call-time', Core.CALL_TIMES]
  ]) {
    const select = home.match(new RegExp(`<select id="${id}">(.*?)</select>`, 's'))[1];
    assert.deepEqual(
      [...select.matchAll(/<option>(.*?)<\/option>/g)].map((m) => m[1]),
      list
    );
  }
});
test('details reach the team for service enquiries only, and are checked', () => {
  const input = (extra) => ({
    name: 'Visitor',
    email: 'visitor@example.com',
    message: 'Please call me.',
    requestId: 'a'.repeat(32),
    ...extra
  });
  const sent = Core.submission(
    input({
      topic: 'Counselling',
      mobile: '0400 000 000',
      contactWay: 'Phone',
      callTime: 'Evening'
    })
  );
  assert.equal(
    sent.body,
    'Please call me.\n\nMobile: 0400 000 000\nPreferred contact: Phone\nBest time to call: Evening'
  );
  const odd = Core.submission(
    input({ topic: 'Counselling', mobile: '+61 400 000 000', contactWay: 'x', callTime: {} })
  );
  assert.match(odd.body, /Preferred contact: Phone or email\nBest time to call: Any time$/);
  assert.equal(
    Core.submission(input({ topic: 'Tutoring', mobile: '0400 000 000' })).body,
    'Please call me.'
  );
  assert.equal(Core.submission(input({ topic: 'Resident Aalim' })).body, 'Please call me.');
  for (const mobile of ['123', 'call me now please', '0400 000 000\nTopic: x'])
    assert.throws(() => Core.submission(input({ topic: 'Counselling', mobile })), /mobile/);
  const pattern = new RegExp('^(?:' + Service.MOBILE_PATTERN + ')$', 'v');
  assert.ok(['0400 000 000', '+61 400-000-000'].every((v) => pattern.test(v)));
  assert.ok(!pattern.test('123'));
});
test('a form linked in Website CMS replaces the contact form for that service', () => {
  const form = 'b65956bb-e92a-4d0c-8079-8c448915d13f',
    model = JSON.parse(read('../shared/content-model.json'));
  for (const id of Object.keys(Service.SERVICE_TOPICS)) {
    const key = Service.serviceFormKey(id),
      field = model.fields.find((f) => f.key === key);
    assert.equal(model.defaults.content[key], '');
    assert.equal(field?.optional, true, key);
    assert.ok(Service.SERVICE_REQUESTS[id].button && Service.SERVICE_REQUESTS[id].eyebrow, id);
    assert.equal(
      Service.serviceEnquiryHref(id, 'https://example.org/registrations/?form=' + form),
      `/registrations/?form=${form}&from=${id}`
    );
    assert.match(Service.serviceEnquiryHref(id, 'not a form'), /^\/\?topic=.+#contact$/);
    assert.equal(Service.serviceReturn(id).href, `/services/${id}/`);
  }
  assert.equal(Service.serviceReturn('toString'), null);
});
test('an enquiry button stays at the contact form while the home page loads', () => {
  const aligned = read('./website-polish.js').match(/\[([^\]]*)\]\.includes\(id\)/)[1];
  assert.match(aligned, /'contact'/);
});
test('home enquiry buttons open the pop-up; form links open normally (#402)', () => {
  const links = [...home.matchAll(/<a[^>]*data-enquiry-popup[^>]*href="([^"]+)"/g)].map(
    (m) => m[1]
  );
  assert.equal(links.length, 6);
  for (const href of links) assert.ok(TOPICS.includes(popupTopic(href)?.topic), href);
  assert.equal(popupTopic('/?topic=Tutoring#contact').title, 'Enquire about MWA Tutoring');
  for (const href of [
    '/registrations/?form=x',
    '/#contact',
    'https://e.example/?topic=a#contact',
    null
  ])
    assert.equal(popupTopic(href), null);
  assert.match(home, /href="\/calendar\/"[^>]*>Book a Venue/);
  assert.match(read('./firebase-bridge.jsx'), /contact-form\.js';\nimport '\.\/enquiry-popup\.js/);
});
