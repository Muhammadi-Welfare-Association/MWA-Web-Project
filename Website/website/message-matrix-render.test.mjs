// The email and SMS choices in the Admin Console (#490), rendered from the real settings table.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const here = fileURLToPath(new URL('.', import.meta.url)),
  Matrix = createRequire(import.meta.url)('../functions/message-matrix.js');
async function load() {
  const dir = await mkdtemp(join(here, '.matrix-test-'));
  try {
    const { outputFiles } = await build({
      entryPoints: [join(here, '../../Centralised Calendar/src/components/MessageMatrix.jsx')],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'node',
      jsx: 'automatic',
      external: ['react', 'react/jsx-runtime']
    });
    await writeFile(join(dir, 'page.mjs'), outputFiles[0].text);
    return await import(pathToFileURL(join(dir, 'page.mjs')).href);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const table = (id, extra) => {
  const def = Matrix.section(id),
    values = Matrix.values(def);
  return {
    id,
    name: def.name,
    canManage: true,
    smsOn: false,
    revision: 0,
    messages: def.messages.map((row) => ({
      ...row,
      choices: Matrix.choices(row),
      value: values[row.id]
    })),
    ...extra
  };
};
test('the Super Admin can choose; other admins only read', async () => {
  const { default: MessageMatrix } = await load(),
    show = (value) =>
      renderToStaticMarkup(React.createElement(MessageMatrix, { table: value, onSaved() {} }));
  for (const { id, messages } of Matrix.SECTIONS) {
    const html = show(table(id));
    for (const row of messages) assert.ok(html.includes(row.name), row.name);
    assert.match(html, /SMS is off for/);
    // Nothing has been changed, so there is nothing to save or put back.
    assert.doesNotMatch(html, /<button/);
    const read = show(table(id, { canManage: false, smsOn: true }));
    assert.doesNotMatch(read, /<select|<button/);
    assert.match(read, /Late only.*Only the Super Admin/s);
  }
  assert.equal(show(table('reciters')).match(/Not needed/g).length, 2);
  const changed = table('reciters');
  changed.messages[0].value = { email: 'no', text: 'no', noEmail: 'yes' };
  assert.match(
    show(changed),
    /nobody is told about: Offer to recite received\..*Use the original/s
  );
});
