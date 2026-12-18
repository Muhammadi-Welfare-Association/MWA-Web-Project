import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const directory = path.dirname(fileURLToPath(import.meta.url));
const bundle = await build({
  entryPoints: [path.join(directory, 'MembershipAdmin.jsx')],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  packages: 'external',
  loader: { '.css': 'empty' },
  plugins: [
    {
      name: 'membership-fixture',
      setup(b) {
        b.onResolve({ filter: /^react$/ }, () => ({ path: 'react', external: true }));
        b.onResolve({ filter: /^@calendar\// }, (args) => ({
          path: args.path,
          namespace: 'fixture'
        }));
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path: p }) => ({
          contents: p.includes('AuthContext')
            ? 'export const useAuth=()=>globalThis.__membershipSession;'
            : p.includes('AdminBackButton')
              ? "import React from 'react';export default ()=>React.createElement('a',{href:'/admin'},'Back');"
              : 'export const auth={currentUser:null};',
          loader: 'js'
        }));
      }
    }
  ]
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports
);
test('membership screen requires explicit grants; legacy members and finance/export alone see no directory controls', () => {
  for (const grants of [[], ['members']]) {
    globalThis.__membershipSession = { isAdmin: true, canAccess: (id) => grants.includes(id) };
    const html = renderToStaticMarkup(React.createElement(module.exports.default));
    assert.match(html, /do not have assigned membership access/);
    assert.doesNotMatch(html, /Save person|Preview workbook/);
  }
});
test('community and register scopes render independently in the existing admin shell', () => {
  for (const grants of [
    ['membership-community'],
    ['membership-admin'],
    ['membership-community', 'membership-admin']
  ]) {
    globalThis.__membershipSession = { isAdmin: true, canAccess: (id) => grants.includes(id) };
    const html = renderToStaticMarkup(React.createElement(module.exports.default));
    assert.match(html, /Membership Management/);
    const people = renderToStaticMarkup(
      React.createElement(module.exports.default, {
        initialTab: grants.includes('membership-community') ? 'community' : 'register'
      })
    );
    assert.equal(people.includes('Save person'), grants.includes('membership-community'));
    assert.equal(people.includes('Duplicates</button>'), grants.length === 2);
    assert.equal(
      people.includes('Community Database</button>'),
      grants.includes('membership-community')
    );
    // The dashboard opens first. Other areas appear only with their own access.
    assert.match(html, /<h2>Dashboard<\/h2>/);
    assert.doesNotMatch(html, /Save person/);
    assert.match(html, /People<\/button>/);
    assert.equal(html.includes('Admissions</button>'), grants.includes('membership-admin'));
    assert.match(html, /aria-label="Membership areas"/);
  }
  delete globalThis.__membershipSession;
});

test('an authorised financial scope exposes fee settings without community directory controls', () => {
  globalThis.__membershipSession = {
    isAdmin: true,
    canAccess: (id) => id === 'membership-finance'
  };
  const html = renderToStaticMarkup(
    React.createElement(module.exports.default, { initialTab: 'fees' })
  );
  assert.match(html, /Membership fees/);
  assert.doesNotMatch(html, /Save person|Community people|Identity assistance requests/);
  delete globalThis.__membershipSession;
});

test('historical admission queue requires the independent approval grant', () => {
  for (const grants of [
    ['membership-approval'],
    ['membership-admin', 'membership-community'],
    ['membership-finance']
  ]) {
    globalThis.__membershipSession = { isAdmin: true, canAccess: (id) => grants.includes(id) };
    const html = renderToStaticMarkup(
      React.createElement(module.exports.default, { initialTab: 'applications' })
    );
    assert.equal(html.includes('Historical admissions'), grants.includes('membership-approval'));
  }
  delete globalThis.__membershipSession;
});

test('election-only reviewers see standing history without membership finances or directory controls', () => {
  globalThis.__membershipSession = {
    isAdmin: true,
    canAccess: (id) => id === 'membership-election'
  };
  const html = renderToStaticMarkup(React.createElement(module.exports.default));
  assert.match(html, /Election eligibility &amp; history/);
  assert.match(html, /Election eligibility and history/);
  assert.doesNotMatch(
    html,
    /Membership fees|Payments &amp; activation|Save person|Community people|Historical admissions/
  );
  delete globalThis.__membershipSession;
});

test('drive-only administrators see recruitment without directory or financial controls', () => {
  globalThis.__membershipSession = { isAdmin: true, canAccess: (id) => id === 'membership-drive' };
  const html = renderToStaticMarkup(React.createElement(module.exports.default));
  assert.match(html, /Membership Drive/);
  assert.doesNotMatch(
    html,
    /Save person|Annual membership fee|Membership fees|Payments &amp; activation/
  );
  delete globalThis.__membershipSession;
});

test('export-only grants expose the export form without directory or finance controls', () => {
  globalThis.__membershipSession = { isAdmin: true, canAccess: (id) => id === 'membership-export' };
  const html = renderToStaticMarkup(React.createElement(module.exports.default));
  assert.match(html, /Membership exports/);
  assert.doesNotMatch(html, /Save person|Membership fees|Save approved benefits/);
  delete globalThis.__membershipSession;
});

test('fee follow-up appears only for register access held with an office, or the owner', () => {
  for (const [session, shown] of [
    [{ membershipOffice: 'secretary' }, true],
    [{ membershipOffice: 'treasurer' }, true],
    [{ isOwner: true }, true],
    [{}, false]
  ]) {
    globalThis.__membershipSession = {
      isAdmin: true,
      canAccess: (id) => ['membership-admin', 'membership-finance'].includes(id),
      ...session
    };
    const html = renderToStaticMarkup(
      React.createElement(module.exports.default, { initialTab: 'register' })
    );
    assert.equal(html.includes('Finance</button>'), true);
    assert.equal(module.exports.canFollowUp(globalThis.__membershipSession), shown);
    // Invitations sit in the first group, so the button itself is visible here.
    assert.equal(html.includes('Invitations</button>'), shown);
  }
  globalThis.__membershipSession = {
    isAdmin: true,
    membershipOffice: 'secretary',
    canAccess: (id) => id === 'membership-finance'
  };
  assert.equal(module.exports.canFollowUp(globalThis.__membershipSession), false);
  delete globalThis.__membershipSession;
});

test('a member record shows contact and fee details only when the server sent them', async () => {
  const { MemberDetail } = await loadRegister(),
    item = {
      membershipId: 'm1',
      status: 'ceased',
      category: 'ordinary',
      joinedOn: '2001-02-03',
      endedOn: '2026-10-01',
      hasAccount: false,
      contact: null,
      fees: null
    },
    show = (extra) =>
      renderToStaticMarkup(React.createElement(MemberDetail, { item: { ...item, ...extra } }));
  assert.match(show(), /3 February 2001.*Ended on 1 October 2026.*No account/s);
  assert.doesNotMatch(show(), /Email|Mobile|Fees/);
  assert.match(
    show({
      contact: { email: 'a@example.invalid', mobile: '' },
      fees: [
        { period: '2027–28', state: 'unpaid', paidCents: 0, dueCents: 14000 },
        { period: '2026–27', state: 'unpaid', paidCents: 5000, dueCents: null }
      ]
    }),
    /a@example\.invalid.*Not recorded.*\$140\.00 due.*\$50\.00 received.*needs an officer/s
  );
});
async function loadRegister() {
  const built = await build({
      entryPoints: [path.join(directory, 'MembershipRegister.jsx')],
      bundle: true,
      write: false,
      platform: 'node',
      format: 'cjs',
      jsx: 'automatic',
      packages: 'external'
    }),
    loaded = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(
    createRequire(import.meta.url),
    loaded,
    loaded.exports
  );
  return loaded.exports;
}
