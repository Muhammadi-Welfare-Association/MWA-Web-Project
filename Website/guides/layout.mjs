// Page layout and flowchart drawing shared by the MWA guides.
const WHO = {
  Member: '#24506b',
  Applicant: '#24506b',
  Secretary: '#0b6b5d',
  Treasurer: '#8a5a00',
  President: '#6b3f73',
  'President or Secretary': '#6b3f73',
  'President or Treasurer': '#6b3f73',
  'Executive Committee': '#7a2f3d',
  'Super Admin': '#3a3f44',
  Officer: '#0b6b5d',
  Automatic: '#5f6b66'
};
export const who = (name) => `<span class="who" style="background:${WHO[name]}">${name}</span>`;
const SHAPE = {
  start: ['#173a35', '#173a35', '#fff'],
  step: ['#ffffff', '#8fb9aa', '#173a35'],
  dec: ['#f7e7bb', '#c79a2b', '#3d2f08'],
  mail: ['#e5edf5', '#8eaac4', '#1f3a52'],
  good: ['#0b6b5d', '#0b6b5d', '#fff'],
  stop: ['#f6e3df', '#c07a6a', '#5a2318']
};
/**
 * Draws a flowchart on a grid. Nodes: { id, c, r, t, k, who, w, h } where c and r are the column
 * and row of the centre. Edges: [from, to, label, { path }]. Without a path the line is straight,
 * or goes down, across and down. Paths: hv, vh, side (round the right), diag (leaves off-centre).
 */
export function flow({ cols, rows, rowH = 92, w = 706, nw, nh = 54, nodes, edges }) {
  const cw = w / cols,
    h = rows * rowH + 8,
    at = {};
  for (const n of nodes) {
    const width = n.w || nw || cw - 34,
      height = n.h || (n.k === 'dec' ? nh + 12 : nh);
    at[n.id] = { ...n, x: (n.c + 0.5) * cw, y: (n.r + 0.5) * rowH + 4, w: width, h: height };
  }
  const line = ([from, to, label, { path } = {}]) => {
    const a = at[from],
      b = at[to];
    if (!a || !b) throw Error(`Unknown step in ${from} > ${to}`);
    const dx = Math.sign(b.x - a.x),
      dy = Math.sign(b.y - a.y),
      out = a.y + (dy * a.h) / 2,
      // Stop above the label that says who does the step.
      into = b.y - (dy * b.h) / 2 - (b.who && dy > 0 ? 9 : 0),
      mode = path || (Math.abs(a.y - b.y) < 2 ? 'h' : Math.abs(a.x - b.x) < 2 ? 'v' : 'vhv');
    let p, lx, ly;
    if (mode === 'h') {
      p = [
        [a.x + (dx * a.w) / 2, a.y],
        [b.x - (dx * b.w) / 2, b.y]
      ];
      lx = (p[0][0] + p[1][0]) / 2;
      ly = a.y - 10;
    } else if (mode === 'v') {
      p = [
        [a.x, out],
        [b.x, into]
      ];
      lx = a.x + 16;
      ly = out + dy * 10;
    } else if (mode === 'hv') {
      p = [
        [a.x + (dx * a.w) / 2, a.y],
        [b.x, a.y],
        [b.x, into]
      ];
      lx = (p[0][0] + b.x) / 2;
      ly = a.y - 10;
    } else if (mode === 'vh') {
      p = [
        [a.x, out],
        [a.x, b.y],
        [b.x - (dx * b.w) / 2, b.y]
      ];
      lx = a.x + 16;
      ly = out + dy * 10;
    } else if (mode === 'side') {
      const edge = Math.max(a.x + a.w / 2, b.x + b.w / 2) + 12;
      p = [
        [a.x + a.w / 2, a.y],
        [edge, a.y],
        [edge, b.y],
        [b.x + b.w / 2, b.y]
      ];
      lx = edge;
      ly = (a.y + b.y) / 2;
    } else {
      const x = mode === 'diag' ? a.x + (dx * a.w) / 3.4 : a.x,
        mid = mode === 'diag' ? into - dy * 14 : (out + into) / 2;
      p = [
        [x, out],
        [x, mid],
        [b.x, mid],
        [b.x, into]
      ];
      lx = (x + b.x) / 2;
      ly = mid;
    }
    const tag = label
      ? `<g><rect x="${lx - label.length * 3.1 - 5}" y="${ly - 8}" width="${label.length * 6.2 + 10}" height="16" rx="8" fill="#fdfcf6"/><text x="${lx}" y="${ly + 4}" class="edge">${label}</text></g>`
      : '';
    return `<polyline points="${p.map((q) => q.join()).join(' ')}" class="line" marker-end="url(#arrow)"/>${tag}`;
  };
  const box = (n) => {
    const [fill, stroke, ink] = SHAPE[n.k || 'step'],
      x = n.x - n.w / 2,
      y = n.y - n.h / 2,
      s = `fill="${fill}" stroke="${stroke}" stroke-width="1.4"`,
      round = n.k === 'start' || n.k === 'good' ? Math.min(20, n.h / 2) : 8,
      shape =
        n.k === 'dec'
          ? `<polygon points="${x},${n.y} ${x + 16},${y} ${x + n.w - 16},${y} ${x + n.w},${n.y} ${x + n.w - 16},${y + n.h} ${x + 16},${y + n.h}" ${s}/>`
          : `<rect x="${x}" y="${y}" width="${n.w}" height="${n.h}" rx="${round}" ${s}/>`,
      pad = n.k === 'dec' ? 17 : 7,
      top = n.who ? 5 : 0,
      tag = n.who
        ? `<foreignObject x="${x - 30}" y="${y - 10}" width="${n.w + 60}" height="18"><div xmlns="http://www.w3.org/1999/xhtml" class="tag">${who(n.who)}</div></foreignObject>`
        : '';
    return `<g>${shape}<foreignObject x="${x + pad}" y="${y + top}" width="${n.w - 2 * pad}" height="${n.h - top}"><div xmlns="http://www.w3.org/1999/xhtml" class="node" style="color:${ink}"><div class="fit">${n.t}</div></div></foreignObject>${tag}</g>`;
  };
  return `<svg class="flow" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 10 5 0 10z" fill="#3f6f63"/></marker></defs>${edges.map(line).join('')}${Object.values(at).map(box).join('')}</svg>`;
}
export const steps = (list) =>
  `<ol class="steps">${list.map((t, i) => `<li><i>${i + 1}</i><span>${t}</span></li>`).join('')}</ol>`;
export const card = (title, body, tone = '') =>
  `<div class="card ${tone}"><h3>${title}</h3>${body}</div>`;
export const list = (items) => `<ul>${items.map((t) => `<li>${t}</li>`).join('')}</ul>`;
export const pic = (name, caption, style = '') =>
  `<figure style="${style}"><img src="screens/${name}.png" alt="${caption}"/><figcaption>${caption}</figcaption></figure>`;
export const two = (a, b, sizes = '1fr 1fr') =>
  `<div class="two" style="grid-template-columns:${sizes}"><div>${a}</div><div>${b}</div></div>`;
export const go = (...path) => `<p class="go">${path.join(' <i>›</i> ')}</p>`;
export const table = (head, rows, cls = '') =>
  `<table class="${cls}"><thead><tr>${head.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
/** The membership year, shared by both guides. */
export function calendar(forOfficers) {
  const start = 4,
    m = 111,
    x = (month, day = 1) => start + (month - 4 + (day - 1) / 31) * m,
    height = forOfficers ? 172 : 138,
    band = (from, to, fill, ink, title, text) =>
      `<rect x="${from}" y="30" width="${to - from - 3}" height="62" rx="8" fill="${fill}"/><text x="${(from + to) / 2}" y="57" class="band" style="fill:${ink}">${title}</text><text x="${(from + to) / 2}" y="75" class="sub" style="fill:${ink}">${text}</text>`,
    dot = (month, day, label) =>
      `<circle cx="${x(month, day) + 8}" cy="106" r="5" fill="#24506b"/><text x="${x(month, day) + 8}" y="125" class="tick">${label}</text>`,
    phone = (from, to, label) =>
      `<rect x="${from}" y="142" width="${to - from - 4}" height="22" rx="11" fill="#fff" stroke="#8a5a00"/><text x="${(from + to) / 2 - 2}" y="157" class="tick" style="fill:#8a5a00">${label}</text>`;
  return `<svg class="flow" viewBox="0 0 706 ${height}" width="706" height="${height}">
  ${['April', 'May', 'June', 'July', 'August', 'September'].map((n, i) => `<text x="${start + i * m + 2}" y="20" class="month">${n}</text>`).join('')}
  ${band(x(4), x(7), '#cfe8da', '#173a35', 'Renewal open', 'Pay any time from 1 April to 30 June')}
  ${band(x(7), x(8), '#f7e7bb', '#3d2f08', 'Grace month', 'Still a member')}
  ${band(x(8), x(10), '#f0cdc5', '#5a2318', 'Suspended from 1 August', 'Paying makes it active again')}
  <rect x="${x(10)}" y="30" width="32" height="62" rx="6" fill="#7a2f3d"/><text transform="translate(${x(10) + 20} 61) rotate(-90)" class="band" style="fill:#fff;font-size:10px">Ends 1 Oct</text>
  ${dot(4, 1, '1 Apr')}${dot(5, 1, '1 May')}${dot(5, 31, '31 May')}${dot(6, 23, '23 Jun')}${dot(7, 24, '24 Jul')}
  <text x="${x(8) + 10}" y="110" class="tick" style="text-anchor:start">Dots are reminder emails.</text><text x="${x(8) + 10}" y="125" class="tick" style="text-anchor:start">They stop once the fee is paid.</text>
  ${forOfficers ? phone(x(4), x(7), 'First phone call, before 30 June') + phone(x(7), x(8), 'July call') + phone(x(9), x(10), 'Final call') : ''}
  </svg>`;
}
const CSS = `
@page{size:A4;margin:0}*{box-sizing:border-box}
body{margin:0;font:13px/1.45 "Segoe UI",Arial,sans-serif;color:#22332f;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{width:794px;height:1122px;position:relative;background:#fdfcf6;overflow:hidden;break-after:page}.page:last-child{break-after:auto}
header{background:#173a35;color:#fff;padding:16px 44px 15px;display:flex;gap:14px;align-items:center}
header img{width:40px;height:40px;border-radius:7px;background:#fff;padding:2px}
header small{display:block;font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:#c9ded6;font-weight:600}
header h1{font:400 25px/1.15 Georgia,serif;margin:2px 0 0}
.cover header{padding:34px 44px 30px;align-items:flex-start}.cover header img{width:58px;height:58px}.cover header h1{font-size:37px;margin-top:8px}.cover header p{margin:8px 0 0;font-size:15px;color:#dcebe5}
main{padding:18px 44px 0}main>*{margin:0 0 13px}
h2{font:400 20px/1.2 Georgia,serif;color:#173a35;margin:0 0 9px}h3{font-size:13.5px;margin:0 0 4px;color:#173a35}
p{margin:0 0 7px}.lead{font-size:14px}
ul{margin:0;padding-left:17px}li{margin:2px 0}
footer{position:absolute;left:44px;right:44px;bottom:18px;border-top:1px solid #cfe0d8;padding-top:7px;display:flex;justify-content:space-between;font-size:10.5px;color:#5f6b66}
a{color:#0b6b5d;font-weight:600}footer a{text-decoration:none}
.two{display:grid;gap:18px;align-items:start}.two>div>*{margin:0 0 11px}.two>div>:last-child{margin:0}.three{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.over{position:relative}.over>.card{position:absolute}
.card{background:#e3f0e8;border-radius:10px;padding:11px 14px}.card.warn{background:#f7e7bb}.card.info{background:#e5edf5}.card.stop{background:#f6e3df}.card p:last-child{margin:0}
.go{font-weight:600;color:#0b6b5d;font-size:13.5px}.go i{font-style:normal;color:#9bb5ab;margin:0 2px}
.steps{list-style:none;margin:0;padding:0}.steps li{display:flex;gap:10px;margin:0 0 8px;position:relative}.steps i{flex:none;width:24px;height:24px;border-radius:50%;background:#0b6b5d;color:#fff;display:grid;place-items:center;font:700 12px "Segoe UI",Arial}.steps span{padding-top:2px}
.steps li:not(:last-child):before{content:"";position:absolute;left:11px;top:24px;bottom:-8px;width:2px;background:#b9d6ca}
figure{margin:0}figure img{display:block;width:100%;border:1px solid #bcd3c9;border-radius:8px}figcaption{font-size:11px;color:#5f6b66;margin-top:4px}
.phones{display:flex;gap:16px;align-items:flex-start;justify-content:center}
table{width:100%;border-collapse:collapse;font-size:12px}th{background:#173a35;color:#fff;text-align:left;padding:6px 8px;font-weight:600}td{padding:5px 8px;border-bottom:1px solid #dbe7e1;vertical-align:top}tbody tr:nth-child(even){background:#f1f7f2}
.matrix td{padding:6px 8px}.matrix th:not(:first-child),.matrix td:not(:first-child){text-align:center;width:96px}.yes{color:#0b6b5d;font-weight:700}.see{color:#5f6b66}
.who{display:inline-block;color:#fff;border-radius:8px;padding:1px 8px;font-size:9.5px;font-weight:700;line-height:14px;white-space:nowrap}
.flow{display:block;max-width:100%}.node{height:100%;display:grid;place-items:center;text-align:center;font:500 11.5px/1.28 "Segoe UI",Arial,sans-serif}.tag{text-align:center;line-height:16px}
.line{fill:none;stroke:#3f6f63;stroke-width:1.5}.edge{font:700 10.5px "Segoe UI",Arial;text-anchor:middle;fill:#0b6b5d}
.month{font:600 11px "Segoe UI",Arial;fill:#5f6b66}.band{font:700 13px "Segoe UI",Arial;text-anchor:middle}.sub{font:11px "Segoe UI",Arial;text-anchor:middle}.tick{font:600 10.5px "Segoe UI",Arial;text-anchor:middle;fill:#24506b}
.toc{display:grid;grid-template-columns:1fr 1fr;gap:7px 12px}.toc a{display:flex;justify-content:space-between;background:#0b6b5d;color:#fff;text-decoration:none;border-radius:8px;padding:8px 13px}.toc a:nth-child(even){background:#24506b}.toc a span{font-weight:400}
.legend{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;font-size:11px}.key{display:inline-block;width:20px;height:12px;border-radius:3px;border:1.4px solid;margin-right:5px;vertical-align:-1px}
`;
/** Builds the printable page. `pages` is a list of { title, sub, body }; `status` says who approved it. */
export function book({ name, pages, status }) {
  return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>MWA ${name}</title><style>${CSS}</style></head><body>${pages
    .map(
      (p, i) =>
        `<section class="page ${i ? '' : 'cover'}" id="p${i + 1}"><header><img src="screens/mwa-logo.png" alt=""/><div><small>MWA / ${name}</small><h1>${p.title}</h1>${p.sub ? `<p>${p.sub}</p>` : ''}</div></header><main>${p.body}</main><footer><span>Muhammadi Welfare Association &nbsp; ${status}</span><span>${i ? '<a href="#p1">Back to contents</a> &nbsp; ' : ''}${name} &nbsp; <b>${i + 1} / ${pages.length}</b></span></footer></section>`
    )
    .join('')}</body></html>`;
}
