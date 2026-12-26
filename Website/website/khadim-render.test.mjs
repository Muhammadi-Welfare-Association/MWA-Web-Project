import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const here = path.dirname(fileURLToPath(import.meta.url)),
  require = createRequire(import.meta.url);
async function load(file) {
  const built = await build({
    entryPoints: [path.resolve(here, file)],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    packages: 'external',
    define: { 'import.meta.env': '{}' },
    alias: { '@calendar': path.resolve(here, '../../Centralised Calendar/src') },
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'no-firebase',
        setup(b) {
          b.onResolve({ filter: /firebase\/firebase\.js$/ }, () => ({
            path: 'firebase',
            namespace: 'fixture'
          }));
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'export const auth={currentUser:null};',
            loader: 'js'
          }));
        }
      }
    ]
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(
    require,
    module,
    module.exports
  );
  return module.exports;
}
test('Khadim switch shows its state, today’s usage and what turning it off does', async () => {
  const { KhadimSwitch } = await load(
    '../../Centralised Calendar/src/components/KhadimSettings.jsx'
  );
  const render = (enabled, voiceEnabled = false) =>
    renderToStaticMarkup(
      React.createElement(KhadimSwitch, {
        settings: {
          enabled,
          voiceEnabled,
          revision: 1,
          updatedAt: null,
          usage: { today: 34, limit: 500 },
          voiceUsage: { today: 6, limit: 100 }
        },
        busy: false,
        onChange() {}
      })
    );
  assert.match(render(true), /role="switch"[^>]*checked/);
  assert.doesNotMatch(render(false), /checked/);
  assert.match(render(true), /34 of 500/);
  assert.match(render(true), /6 of 100/);
  assert.equal(render(true, true).match(/checked=""/g).length, 2);
  assert.match(render(false, true), /Voice is not available while MWA Khadim is off/);
});
test('saving a Khadim switch says clearly what was saved', async () => {
  const { savedMessage, whoSpeaks } = await load(
    '../../Centralised Calendar/src/components/KhadimSettings.jsx'
  );
  const say = (change, enabled, voiceEnabled) => savedMessage(change, { enabled, voiceEnabled });
  assert.match(
    savedMessage({ sistaniEnabled: true }, { sistaniEnabled: true }),
    /from Sistani\.org/
  );
  assert.match(say({ voiceEnabled: true }, true, true), /Voice is on\. Open Khadim/);
  assert.match(say({ voiceEnabled: true }, false, true), /unavailable while MWA Khadim is off/);
  assert.match(say({ voiceEnabled: false }, true, false), /Voice is off/);
  assert.match(say({ enabled: false }, false, true), /Khadim is off/);
  assert.match(
    savedMessage({ googleVoiceEnabled: false }, { ashEnabled: true }),
    /Only Cedar speaks/
  );
  assert.match(whoSpeaks({ ashEnabled: true, googleVoiceEnabled: true }), /Google is the backup/);
  assert.match(whoSpeaks({ googleVoiceEnabled: true }), /Only the Google voice/);
  assert.match(whoSpeaks({}), /Nobody speaks/);
});
test('Khadim opens with only a greeting, the question box, the microphone and a short notice', async () => {
  const { default: MwaAssistant } = await load('MwaAssistant.jsx');
  const render = (voice) =>
    renderToStaticMarkup(React.createElement(MwaAssistant, { ask() {}, voice }));
  for (const part of [/Hold to ask by voice, let go to send/, /your recording is sent to Google/]) {
    assert.match(render({}), part);
    assert.doesNotMatch(render(null), part);
  }
  assert.match(render({}), /How can I help you\?/);
  // The AI warning is always in view, not behind Privacy.
  assert.match(render(null), /Khadim uses AI and can make mistakes[^]*<details/);
  assert.match(
    render({}),
    /<summary>[^]*Questions go to OpenAI or Google[^]*Privacy[^]*<\/summary>/
  );
  // Mute waits until the microphone is used; there are no language or task buttons.
  assert.doesNotMatch(render({}), /اردو|Mute voice|Book an event|Offer Niaz|Donate/);
});
test('each reply offers one main button: the guided form, or else the page', async () => {
  const { MainButton } = await load('MwaAssistant.jsx');
  const show = (...links) => renderToStaticMarkup(React.createElement(MainButton, { links }));
  const book = { id: 'book', title: 'Open event booking form', href: '/calendar/' };
  const school = { id: 'school', title: 'MWA Saturday School', href: '/saturday-school/' };
  assert.equal(show(book, school).match(/<(a|button)/g).length, 1);
  assert.match(show(book, school), /<button[^]*Book a venue/);
  assert.match(show(school, book), /<a href="\/saturday-school\/"/);
  assert.match(show({ id: 'contact', title: 'Contact', href: '/#contact' }), /Send an enquiry/);
  assert.equal(show({ id: 'x', title: 'x', href: 'https://evil.example/' }), '');
  assert.equal(show(), '');
});
test('religious answers link the exact ruling, and the taqleed question has Yes and No (#432)', async () => {
  const { SourceLinks, TaqleedChoices } = await load('MwaAssistant.jsx');
  const sources = [
    {
      title: 'Islamic Laws, Ruling 177',
      href: 'https://www.sistani.org/english/book/48/2142/#:~:text=Ruling%20177.'
    },
    { title: 'Elsewhere', href: 'https://evil.example/english/qa/1/' }
  ];
  const shown = renderToStaticMarkup(React.createElement(SourceLinks, { sources }));
  assert.match(shown, /Ruling 177<\/span> on Sistani\.org/);
  assert.equal(shown.match(/<a /g).length, 1);
  const ask = (taqleed) =>
    renderToStaticMarkup(React.createElement(TaqleedChoices, { taqleed, onAnswer() {} }));
  assert.match(ask({ step: 'taqleed', question: 'Is fish halal?' }), /Yes[^]*No/);
  assert.match(ask({ step: 'offer', question: 'کیا مچھلی حلال ہے؟' }), /جی ہاں[^]*جی نہیں/);
  assert.equal(ask({ state: 'follows' }), '');
});
test('the chat says when questions are kept, and only then (#439)', async () => {
  const { default: MwaAssistant } = await load('MwaAssistant.jsx');
  const render = (questionsKept) =>
    renderToStaticMarkup(React.createElement(MwaAssistant, { ask() {}, questionsKept }));
  assert.match(render(true), /<summary>[^]*MWA keeps them for 30 days[^]*<\/summary>/);
  assert.doesNotMatch(render(false), /30 days/);
});
test('the question list shows each question with its result, and can be filtered (#439)', async () => {
  const { KhadimQuestionList } = await load(
    '../../Centralised Calendar/src/components/KhadimQuestions.jsx'
  );
  const questions = [
    {
      id: 'a',
      question: 'Where do I park?',
      result: 'answered',
      spoken: true,
      at: '2026-12-26T01:00:00Z'
    },
    { id: 'b', question: '<b>Prawns?</b>', result: 'not_found', at: '2026-12-26T02:00:00Z' }
  ];
  const render = (list, show = '') =>
    renderToStaticMarkup(
      React.createElement(KhadimQuestionList, {
        questions: list,
        limits: { days: 30, shown: 200 },
        show,
        onShow() {},
        onDelete() {}
      })
    );
  assert.match(render(questions), /Where do I park\?[^]*Answered[^]*Spoken/);
  assert.match(render(questions), /&lt;b&gt;Prawns/);
  assert.doesNotMatch(render(questions, 'not_found'), /Where do I park/);
  assert.match(render([]), /No questions yet/);
});
test('a how-to answer links its approved guide as well as the main button', async () => {
  const { MainButton, GuideLink } = await load('MwaAssistant.jsx');
  const show = (part, links) => renderToStaticMarkup(React.createElement(part, { links }));
  const links = [
    { id: 'guide-sample', title: 'Sample guide', href: '/guides/sample.pdf#page=2' },
    { id: 'book', title: 'Open event booking form', href: '/calendar/' }
  ];
  assert.match(show(GuideLink, links), /href="\/guides\/sample\.pdf#page=2"[^]*Sample guide/);
  assert.match(show(MainButton, links), /Book a venue/);
  assert.equal(show(GuideLink, links.slice(1)), '');
  assert.equal(show(MainButton, links.slice(0, 1)), '');
});
test('joining rules and steps given to Khadim match the public Membership page', async () => {
  const { JOIN_RULES } = await load('membership-join-rules.js'),
    page = await load('membership-page.js'),
    copy = require('../functions/membership-public-copy.json');
  assert.deepEqual(
    copy.joinRules,
    JOIN_RULES.map((rule) => rule.summary)
  );
  assert.deepEqual(copy.steps, page.STEPS);
  assert.equal(copy.yearLine, page.YEAR_LINE);
});
test('Khadim can be made small and brought back, and tapping him always asks for help', async () => {
  const { default: FloatingLauncher } = await load('FloatingLauncher.jsx');
  const render = (collapsed) =>
    renderToStaticMarkup(
      React.createElement(
        FloatingLauncher,
        {
          buttonRef: { current: null },
          open: false,
          onOpen() {},
          preference: { x: 1, y: 1, collapsed },
          onPreference() {}
        },
        'Khadim'
      )
    );
  for (const collapsed of [true, false])
    assert.match(render(collapsed), /aria-label="Ask MWA Khadim for help"/);
  assert.match(render(false), /aria-label="Make Khadim smaller"/);
  assert.match(render(true), /aria-label="Bring Khadim back to full size"/);
  // The round face keeps the photo MWA can change in Website CMS.
  assert.match(render(true), /data-cms-photo="photo_khadim"/);
});
test('Khadim’s frames and walk: every frame is on its sheet and he stops with his legs together', async () => {
  const { framePosition, walkPlan, SHEETS } = await load('KhadimFigure.jsx');
  assert.equal(framePosition(0, 25), '0% 0%');
  assert.equal(framePosition(24, 25), `${(4 / 9) * 100}% 100%`);
  const plan = walkPlan(125, 160),
    half = SHEETS.walk.count / SHEETS.walk.rate / 2;
  assert(plan.from >= 125);
  assert(Math.abs(plan.seconds / half - Math.round(plan.seconds / half)) < 1e-9);
  // Moved to the far side of a wide screen, he is simply standing there.
  assert.equal(walkPlan(1800, 160), null);
  for (const src of [SHEETS.stand, SHEETS.walk.src, SHEETS.act.src])
    assert(existsSync(path.join(here, 'public', src)), src);
});
test('Khadim notes list shows each note, its switch and the limits (#364)', async () => {
  const { KhadimNotesList } = await load(
    '../../Centralised Calendar/src/components/KhadimNotes.jsx'
  );
  const render = (notes) =>
    renderToStaticMarkup(
      React.createElement(KhadimNotesList, {
        notes,
        limits: { notes: 2, length: 300 },
        busy: false,
        onChange() {}
      })
    );
  const two = render([
    { id: 'a', text: 'For Niaz, contact Salman Kazmi.', enabled: true },
    { id: 'b', text: 'Parking', enabled: false }
  ]);
  assert.match(two, /For Niaz, contact Salman Kazmi\./);
  assert.match(two, /31 of 300 characters/);
  assert.equal(two.match(/role="switch"/g).length, 2);
  assert.equal(two.match(/checked=""/g).length, 1);
  assert.match(two, /Turned off/);
  assert.match(two, /aria-label="Delete note 2"/);
  assert.match(two, /<button[^>]*disabled=""[^>]*>Add a note/);
  assert.match(two, /up to 2 notes/);
  assert.match(render([]), /There are no notes/);
});
