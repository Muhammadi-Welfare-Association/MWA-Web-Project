import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as M from './reciters-model.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
// The screens are rendered for real; only the sign-in, network and icon layers are replaced.
const stubs = {
  name: 'stubs',
  setup(b) {
    b.onResolve({ filter: /^@calendar\/|reciters-client\.js$/ }, (a) => ({
      path: a.path,
      namespace: 'stub'
    }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      loader: 'js',
      contents: `export const useAuth = () => globalThis.__session;
        export default () => null;
        export const recitersApi = async () => ({}),
          startBookingVerification = () => {}, verifyBookingMobile = () => {},
          contactError = () => '', verificationPhone = (v) => v;`
    }));
    b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
  }
};
async function load(name) {
  const dir = await mkdtemp(join(here, '.reciters-test-'));
  try {
    const result = await build({
      entryPoints: [join(here, name)],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'node',
      jsx: 'automatic',
      external: ['react', 'react/jsx-runtime', 'react-dom', 'lucide-react'],
      plugins: [stubs]
    });
    const file = join(dir, 'page.mjs');
    await writeFile(file, result.outputFiles[0].text);
    return await import(pathToFileURL(file).href);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const event = {
    id: 'e1',
    title: 'Test programme',
    startAt: '2027-02-01T08:00:00.000Z',
    venueName: 'Test hall',
    active: true,
    needed: { total: 2, byType: { Noha: 1 } },
    finalisedAt: null
  },
  eoi = (id, status, extra = {}) => ({
    id,
    key: 'k' + id,
    eventId: 'e1',
    name: 'Reciter ' + id,
    mobile: '+61400000001',
    offered: ['Soz', 'Noha'],
    approved: ['going', 'approved'].includes(status) ? ['Soz'] : [],
    other: '',
    status,
    revision: 1,
    ...extra
  }),
  h = React.createElement,
  props = { busy: false, act: async () => true };

test('filters, grouping, shortages and links', () => {
  const list = [eoi('1', 'pending'), eoi('2', 'going')];
  assert.equal(M.filterEois(list, { status: 'going' }).length, 1);
  assert.equal(M.filterEois(list, { query: '0400 000 001' }).length, 2);
  assert.equal(M.filterEois(list, { query: 'reciter 2' }).length, 1);
  assert.equal(M.byReciter(list, [event]).length, 2);
  assert.deepEqual(M.shortage(event.needed, list), ['1 Noha', '1 reciter in total']);
  assert.equal(
    M.inviteLinks('https://example.org', { id: 'abc', title: 'T' }).url,
    'https://example.org/reciters/?invite=abc'
  );
  assert.equal(M.mobileText('+61400000001'), '0400 000 001');
  assert.equal(M.completeMobile('040000000'), false);
});
test('the coordinator sees names, mobiles and only the actions each status allows', async () => {
  const { Board, EoiRow, default: Admin } = await load('RecitersAdmin.jsx'),
    row = (item) => renderToStaticMarkup(h(EoiRow, { ...props, eoi: item }));
  assert.match(row(eoi('1', 'pending')), /0400 000 001.*Approve.*Reject/s);
  assert.doesNotMatch(row(eoi('1', 'pending')), /Record Going/);
  assert.match(row(eoi('1', 'approved')), /Record Going.*Record Not going/s);
  assert.doesNotMatch(row(eoi('1', 'approved')), />Reject</);
  assert.match(
    row(eoi('1', 'approved', { mailState: 'no-email', mailAbout: 'approved' })),
    /please call/
  );
  assert.match(row(eoi('1', 'cancelled')), /Event cancelled/);
  assert.doesNotMatch(row(eoi('1', 'cancelled')), /Record Going|>Reject</);
  const board = { events: [event], eois: [eoi('1', 'pending'), eoi('2', 'going')] },
    filters = { eventId: '', status: '', recitation: '', query: '' },
    byEvent = renderToStaticMarkup(h(Board, { ...props, board, filters, tab: 'events' }));
  assert.match(byEvent, /Still needed:.*1 Noha/s);
  assert.match(byEvent, /Final list/);
  assert.match(
    renderToStaticMarkup(h(Board, { ...props, board, filters, tab: 'reciters' })),
    /Reciter 1.*Test programme/s
  );
  globalThis.__session = { isAdmin: true, canAccess: () => false, user: { uid: 'u' } };
  assert.match(renderToStaticMarkup(h(Admin)), /access is not assigned/);
  globalThis.__session = { isAdmin: true, canAccess: () => true, user: { uid: 'u' } };
  assert.match(renderToStaticMarkup(h(Admin)), /By event.*By reciter.*Invitations/s);
});
test('the form asks for what is missing and the reply page saves only on a tap', async () => {
  const { EventChoices, ReplyList, problemWith } = await load('RecitersPublic.jsx'),
    ok = { e1: { recitations: ['Soz'], other: '' } };
  assert.equal(problemWith({ mobile: 'x' }, ok), '');
  assert.match(problemWith(null, ok), /mobile/);
  assert.match(problemWith({ shared: true }, ok), /full name/);
  assert.match(problemWith({ isNew: true, firstName: 'A' }, ok), /first and last/);
  assert.match(problemWith({}, {}), /event/);
  assert.match(problemWith({}, { e1: { recitations: ['Other'], other: ' ' } }), /Describe/);
  const chosen = { e1: ok.e1, e2: { recitations: [], other: '' } },
    html = renderToStaticMarkup(
      h(EventChoices, { events: [event, { ...event, id: 'e2' }], chosen, onChange() {} })
    );
  assert.equal(html.match(/Copy to all selected events/g).length, 1);
  const late = renderToStaticMarkup(
    h(EventChoices, {
      events: [{ ...event, closesAt: '2027-01-31T01:00:00.000Z', late: true }],
      chosen: {},
      onChange() {}
    })
  );
  assert.match(late, /Urgent: closes soon/);
  const reply = renderToStaticMarkup(
    h(ReplyList, {
      events: [{ ...event, recitations: 'Soz', answer: null }],
      onAnswer: () => assert.fail('nothing may be saved on opening')
    })
  );
  assert.match(reply, /Going.*Not going.*Please choose one/s);
});
