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
    b.onResolve(
      { filter: /^@calendar\/|(reciters-client|community-auth)\.js$|^firebase\/auth$/ },
      (a) => ({
        path: a.path,
        namespace: 'stub'
      })
    );
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      loader: 'js',
      contents: `export const useAuth = () => globalThis.__session, auth = {};
        export default () => null;
        export const communityAuth = null, communityReady = Promise.resolve(),
          portalApi = async () => ({}), onAuthStateChanged = () => {};
        export const recitersApi = async () => ({}),
          startBookingVerification = () => {}, verifyBookingMobile = () => {}, verifyBookingEmailCode = () => {},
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
      external: ['react', 'react/jsx-runtime', 'react-dom', 'lucide-react', 'jspdf', 'exceljs'],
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
  const { EventChoices, problemWith } = await load('RecitersPublic.jsx'),
    email = true,
    { ReplyList } = await load('ReciterReplies.jsx'),
    ok = { e1: { recitations: ['Soz'], other: '' } };
  assert.equal(problemWith({ mobile: 'x', email }, ok), '');
  assert.match(problemWith(null, ok), /mobile/);
  assert.match(problemWith({ mobile: 'x', email: false }, ok), /Verify your email, or tick/);
  assert.equal(problemWith({ mobile: 'x', email: false, noEmail: true }, ok), '');
  assert.match(problemWith({ isNew: true, firstName: 'A' }, ok), /first and last/);
  assert.match(problemWith({ email }, {}), /event/);
  assert.match(problemWith({ email }, { e1: { recitations: ['Other'], other: ' ' } }), /Describe/);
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
test('standby, fairness and clashes help the coordinator choose', async () => {
  const list = [
      eoi('1', 'not_going', { approved: ['Noha'] }),
      eoi('2', 'rejected'),
      eoi('3', 'pending', { clash: ['Other programme'] }),
      eoi('4', 'pending'),
      eoi('5', 'going', { approved: ['Soz'] }),
      eoi('6', 'withdrawn'),
      eoi('7', 'pending', { offered: ['Naat'] })
    ],
    history = { k3: { count: 2, last: '2027-01-04T08:00:00.000Z' }, k4: { count: 0, last: null } },
    [lost] = M.standby(event, list, history);
  assert.equal(lost.type, 'Noha');
  assert.deepEqual(
    lost.others.map((row) => row.id),
    ['4', '3', '2', '5']
  );
  const covered = [...list, eoi('8', 'approved', { approved: ['Noha'] })];
  assert.deepEqual(M.standby(event, covered), [], 'the place has been filled');
  assert.match(M.recitedText(history.k3), /2 times .* 4 Jan 2027/);
  assert.match(M.recitedText(history.k4), /Has not recited/);
  assert.equal(M.recitedText(undefined), '');
  const { Board } = await load('RecitersAdmin.jsx'),
    filters = { eventId: '', status: '', recitation: '', query: '' },
    html = renderToStaticMarkup(
      h(Board, {
        ...props,
        board: { events: [event], eois: list },
        filters,
        tab: 'events',
        history
      })
    );
  assert.match(html, /Reciter 1 is not going: Noha/);
  assert.match(html, /Same time as Other programme/);
  assert.match(html, /Recited 2 times/);
});
test('the PDF names selected reciters only, and Excel is the coordinator’s full list', async () => {
  const { excelRows, pdfEvents, paginate } = await import('./reciters-exports.mjs'),
    list = ['pending', 'approved', 'going', 'not_going', 'rejected', 'withdrawn', 'cancelled'].map(
      (status, i) => eoi(String(i), status)
    ),
    typed = { id: 'typed', name: 'Typed Name', role: 'Naat' },
    [open] = pdfEvents([{ ...event, listed: [typed] }], list);
  assert.deepEqual(open.names, [
    'Reciter 2: Soz',
    'Reciter 1: Soz (to be confirmed)',
    'Typed Name: Naat'
  ]);
  assert.doesNotMatch(JSON.stringify(open.names), /0400|\+614|ejected|ending/);
  const final = { ...event, finalisedAt: '2027-01-30T01:00:00.000Z', listed: [typed] };
  assert.deepEqual(pdfEvents([final], list)[0].names, ['Typed Name: Naat']);
  assert.equal(pdfEvents([{ ...final, stale: true }], list)[0].note, 'Not final yet');
  assert.deepEqual(pdfEvents([{ ...event, active: false }], list), []);
  const rows = excelRows([event], list);
  assert.equal(rows.length, 7);
  assert.equal(rows[0].Mobile, '0400 000 001');
  const pages = paginate([{ height: 60 }, { height: 20, keep: 50 }, { height: 20 }], 0, 100);
  assert.deepEqual(
    pages.map((page) => page.length),
    [1, 2],
    'a heading moves with its first name'
  );
});
test('My MWA lists approved programmes and past recitations', async () => {
  const { default: Reciting } = await load('MyMwaReciting.jsx'),
    { MemberStep, EmailStep } = await load('ContactCheck.jsx'),
    row = { ...event, recitations: 'Soz', answer: null },
    html = renderToStaticMarkup(
      h(Reciting, { data: { events: [row], past: [{ ...row, id: 'p' }], more: false } })
    );
  assert.match(html, /Going.*Not going.*Past recitations.*Soz/s);
  assert.match(
    renderToStaticMarkup(
      h(MemberStep, {
        member: { name: 'Ali Test', mobile: '+61400000001', email: true },
        onOther() {}
      })
    ),
    /Ali Test.*0400 000 001.*<\/p><button.*Use another mobile/s
  );
  const step = (person) =>
    renderToStaticMarkup(
      h(EmailStep, { person: { mobile: '+61400000001', ...person }, setPerson() {} })
    );
  // An email is never added on a number alone, and "no email" is never ticked for them.
  assert.match(step({ hint: 'a•••@example.org' }), /first verify your mobile again/);
  assert.match(
    step({ verification: {}, hint: 'a•••@example.org' }),
    /type="email".*a•••@example\.org.*Send code by email.*I don’t have an email/s
  );
  assert.doesNotMatch(step({ verification: {} }), /checked/);
  assert.doesNotMatch(step({ noEmail: true, verification: {} }), /type="email"/);
  assert.match(step({ email: true }), /Your email is verified/);
});
test('the coordinator sees how the email and SMS went, and when to call', async () => {
  const { mailNote } = await import('./reciters-model.mjs'),
    note = (smsState, mailState) => mailNote({ mailAbout: 'approved', smsState, mailState });
  assert.equal(note('sent', 'sent'), 'Request to confirm: SMS sent, email sent');
  assert.equal(
    note('delivered', 'no-email'),
    'Request to confirm: SMS accepted by the phone company, no email on record'
  );
  assert.match(note('failed', 'sent'), /SMS not delivered, email sent: please call$/);
  assert.match(note('limit', 'no-email'), /: please call$/);
  assert.doesNotMatch(note('limit', 'sent'), /please call/);
  assert.match(note('', 'no-email'), /no email on record: please call$/);
  assert.equal(note('', 'sent'), '');
});
