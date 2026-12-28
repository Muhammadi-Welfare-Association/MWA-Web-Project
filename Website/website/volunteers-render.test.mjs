import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as V from './volunteers-view.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
// The screens are rendered for real; only the sign-in, network and icon layers are replaced.
const stubs = {
  name: 'stubs',
  setup(b) {
    b.onResolve(
      { filter: /^@calendar\/|(reciters-client|community-auth)\.js$|^firebase\/auth$/ },
      (a) => ({ path: a.path, namespace: 'stub' })
    );
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      loader: 'js',
      contents: `export const useAuth = () => globalThis.__session, auth = {};
        export default () => null;
        export const communityAuth = null, communityReady = Promise.resolve(),
          portalApi = async () => ({}), onAuthStateChanged = () => {};
        export const recitersApi = async () => ({}), moduleApi = () => async () => ({}),
          startBookingVerification = () => {}, verifyBookingMobile = () => {},
          contactError = () => '', verificationPhone = (v) => v;`
    }));
    b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
  }
};
async function load(names) {
  const dir = await mkdtemp(join(here, '.volunteers-test-'));
  try {
    const result = await build({
      stdin: {
        contents: names
          .map(
            (name, i) => `export * from './${name}'; export { default as D${i} } from './${name}';`
          )
          .join('\n'),
        resolveDir: here,
        loader: 'js'
      },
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
const html = (type, props) => renderToStaticMarkup(React.createElement(type, props)),
  text = (markup) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const place = {
    id: 'e1',
    title: 'Test programme',
    startAt: '2027-02-01T08:00:00.000Z',
    endAt: '2027-02-01T10:00:00.000Z',
    venueName: 'Test hall',
    live: true
  },
  job = (id, extra = {}) => ({
    id,
    at: 'e1',
    name: 'Job ' + id,
    needed: 3,
    note: '',
    minors: false,
    from: '',
    to: '',
    startAt: '',
    endAt: '',
    signed: 1,
    open: true,
    started: false,
    ...extra
  }),
  call = {
    id: 'c1',
    signupId: 's1',
    kind: 'event',
    group: 'ladies',
    title: 'Kitchen team',
    note: '',
    bring: '',
    closesAt: '',
    status: 'open',
    revision: 1,
    eventIds: ['e1'],
    activity: null,
    places: [place],
    jobs: [job('a'), job('b', { minors: true, signed: 5 })],
    leads: [{ personId: 'l1', name: 'Leila Lead' }],
    people: []
  };
const noop = () => {};
globalThis.location = { origin: 'https://example.org', hash: '', search: '' };
const page = await load(['VolunteersPublic.jsx', 'VolunteersAdmin.jsx', 'VolunteerCalls.jsx']);

test('the label comes first and the jobs show numbers, never names', () => {
  const shown = text(
    html(page.Done, { call, saved: { jobs: ['a'], others: [{ name: 'Ali T.', jobs: ['a'] }] } })
  );
  assert.match(shown, /^ *Ladies/);
  assert.match(shown, /You are signed up/);
  assert.match(shown, /Job a: Ali T\./);
});
test('a Lead sees the full name, the Under 18 mark, the parent and who to call', () => {
  const person = {
    id: 's1',
    name: 'Zain Test',
    mobile: '+61400000001',
    minor: true,
    guardian: { name: 'Parent Test', mobile: '+61400000099', email: '' },
    jobs: ['b'],
    status: 'in',
    callThem: true,
    callParent: true,
    waiting: false,
    revision: 1,
    updatedAt: place.startAt
  };
  const shown = text(
    html(page.CallDetail, {
      call: {
        ...call,
        people: [person, { ...person, id: 's2', name: 'Gone Person', status: 'out' }]
      },
      busy: false,
      act: noop,
      onEdit: noop,
      onCopy: noop,
      onBack: noop
    })
  );
  for (const part of [
    /Zain Test Under 18 0400 000 001/,
    /Parent or guardian: Parent Test, 0400 000 099/,
    /Please call: we have no email/,
    /Please call their parent/,
    /5 signed up, 3 needed/,
    /Enough people/,
    /2 more needed/,
    /1 person signed up/,
    /Gone Person/,
    /Copy to a gents’ call/,
    /ladies’ group only/
  ])
    assert.match(shown, part);
});
test('the call form reminds Leads about children and explains what is missing', () => {
  const shown = text(
    html(page.CallForm, {
      initial: V.blankCall('l1'),
      options: { me: 'l1', leads: [{ personId: 'l1', name: 'Leila Lead' }], events: [place] },
      busy: false,
      onSave: noop,
      onClose: noop
    })
  );
  assert.match(shown, /don’t add jobs looking after children/);
  assert.match(shown, /Choose Ladies or Gents\./);
  assert.match(shown, /Under-18s can do this job/);
});
test('the admin screen is refused without Volunteer Administration', () => {
  const as = (allowed) => {
    globalThis.__session = { isAdmin: true, canAccess: (id) => allowed && id === 'volunteers' };
    return text(html(page.D1, {}));
  };
  assert.match(as(false), /access is not assigned/);
  assert.match(as(true), /Volunteer Leads/);
});
test('overlapping jobs are found only when their times are known', () => {
  const at = (from, to) => ({
      startAt: `2027-02-01T${from}:00.000Z`,
      endAt: to && `2027-02-01T${to}:00.000Z`
    }),
    of = (...rows) =>
      V.overlaps({ places: [place, { ...place, id: 'e2' }], jobs: rows }, ['a', 'b']);
  assert.equal(of(job('a'), job('b')).length, 0);
  assert.equal(of(job('a', at('08:00', '09:00')), job('b', at('08:30', '09:30'))).length, 1);
  assert.equal(of(job('a', at('08:00', '09:00')), job('b', at('09:00', '10:00'))).length, 0);
  assert.equal(of(job('a'), job('b', { at: 'e2' })).length, 1, 'two events at once');
});
test('a copy has the other label, no people, and only events still to come', () => {
  const copy = page.copyFor(
    { ...call, eventIds: ['e1', 'old'], jobs: [job('a'), job('b', { at: 'old' })] },
    { me: 'l1', leads: [{ personId: 'l1', name: 'L' }], events: [place] }
  );
  assert.equal(copy.group, 'gents');
  assert.equal(copy.id, undefined);
  assert.deepEqual(copy.eventIds, ['e1']);
  assert.deepEqual(
    copy.jobs.map((row) => [row.name, row.id]),
    [['Job a', undefined]]
  );
});
test('what is missing is explained one step at a time', () => {
  const who = { mobile: '1', adult: false },
    base = { person: who, age: '', guardian: { name: '', mobile: '' }, jobs: [] };
  assert.match(V.personProblem({ ...base, person: null }), /mobile number first/);
  assert.match(V.personProblem(base), /18 or over/);
  assert.match(V.personProblem({ ...base, age: 'under18' }), /parent or guardian/);
  assert.match(V.personProblem({ ...base, person: { adult: true } }), /at least one job/);
  assert.equal(V.personProblem({ ...base, person: { adult: true }, jobs: ['a'] }), '');
});
