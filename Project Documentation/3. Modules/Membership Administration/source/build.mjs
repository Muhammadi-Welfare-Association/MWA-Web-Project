// Makes both guides as PDFs. Run: node build.mjs   (needs Google Chrome; set CHROME to its path if
// it is not in the usual Windows folder). Text is in officers.mjs and members.mjs, pictures in
// screens/ and the look in layout.mjs. The pictures show made-up people only.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import officers from './officers.mjs';
import members from './members.mjs';

const here = dirname(fileURLToPath(import.meta.url)),
  chrome = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  temp = mkdtempSync(join(tmpdir(), 'mwa-guide-'));
const guides = [
  ['MWA Membership - Officers Guide.pdf', officers],
  ['MWA Membership - Members Guide.pdf', members]
];
try {
  for (const [file, html] of guides) {
    // Beside the pictures, so their links work; removed straight after.
    const page = join(here, '.guide.html');
    writeFileSync(page, html);
    try {
      execFileSync(
        chrome,
        [
          '--headless=new',
          '--user-data-dir=' + temp,
          '--no-pdf-header-footer',
          '--print-to-pdf=' + join(here, '..', file),
          pathToFileURL(page).href
        ],
        { stdio: 'ignore' }
      );
    } finally {
      rmSync(page, { force: true });
    }
    console.log('Made', file);
  }
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
