import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as G from './content.mjs';
const guides = await G.readGuides(),
  approvals = G.readApprovals();
const sample = {
  id: 'sample',
  name: 'Sample',
  audience: 'public',
  covers: ['Website/guides/content.mjs'],
  pages: [
    { title: 'Cover', khadim: false, body: '<p>Contents</p>' },
    { title: 'Do it', body: '<ol><li><i>1</i><span>Press <b>Send</b>.</span></li></ol>' }
  ]
};
const approve = (guide) => ({
  sample: { by: 'Secretary', on: '2026-12-20', guide: G.fingerprint(guide), module: 'x' }
});
test('what Khadim holds is exactly the approved guides', () => {
  assert.deepEqual(
    JSON.parse(readFileSync(G.paths.khadim, 'utf8')),
    G.forKhadim(guides, approvals),
    'Run: node guides/build.mjs'
  );
});
test('only approved guides are published on the website', () => {
  assert.deepEqual(
    G.publishedPdfs(),
    guides.filter((g) => G.state(g, approvals) === 'approved').map((g) => g.id + '.pdf')
  );
});
test('a guide edited after approval must be approved again', () => {
  for (const guide of guides)
    assert.notEqual(G.state(guide, approvals), 'changed', guide.id + ' needs approval again');
});
test('approvals name a role and date, for a guide that exists', () => {
  for (const [id, value] of Object.entries(approvals)) {
    assert(guides.some((g) => g.id === id));
    assert.match(
      value.by,
      /^(project owner|[\w ]*(Secretary|Treasurer|President|Super Admin|officer|coordinator))$/i
    );
    assert.match(value.on, /^\d{4}-\d{2}-\d{2}$/);
  }
});
test('a draft or edited guide never reaches Khadim; an approved one does, without its cover', () => {
  assert.equal(G.state(sample, {}), 'draft');
  assert.deepEqual(G.forKhadim([sample], {}), []);
  const given = G.forKhadim([sample], approve(sample));
  assert.deepEqual(given[0].topics, [{ page: 2, title: 'Do it', text: '1. Press Send.' }]);
  const edited = { ...sample, pages: [...sample.pages, { title: 'New', body: '<p>New</p>' }] };
  assert.equal(G.state(edited, approve(sample)), 'changed');
  assert.deepEqual(G.forKhadim([edited], approve(sample)), []);
});
test('changing a picture also needs approval again', () => {
  const folder = mkdtempSync(join(tmpdir(), 'mwa-guide-test-'));
  try {
    mkdirSync(join(folder, 'screens'));
    const guide = { ...sample, pages: [{ title: 'A', body: '<img src="screens/a.png"/>' }] };
    writeFileSync(join(folder, 'screens/a.png'), 'one');
    const before = G.fingerprint(guide, folder);
    writeFileSync(join(folder, 'screens/a.png'), 'two');
    assert.notEqual(G.fingerprint(guide, folder), before);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
test('page words keep steps and tables and drop charts and pictures', () => {
  assert.equal(
    G.plain(
      '<h2>When</h2><table><tr><td>Start</td><td>6 hours</td></tr></table><ul><li>One</li></ul><svg><text>x</text></svg><figure><figcaption>y</figcaption></figure><p>A &amp; B</p>'
    ),
    'When\nStart: 6 hours\n- One\nA & B'
  );
  assert.equal(
    G.plain('<ol><li><i>1</i><span>Go. Then <b>stop</b>.</span></li></ol><p>A <i>›</i> B</p>'),
    '1. Go. Then stop.\nA › B'
  );
});
test('an approved guide describes every registered workflow of its module', () => {
  for (const guide of guides)
    if (G.state(guide, approvals) === 'approved') assert.deepEqual(G.missingFlows(guide), []);
});
test('a page tells Khadim which workflows it covers, and only registered ones', () => {
  const guide = {
    ...sample,
    id: 'venue-booking',
    pages: [{ ...sample.pages[1], flows: ['submit'] }]
  };
  const approved = { 'venue-booking': approve(guide).sample };
  assert.match(G.forKhadim([guide], approved)[0].topics[0].about, /request/);
  guide.pages[0].flows = ['unknown'];
  assert.throws(
    () => G.forKhadim([guide], { 'venue-booking': approve(guide).sample }),
    /no workflow/
  );
});
