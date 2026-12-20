// Reads the guides and decides which ones MWA Khadim may use (#310). One source makes the PDF and
// Khadim's answers, and only a guide whose exact wording was approved is ever published.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WORKFLOWS } from './workflows.mjs';
export const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const hash = () => createHash('sha256');
export const flowTitle = (guide, flow) => {
  const title = WORKFLOWS[guide]?.flows[flow];
  if (!title) throw Error(`${guide} has no workflow called ${flow}`);
  return title;
};
/** Registered workflows that no page of the guide describes yet. */
export const missingFlows = (guide) => {
  const written = guide.pages.flatMap((page) => page.flows || []);
  return Object.keys(WORKFLOWS[guide.id]?.flows || {}).filter((flow) => !written.includes(flow));
};
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" };
const BLOCKS = /^(p|div|h\d|li|ul|ol|tr|table|thead|tbody|br)$/;
/** The words of a page, without its pictures and charts. Every step must also be in the words. */
export function plain(html) {
  let words = '',
    skipping = '',
    cells = 0;
  for (const part of html.split(/(<[^>]*>)/)) {
    const tag = /^<(\/?)(\w+)/.exec(part);
    if (!tag) {
      if (!skipping) words += part;
      continue;
    }
    const [, closing, name] = tag;
    if (skipping) {
      if (closing && name === skipping) skipping = '';
    } else if (!closing && (/^(svg|figure)$/.test(name) || /class="(toc|legend)"/.test(part)))
      skipping = name;
    else if (name === 'li' && !closing) words += '\n- ';
    else if (/^t[dh]$/.test(name)) words += !closing && cells++ ? ': ' : '';
    // A numbered step needs its number, not a bullet.
    else if (name === 'i' && closing) words = words.replace(/\n- (\d+)$/, '\n$1. ');
    else if (BLOCKS.test(name)) {
      words += '\n';
      if (name === 'tr') cells = 0;
    }
  }
  return words
    .replace(/&([\w#]+);/g, (all, name) => ENTITIES[name] ?? all)
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n[\n ]*/g, '\n')
    .trim();
}
/** Changes whenever a word, chart or picture in the guide changes. */
export function fingerprint({ name, audience, pages }, folder = here) {
  const sum = hash().update(JSON.stringify({ name, audience, pages }));
  const pictures = pages.flatMap((p) => [...p.body.matchAll(/src="(screens\/[^"]+)"/g)]);
  for (const picture of new Set(pictures.map((m) => m[1])))
    sum.update(readFileSync(join(folder, picture)));
  return sum.digest('hex').slice(0, 16);
}
/** A mark of the screens the guide describes, to notice when a module changes after approval. */
export function coverage(guide, base = root) {
  const sum = hash();
  for (const file of guide.covers)
    sum.update(readFileSync(join(base, file), 'utf8').replace(/\r\n/g, '\n'));
  return sum.digest('hex').slice(0, 16);
}
export async function readGuides(folder = here) {
  const files = readdirSync(folder).filter((file) => file.endsWith('.guide.mjs'));
  return Promise.all(
    files.sort().map(async (file) => ({
      id: file.replace('.guide.mjs', ''),
      ...(await import(pathToFileURL(join(folder, file)))).default
    }))
  );
}
export const readApprovals = (folder = here) =>
  JSON.parse(readFileSync(join(folder, 'approvals.json'), 'utf8'));
/** 'approved', 'changed' (the guide was edited afterwards) or 'draft'. */
export function state(guide, approvals, folder = here) {
  const approval = approvals[guide.id];
  if (!approval) return 'draft';
  return approval.guide === fingerprint(guide, folder) ? 'approved' : 'changed';
}
export const moduleChanged = (guide, approvals) =>
  Boolean(approvals[guide.id]) && approvals[guide.id].module !== coverage(guide);
/** What MWA Khadim receives: the words of approved guides and nothing else. */
export function forKhadim(guides, approvals, folder = here) {
  return guides
    .filter((guide) => state(guide, approvals, folder) === 'approved')
    .map((guide) => ({
      id: guide.id,
      name: guide.name,
      audience: guide.audience,
      approvedBy: approvals[guide.id].by,
      approvedOn: approvals[guide.id].on,
      topics: guide.pages
        .map((page, i) => ({ page: i + 1, title: page.title, text: plain(page.body), ...page }))
        .filter((page) => page.khadim !== false)
        .map(({ page, title, text, flows = [] }) => ({
          page,
          title,
          // Tells Gemini what the page answers, so it opens the right one.
          ...(flows.length && { about: flows.map((id) => flowTitle(guide.id, id)).join('; ') }),
          text
        }))
    }));
}
export const paths = {
  khadim: join(here, '../functions/generated/khadim-guides.json'),
  published: join(here, '../website/public/guides'),
  drafts: join(here, 'drafts')
};
export const publishedPdfs = () =>
  existsSync(paths.published) ? readdirSync(paths.published).sort() : [];
