// Lists the topics and book sections on Sistani.org that Khadim may open (#432).
//   node sistani-index.mjs     (from Website/functions; run again when their site changes)
// Titles and links only. The rulings themselves are never kept: Islamic Laws is all rights reserved.
import console from 'node:console';
import { writeFileSync } from 'node:fs';
import { URL } from 'node:url';
import { createRequire } from 'node:module';
const { fetchPage, plain } = createRequire(import.meta.url)('./mwa-ai-sistani.js');
const SOURCES = [
  { language: 'en', site: 'english', book: 48 },
  { language: 'ur', site: 'urdu', book: 61 }
];
const listed = (page, pattern) =>
  [...page.matchAll(pattern)].map(([, path, title]) => [path, plain(title)]);
const index = {};
for (const { language, site, book } of SOURCES) {
  const topics = listed(
    await fetchPage(`/${site}/qa/`),
    new RegExp(`<a href="(/${site}/qa/\\d+/)"[^>]*>([^<]+)`, 'g')
  );
  let chapter = '';
  const sections = [];
  for (const [path, title] of listed(
    await fetchPage(`/${site}/book/${book}/`),
    new RegExp(`<li><a href="(/${site}/book/${book}/\\d+/)">(.+?)</a>`, 'g')
  )) {
    // "CHAPTER TWO » Purification" names the sections under it, such as "2. Earth".
    const named = /^CHAPTER .+? » (.+)$/.exec(title);
    if (named) chapter = named[1];
    // Forewords and prefaces come before chapter one and hold no rulings.
    if (language === 'en' && !chapter) continue;
    sections.push([path, named || !chapter ? (named?.[1] ?? title) : `${chapter}: ${title}`]);
  }
  if (topics.length < 100 || sections.length < 40) throw Error('Sistani.org has changed: ' + site);
  index[language] = { topics: [...new Map(topics)], sections };
  console.log(language, index[language].topics.length, 'topics', sections.length, 'sections');
}
writeFileSync(
  new URL('mwa-ai-sistani.json', import.meta.url),
  JSON.stringify(index, null, 1) + '\n'
);
