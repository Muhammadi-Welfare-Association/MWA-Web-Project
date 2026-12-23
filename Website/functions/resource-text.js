'use strict';
// Reads the words of an uploaded public document for an officer to check (#411). Khadim never uses
// this text until a person has approved it.
const MAX_PAGES = 400,
  MAX_CHARS = 600000;
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
// Words are placed by where they sit on the page, so a clause number stays with its own paragraph.
function pageLines(items) {
  const lines = [];
  for (const item of items) {
    if (!item.str?.trim()) continue;
    const x = item.transform[4],
      y = item.transform[5],
      size = Math.abs(item.transform[3]) || item.height || 10;
    let line = lines.find((l) => Math.abs(l.y - y) <= Math.min(l.size, size) * 0.45);
    if (!line) lines.push((line = { y, size, parts: [] }));
    line.parts.push({ x, end: x + (item.width || 0), text: item.str, size });
  }
  return lines
    .sort((a, b) => b.y - a.y)
    .map((line) => {
      let text = '',
        end = null;
      for (const part of line.parts.sort((a, b) => a.x - b.x)) {
        if (end !== null && part.x - end > part.size * 0.12 && !/\s$/.test(text)) text += ' ';
        text += part.text;
        end = part.end;
      }
      return {
        y: line.y,
        size: line.size,
        x: line.parts[0].x,
        text: text.replace(/\s+/g, ' ').trim()
      };
    })
    .filter((line) => line.text);
}
const BULLET = /^[\u2022\u25cf\u25aa\u25e6\uf0b7\ufffd\u2013-]\s*/;
const STARTS =
  /^(?:\d{1,2}(?:\.\d{1,2})*[.)]?\s+(?=[A-Z(“"'])|\([a-z]{1,4}\)\s|[Pp]art \d|[\u2022\u25cf\u25aa\u25e6\uf0b7\ufffd])/;
// Lines of one paragraph are joined; a gap, a clause number, a letter or a bullet starts a new one.
function pageText(items) {
  const lines = pageLines(items),
    out = [];
  lines.forEach((line, i) => {
    const before = lines[i - 1],
      gap = before ? before.y - line.y : Infinity;
    const joins =
      before &&
      gap <= Math.max(before.size, line.size) * 1.65 &&
      !STARTS.test(line.text) &&
      Math.abs(before.size - line.size) < 1.5;
    const text = line.text.replace(BULLET, '- ');
    if (joins && out.length) out[out.length - 1] += ' ' + text;
    else out.push(text);
  });
  return out;
}
async function readPdf(bytes) {
  const { getDocumentProxy } = await import('unpdf');
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false });
  } catch {
    fail(400, 'This PDF could not be opened. It may be damaged or need a password.');
  }
  try {
    if (pdf.numPages > MAX_PAGES) fail(400, `Use a PDF with ${MAX_PAGES} pages or fewer.`);
    const pages = [];
    let size = 0;
    for (let n = 1; n <= pdf.numPages; n += 1) {
      const page = await pdf.getPage(n),
        lines = pageText((await page.getTextContent()).items);
      page.cleanup();
      size += lines.join('\n').length;
      if (size > MAX_CHARS) break;
      pages.push(lines);
    }
    return { pages: pdf.numPages, text: tidy(pages), truncated: size > MAX_CHARS };
  } finally {
    await pdf.destroy?.();
  }
}
// Contents lists and page numbers are not part of what a document says.
function tidy(pages) {
  return pages
    .map((lines) =>
      lines.filter(
        (l) => !/\.{6,}/.test(l) && !/^(?:page\s*)?\d{1,3}(?:\s*\|\s*p\s*a\s*g\s*e)?$/i.test(l)
      )
    )
    .filter((lines) => lines.length)
    .map((lines) => lines.join('\n'))
    .join('\n')
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, '')
    .trim();
}
// A line that starts with "# " names a section. Khadim chooses sections by these names.
const NUMBERED =
  /^(?:part \d{1,2}\b.{0,80}|\d{1,2}(?:\.\d{1,2})?[A-Z]?\.?\s+\p{Lu}.{2,90}|(?:first|second|third|fourth|fifth|sixth|seventh|last) part\b.{0,80})$/iu;
const titled = (line) => {
  const words = line.match(/\p{L}{4,}/gu) || [];
  return words.length > 0 && words.filter((w) => /^\p{Lu}/u.test(w)).length >= words.length * 0.6;
};
const looksLikeHeading = (line) =>
  line.length <= 100 &&
  !/[.;:,]$/.test(line) &&
  !/[\u25a1\u2610]/.test(line) &&
  ((NUMBERED.test(line) && titled(line)) ||
    (/^[^\p{Ll}]{6,}$/u.test(line) && /\p{Lu}{4}/u.test(line)));
/** A first draft with likely headings marked, for the officer to correct. */
const markHeadings = (text) =>
  text
    .split('\n')
    .map((line) => (looksLikeHeading(line) ? '# ' + line : line))
    .join('\n');
function sections(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const heading = /^#\s+(.+)$/.exec(line.trim());
    if (heading) out.push({ title: heading[1].trim().slice(0, 160), lines: [] });
    else if (line.trim()) {
      if (!out.length) out.push({ title: 'Introduction', lines: [] });
      out[out.length - 1].lines.push(line.trim());
    }
  }
  // A "Part" heading with nothing under it says which part the next sections belong to.
  let part = '';
  return out.flatMap(({ title, lines }) => {
    if (/^part \d/i.test(title)) part = title;
    if (!lines.length) return [];
    return [
      { title: part && part !== title ? `${title} (${part})` : title, text: lines.join('\n') }
    ];
  });
}
module.exports = { markHeadings, sections, readPdf, pageText, tidy, MAX_CHARS, MAX_PAGES };
