import test from 'node:test';
import assert from 'node:assert/strict';
import { isSameOriginEmbedded, redirectTopOrSelf } from './frameGuard.mjs';

test('isSameOriginEmbedded returns false when not framed', () => {
  const win = { location: { origin: 'https://refreshed.muhammadiwelfare.org.au' } };
  win.self = win;
  win.top = win;
  win.parent = win;
  assert.equal(isSameOriginEmbedded(win), false);
});

test('isSameOriginEmbedded returns true when framed by a same-origin parent', () => {
  const parent = { location: { origin: 'https://refreshed.muhammadiwelfare.org.au' } };
  const win = { location: { origin: 'https://refreshed.muhammadiwelfare.org.au' }, parent };
  win.self = win;
  win.top = parent;
  assert.equal(isSameOriginEmbedded(win), true);
});

test('isSameOriginEmbedded returns false when framed by a different-origin parent', () => {
  const parent = { location: { origin: 'https://evil.example' } };
  const win = { location: { origin: 'https://refreshed.muhammadiwelfare.org.au' }, parent };
  win.self = win;
  win.top = parent;
  assert.equal(isSameOriginEmbedded(win), false);
});

test('isSameOriginEmbedded returns false when reading parent origin throws SecurityError', () => {
  const parent = {
    location: {
      get origin() {
        throw new DOMException('Blocked a frame with origin', 'SecurityError');
      }
    }
  };
  const win = { location: { origin: 'https://refreshed.muhammadiwelfare.org.au' }, parent };
  win.self = win;
  win.top = parent;
  assert.equal(isSameOriginEmbedded(win), false);
});

test('isSameOriginEmbedded returns false when window is absent', () => {
  assert.equal(isSameOriginEmbedded(null), false);
});

test('redirectTopOrSelf navigates top window when framed same-origin', () => {
  const calls = [];
  const top = {
    location: {
      origin: 'https://refreshed.muhammadiwelfare.org.au',
      replace(url) {
        calls.push(['top', url]);
      }
    }
  };
  const win = {
    location: {
      origin: 'https://refreshed.muhammadiwelfare.org.au',
      replace(url) {
        calls.push(['self', url]);
      }
    },
    top
  };
  redirectTopOrSelf('/', win);
  assert.deepEqual(calls, [['top', '/']]);
});

test('redirectTopOrSelf falls back to self window when top origin access throws', () => {
  const calls = [];
  const top = {
    location: {
      get origin() {
        throw new DOMException('Blocked a frame with origin', 'SecurityError');
      },
      replace(url) {
        calls.push(['top', url]);
      }
    }
  };
  const win = {
    location: {
      origin: 'https://refreshed.muhammadiwelfare.org.au',
      replace(url) {
        calls.push(['self', url]);
      }
    },
    top
  };
  redirectTopOrSelf('/', win);
  assert.deepEqual(calls, [['self', '/']]);
});

test('redirectTopOrSelf falls back to self window when top origin differs', () => {
  const calls = [];
  const top = {
    location: {
      origin: 'https://evil.example',
      replace(url) {
        calls.push(['top', url]);
      }
    }
  };
  const win = {
    location: {
      origin: 'https://refreshed.muhammadiwelfare.org.au',
      replace(url) {
        calls.push(['self', url]);
      }
    },
    top
  };
  redirectTopOrSelf('/', win);
  assert.deepEqual(calls, [['self', '/']]);
});

test('redirectTopOrSelf navigates self directly when top-level', () => {
  const calls = [];
  const win = {
    location: {
      origin: 'https://refreshed.muhammadiwelfare.org.au',
      replace(url) {
        calls.push(['self', url]);
      }
    }
  };
  win.top = win;
  redirectTopOrSelf('/', win);
  assert.deepEqual(calls, [['self', '/']]);
});
