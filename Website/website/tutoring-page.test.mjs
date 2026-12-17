import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  tutoringFormId,
  tutoringEnquiryHref,
  registrationReturn,
  listLines,
  TUTORING_FALLBACK
} from './tutoring-links.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8');
const json = (file) => JSON.parse(read(file));
const id = '0f8fad5b-d9cb-469f-a165-70867728950e';

test('tutoring enquiry links use only a Form Builder form ID, otherwise the Tutoring contact topic', () => {
  for (const value of [
    id,
    ' ' + id.toUpperCase() + ' ',
    'https://mwa-community-web.web.app/registrations/?form=' + id,
    '/registrations/?form=' + id + '&shared=1'
  ]) {
    assert.equal(tutoringFormId(value), id);
    assert.equal(tutoringEnquiryHref(value), '/registrations/?form=' + id + '&from=tutoring');
  }
  for (const value of [
    '',
    undefined,
    'https://evil.example/',
    'javascript:alert(1)',
    id + 'a',
    'x' + id.slice(1),
    id + '\n'
  ])
    assert.equal(tutoringEnquiryHref(value), TUTORING_FALLBACK);
  assert.equal(TUTORING_FALLBACK, '/?topic=Tutoring#contact');
});

test('registration forms return only to known pages', () => {
  assert.deepEqual(registrationReturn('tutoring'), {
    href: '/tutoring/',
    label: 'Back to MWA Tutoring'
  });
  for (const from of [null, '', 'https://evil.example', '__proto__', 'constructor'])
    assert.equal(registrationReturn(from), null);
});

test('CMS subject and step text becomes clean list lines', () => {
  assert.deepEqual(listLines('English\n\n- Maths\n2. Science \n• HSIE'), [
    'English',
    'Maths',
    'Science',
    'HSIE'
  ]);
  assert.deepEqual(listLines(undefined), []);
});

test('tutoring page defaults, CMS model copies and the inline index.html model agree', () => {
  const page = json('../shared/tutoring-page.json'),
    model = json('../shared/content-model.json');
  assert.deepEqual(json('../functions/content-model.json'), model);
  const published = json('../shared/published-content.json').content;
  for (const [key, value] of Object.entries(page)) {
    assert.equal(model.defaults.content[key], value, key);
    assert.equal(published[key], value, key);
    assert(key.startsWith('tutoring_'), key + ' must keep the CMS default fallback prefix');
    const field = model.fields.find((f) => f.key === key);
    assert(field, key + ' needs a CMS field');
    assert.equal(
      !!field.optional,
      key === 'tutoring_page_email' || key === 'tutoring_enquiry_form'
    );
  }
  const html = read('index.html'),
    start = html.indexOf('const CMS_MODEL=') + 'const CMS_MODEL='.length,
    end = html.indexOf(';let cmsState=', start);
  assert.deepEqual(JSON.parse(html.slice(start, end)), model);
});

test('home panel links to the tutoring page and the enquiry link; route is registered', () => {
  const html = read('index.html');
  const card = html.slice(html.indexOf('<article id="tutoring"'));
  const panel = card.slice(0, card.indexOf('</article>'));
  assert.match(panel, /<h3><a href="\/tutoring\/" data-cms="tutoring_title">/);
  assert.match(panel, /href="\/tutoring\/">Explore tutoring/);
  assert.match(
    panel,
    /data-tutoring-enquire href="\/\?topic=Tutoring#contact">Enquire about tutoring/
  );
  assert.match(html, /"\/tutoring":"MWA Tutoring"/);
  assert.match(html, /html\[data-mwa-route="tutoring"\] #main/);
  assert.match(html, /<select id="topic">[^]*?<option>Tutoring<\/option><\/select>/);
  const pageSource = read('tutoring-page.js');
  assert.match(pageSource, /class="service-back" href="\/#school" aria-label="Back to Learning"/);
  assert.equal((pageSource.match(/data-tutoring-enquire/g) || []).length, 3);
  assert.doesNotMatch(pageSource.replace(/main\.innerHTML = `[^`]*`/, ''), /innerHTML/);
  assert.match(read('firebase-bridge.jsx'), /import '\.\/tutoring-page\.js';/);
});
