// Makes the guides. Run from Website/:
//   node guides/build.mjs                          every guide as a PDF; drafts go to guides/drafts
//   node guides/build.mjs approve <guide> "<role>" records an approval, then makes everything
// Record an approval only after the owner, or the officer who runs the module, has approved that
// exact PDF. Give their role, not their name: this repository is public. Needs Google Chrome; set
// CHROME if it is not in the usual Windows folder.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import console from 'node:console';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { book } from './layout.mjs';
import * as G from './content.mjs';

const [action, id, by] = process.argv.slice(2),
  guides = await G.readGuides(),
  approvals = G.readApprovals();
if (action === 'approve') {
  const guide = guides.find((g) => g.id === id);
  if (!guide || !by) throw Error('Give the guide and the role of the person who approved it.');
  approvals[id] = {
    by,
    on: new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(new Date()),
    guide: G.fingerprint(guide),
    module: G.coverage(guide)
  };
  writeFileSync(join(G.here, 'approvals.json'), JSON.stringify(approvals, null, 2) + '\n');
}
const chrome = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  temp = mkdtempSync(join(tmpdir(), 'mwa-guide-')),
  day = (value) =>
    new Date(value + 'T00:00:00Z').toLocaleDateString('en-AU', {
      dateStyle: 'long',
      timeZone: 'UTC'
    });
// A guide that is no longer approved must not stay on the website.
rmSync(G.paths.published, { recursive: true, force: true });
try {
  for (const guide of guides) {
    const state = G.state(guide, approvals),
      approval = approvals[guide.id],
      folder = state === 'approved' ? G.paths.published : G.paths.drafts,
      // Beside the pictures, so their links work; removed straight after.
      page = join(G.here, '.guide.html');
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      page,
      book({
        ...guide,
        status:
          state === 'approved'
            ? `Approved by the ${approval.by}, ${day(approval.on)}`
            : 'Draft for approval'
      })
    );
    try {
      execFileSync(
        chrome,
        [
          '--headless=new',
          '--user-data-dir=' + temp,
          '--no-pdf-header-footer',
          '--print-to-pdf=' + join(folder, guide.id + '.pdf'),
          pathToFileURL(page).href
        ],
        { stdio: 'ignore' }
      );
    } finally {
      rmSync(page, { force: true });
    }
    console.log(
      guide.id + ': ' + state,
      G.moduleChanged(guide, approvals) ? '- THE MODULE HAS CHANGED SINCE APPROVAL, REVIEW IT' : ''
    );
  }
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
writeFileSync(G.paths.khadim, JSON.stringify(G.forKhadim(guides, approvals), null, 2) + '\n');
