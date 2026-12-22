import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formBuilderId,
  learningEnquiryHref,
  learningEnquiryLabel,
  registrationReturn,
  listLines,
  LEARNING_PAGES
} from './learning-links.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8');
const json = (file) => JSON.parse(read(file));
const id = '0f8fad5b-d9cb-469f-a165-70867728950e';

test('the Saturday School button offers registration only once a form is connected', () => {
  const label = (page, value) => learningEnquiryLabel(page, value, 'Enquire');
  assert.equal(
    label('saturday-school', '/registrations/?form=' + id),
    'Register for Saturday School'
  );
  assert.equal(label('saturday-school', ''), 'Enquire');
  assert.equal(label('saturday-school', 'not a form'), 'Enquire');
  assert.equal(label('tutoring', id), 'Enquire');
});

test('enquiry links use only a Form Builder form ID, otherwise the page contact topic', () => {
  for (const value of [
    id,
    ' ' + id.toUpperCase() + ' ',
    'https://mwa-community-web.web.app/registrations/?form=' + id,
    '/registrations/?form=' + id + '&shared=1'
  ]) {
    assert.equal(formBuilderId(value), id);
    for (const page of ['tutoring', 'saturday-school'])
      assert.equal(
        learningEnquiryHref(page, value),
        '/registrations/?form=' + id + '&from=' + page
      );
  }
  for (const value of [
    '',
    undefined,
    'https://evil.example/',
    'javascript:alert(1)',
    id + 'a',
    'x' + id.slice(1),
    id + '\n'
  ]) {
    assert.equal(learningEnquiryHref('tutoring', value), '/?topic=Tutoring#contact');
    assert.equal(learningEnquiryHref('saturday-school', value), '/?topic=Saturday+School#contact');
  }
  assert.equal(
    new URLSearchParams(LEARNING_PAGES['saturday-school'].fallback.split('#')[0].slice(1)).get(
      'topic'
    ),
    'Saturday School'
  );
  assert.equal(learningEnquiryHref('__proto__', id), '/#contact');
});

test('registration forms return only to known learning pages', () => {
  assert.deepEqual(registrationReturn('tutoring'), {
    href: '/tutoring/',
    label: 'Back to MWA Tutoring'
  });
  assert.deepEqual(registrationReturn('saturday-school'), {
    href: '/saturday-school/',
    label: 'Back to MWA Saturday School'
  });
  for (const from of [null, '', 'https://evil.example', '__proto__', 'constructor'])
    assert.equal(registrationReturn(from), null);
});

test('CMS list text becomes clean list lines', () => {
  assert.deepEqual(listLines('English\n\n- Maths\n2. Science \n• HSIE'), [
    'English',
    'Maths',
    'Science',
    'HSIE'
  ]);
  assert.deepEqual(listLines(undefined), []);
});

test('learning page defaults, CMS model copies and the inline index.html model agree', () => {
  const page = json('../shared/learning-pages.json'),
    model = json('../shared/content-model.json');
  assert.deepEqual(json('../functions/content-model.json'), model);
  const published = json('../shared/published-content.json').content;
  const validator = fs.readFileSync(path.join(dir, '../functions/validateContent.js'), 'utf8');
  for (const [key, value] of Object.entries(page)) {
    assert.equal(model.defaults.content[key], value, key);
    assert.equal(published[key], value, key);
    const field = model.fields.find((f) => f.key === key);
    assert(field, key + ' needs a CMS field');
    if (key.startsWith('tutoring_page_') || key.startsWith('saturday_school_')) {
      const prefix = key.startsWith('tutoring_') ? 'tutoring_' : 'saturday_school_';
      assert(validator.includes(`startsWith('${prefix}')`), prefix + ' needs a default fallback');
      assert.equal(!!field.optional, /_(?:email|enquiry_form)$/.test(key), key);
    }
  }
  const html = read('index.html'),
    start = html.indexOf('const CMS_MODEL=') + 'const CMS_MODEL='.length,
    end = html.indexOf(';let cmsState=', start);
  assert.deepEqual(JSON.parse(html.slice(start, end)), model);
});

test('home panels link to their pages and enquiry links; routes are registered', () => {
  const html = read('index.html');
  const panel = (marker) => {
    const card = html.slice(html.lastIndexOf('<article', html.indexOf(marker)));
    return card.slice(0, card.indexOf('</article>'));
  };
  const tutoring = panel('data-cms="tutoring_title"'),
    school = panel('data-cms="copy_23"');
  assert.match(tutoring, /<h3><a href="\/tutoring\/" data-cms="tutoring_title">/);
  assert.match(tutoring, /href="\/tutoring\/">Explore tutoring/);
  assert.match(
    tutoring,
    /data-learning-enquire="tutoring" href="\/\?topic=Tutoring#contact">Enquire about tutoring/
  );
  assert.match(school, /<h3><a href="\/saturday-school\/" data-cms="copy_23">/);
  assert.match(school, /href="\/saturday-school\/">Explore Saturday School/);
  assert.match(
    school,
    /data-learning-enquire="saturday-school" href="\/\?topic=Saturday\+School#contact">Registration enquiry/
  );
  assert.match(school, /parent portal/);
  for (const [route, name] of [
    ['tutoring', 'MWA Tutoring'],
    ['saturday-school', 'MWA Saturday School']
  ]) {
    assert(html.includes(`"/${route}":"${name}"`), route);
    assert(html.includes(`html[data-mwa-route="${route}"] #main`), route);
  }
  assert.match(
    html,
    /<select id="topic">[^]*?<option>Tutoring<\/option><option>Saturday School<\/option><\/select>/
  );
  const pageSource = read('learning-pages.js');
  assert.match(pageSource, /class="service-back" href="\/#school" aria-label="Back to Learning"/);
  // CMS values are only assigned with textContent; innerHTML takes the static skeleton alone.
  assert.equal((pageSource.match(/innerHTML/g) || []).length, 1);
  assert.match(pageSource, /main\.innerHTML = pageMarkup\(pageId\);/);
  assert.match(read('firebase-bridge.jsx'), /import '\.\/learning-pages\.js';/);
  assert.match(read('../functions/enquiries-core.js'), /'Saturday School'/);
});
