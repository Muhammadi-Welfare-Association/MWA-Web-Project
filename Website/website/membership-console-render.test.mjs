import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const directory = path.dirname(fileURLToPath(import.meta.url)),
  result = await build({
    entryPoints: [path.join(directory, 'AdminConsole.jsx')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    packages: 'external',
    plugins: [
      {
        name: 'console-membership-scope',
        setup(b) {
          b.onResolve({ filter: /^@calendar\// }, (a) => ({ path: a.path, namespace: 'fixture' }));
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, (a) => ({
            contents: a.path.includes('AuthContext')
              ? 'export const useAuth=()=>globalThis.__membershipConsoleSession;'
              : "import React from 'react';export default ()=>React.createElement('a',{href:'/'},'Home');",
            loader: 'js',
            resolveDir: directory
          }));
        }
      }
    ]
  });
const module = { exports: {} };
new Function('require', 'module', 'exports', result.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports
);
test('assigned finance officers can discover their membership module while legacy grants cannot open it', () => {
  for (const grants of [
    ['membership-drive'],
    ['membership-election'],
    ['membership-finance'],
    ['membership-admin'],
    ['membership-approval'],
    ['members'],
    ['membership-export'],
    []
  ]) {
    globalThis.__membershipConsoleSession = { canAccess: (id) => grants.includes(id) };
    const html = renderToStaticMarkup(
      React.createElement(module.exports.default, { email: 'synthetic@example.invalid' })
    );
    assert.equal(
      html.includes('href="/admin-login?module=membership"'),
      grants.some((v) =>
        [
          'membership-finance',
          'membership-admin',
          'membership-approval',
          'membership-election',
          'membership-drive',
          'membership-export'
        ].includes(v)
      )
    );
  }
  delete globalThis.__membershipConsoleSession;
});
