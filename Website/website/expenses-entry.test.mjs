import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = await build({
  stdin: {
    contents: `export { default as AdminEntry } from './website/AdminEntry.jsx'; export { default as ExpensesEntry } from './website/ExpensesEntry.jsx';`,
    resolveDir: root,
    loader: 'jsx'
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  packages: 'external',
  plugins: [
    {
      name: 'expenses-fixtures',
      setup(builder) {
        builder.onResolve({ filter: /^@calendar\/contexts\/AuthContext\.jsx$/ }, () => ({
          path: 'auth',
          namespace: 'fixture'
        }));
        builder.onResolve({ filter: /^@calendar\/components\/AdminBackButton\.jsx$/ }, () => ({
          path: 'back',
          namespace: 'fixture'
        }));
        builder.onResolve({ filter: /^@calendar\/firebase\/firebase\.js$/ }, () => ({
          path: 'firebase',
          namespace: 'fixture'
        }));
        builder.onResolve({ filter: /^@mwa\/access$/ }, () => ({
          path: path.resolve(root, 'shared/module-access.js')
        }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path: p }) => ({
          contents:
            p === 'auth'
              ? 'export const OWNER_EMAIL = "admin@muhammadiwelfare.org.au"; export const useAuth = () => globalThis.__expensesSession;'
              : p === 'firebase'
                ? 'export const auth = { currentUser: null }; export const db = null; export const firebaseConfigured = false;'
                : 'export default function AdminBackButton() { return null; }',
          loader: 'js'
        }));
        builder.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
      }
    }
  ]
});

const mod = { exports: {} };
new Function('require', 'module', 'exports', output.outputFiles[0].text)(
  createRequire(import.meta.url),
  mod,
  mod.exports
);
const { AdminEntry, ExpensesEntry } = mod.exports;

test('AdminEntry blocks non-admin Expense Claimants (403) from Admin Console modules', () => {
  globalThis.location = { search: '?module=donations', pathname: '/admin-login' };
  globalThis.__expensesSession = {
    loading: false,
    isAdmin: false,
    isResponseViewer: false,
    isExpenseClaimant: true,
    user: { email: 'vol@example.org' }
  };
  const html = renderToStaticMarkup(React.createElement(AdminEntry));
  assert.match(html, /ACCESS RESTRICTED · 403/);
  assert.match(html, /Admin Console access is not permitted/);
  assert.match(html, /href="\/expenses\/"/);
});

test('ExpensesEntry renders Google-only sign-in when signed out and UAT verified session when signed in', () => {
  globalThis.__expensesSession = {
    loading: false,
    isAdmin: false,
    isExpenseClaimant: false,
    user: null,
    authError: ''
  };
  const signedOutHtml = renderToStaticMarkup(React.createElement(ExpensesEntry));
  assert.match(signedOutHtml, /MWA · UAT TEST ENVIRONMENT/);
  assert.match(signedOutHtml, /Sign in with Google/);
  assert.doesNotMatch(signedOutHtml, /type="password"/);

  globalThis.__expensesSession = {
    loading: false,
    isAdmin: false,
    isExpenseClaimant: true,
    user: { email: 'vol@example.org' },
    authError: ''
  };
  const signedInHtml = renderToStaticMarkup(React.createElement(ExpensesEntry));
  assert.match(signedInHtml, /MWA · UAT TEST ENVIRONMENT/);
  assert.match(signedInHtml, /vol@example\.org/);
  assert.match(signedInHtml, /Active Volunteer Claimant/);
});

test('adminModules.json keeps expenses feature-flagged live: false until formal UAT sign-off', () => {
  const catalog = JSON.parse(readFileSync(path.join(root, 'functions/adminModules.json'), 'utf8'));
  const expenses = catalog.modules.find((m) => m.id === 'expenses');
  assert.ok(expenses);
  assert.equal(expenses.live, false);
});
