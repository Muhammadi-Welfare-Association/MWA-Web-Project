import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adminReturnTarget } from './admin-entry-route.mjs';
const require = createRequire(import.meta.url),
  backend = require('../functions/moduleAccess'),
  catalog = require('../functions/adminModules.json');
const bundled = await build({
    entryPoints: [
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../shared/module-access.js')
    ],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs'
  }),
  module = { exports: {} };
new Function('module', 'exports', bundled.outputFiles[0].text)(module, module.exports);
const { effectiveModules, permittedModules } = module.exports;
test('all membership permissions require explicit assignment in both catalogs and frontend guards', () => {
  const ids = [
    'membership-admin',
    'membership-community',
    'membership-drive',
    'membership-approval',
    'membership-finance',
    'membership-export',
    'membership-election'
  ];
  assert.deepEqual(catalog, require('../../Centralised Calendar/functions/adminModules.json'));
  for (const id of ids) {
    assert.ok(catalog.modules.some((m) => m.id === id));
    assert.equal(catalog.legacyModules.includes(id), false);
    assert.equal(effectiveModules({}).includes(id), false);
    assert.equal(effectiveModules({ modules: ['members'] }).includes(id), false);
    assert.equal(backend.hasModule('reviewer@example.invalid', {}, id), false);
    assert.equal(
      backend.hasModule('reviewer@example.invalid', { modules: ['members'] }, id),
      false
    );
    assert.equal(
      backend.hasModule(
        'reviewer@example.invalid',
        { modules: [id], membershipOffice: 'secretary' },
        id
      ),
      true
    );
    assert.equal(
      permittedModules(
        'reviewer@example.invalid',
        { modules: [id], membershipOffice: 'secretary' },
        true
      ).includes(id),
      true
    );
    assert.equal(
      permittedModules('reviewer@example.invalid', { modules: [id] }, false).includes(id),
      false
    );
  }
  assert.equal(
    adminReturnTarget('/admin-login?module=membership'),
    '/admin-login?module=membership'
  );
  assert.equal(adminReturnTarget('/admin-login?module=membership&redirect=evil'), null);
});

test('office eligibility, explicit grants, revocation and owner access match backend and frontend', () => {
  for (const membershipOffice of [
    '',
    undefined,
    'president',
    'secretary',
    'treasurer',
    'vice-president',
    'President'
  ]) {
    const entry = {
        modules: ['membership-admin', 'membership-finance', 'membership-export'],
        membershipOffice
      },
      eligible = ['president', 'secretary', 'treasurer'].includes(membershipOffice);
    assert.deepEqual(effectiveModules(entry), backend.effectiveModules(entry));
    for (const id of ['membership-finance', 'membership-export'])
      assert.equal(permittedModules('ec@example.invalid', entry, true).includes(id), eligible);
    assert.equal(
      permittedModules('ec@example.invalid', entry, true).includes('membership-admin'),
      true
    );
  }
  assert.deepEqual(effectiveModules({ modules: [], membershipOffice: 'president' }), []);
  assert.equal(
    permittedModules(
      'ec@example.invalid',
      {
        modules: ['membership-finance'],
        membershipOffice: 'treasurer',
        accessExpiresAt: new Date(0)
      },
      true
    ).includes('membership-finance'),
    false
  );
  assert.equal(
    permittedModules(
      'admin@muhammadiwelfare.org.au',
      { modules: [], membershipOffice: '' },
      true
    ).includes('membership-finance'),
    true
  );
});
