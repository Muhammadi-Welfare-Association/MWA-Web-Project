import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import react from '@vitejs/plugin-react';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('Send to lists: the owner can edit, other admins see no address and no controls', async () => {
  const server = await createServer({
    configFile: false,
    root,
    plugins: [react()],
    server: { middlewareMode: true },
    appType: 'custom'
  });
  try {
    const { default: Recipients } = await server.ssrLoadModule(
      '/src/components/NotificationRecipients.jsx'
    );
    const base = {
        id: 'niaz',
        name: 'Niaz team',
        help: 'New requests.',
        custom: true,
        revision: 1
      },
      render = (group) =>
        renderToStaticMarkup(
          React.createElement(Recipients, { group: { ...base, ...group }, onSaved() {} })
        );
    const owner = render({ canManage: true, count: 1, emails: ['niaz@example.org'], builtIn: [] });
    assert.match(owner, /niaz@example\.org/);
    assert.match(owner, /<button/);
    const other = render({ canManage: false, count: 2, emails: null, builtIn: null });
    assert.doesNotMatch(other, /<button|@/);
    assert.match(other, /2 addresses, managed by the Super Admin/);
    const empty = render({ canManage: true, count: 0, emails: [], builtIn: [], custom: false });
    assert.match(empty, /nobody gets these alerts yet/);
    assert.match(render({ canManage: false, count: 1, held: 'Starts later' }), /Starts later/);
  } finally {
    await server.close();
  }
});
