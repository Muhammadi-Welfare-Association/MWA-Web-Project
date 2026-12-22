import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');

// This link was lost once (#395). Without it nobody can find the Niaz email switch.
test('the Niaz card links to Niaz Notification Tools, and only the Niaz card', () => {
  const screen = read('./NotificationSettings.jsx');
  assert.match(
    screen,
    /section\.id === 'niaz' && \(\s*<a[^>]*href="\/admin-login\?module=niaz&tools=notifications"/
  );
  assert.equal(screen.split('tools=notifications').length, 2);
  assert.match(
    read('../../../Website/website/admin-entry-route.mjs'),
    /module=niaz&tools=notifications/
  );
});
