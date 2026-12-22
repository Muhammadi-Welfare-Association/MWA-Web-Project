import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const services = JSON.parse(read('../shared/service-pages.json'));
const { TOPICS, teamMailbox } = createRequire(import.meta.url)('../functions/enquiries-core.js');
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
