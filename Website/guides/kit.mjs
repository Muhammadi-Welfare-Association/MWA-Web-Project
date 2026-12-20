// Shared pieces for the guides: charts in one line and a matching cover.
import { card, flow, list } from './layout.mjs';
const node = (item, at) => ({ ...(typeof item === 'string' ? { t: item } : item), ...at });
/** A row of steps joined by arrows: text, or { t, k, who }. */
export const line = (items, rowH = 88) =>
  flow({
    cols: items.length,
    rows: 1,
    rowH,
    nh: rowH - 28,
    nodes: items.map((item, c) => node(item, { id: 'n' + c, c, r: 0 })),
    edges: items.slice(1).map((_, c) => ['n' + c, 'n' + (c + 1)])
  });
/** Questions down the left, each "no" leading to what to do; the last "yes" leads to `end`. */
export const ask = (rows, end, rowH = 78) =>
  flow({
    cols: 2,
    rows: rows.length + 1,
    rowH,
    nh: 50,
    nodes: [
      ...rows.flatMap(([q, no], r) => [
        { id: 'q' + r, c: 0, r, t: q, k: 'dec', w: 310 },
        { id: 'a' + r, c: 1, r, t: no, w: 320 }
      ]),
      { id: 'end', c: 0, r: rows.length, t: end, k: 'good', w: 310 }
    ],
    edges: rows.flatMap((_, r) => [
      ['q' + r, 'a' + r, 'No'],
      ['q' + r, r + 1 < rows.length ? 'q' + (r + 1) : 'end', 'Yes']
    ])
  });
export const MAIL = (name) => `<b>${name}@muhammadiwelfare.org.au</b>`;
/** The whole guide, with a cover made from its pages. */
export function guide({
  name,
  title,
  sub,
  audience = 'public',
  covers,
  lead,
  chart,
  left,
  right,
  pages
}) {
  const toc = pages
    .map((p, i) => `<a href="#p${i + 2}">${p.title}<span>Page ${i + 2}</span></a>`)
    .join('');
  return {
    name,
    audience,
    covers,
    pages: [
      {
        title,
        sub,
        khadim: false,
        body: `<p class="lead">${lead}</p>
<h2>The whole journey</h2>${chart}
<div class="two" style="grid-template-columns:1fr 1fr"><div>${card(left[0], list(left[1]))}</div><div>${card(right[0], list(right[1]), 'warn')}</div></div>
<h2>Contents</h2><nav class="toc">${toc}</nav>`
      },
      ...pages
    ]
  };
}
